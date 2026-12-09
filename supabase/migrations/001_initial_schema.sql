-- ============================================================================
-- BLACK MARKET COMPETITION ENGINE — Supabase Migration 001 (Production)
-- Description: Complete production schema with tables, constraints, indexes,
--              competition-ranked leaderboard view, configurable tie-breakers,
--              admin-configurable qualification engine, tamper-proof audit triggers,
--              RLS policies, atomic stored procedures, admin-configurable
--              points-to-credits conversion, concurrency row locks, and
--              administrator delegation.
-- Safe for execution on a fresh Supabase project.
-- ============================================================================

-- 1. EXTENSIONS
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ============================================================================
-- 2. ADMINISTRATOR AUTHORIZATION TABLE & SECURITY DEFINER HELPERS
-- Prevents unrestricted registration from granting admin privileges.
-- Only auth.users explicitly enrolled in admin_users have write access.
-- The initial administrator MUST be enrolled manually via Supabase SQL Editor:
--   INSERT INTO admin_users (user_id, email)
--   SELECT id, email FROM auth.users WHERE email = 'admin@medicalcollege.edu';
-- ============================================================================
CREATE TABLE IF NOT EXISTS admin_users (
    user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    email text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

-- Security helper function to check admin rights with safe search_path
CREATE OR REPLACE FUNCTION is_admin()
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public, pg_temp
AS $$
    SELECT EXISTS (
        SELECT 1 FROM admin_users
        WHERE user_id = auth.uid()
    );
$$;

REVOKE ALL ON FUNCTION is_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION is_admin() TO authenticated, anon;

-- Procedure allowing an existing administrator to add additional administrators
CREATE OR REPLACE FUNCTION add_admin_user(
    p_new_admin_email text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_target_user RECORD;
BEGIN
    IF NOT is_admin() THEN
        RAISE EXCEPTION 'Unauthorized: Only an existing administrator can grant administrator privileges.';
    END IF;

    SELECT id, email INTO v_target_user
    FROM auth.users
    WHERE lower(email) = lower(trim(p_new_admin_email));

    IF NOT FOUND THEN
        RAISE EXCEPTION 'User with email "%" not found in auth.users. The user must sign up first before being granted admin rights.', p_new_admin_email;
    END IF;

    INSERT INTO admin_users (user_id, email, created_at)
    VALUES (v_target_user.id, v_target_user.email, now())
    ON CONFLICT (user_id) DO NOTHING;

    RETURN jsonb_build_object(
        'success', true,
        'user_id', v_target_user.id,
        'email', v_target_user.email,
        'message', 'Administrator successfully added.'
    );
END;
$$;

REVOKE ALL ON FUNCTION add_admin_user(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION add_admin_user(text) TO authenticated;

-- ============================================================================
-- 3. COMPETITION CONFIGURATION (Dynamic, Admin-Configurable Game Rules)
-- ============================================================================
CREATE TABLE IF NOT EXISTS competition_config (
    key text PRIMARY KEY,
    value jsonb NOT NULL,
    description text,
    updated_at timestamptz NOT NULL DEFAULT now()
);

-- Initial configuration defaults:
-- - default_starting_credits: 0 until configured by admin
-- - score_to_credit_conversion_rate: provisional 1.0 (admin-editable, >= 0)
-- - qualification_progression: Top 15 (R1), Top 8 (R2), Top 4 (R3), 0 (R4 final)
-- - qualification_cutoff_mode: 'advance_all_tied' or 'strict_limit'
-- - tie_breaker_enabled: false (equal points yield equal rank by default)
-- - tie_breaker_criteria: ordered JSON array of supported DB criteria
INSERT INTO competition_config (key, value, description) VALUES
('default_starting_credits', '0'::jsonb, 'Default credits assigned to newly created teams (0 until decided by administrator)'),
('score_to_credit_conversion_rate', '1.0'::jsonb, 'Provisional points-to-credits conversion multiplier (non-negative numeric value; admin-editable)'),
('qualification_progression', '{"r1": 15, "r2": 8, "r3": 4, "r4": 0}'::jsonb, 'Default advancement limits per round: Top 15 to R2, Top 8 to R3, Top 4 to R4, 0 = final round'),
('qualification_cutoff_mode', '"advance_all_tied"'::jsonb, 'Cutoff handling: "advance_all_tied" advances everyone tied at cutoff; "strict_limit" enforces exact nominal limit using enabled tie-breakers or manual selection'),
('tie_breaker_enabled', 'false'::jsonb, 'When false, equal points retain equal rank. When true, enabled tie_breaker_criteria apply in configured order.'),
('tie_breaker_criteria', '[]'::jsonb, 'Ordered list of recorded tie-break criteria. Allowed: "latest_round_score", "highest_round_score", "credits_balance"'),
('max_team_members', '10'::jsonb, 'Maximum allowable participants per team'),
('min_team_members', '1'::jsonb, 'Minimum allowable participants per team')
ON CONFLICT (key) DO UPDATE SET description = EXCLUDED.description;

-- Helper to read numeric config safely with safe search_path
CREATE OR REPLACE FUNCTION get_config_number(p_key text, p_default numeric)
RETURNS numeric
LANGUAGE plpgsql
STABLE
SET search_path = public, pg_temp
AS $$
DECLARE
    v_val jsonb;
BEGIN
    SELECT value INTO v_val FROM competition_config WHERE key = p_key;
    IF v_val IS NULL OR v_val = 'null'::jsonb THEN
        RETURN p_default;
    END IF;
    RETURN (v_val #>> '{}')::numeric;
EXCEPTION WHEN OTHERS THEN
    RETURN p_default;
END;
$$;

REVOKE ALL ON FUNCTION get_config_number(text, numeric) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_config_number(text, numeric) TO authenticated, anon;

-- Helper to construct deterministic ORDER BY clause from admin tie-break settings.
-- Uses only the three supported recorded criteria: latest_round_score,
-- highest_round_score, and credits_balance. Never breaks ties by name/UUID.
CREATE OR REPLACE FUNCTION build_ranking_order_by()
RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path = public, pg_temp
AS $$
DECLARE
    v_enabled boolean := false;
    v_criteria jsonb := '[]'::jsonb;
    v_criterion text;
    v_order_by text := 'total_score DESC';
    v_seen text[] := ARRAY[]::text[];
BEGIN
    SELECT
        CASE WHEN jsonb_typeof(value) = 'boolean' THEN (value #>> '{}')::boolean ELSE false END
    INTO v_enabled
    FROM competition_config
    WHERE key = 'tie_breaker_enabled';

    IF NOT COALESCE(v_enabled, false) THEN
        RETURN v_order_by;
    END IF;

    SELECT value INTO v_criteria
    FROM competition_config
    WHERE key = 'tie_breaker_criteria';

    IF v_criteria IS NULL OR jsonb_typeof(v_criteria) <> 'array' THEN
        RETURN v_order_by;
    END IF;

    FOR v_criterion IN SELECT jsonb_array_elements_text(v_criteria) LOOP
        CONTINUE WHEN v_criterion = ANY(v_seen);
        v_seen := array_append(v_seen, v_criterion);

        CASE v_criterion
            WHEN 'latest_round_score' THEN
                v_order_by := v_order_by || ', latest_round_score DESC';
            WHEN 'highest_round_score' THEN
                v_order_by := v_order_by || ', highest_round_score DESC';
            WHEN 'credits_balance' THEN
                v_order_by := v_order_by || ', credits DESC';
            ELSE
                NULL;
        END CASE;
    END LOOP;

    RETURN v_order_by;
END;
$$;

REVOKE ALL ON FUNCTION build_ranking_order_by() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION build_ranking_order_by() TO authenticated, anon;

-- ============================================================================
-- 4. TEAMS (Public Competitor Profiles)
-- Designed to support 30–50+ teams cleanly.
-- Includes elimination tracking for tournament progression.
-- ============================================================================
CREATE TABLE IF NOT EXISTS teams (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL UNIQUE,
    code text NOT NULL UNIQUE CHECK (char_length(code) BETWEEN 2 AND 6),
    color text NOT NULL DEFAULT '#c9a84c',
    motto text DEFAULT '',
    members integer NOT NULL DEFAULT 5 CHECK (members >= 1),
    is_active boolean NOT NULL DEFAULT true,
    is_eliminated boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_teams_code ON teams(code);
CREATE INDEX IF NOT EXISTS idx_teams_active ON teams(is_active);
CREATE INDEX IF NOT EXISTS idx_teams_eliminated ON teams(is_eliminated);

-- ============================================================================
-- 5. ROUNDS
-- Default progression: R1 Top 15, R2 Top 8, R3 Top 4, R4 Final (0 = no cutoff).
-- Qualification limits are dynamically modifiable by admins.
-- ============================================================================
CREATE TABLE IF NOT EXISTS rounds (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    round_number integer NOT NULL UNIQUE,
    name text NOT NULL,
    type text NOT NULL CHECK (type IN ('Quiz', 'Clinical', 'Practical', 'Auction', 'Custom')),
    max_score integer NOT NULL CHECK (max_score > 0),
    question_count integer NOT NULL DEFAULT 0 CHECK (question_count >= 0),
    qualification_limit integer NOT NULL DEFAULT 0 CHECK (qualification_limit >= 0), -- 0 = no further qualification cutoff
    status text NOT NULL DEFAULT 'upcoming' CHECK (status IN ('upcoming', 'active', 'completed')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_rounds_number ON rounds(round_number);
CREATE INDEX IF NOT EXISTS idx_rounds_status ON rounds(status);

-- Configuration validation and bidirectional sync between competition_config
-- ('qualification_progression') and rounds.qualification_limit.
CREATE OR REPLACE FUNCTION validate_competition_config()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_num numeric;
    v_pair RECORD;
    v_total integer;
    v_distinct integer;
BEGIN
    IF NEW.key IN ('default_starting_credits', 'min_team_members', 'max_team_members') THEN
        IF jsonb_typeof(NEW.value) <> 'number' THEN
            RAISE EXCEPTION 'Configuration "%" must be a numeric value.', NEW.key;
        END IF;
        v_num := (NEW.value #>> '{}')::numeric;
        IF FLOOR(v_num) <> v_num OR v_num < 0 THEN
            RAISE EXCEPTION 'Configuration "%" must be a non-negative integer.', NEW.key;
        END IF;
        IF NEW.key IN ('min_team_members', 'max_team_members') AND v_num < 1 THEN
            RAISE EXCEPTION 'Configuration "%" must be at least 1.', NEW.key;
        END IF;

    ELSIF NEW.key = 'score_to_credit_conversion_rate' THEN
        IF jsonb_typeof(NEW.value) <> 'number' THEN
            RAISE EXCEPTION 'Configuration "score_to_credit_conversion_rate" must be a valid non-negative numeric value.';
        END IF;
        v_num := (NEW.value #>> '{}')::numeric;
        IF v_num < 0 THEN
            RAISE EXCEPTION 'Configuration "score_to_credit_conversion_rate" cannot be negative.';
        END IF;

    ELSIF NEW.key = 'qualification_cutoff_mode' THEN
        IF jsonb_typeof(NEW.value) <> 'string'
           OR (NEW.value #>> '{}') NOT IN ('advance_all_tied', 'strict_limit') THEN
            RAISE EXCEPTION 'Configuration "qualification_cutoff_mode" must be "advance_all_tied" or "strict_limit".';
        END IF;

    ELSIF NEW.key = 'tie_breaker_enabled' THEN
        IF jsonb_typeof(NEW.value) <> 'boolean' THEN
            RAISE EXCEPTION 'Configuration "tie_breaker_enabled" must be a JSON boolean (true or false).';
        END IF;

    ELSIF NEW.key = 'tie_breaker_criteria' THEN
        IF jsonb_typeof(NEW.value) <> 'array' THEN
            RAISE EXCEPTION 'Configuration "tie_breaker_criteria" must be a JSON array.';
        END IF;
        IF EXISTS (
            SELECT 1 FROM jsonb_array_elements_text(NEW.value) AS elem
            WHERE elem NOT IN ('latest_round_score', 'highest_round_score', 'credits_balance')
        ) THEN
            RAISE EXCEPTION 'Invalid tie-break criterion. Allowed values: latest_round_score, highest_round_score, credits_balance.';
        END IF;
        SELECT COUNT(*), COUNT(DISTINCT elem)
        INTO v_total, v_distinct
        FROM jsonb_array_elements_text(NEW.value) AS elem;
        IF v_total <> v_distinct THEN
            RAISE EXCEPTION 'Duplicate entries are not permitted in "tie_breaker_criteria".';
        END IF;

    ELSIF NEW.key = 'qualification_progression' THEN
        IF jsonb_typeof(NEW.value) <> 'object' THEN
            RAISE EXCEPTION 'Configuration "qualification_progression" must be a JSON object mapping round keys (e.g. "r1") to non-negative integers.';
        END IF;
        FOR v_pair IN SELECT key, value FROM jsonb_each(NEW.value) LOOP
            IF jsonb_typeof(v_pair.value) <> 'number' THEN
                RAISE EXCEPTION 'Qualification limit for "%" must be a non-negative integer.', v_pair.key;
            END IF;
            v_num := (v_pair.value #>> '{}')::numeric;
            IF FLOOR(v_num) <> v_num OR v_num < 0 THEN
                RAISE EXCEPTION 'Qualification limit for "%" (%) must be a non-negative integer.', v_pair.key, v_num;
            END IF;
        END LOOP;
    END IF;

    NEW.updated_at := now();
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_validate_competition_config ON competition_config;
CREATE TRIGGER trg_validate_competition_config
BEFORE INSERT OR UPDATE ON competition_config
FOR EACH ROW EXECUTE FUNCTION validate_competition_config();

-- Sync qualification_progression JSON -> rounds.qualification_limit
CREATE OR REPLACE FUNCTION sync_config_to_rounds_qualification()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_pair RECORD;
    v_round_num integer;
    v_limit integer;
BEGIN
    IF pg_trigger_depth() > 1 THEN
        RETURN NEW;
    END IF;

    IF NEW.key = 'qualification_progression' THEN
        FOR v_pair IN SELECT key, value FROM jsonb_each_text(NEW.value) LOOP
            IF v_pair.key ~ '^r[0-9]+$' THEN
                v_round_num := substring(v_pair.key FROM 2)::integer;
                v_limit := v_pair.value::integer;
                UPDATE rounds
                SET qualification_limit = v_limit,
                    updated_at = now()
                WHERE round_number = v_round_num
                  AND qualification_limit IS DISTINCT FROM v_limit;
            END IF;
        END LOOP;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_config_to_rounds ON competition_config;
CREATE TRIGGER trg_sync_config_to_rounds
AFTER INSERT OR UPDATE ON competition_config
FOR EACH ROW EXECUTE FUNCTION sync_config_to_rounds_qualification();

-- Sync rounds.qualification_limit -> competition_config['qualification_progression']
CREATE OR REPLACE FUNCTION sync_round_to_config_qualification()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_current jsonb;
    v_updated jsonb;
BEGIN
    IF pg_trigger_depth() > 1 THEN
        RETURN NEW;
    END IF;

    SELECT value INTO v_current FROM competition_config WHERE key = 'qualification_progression';
    IF v_current IS NULL OR jsonb_typeof(v_current) <> 'object' THEN
        v_current := '{}'::jsonb;
    END IF;

    v_updated := jsonb_set(v_current, ARRAY['r' || NEW.round_number::text], to_jsonb(NEW.qualification_limit), true);

    IF v_updated IS DISTINCT FROM v_current THEN
        INSERT INTO competition_config (key, value, description, updated_at)
        VALUES (
            'qualification_progression',
            v_updated,
            'Default advancement limits per round: Top 15 to R2, Top 8 to R3, Top 4 to R4, 0 = final round',
            now()
        )
        ON CONFLICT (key) DO UPDATE
        SET value = EXCLUDED.value, updated_at = now();
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_round_to_config ON rounds;
CREATE TRIGGER trg_sync_round_to_config
AFTER INSERT OR UPDATE OF qualification_limit ON rounds
FOR EACH ROW EXECUTE FUNCTION sync_round_to_config_qualification();

-- ============================================================================
-- 6. ROUND SCORES, SCORE AUDIT LOGS & QUALIFICATION AUDIT LOGS
-- ============================================================================
CREATE TABLE IF NOT EXISTS round_scores (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    round_id uuid NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
    team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    score integer NOT NULL DEFAULT 0 CHECK (score >= 0),
    credits_awarded integer NOT NULL DEFAULT 0,
    applied_conversion_rate numeric CHECK (applied_conversion_rate >= 0),
    is_qualified boolean NOT NULL DEFAULT true,
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(round_id, team_id)
);

CREATE INDEX IF NOT EXISTS idx_round_scores_team ON round_scores(team_id);
CREATE INDEX IF NOT EXISTS idx_round_scores_round ON round_scores(round_id);

-- Immutable audit trail for every score entry and correction
CREATE TABLE IF NOT EXISTS score_audit_logs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    round_id uuid NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
    team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    previous_score integer,
    new_score integer NOT NULL,
    conversion_rate_used numeric,
    credit_delta integer NOT NULL DEFAULT 0,
    reason text NOT NULL,
    changed_by uuid REFERENCES auth.users(id),
    changed_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_score_audit_team ON score_audit_logs(team_id);
CREATE INDEX IF NOT EXISTS idx_score_audit_round ON score_audit_logs(round_id);

-- Immutable audit trail for manual administrative qualification/elimination overrides
CREATE TABLE IF NOT EXISTS qualification_audit_logs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    round_id uuid NOT NULL REFERENCES rounds(id) ON DELETE CASCADE,
    previous_is_eliminated boolean NOT NULL,
    new_is_eliminated boolean NOT NULL,
    previous_is_qualified boolean,
    new_is_qualified boolean NOT NULL,
    reason text NOT NULL,
    changed_by uuid REFERENCES auth.users(id),
    changed_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_qual_audit_team ON qualification_audit_logs(team_id);
CREATE INDEX IF NOT EXISTS idx_qual_audit_round ON qualification_audit_logs(round_id);

-- ============================================================================
-- 7. CREDITS & TRANSACTION LEDGER
-- ============================================================================
CREATE TABLE IF NOT EXISTS credits (
    team_id uuid PRIMARY KEY REFERENCES teams(id) ON DELETE CASCADE,
    balance integer NOT NULL DEFAULT 0 CHECK (balance >= 0),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS credit_transactions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    type text NOT NULL CHECK (type IN ('reward', 'deduction', 'purchase', 'auction', 'usage', 'adjustment')),
    amount integer NOT NULL,
    balance_after integer NOT NULL CHECK (balance_after >= 0),
    description text NOT NULL,
    round_id uuid REFERENCES rounds(id) ON DELETE SET NULL,
    auction_id uuid, -- FK wired below
    item_id uuid,    -- FK wired below
    created_by uuid REFERENCES auth.users(id),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_transactions_team ON credit_transactions(team_id);
CREATE INDEX IF NOT EXISTS idx_transactions_created ON credit_transactions(created_at DESC);

-- ============================================================================
-- 8. INVENTORY CATALOG, TEAM INVENTORIES & USAGE HISTORY
-- ============================================================================
CREATE TABLE IF NOT EXISTS inventory_items (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL UNIQUE,
    category text NOT NULL CHECK (category IN ('power-up', 'clue')),
    rarity text NOT NULL CHECK (rarity IN ('common', 'uncommon', 'rare', 'legendary')),
    icon text NOT NULL DEFAULT '📦',
    cost integer NOT NULL DEFAULT 0 CHECK (cost >= 0),
    description text NOT NULL,
    single_use boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS team_inventories (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    item_id uuid NOT NULL REFERENCES inventory_items(id) ON DELETE RESTRICT,
    qty integer NOT NULL DEFAULT 1 CHECK (qty >= 0),
    acquired_via text NOT NULL CHECK (acquired_via IN ('purchase', 'auction', 'reward')),
    acquired_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(team_id, item_id)
);

CREATE INDEX IF NOT EXISTS idx_team_inventories_team ON team_inventories(team_id);

CREATE TABLE IF NOT EXISTS item_usage_history (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    item_id uuid NOT NULL REFERENCES inventory_items(id) ON DELETE RESTRICT,
    used_at timestamptz NOT NULL DEFAULT now(),
    consumed_by uuid REFERENCES auth.users(id)
);

CREATE INDEX IF NOT EXISTS idx_item_usage_team ON item_usage_history(team_id);

-- ============================================================================
-- 9. ORAL AUCTIONS
-- ============================================================================
CREATE TABLE IF NOT EXISTS auctions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    item_id uuid NOT NULL REFERENCES inventory_items(id) ON DELETE RESTRICT,
    starting_bid integer NOT NULL DEFAULT 0 CHECK (starting_bid >= 0),
    current_bid integer NOT NULL DEFAULT 0 CHECK (current_bid >= 0),
    winner_id uuid REFERENCES teams(id) ON DELETE SET NULL,
    status text NOT NULL DEFAULT 'upcoming' CHECK (status IN ('upcoming', 'active', 'completed', 'cancelled')),
    created_at timestamptz NOT NULL DEFAULT now(),
    resolved_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_auctions_status ON auctions(status);

-- Safe foreign keys for credit_transactions
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_tx_auction') THEN
        ALTER TABLE credit_transactions
            ADD CONSTRAINT fk_tx_auction FOREIGN KEY (auction_id) REFERENCES auctions(id) ON DELETE SET NULL;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_tx_item') THEN
        ALTER TABLE credit_transactions
            ADD CONSTRAINT fk_tx_item FOREIGN KEY (item_id) REFERENCES inventory_items(id) ON DELETE SET NULL;
    END IF;
END $$;

-- ============================================================================
-- 10. TAMPER-PROOF AUDIT PROTECTION TRIGGERS
-- Prevents ordinary UPDATE or DELETE operations from altering historical logs.
-- ============================================================================
CREATE OR REPLACE FUNCTION prevent_audit_tampering()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
    IF current_setting('app.allow_admin_team_purge', true) = 'true' THEN
        RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Audit trail violation: Records in table "%" are immutable and cannot be updated or deleted.', TG_TABLE_NAME;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_score_audit_logs ON score_audit_logs;
CREATE TRIGGER trg_protect_score_audit_logs
BEFORE UPDATE OR DELETE ON score_audit_logs
FOR EACH ROW EXECUTE FUNCTION prevent_audit_tampering();

DROP TRIGGER IF EXISTS trg_protect_qualification_audit_logs ON qualification_audit_logs;
CREATE TRIGGER trg_protect_qualification_audit_logs
BEFORE UPDATE OR DELETE ON qualification_audit_logs
FOR EACH ROW EXECUTE FUNCTION prevent_audit_tampering();

DROP TRIGGER IF EXISTS trg_protect_credit_transactions ON credit_transactions;
CREATE TRIGGER trg_protect_credit_transactions
BEFORE UPDATE OR DELETE ON credit_transactions
FOR EACH ROW EXECUTE FUNCTION prevent_audit_tampering();

DROP TRIGGER IF EXISTS trg_protect_item_usage_history ON item_usage_history;
CREATE TRIGGER trg_protect_item_usage_history
BEFORE UPDATE OR DELETE ON item_usage_history
FOR EACH ROW EXECUTE FUNCTION prevent_audit_tampering();

-- ============================================================================
-- 11. PUBLIC LEADERBOARD VIEW & STANDINGS ENGINE
-- Standard competition ranking via RANK() (1, 2, 2, 4 pattern).
-- Applies admin-configured tie-breakers dynamically (latest_round_score,
-- highest_round_score, credits_balance). If tie-breakers are disabled or all
-- configured criteria remain equal, teams retain the same rank.
-- Alphabetical ordering is used only for display, never to break ranking ties.
-- ============================================================================
CREATE OR REPLACE FUNCTION get_competition_standings(
    p_up_to_round_number integer DEFAULT NULL
)
RETURNS TABLE (
    team_id uuid,
    name text,
    code text,
    color text,
    motto text,
    members integer,
    is_active boolean,
    is_eliminated boolean,
    total_score integer,
    credits integer,
    rank integer,
    latest_round_score integer,
    highest_round_score integer
)
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public, pg_temp
AS $$
DECLARE
    v_target_round_number integer;
    v_order_by text;
    v_sql text;
BEGIN
    IF p_up_to_round_number IS NOT NULL THEN
        v_target_round_number := p_up_to_round_number;
    ELSE
        -- Most recently completed round for latest_round_score criterion
        SELECT COALESCE(MAX(r.round_number), 0)
        INTO v_target_round_number
        FROM rounds r
        WHERE r.status = 'completed';
    END IF;

    v_order_by := build_ranking_order_by();

    v_sql := format($q$
        WITH team_metrics AS (
            SELECT
                t.id AS team_id,
                t.name,
                t.code,
                t.color,
                t.motto,
                t.members,
                t.is_active,
                t.is_eliminated,
                COALESCE(SUM(rs.score), 0)::integer AS total_score,
                COALESCE(c.balance, 0)::integer AS credits,
                COALESCE(MAX(CASE WHEN r.round_number = $1 THEN rs.score ELSE NULL END), 0)::integer AS latest_round_score,
                COALESCE(MAX(rs.score), 0)::integer AS highest_round_score
            FROM teams t
            LEFT JOIN (
                round_scores rs
                JOIN rounds r ON rs.round_id = r.id
                    AND ($2 IS NULL OR r.round_number <= $2)
            ) ON t.id = rs.team_id
            LEFT JOIN credits c ON t.id = c.team_id
            GROUP BY t.id, t.name, t.code, t.color, t.motto, t.members, t.is_active, t.is_eliminated, c.balance
        )
        SELECT
            team_id,
            name,
            code,
            color,
            motto,
            members,
            is_active,
            is_eliminated,
            total_score,
            credits,
            RANK() OVER (ORDER BY %s)::integer AS rank,
            latest_round_score,
            highest_round_score
        FROM team_metrics
        ORDER BY rank ASC, name ASC
    $q$, v_order_by);

    RETURN QUERY EXECUTE v_sql USING v_target_round_number, p_up_to_round_number;
END;
$$;

REVOKE ALL ON FUNCTION get_competition_standings(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_competition_standings(integer) TO anon, authenticated;

CREATE OR REPLACE VIEW public_leaderboard AS
SELECT
    team_id,
    name,
    code,
    color,
    motto,
    members,
    is_active,
    is_eliminated,
    total_score,
    credits,
    rank,
    latest_round_score,
    highest_round_score
FROM get_competition_standings(NULL);

REVOKE ALL ON public_leaderboard FROM PUBLIC;
GRANT SELECT ON public_leaderboard TO anon, authenticated;

-- ============================================================================
-- 12. ATOMIC STORED PROCEDURES (Controlled Consistency & Security)
-- ============================================================================

-- A. Register Team & Assign Starting Credits with Enforced Member Limits
CREATE OR REPLACE FUNCTION create_team_with_credits(
    p_name text,
    p_code text,
    p_color text DEFAULT '#c9a84c',
    p_motto text DEFAULT '',
    p_members integer DEFAULT 5,
    p_initial_credits integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_team teams;
    v_credits integer;
    v_admin_id uuid;
    v_min_members integer;
    v_max_members integer;
BEGIN
    IF NOT is_admin() THEN
        RAISE EXCEPTION 'Unauthorized: Only registered administrators can add teams.';
    END IF;

    -- Enforce configured minimum and maximum team member counts
    v_min_members := get_config_number('min_team_members', 1)::integer;
    v_max_members := get_config_number('max_team_members', 10)::integer;

    IF p_members IS NULL OR p_members < v_min_members OR p_members > v_max_members THEN
        RAISE EXCEPTION 'Invalid team member count (%): Must be between % and %.',
            p_members, v_min_members, v_max_members;
    END IF;

    -- Determine starting credits from argument or configurable rules (defaults to 0 if unset)
    IF p_initial_credits IS NOT NULL THEN
        v_credits := GREATEST(0, p_initial_credits);
    ELSE
        v_credits := get_config_number('default_starting_credits', 0)::integer;
    END IF;

    v_admin_id := auth.uid();

    INSERT INTO teams (name, code, color, motto, members, is_active, is_eliminated)
    VALUES (trim(p_name), upper(trim(p_code)), p_color, trim(p_motto), p_members, true, false)
    RETURNING * INTO v_team;

    INSERT INTO credits (team_id, balance)
    VALUES (v_team.id, v_credits);

    IF v_credits > 0 THEN
        INSERT INTO credit_transactions (team_id, type, amount, balance_after, description, created_by, created_at)
        VALUES (v_team.id, 'reward', v_credits, v_credits, 'Initial starting credits', v_admin_id, now());
    END IF;

    RETURN jsonb_build_object('success', true, 'team', row_to_json(v_team), 'balance', v_credits);
END;
$$;

-- A2. Controlled Admin Hard-Delete for a Team (cascades all scores, credits, inventory, and team audit logs)
CREATE OR REPLACE FUNCTION admin_hard_delete_team(
    p_team_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_team teams;
BEGIN
    IF NOT is_admin() THEN
        RAISE EXCEPTION 'Unauthorized: Only registered administrators can delete teams.';
    END IF;

    IF p_team_id IS NULL THEN
        RAISE EXCEPTION 'Team ID is required.';
    END IF;

    SELECT * INTO v_team
    FROM teams
    WHERE id = p_team_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Team not found.';
    END IF;

    PERFORM set_config('app.allow_admin_team_purge', 'true', true);

    DELETE FROM auctions WHERE winner_id = p_team_id;
    DELETE FROM teams WHERE id = p_team_id;

    PERFORM set_config('app.allow_admin_team_purge', 'false', true);

    RETURN jsonb_build_object(
        'success', true,
        'deleted_team_id', p_team_id,
        'deleted_team_name', v_team.name
    );
END;
$$;

-- B. Atomic Oral Auction Resolution with Starting & Current Bid Validation
CREATE OR REPLACE FUNCTION resolve_oral_auction(
    p_auction_id uuid,
    p_winner_id uuid,
    p_final_bid integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_auction RECORD;
    v_item RECORD;
    v_winner RECORD;
    v_current_balance integer;
    v_new_balance integer;
    v_admin_id uuid;
BEGIN
    IF NOT is_admin() THEN
        RAISE EXCEPTION 'Unauthorized: Only registered administrators can resolve auctions.';
    END IF;

    v_admin_id := auth.uid();

    -- 1. Validate final bid amount is non-negative
    IF p_final_bid IS NULL OR p_final_bid < 0 THEN
        RAISE EXCEPTION 'Winning bid must be non-negative.';
    END IF;

    -- 2. Lock and validate auction (Must be active and not completed/cancelled)
    SELECT * INTO v_auction FROM auctions WHERE id = p_auction_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Auction record not found.';
    END IF;
    IF v_auction.status <> 'active' THEN
        RAISE EXCEPTION 'Auction cannot be resolved: status is "%", but must be "active".', v_auction.status;
    END IF;

    -- 3. Final bid must meet or exceed BOTH starting bid and current bid
    IF p_final_bid < v_auction.starting_bid OR p_final_bid < v_auction.current_bid THEN
        RAISE EXCEPTION 'Winning bid (%) must be greater than or equal to both starting bid (%) and current bid (%).',
            p_final_bid, v_auction.starting_bid, v_auction.current_bid;
    END IF;

    -- 4. Fetch catalog item
    SELECT * INTO v_item FROM inventory_items WHERE id = v_auction.item_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Auctioned item not found in catalog.';
    END IF;

    -- 5. Lock and validate winning team: must be active and not eliminated
    SELECT * INTO v_winner FROM teams WHERE id = p_winner_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Winner team record not found.';
    END IF;
    IF NOT v_winner.is_active THEN
        RAISE EXCEPTION 'Team "%" is inactive and ineligible to participate in auctions.', v_winner.name;
    END IF;
    IF v_winner.is_eliminated THEN
        RAISE EXCEPTION 'Team "%" has been eliminated from the competition and cannot participate in auctions.', v_winner.name;
    END IF;

    -- 6. Lock winner credit record and check affordability
    SELECT balance INTO v_current_balance FROM credits WHERE team_id = p_winner_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Winner credit record not found.';
    END IF;
    IF v_current_balance < p_final_bid THEN
        RAISE EXCEPTION 'Insufficient credits: Team "%" has % available, but winning bid is %.',
            v_winner.name, v_current_balance, p_final_bid;
    END IF;

    v_new_balance := v_current_balance - p_final_bid;

    -- 7. Deduct winning bid
    UPDATE credits
    SET balance = v_new_balance, updated_at = now()
    WHERE team_id = p_winner_id;

    -- 8. Add item to winner inventory (increment qty if already owned)
    INSERT INTO team_inventories (team_id, item_id, qty, acquired_via, acquired_at)
    VALUES (p_winner_id, v_auction.item_id, 1, 'auction', now())
    ON CONFLICT (team_id, item_id) DO UPDATE
    SET qty = team_inventories.qty + 1;

    -- 9. Update auction status (Prevents duplicate resolution)
    UPDATE auctions
    SET status = 'completed',
        winner_id = p_winner_id,
        current_bid = p_final_bid,
        resolved_at = now()
    WHERE id = p_auction_id;

    -- 10. Permanent immutable transaction record
    INSERT INTO credit_transactions (
        team_id, type, amount, balance_after, description, auction_id, item_id, created_by, created_at
    ) VALUES (
        p_winner_id, 'auction', -p_final_bid, v_new_balance,
        'Won ' || v_item.name || ' at auction', p_auction_id, v_auction.item_id, v_admin_id, now()
    );

    RETURN jsonb_build_object(
        'success', true,
        'auction_id', p_auction_id,
        'winner_id', p_winner_id,
        'winner_name', v_winner.name,
        'final_bid', p_final_bid,
        'new_balance', v_new_balance
    );
END;
$$;

-- C. Record or Correct Round Score with Preserved Per-Award Conversion Rate
CREATE OR REPLACE FUNCTION record_round_score(
    p_team_id uuid,
    p_round_id uuid,
    p_score integer,
    p_reason text DEFAULT 'Score entry/correction'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_existing_row RECORD;
    v_old_score integer := NULL;
    v_prev_credits_awarded integer := 0;
    v_has_prior_score_award boolean := false;
    v_admin_id uuid;
    v_team RECORD;
    v_round RECORD;
    v_conversion_rate numeric;
    v_score_delta integer := 0;
    v_target_total_credits integer := 0;
    v_credit_delta integer := 0;
    v_cur_balance integer := 0;
    v_new_balance integer := 0;
    v_tx_description text;
BEGIN
    IF NOT is_admin() THEN
        RAISE EXCEPTION 'Unauthorized: Only registered administrators can enter scores.';
    END IF;

    IF p_score IS NULL OR p_score < 0 THEN
        RAISE EXCEPTION 'Score must be a non-negative integer.';
    END IF;

    IF p_reason IS NULL OR trim(p_reason) = '' THEN
        RAISE EXCEPTION 'A valid reason must be specified for score entry or correction.';
    END IF;

    -- CONCURRENCY SERIALIZATION: Lock the team row FOR UPDATE before reading score or adjusting credits
    SELECT * INTO v_team
    FROM teams
    WHERE id = p_team_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Team not found.';
    END IF;

    SELECT * INTO v_round
    FROM rounds
    WHERE id = p_round_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Round not found.';
    END IF;

    IF p_score > v_round.max_score THEN
        RAISE EXCEPTION 'Score (%) exceeds the maximum allowable score (%) configured for round "%".',
            p_score, v_round.max_score, v_round.name;
    END IF;

    v_admin_id := auth.uid();

    -- Lock and fetch any existing round_scores row for this team & round
    SELECT score, credits_awarded, applied_conversion_rate
    INTO v_existing_row
    FROM round_scores
    WHERE team_id = p_team_id AND round_id = p_round_id
    FOR UPDATE;

    IF FOUND AND v_existing_row.applied_conversion_rate IS NOT NULL THEN
        -- Preserve the historical rate applied when this score award was created so later
        -- conversion-rate changes never miscalculate or over-reverse credits on corrections.
        v_has_prior_score_award := true;
        v_old_score := v_existing_row.score;
        v_prev_credits_awarded := COALESCE(v_existing_row.credits_awarded, 0);
        v_conversion_rate := v_existing_row.applied_conversion_rate;
    ELSE
        -- New score award (or qualification placeholder row not yet scored):
        -- apply the current admin-configured conversion rate.
        v_has_prior_score_award := false;
        v_old_score := NULL;
        v_prev_credits_awarded := 0;
        v_conversion_rate := get_config_number('score_to_credit_conversion_rate', 1.0);
        IF v_conversion_rate < 0 THEN
            RAISE EXCEPTION 'Configured score_to_credit_conversion_rate (%) cannot be negative.', v_conversion_rate;
        END IF;
    END IF;

    v_score_delta := p_score - COALESCE(v_old_score, 0);

    IF v_conversion_rate > 0 THEN
        v_target_total_credits := ROUND(p_score * v_conversion_rate)::integer;
    ELSE
        v_target_total_credits := 0;
    END IF;

    v_credit_delta := v_target_total_credits - v_prev_credits_awarded;

    SELECT balance INTO v_cur_balance
    FROM credits
    WHERE team_id = p_team_id
    FOR UPDATE;

    IF NOT FOUND THEN
        INSERT INTO credits (team_id, balance, updated_at)
        VALUES (p_team_id, 0, now());
        v_cur_balance := 0;
    END IF;

    v_new_balance := v_cur_balance + v_credit_delta;

    IF v_new_balance < 0 THEN
        RAISE EXCEPTION 'Cannot adjust score: downward score correction requires deducting % credits, but team "%" only has % credits available.',
            ABS(v_credit_delta), v_team.name, v_cur_balance;
    END IF;

    IF v_credit_delta <> 0 THEN
        UPDATE credits
        SET balance = v_new_balance, updated_at = now()
        WHERE team_id = p_team_id;

        IF NOT v_has_prior_score_award THEN
            v_tx_description := format('Score reward for %s: %s points (%s credits at %s/pt)',
                v_round.name,
                p_score,
                CASE WHEN v_credit_delta > 0 THEN '+' || v_credit_delta::text ELSE v_credit_delta::text END,
                v_conversion_rate);
        ELSE
            v_tx_description := format('Score correction for %s: %s pts -> %s pts (delta: %s pts, %s credits at preserved rate %s/pt). Reason: %s',
                v_round.name,
                v_old_score,
                p_score,
                CASE WHEN v_score_delta > 0 THEN '+' || v_score_delta::text ELSE v_score_delta::text END,
                CASE WHEN v_credit_delta > 0 THEN '+' || v_credit_delta::text ELSE v_credit_delta::text END,
                v_conversion_rate,
                trim(p_reason));
        END IF;

        INSERT INTO credit_transactions (
            team_id, type, amount, balance_after, description, round_id, created_by, created_at
        ) VALUES (
            p_team_id,
            CASE WHEN v_credit_delta >= 0 THEN 'reward' ELSE 'deduction' END,
            v_credit_delta,
            v_new_balance,
            v_tx_description,
            p_round_id,
            v_admin_id,
            now()
        );
    ELSE
        v_new_balance := v_cur_balance;
    END IF;

    INSERT INTO round_scores (
        team_id, round_id, score, credits_awarded, applied_conversion_rate, updated_at
    )
    VALUES (
        p_team_id, p_round_id, p_score, v_target_total_credits, v_conversion_rate, now()
    )
    ON CONFLICT (team_id, round_id) DO UPDATE
    SET score = EXCLUDED.score,
        credits_awarded = EXCLUDED.credits_awarded,
        applied_conversion_rate = EXCLUDED.applied_conversion_rate,
        updated_at = now();

    INSERT INTO score_audit_logs (
        team_id, round_id, previous_score, new_score, conversion_rate_used, credit_delta, reason, changed_by, changed_at
    )
    VALUES (
        p_team_id, p_round_id, v_old_score, p_score, v_conversion_rate, v_credit_delta, trim(p_reason), v_admin_id, now()
    );

    RETURN jsonb_build_object(
        'success', true,
        'team_id', p_team_id,
        'team_name', v_team.name,
        'round_id', p_round_id,
        'round_name', v_round.name,
        'previous_score', v_old_score,
        'new_score', p_score,
        'score_delta', v_score_delta,
        'credit_delta', v_credit_delta,
        'credits_awarded_total', v_target_total_credits,
        'conversion_rate', v_conversion_rate,
        'new_credit_balance', v_new_balance,
        'reason', trim(p_reason),
        'recorded_by', v_admin_id
    );
END;
$$;

-- D. Mark Power-Up as Used with Guaranteed Transaction Logging & Consistent State
CREATE OR REPLACE FUNCTION consume_powerup(
    p_team_id uuid,
    p_item_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_qty integer;
    v_item RECORD;
    v_team RECORD;
    v_admin_id uuid;
    v_cur_balance integer;
    v_tx_id uuid;
BEGIN
    IF NOT is_admin() THEN
        RAISE EXCEPTION 'Unauthorized: Only registered administrators can mark items as used.';
    END IF;

    v_admin_id := auth.uid();

    SELECT * INTO v_team FROM teams WHERE id = p_team_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Team not found.';
    END IF;

    SELECT * INTO v_item FROM inventory_items WHERE id = p_item_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Item not found in catalog.';
    END IF;

    IF v_item.category <> 'power-up' THEN
        RAISE EXCEPTION 'Item "%" is of category "%", not a power-up. Clues cannot be consumed as power-ups.',
            v_item.name, v_item.category;
    END IF;

    SELECT qty INTO v_qty FROM team_inventories
    WHERE team_id = p_team_id AND item_id = p_item_id FOR UPDATE;

    IF NOT FOUND OR v_qty <= 0 THEN
        RAISE EXCEPTION 'Item "%" is not owned by team "%" (inventory quantity is 0).', v_item.name, v_team.name;
    END IF;

    SELECT balance INTO v_cur_balance FROM credits WHERE team_id = p_team_id FOR UPDATE;
    IF NOT FOUND THEN
        INSERT INTO credits (team_id, balance, updated_at) VALUES (p_team_id, 0, now());
        v_cur_balance := 0;
    END IF;

    IF v_item.single_use THEN
        IF v_qty = 1 THEN
            DELETE FROM team_inventories WHERE team_id = p_team_id AND item_id = p_item_id;
        ELSE
            UPDATE team_inventories SET qty = qty - 1 WHERE team_id = p_team_id AND item_id = p_item_id;
        END IF;
    END IF;

    INSERT INTO item_usage_history (team_id, item_id, consumed_by, used_at)
    VALUES (p_team_id, p_item_id, v_admin_id, now());

    INSERT INTO credit_transactions (
        team_id, type, amount, balance_after, description, item_id, created_by, created_at
    ) VALUES (
        p_team_id, 'usage', 0, v_cur_balance,
        'Used ' || v_item.name || CASE WHEN v_item.single_use THEN ' (consumed)' ELSE ' (multi-use)' END,
        p_item_id, v_admin_id, now()
    )
    RETURNING id INTO v_tx_id;

    IF v_tx_id IS NULL THEN
        RAISE EXCEPTION 'Transaction recording failure: Could not generate credit transaction for power-up usage.';
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'team_id', p_team_id,
        'item_id', p_item_id,
        'item_name', v_item.name,
        'single_use', v_item.single_use,
        'remaining_qty', CASE WHEN v_item.single_use THEN v_qty - 1 ELSE v_qty END,
        'transaction_id', v_tx_id
    );
END;
$$;

-- E. Adjust Team Credits with Explicit Transaction Type Validation
CREATE OR REPLACE FUNCTION adjust_team_credits(
    p_team_id uuid,
    p_amount integer,
    p_description text,
    p_type text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_cur_balance integer;
    v_new_balance integer;
    v_tx_type text;
    v_admin_id uuid;
    v_team RECORD;
BEGIN
    IF NOT is_admin() THEN
        RAISE EXCEPTION 'Unauthorized: Only registered administrators can adjust credits.';
    END IF;

    IF p_amount IS NULL OR p_amount = 0 THEN
        RAISE EXCEPTION 'Adjustment amount cannot be zero.';
    END IF;

    IF p_description IS NULL OR trim(p_description) = '' THEN
        RAISE EXCEPTION 'A valid description/reason must be provided for credit adjustments.';
    END IF;

    IF p_type IS NOT NULL AND trim(p_type) <> '' THEN
        v_tx_type := lower(trim(p_type));
        IF v_tx_type NOT IN ('reward', 'deduction', 'purchase', 'auction', 'usage', 'adjustment') THEN
            RAISE EXCEPTION 'Invalid transaction type "%". Allowed types: reward, deduction, purchase, auction, usage, adjustment.', p_type;
        END IF;
    ELSE
        v_tx_type := CASE WHEN p_amount > 0 THEN 'reward' ELSE 'deduction' END;
    END IF;

    SELECT * INTO v_team FROM teams WHERE id = p_team_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Team not found.';
    END IF;

    SELECT balance INTO v_cur_balance FROM credits WHERE team_id = p_team_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Team credit record not found.';
    END IF;

    v_new_balance := v_cur_balance + p_amount;
    IF v_new_balance < 0 THEN
        RAISE EXCEPTION 'Cannot deduct more credits than current balance (Current: %, Deduction: %).',
            v_cur_balance, p_amount;
    END IF;

    v_admin_id := auth.uid();

    UPDATE credits SET balance = v_new_balance, updated_at = now() WHERE team_id = p_team_id;

    INSERT INTO credit_transactions (team_id, type, amount, balance_after, description, created_by, created_at)
    VALUES (p_team_id, v_tx_type, p_amount, v_new_balance, trim(p_description), v_admin_id, now());

    RETURN jsonb_build_object(
        'success', true,
        'team_id', p_team_id,
        'type', v_tx_type,
        'new_balance', v_new_balance,
        'adjustment', p_amount,
        'reason', trim(p_description),
        'recorded_by', v_admin_id
    );
END;
$$;

-- F. Admin Configuration Procedures for Qualification Limits, Tie-Breakers & Conversion Rate
CREATE OR REPLACE FUNCTION update_round_qualification_limit(
    p_round_id uuid,
    p_qualification_limit integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_round RECORD;
BEGIN
    IF NOT is_admin() THEN
        RAISE EXCEPTION 'Unauthorized: Only registered administrators can modify qualification limits.';
    END IF;

    IF p_qualification_limit IS NULL OR p_qualification_limit < 0 THEN
        RAISE EXCEPTION 'Qualification limit must be a non-negative integer (use 0 for no further elimination cutoff).';
    END IF;

    SELECT * INTO v_round FROM rounds WHERE id = p_round_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Round not found.';
    END IF;

    UPDATE rounds
    SET qualification_limit = p_qualification_limit,
        updated_at = now()
    WHERE id = p_round_id;

    RETURN jsonb_build_object(
        'success', true,
        'round_id', p_round_id,
        'round_number', v_round.round_number,
        'round_name', v_round.name,
        'qualification_limit', p_qualification_limit
    );
END;
$$;

CREATE OR REPLACE FUNCTION update_qualification_settings(
    p_cutoff_mode text,
    p_tie_breaker_enabled boolean,
    p_tie_breaker_criteria jsonb DEFAULT '[]'::jsonb,
    p_conversion_rate numeric DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_effective_rate numeric;
BEGIN
    IF NOT is_admin() THEN
        RAISE EXCEPTION 'Unauthorized: Only registered administrators can update competition settings.';
    END IF;

    IF p_cutoff_mode IS NULL OR p_cutoff_mode NOT IN ('advance_all_tied', 'strict_limit') THEN
        RAISE EXCEPTION 'Invalid cutoff mode "%". Must be "advance_all_tied" or "strict_limit".', p_cutoff_mode;
    END IF;

    IF p_tie_breaker_enabled IS NULL THEN
        RAISE EXCEPTION 'p_tie_breaker_enabled must be true or false.';
    END IF;

    IF p_tie_breaker_criteria IS NULL THEN
        p_tie_breaker_criteria := '[]'::jsonb;
    END IF;

    IF p_conversion_rate IS NOT NULL THEN
        IF p_conversion_rate < 0 THEN
            RAISE EXCEPTION 'Conversion rate (%) must be a valid non-negative numeric value.', p_conversion_rate;
        END IF;
        INSERT INTO competition_config (key, value, updated_at)
        VALUES ('score_to_credit_conversion_rate', to_jsonb(p_conversion_rate), now())
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();
    END IF;

    INSERT INTO competition_config (key, value, updated_at)
    VALUES ('qualification_cutoff_mode', to_jsonb(p_cutoff_mode), now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();

    INSERT INTO competition_config (key, value, updated_at)
    VALUES ('tie_breaker_enabled', to_jsonb(p_tie_breaker_enabled), now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();

    INSERT INTO competition_config (key, value, updated_at)
    VALUES ('tie_breaker_criteria', p_tie_breaker_criteria, now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();

    v_effective_rate := get_config_number('score_to_credit_conversion_rate', 1.0);

    RETURN jsonb_build_object(
        'success', true,
        'qualification_cutoff_mode', p_cutoff_mode,
        'tie_breaker_enabled', p_tie_breaker_enabled,
        'tie_breaker_criteria', p_tie_breaker_criteria,
        'score_to_credit_conversion_rate', v_effective_rate
    );
END;
$$;

-- G. Dynamic Tournament Qualification Engine
-- Requires round status = 'completed'.
-- Ensures failed or pending qualification leaves NO partial updates.
-- Strictly validates strict-limit manual selection (all above-boundary teams
-- automatically qualify; exact count selected from boundary tied teams; rejects
-- duplicates, omissions of above-boundary teams, and below-boundary teams).
CREATE OR REPLACE FUNCTION resolve_round_qualification(
    p_round_id uuid,
    p_cutoff_mode text DEFAULT NULL,
    p_manual_qualified_team_ids uuid[] DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_round RECORD;
    v_limit integer;
    v_cutoff_mode text;
    v_order_by text;
    v_sql text;
    v_eval RECORD;
    v_advancing_ids uuid[];
    v_qualified_count integer := 0;
    v_eliminated_count integer := 0;
    v_expected_strict_count integer;
    v_above_boundary_ids uuid[];
    v_boundary_tied_ids uuid[];
    v_eligible_pool_ids uuid[];
    v_sel_total integer;
    v_sel_distinct integer;
BEGIN
    IF NOT is_admin() THEN
        RAISE EXCEPTION 'Unauthorized: Only registered administrators can resolve round qualification.';
    END IF;

    SELECT * INTO v_round FROM rounds WHERE id = p_round_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Round not found.';
    END IF;

    -- Require completed status before calculating or applying qualification
    IF v_round.status <> 'completed' THEN
        RAISE EXCEPTION 'Round "%" has status "%". Qualification can only be calculated after the round status is marked "completed".',
            v_round.name, v_round.status;
    END IF;

    -- Read configured qualification limit dynamically
    v_limit := v_round.qualification_limit;
    IF v_limit < 0 THEN
        RAISE EXCEPTION 'Invalid qualification limit (%) configured on round "%".', v_limit, v_round.name;
    END IF;

    -- Zero limit (e.g. Final Round): no subsequent qualification cutoff; do NOT eliminate teams
    IF v_limit = 0 THEN
        IF p_manual_qualified_team_ids IS NOT NULL THEN
            RAISE EXCEPTION 'Manual qualification selection is not applicable when qualification limit is 0 (no cutoff).';
        END IF;

        UPDATE round_scores rs
        SET is_qualified = NOT t.is_eliminated,
            updated_at = now()
        FROM teams t
        WHERE rs.team_id = t.id
          AND rs.round_id = p_round_id
          AND t.is_active = true;

        SELECT COUNT(*) INTO v_qualified_count FROM teams WHERE is_active = true AND is_eliminated = false;

        RETURN jsonb_build_object(
            'success', true,
            'round_id', p_round_id,
            'round', v_round.name,
            'limit', 0,
            'qualified_count', v_qualified_count,
            'message', 'No elimination cutoff configured for this round (limit = 0); all active contenders remain qualified.'
        );
    END IF;

    -- Determine cutoff mode ('advance_all_tied' or 'strict_limit')
    IF p_cutoff_mode IS NOT NULL AND trim(p_cutoff_mode) <> '' THEN
        v_cutoff_mode := trim(p_cutoff_mode);
    ELSE
        SELECT (value #>> '{}') INTO v_cutoff_mode
        FROM competition_config
        WHERE key = 'qualification_cutoff_mode';
        IF v_cutoff_mode IS NULL THEN
            v_cutoff_mode := 'advance_all_tied';
        END IF;
    END IF;

    IF v_cutoff_mode NOT IN ('advance_all_tied', 'strict_limit') THEN
        RAISE EXCEPTION 'Invalid cutoff mode "%". Must be "advance_all_tied" or "strict_limit".', v_cutoff_mode;
    END IF;

    -- Build shared ranking ORDER BY using configured tie-breaker rules
    v_order_by := build_ranking_order_by();

    v_sql := format($q$
        WITH eligible_pool AS (
            SELECT
                gs.team_id,
                gs.name,
                gs.code,
                gs.total_score,
                gs.credits,
                gs.latest_round_score,
                gs.highest_round_score,
                RANK() OVER (ORDER BY %s)::integer AS cand_rank
            FROM get_competition_standings($1) gs
            WHERE gs.is_active = true AND gs.is_eliminated = false
        ),
        within_limit AS (
            SELECT * FROM eligible_pool WHERE cand_rank <= $2
        ),
        boundary AS (
            SELECT MAX(cand_rank) AS max_rank FROM within_limit
        ),
        strict_below_boundary AS (
            SELECT
                COUNT(*)::integer AS cnt,
                COALESCE(array_agg(ep.team_id), ARRAY[]::uuid[]) AS ids,
                COALESCE(jsonb_agg(to_jsonb(ep) ORDER BY ep.cand_rank ASC, ep.name ASC), '[]'::jsonb) AS teams_json
            FROM eligible_pool ep, boundary b
            WHERE ep.cand_rank < b.max_rank
        ),
        boundary_tied AS (
            SELECT
                ep.team_id, ep.name, ep.code, ep.total_score, ep.credits,
                ep.latest_round_score, ep.highest_round_score, ep.cand_rank
            FROM eligible_pool ep, boundary b
            WHERE ep.cand_rank = b.max_rank
            ORDER BY ep.name ASC
        )
        SELECT
            (SELECT COUNT(*)::integer FROM eligible_pool) AS eligible_count,
            (SELECT COALESCE(array_agg(team_id), ARRAY[]::uuid[]) FROM eligible_pool) AS eligible_pool_ids,
            (SELECT COUNT(*)::integer FROM within_limit) AS within_limit_count,
            (SELECT COALESCE(array_agg(team_id), ARRAY[]::uuid[]) FROM within_limit) AS advance_all_ids,
            (SELECT MAX(max_rank) FROM boundary) AS boundary_rank,
            (SELECT MIN(total_score) FROM within_limit) AS cutoff_score,
            (SELECT ids FROM strict_below_boundary) AS above_boundary_ids,
            (SELECT teams_json FROM strict_below_boundary) AS above_boundary_teams,
            (SELECT COALESCE(array_agg(team_id), ARRAY[]::uuid[]) FROM boundary_tied) AS boundary_tied_ids,
            (SELECT ($2 - cnt)::integer FROM strict_below_boundary) AS slots_at_boundary,
            (SELECT COUNT(*)::integer FROM boundary_tied) AS boundary_tie_count,
            (SELECT COALESCE(jsonb_agg(to_jsonb(bt)), '[]'::jsonb) FROM boundary_tied bt) AS tied_teams
    $q$, v_order_by);

    EXECUTE v_sql INTO v_eval USING v_round.round_number, v_limit;

    IF v_eval.eligible_count = 0 THEN
        RAISE EXCEPTION 'No active, non-eliminated teams found to qualify for round "%".', v_round.name;
    END IF;

    v_eligible_pool_ids := v_eval.eligible_pool_ids;
    v_above_boundary_ids := v_eval.above_boundary_ids;
    v_boundary_tied_ids := v_eval.boundary_tied_ids;

    -- Case 1: Administrator explicitly provides manual qualification selection
    IF p_manual_qualified_team_ids IS NOT NULL THEN
        -- Do not allow manual selection to bypass advance_all_tied cutoff rules
        IF v_cutoff_mode = 'advance_all_tied' THEN
            RAISE EXCEPTION 'Manual qualification selection is not permitted when cutoff mode is "advance_all_tied": every team tied at the cutoff must advance automatically.';
        END IF;

        v_sel_total := COALESCE(array_length(p_manual_qualified_team_ids, 1), 0);

        IF v_sel_total = 0 THEN
            RAISE EXCEPTION 'Manual qualification selection cannot be empty.';
        END IF;

        -- Reject duplicate team IDs
        SELECT COUNT(*), COUNT(DISTINCT x)
        INTO v_sel_total, v_sel_distinct
        FROM unnest(p_manual_qualified_team_ids) AS x;

        IF v_sel_total <> v_sel_distinct THEN
            RAISE EXCEPTION 'Manual qualification selection contains duplicate team IDs.';
        END IF;

        -- Reject selections containing inactive or already-eliminated teams
        IF NOT (p_manual_qualified_team_ids <@ v_eligible_pool_ids) THEN
            RAISE EXCEPTION 'Manual selection contains inactive or already-eliminated teams.';
        END IF;

        -- Reject selections omitting teams strictly above the boundary
        IF NOT (v_above_boundary_ids <@ p_manual_qualified_team_ids) THEN
            RAISE EXCEPTION 'Manual selection omits one or more teams ranked strictly above the qualification boundary.';
        END IF;

        -- Reject selections containing teams ranked strictly below the boundary
        IF NOT (p_manual_qualified_team_ids <@ (v_above_boundary_ids || v_boundary_tied_ids)) THEN
            RAISE EXCEPTION 'Manual selection contains one or more teams ranked below the qualification boundary.';
        END IF;

        -- Validate exact count (strict_limit guarantees exact remaining slots from boundary_tied)
        v_expected_strict_count := LEAST(v_limit, v_eval.eligible_count);
        IF v_sel_total <> v_expected_strict_count THEN
            RAISE EXCEPTION 'Strict limit mode requires selecting exactly % qualifying team(s) (% automatically above boundary + % from tied boundary), but % were provided.',
                v_expected_strict_count,
                COALESCE(array_length(v_above_boundary_ids, 1), 0),
                v_eval.slots_at_boundary,
                v_sel_total;
        END IF;

        v_advancing_ids := p_manual_qualified_team_ids;

    -- Case 2: Unbroken tie at boundary under strict_limit -> return tie_detected with NO mutations
    ELSIF v_cutoff_mode = 'strict_limit' AND v_eval.within_limit_count > v_limit THEN
        RETURN jsonb_build_object(
            'success', false,
            'tie_detected', true,
            'cutoff_mode', 'strict_limit',
            'round_id', p_round_id,
            'round', v_round.name,
            'limit', v_limit,
            'cutoff_score', v_eval.cutoff_score,
            'slots_remaining_at_boundary', v_eval.slots_at_boundary,
            'above_boundary_teams', v_eval.above_boundary_teams,
            'tied_teams', v_eval.tied_teams,
            'message', 'Tie remains at qualification cutoff after applying enabled tie-breakers. Select the exact remaining team(s) from tied_teams (alongside all above_boundary_teams) to finalize qualification.'
        );

    -- Case 3: Advance all teams whose rank <= v_limit (either no tie crosses boundary, or mode is advance_all_tied)
    ELSE
        v_advancing_ids := v_eval.advance_all_ids;
    END IF;

    -- Atomic persistence of qualification status across both round_scores and teams
    INSERT INTO round_scores (team_id, round_id, score, is_qualified, updated_at)
    SELECT
        t.id,
        p_round_id,
        COALESCE(rs.score, 0),
        (t.id = ANY(v_advancing_ids)),
        now()
    FROM teams t
    LEFT JOIN round_scores rs ON t.id = rs.team_id AND rs.round_id = p_round_id
    WHERE t.id = ANY(v_eligible_pool_ids)
    ON CONFLICT (team_id, round_id) DO UPDATE
    SET is_qualified = EXCLUDED.is_qualified, updated_at = now();

    UPDATE teams t
    SET is_eliminated = NOT (t.id = ANY(v_advancing_ids)),
        updated_at = now()
    WHERE t.id = ANY(v_eligible_pool_ids);

    SELECT COUNT(*) INTO v_qualified_count FROM teams WHERE is_active = true AND is_eliminated = false;
    SELECT COUNT(*) INTO v_eliminated_count FROM teams WHERE is_active = true AND is_eliminated = true;

    RETURN jsonb_build_object(
        'success', true,
        'round_id', p_round_id,
        'round', v_round.name,
        'limit', v_limit,
        'cutoff_mode', v_cutoff_mode,
        'cutoff_score', v_eval.cutoff_score,
        'qualified_count', v_qualified_count,
        'eliminated_count', v_eliminated_count,
        'exceeded_nominal_limit_due_to_tie', (array_length(v_advancing_ids, 1) > v_limit)
    );
END;
$$;

-- H. Administrator Qualification Override (Synchronized & Audited)
-- Synchronizes teams.is_eliminated and round_scores.is_qualified without contradictions,
-- requires a non-empty reason, and appends an immutable entry to qualification_audit_logs.
CREATE OR REPLACE FUNCTION set_team_qualification_status(
    p_team_id uuid,
    p_round_id uuid,
    p_is_eliminated boolean,
    p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_team RECORD;
    v_round RECORD;
    v_prev_is_qualified boolean := NULL;
    v_new_is_qualified boolean;
    v_admin_id uuid;
BEGIN
    IF NOT is_admin() THEN
        RAISE EXCEPTION 'Unauthorized: Only registered administrators can update team qualification status.';
    END IF;

    IF p_team_id IS NULL OR p_round_id IS NULL OR p_is_eliminated IS NULL THEN
        RAISE EXCEPTION 'Team ID, Round ID, and qualification status are required.';
    END IF;

    IF p_reason IS NULL OR trim(p_reason) = '' THEN
        RAISE EXCEPTION 'A non-empty reason must be provided for every manual qualification override.';
    END IF;

    SELECT * INTO v_team FROM teams WHERE id = p_team_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Team not found.';
    END IF;

    SELECT * INTO v_round FROM rounds WHERE id = p_round_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Round not found.';
    END IF;

    v_admin_id := auth.uid();
    v_new_is_qualified := NOT p_is_eliminated;

    SELECT is_qualified INTO v_prev_is_qualified
    FROM round_scores
    WHERE team_id = p_team_id AND round_id = p_round_id
    FOR UPDATE;

    -- 1. Update overall team elimination flag
    UPDATE teams
    SET is_eliminated = p_is_eliminated,
        updated_at = now()
    WHERE id = p_team_id;

    -- 2. Upsert round_scores.is_qualified for the target round
    INSERT INTO round_scores (team_id, round_id, score, is_qualified, updated_at)
    VALUES (p_team_id, p_round_id, 0, v_new_is_qualified, now())
    ON CONFLICT (team_id, round_id) DO UPDATE
    SET is_qualified = EXCLUDED.is_qualified,
        updated_at = now();

    -- 3. Ensure all existing round_scores rows stay consistent with teams.is_eliminated,
    --    including any records in later rounds, without modifying historical scores.
    IF p_is_eliminated THEN
        UPDATE round_scores rs
        SET is_qualified = false,
            updated_at = now()
        FROM rounds r
        WHERE rs.round_id = r.id
          AND rs.team_id = p_team_id
          AND r.round_number >= v_round.round_number
          AND rs.is_qualified IS DISTINCT FROM false;
    ELSE
        UPDATE round_scores rs
        SET is_qualified = true,
            updated_at = now()
        WHERE rs.team_id = p_team_id
          AND rs.is_qualified IS DISTINCT FROM true;
    END IF;

    -- 4. Append immutable audit record
    INSERT INTO qualification_audit_logs (
        team_id, round_id, previous_is_eliminated, new_is_eliminated,
        previous_is_qualified, new_is_qualified, reason, changed_by, changed_at
    ) VALUES (
        p_team_id, p_round_id, v_team.is_eliminated, p_is_eliminated,
        v_prev_is_qualified, v_new_is_qualified, trim(p_reason), v_admin_id, now()
    );

    RETURN jsonb_build_object(
        'success', true,
        'team_id', p_team_id,
        'name', v_team.name,
        'round_id', p_round_id,
        'round_name', v_round.name,
        'previous_is_eliminated', v_team.is_eliminated,
        'is_eliminated', p_is_eliminated,
        'is_qualified', v_new_is_qualified,
        'reason', trim(p_reason),
        'recorded_by', v_admin_id
    );
END;
$$;

-- Restrict mutation function execution permissions strictly to authenticated callers
REVOKE ALL ON FUNCTION create_team_with_credits(text, text, text, text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION create_team_with_credits(text, text, text, text, integer, integer) TO authenticated;

REVOKE ALL ON FUNCTION admin_hard_delete_team(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION admin_hard_delete_team(uuid) TO authenticated;

REVOKE ALL ON FUNCTION resolve_oral_auction(uuid, uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION resolve_oral_auction(uuid, uuid, integer) TO authenticated;

REVOKE ALL ON FUNCTION record_round_score(uuid, uuid, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION record_round_score(uuid, uuid, integer, text) TO authenticated;

REVOKE ALL ON FUNCTION consume_powerup(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION consume_powerup(uuid, uuid) TO authenticated;

REVOKE ALL ON FUNCTION adjust_team_credits(uuid, integer, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION adjust_team_credits(uuid, integer, text, text) TO authenticated;

REVOKE ALL ON FUNCTION update_round_qualification_limit(uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION update_round_qualification_limit(uuid, integer) TO authenticated;

REVOKE ALL ON FUNCTION update_qualification_settings(text, boolean, jsonb, numeric) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION update_qualification_settings(text, boolean, jsonb, numeric) TO authenticated;

REVOKE ALL ON FUNCTION resolve_round_qualification(uuid, text, uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION resolve_round_qualification(uuid, text, uuid[]) TO authenticated;

REVOKE ALL ON FUNCTION set_team_qualification_status(uuid, uuid, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION set_team_qualification_status(uuid, uuid, boolean, text) TO authenticated;

-- ============================================================================
-- 13. EXPLICIT DATABASE GRANTS & ROW LEVEL SECURITY (RLS) POLICIES
-- Schema/Table Grants match RLS policies strictly:
--   - anon: SELECT only on public competition tables & public_leaderboard (NO write grants).
--   - authenticated: SELECT/write grants gated by RLS is_admin() for public tables;
--     SELECT/INSERT only on immutable audit/ledger tables (gated by is_admin());
--     admin_users restricted to authenticated admins.
--   - RLS remains enabled and enforced across all tables.
-- Dynamic SQL: Separate DROP and CREATE statements for reliable execution.
-- ============================================================================
GRANT USAGE ON SCHEMA public TO anon, authenticated;

-- Re-affirm explicit view grant for public leaderboard
REVOKE ALL ON public_leaderboard FROM PUBLIC;
GRANT SELECT ON public_leaderboard TO anon, authenticated;

-- Explicit table grants: admin_users (private to administrators via RLS)
REVOKE ALL ON TABLE admin_users FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE admin_users TO authenticated;

-- Explicit table grants: Public competition tables (anon read-only; authenticated gated by RLS)
REVOKE ALL ON TABLE competition_config, teams, rounds, round_scores, credits, inventory_items, team_inventories, auctions FROM PUBLIC;
GRANT SELECT ON TABLE competition_config, teams, rounds, round_scores, credits, inventory_items, team_inventories, auctions TO anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE competition_config, teams, rounds, round_scores, credits, inventory_items, team_inventories, auctions TO authenticated;

-- Explicit table grants: Audit logs and credit transactions (private to administrators, append-only)
REVOKE ALL ON TABLE score_audit_logs, qualification_audit_logs, credit_transactions, item_usage_history FROM PUBLIC, anon;
GRANT SELECT, INSERT ON TABLE score_audit_logs, qualification_audit_logs, credit_transactions, item_usage_history TO authenticated;

ALTER TABLE admin_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE competition_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE teams ENABLE ROW LEVEL SECURITY;
ALTER TABLE rounds ENABLE ROW LEVEL SECURITY;
ALTER TABLE round_scores ENABLE ROW LEVEL SECURITY;
ALTER TABLE score_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE qualification_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE credits ENABLE ROW LEVEL SECURITY;
ALTER TABLE credit_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE team_inventories ENABLE ROW LEVEL SECURITY;
ALTER TABLE item_usage_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE auctions ENABLE ROW LEVEL SECURITY;

-- A. admin_users policies: Accessible only to administrators
DROP POLICY IF EXISTS "Admins can view admin whitelist" ON admin_users;
CREATE POLICY "Admins can view admin whitelist" ON admin_users
    FOR SELECT TO authenticated USING (is_admin());

DROP POLICY IF EXISTS "Admins can manage admin whitelist" ON admin_users;
CREATE POLICY "Admins can manage admin whitelist" ON admin_users
    FOR ALL TO authenticated USING (is_admin()) WITH CHECK (is_admin());

-- B. Public competition information: Read-accessible to all, write-accessible only to admins
DO $$
DECLARE
    tbl text;
    public_tables text[] := ARRAY[
        'competition_config', 'teams', 'rounds', 'round_scores',
        'credits', 'inventory_items', 'team_inventories', 'auctions'
    ];
BEGIN
    FOREACH tbl IN ARRAY public_tables LOOP
        EXECUTE format('DROP POLICY IF EXISTS %I ON %I;', 'public_read_' || tbl, tbl);
        EXECUTE format('CREATE POLICY %I ON %I FOR SELECT USING (true);', 'public_read_' || tbl, tbl);

        EXECUTE format('DROP POLICY IF EXISTS %I ON %I;', 'admin_write_' || tbl, tbl);
        EXECUTE format('CREATE POLICY %I ON %I FOR ALL TO authenticated USING (is_admin()) WITH CHECK (is_admin());', 'admin_write_' || tbl, tbl);
    END LOOP;
END $$;

-- C. Internal Audit Logs & Administrative Transaction Ledger:
--    Read access restricted strictly to verified administrators (public access denied).
--    Write access restricted strictly to administrators (INSERT only; UPDATE/DELETE blocked by triggers).
DO $$
DECLARE
    tbl text;
    admin_audit_tables text[] := ARRAY[
        'score_audit_logs', 'qualification_audit_logs',
        'credit_transactions', 'item_usage_history'
    ];
BEGIN
    FOREACH tbl IN ARRAY admin_audit_tables LOOP
        EXECUTE format('DROP POLICY IF EXISTS %I ON %I;', 'public_read_' || tbl, tbl);
        EXECUTE format('DROP POLICY IF EXISTS %I ON %I;', 'admin_read_' || tbl, tbl);
        EXECUTE format('DROP POLICY IF EXISTS %I ON %I;', 'admin_write_' || tbl, tbl);
        EXECUTE format('DROP POLICY IF EXISTS %I ON %I;', 'admin_insert_' || tbl, tbl);

        EXECUTE format('CREATE POLICY %I ON %I FOR SELECT TO authenticated USING (is_admin());', 'admin_read_' || tbl, tbl);
        EXECUTE format('CREATE POLICY %I ON %I FOR INSERT TO authenticated WITH CHECK (is_admin());', 'admin_insert_' || tbl, tbl);
    END LOOP;
END $$;

-- ============================================================================
-- 14. REALTIME REPLICATION CONFIGURATION
-- Broadcasts live table changes to participant and admin clients.
-- Tables added individually with pre-existence checks and isolated error blocks.
-- Internal audit and transaction tables remain excluded and private.
-- ============================================================================
DO $$
DECLARE
    tbl text;
    rt_tables text[] := ARRAY[
        'competition_config', 'teams', 'rounds', 'round_scores',
        'credits', 'inventory_items', 'team_inventories', 'auctions'
    ];
BEGIN
    FOREACH tbl IN ARRAY rt_tables LOOP
        BEGIN
            IF NOT EXISTS (
                SELECT 1 FROM pg_publication_tables
                WHERE pubname = 'supabase_realtime' AND tablename = tbl
            ) THEN
                EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE %I;', tbl);
            END IF;
        EXCEPTION WHEN OTHERS THEN
            NULL;
        END;
    END LOOP;
END $$;
