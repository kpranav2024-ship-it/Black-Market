-- ============================================================================
-- BLACK MARKET COMPETITION ENGINE — Seed File
-- Contains ONLY official competition rounds and core catalog items.
-- Does NOT insert fictional teams or assume fixed participant lists.
-- ============================================================================

-- ============================================================================
-- 1. OFFICIAL COMPETITION ROUNDS
-- Qualification Progression:
--   Round 1: Top 15 advance to Round 2 (qualification_limit = 15)
--   Round 2: Top 8 advance to Round 3  (qualification_limit = 8)
--   Round 3: Top 4 advance to Round 4  (qualification_limit = 4)
--   Round 4: Grand Finale              (qualification_limit = 0, no elimination)
-- ============================================================================
INSERT INTO rounds (round_number, name, type, max_score, question_count, qualification_limit, status) VALUES
(1, 'Round 1 — The Opening Bid',     'Quiz',      100, 20, 15, 'upcoming'),
(2, 'Round 2 — Black Market Bazaar', 'Clinical',  150, 15,  8, 'upcoming'),
(3, 'Round 3 — The Heist',           'Practical', 200, 10,  4, 'upcoming'),
(4, 'Round 4 — The Grand Auction',   'Auction',   250,  0,  0, 'upcoming')
ON CONFLICT (round_number) DO UPDATE SET
    name = EXCLUDED.name,
    type = EXCLUDED.type,
    max_score = EXCLUDED.max_score,
    question_count = EXCLUDED.question_count,
    qualification_limit = EXCLUDED.qualification_limit;

-- ============================================================================
-- 2. OFFICIAL BLACK MARKET ITEM CATALOG
-- Power-ups (consumable) and medical clues (non-consumable intelligence).
-- ============================================================================
INSERT INTO inventory_items (name, category, rarity, icon, cost, description, single_use) VALUES
('Double Points Elixir', 'power-up', 'rare',      '⚡', 800,  'Doubles points earned in a designated round.', true),
('Answer Shield',        'power-up', 'common',    '🛡️', 400,  'Negates one penalty for an incorrect clinical response.', true),
('Time Freeze',          'power-up', 'uncommon',  '⏳', 600,  'Pauses the countdown timer for 30 seconds.', true),
('Clue Fragment — Alpha','clue',     'common',    '🔍', 300,  'First half of a diagnostic breakthrough clue.', false),
('Clue Fragment — Omega','clue',     'common',    '🔎', 300,  'Second half of a diagnostic breakthrough clue.', false),
('Sabotage Vial',        'power-up', 'legendary', '☠️', 1200, 'Halves an opposing team''s score in one round.', true),
('Intel Dossier',        'clue',     'uncommon',  '📂', 500,  'Reveals the medical sub-specialty of the next round.', false),
('Immunity Token',       'power-up', 'rare',      '🔒', 700,  'Grants complete immunity against one enemy sabotage.', true),
('Wildcard Entry',       'power-up', 'rare',      '🃏', 1000, 'Allows entry into a bonus clinical scenario.', true),
('Black Market Ledger',  'clue',     'rare',      '📒', 900,  'Provides verified intelligence on all team credit reserves.', false)
ON CONFLICT (name) DO NOTHING;

-- ============================================================================
-- 3. OPTIONAL DEMONSTRATION DATA (FOR STAGING / LOCAL TESTING ONLY)
-- The 8 teams from the prototype are demonstration mocks only.
-- Real competitions with 30-50 teams should be enrolled via the Admin Portal
-- or registered using the helper function below.
-- ============================================================================

/*
-- UNCOMMENT THIS BLOCK IF YOU WISH TO POPULATE DEMO TEAMS FOR TESTING:

DO $$
DECLARE
    v_t1 uuid; v_t2 uuid; v_t3 uuid; v_t4 uuid;
    v_r1 uuid; v_r2 uuid; v_r3 uuid;
    v_res jsonb;
BEGIN
    -- 1. Create Demo Teams via the atomic helper
    v_res := create_team_with_credits('The Syndicate', 'SYN', '#c9a84c', 'Control the supply, control the game.', 6);
    v_t1  := (v_res->'team'->>'id')::uuid;

    v_res := create_team_with_credits('Shadow Pharma', 'SHP', '#5b8a72', 'Healing has a price.', 6);
    v_t2  := (v_res->'team'->>'id')::uuid;

    v_res := create_team_with_credits('Crimson Cartel', 'CRC', '#b53a4a', 'Blood is thicker than water — and gold.', 5);
    v_t3  := (v_res->'team'->>'id')::uuid;

    v_res := create_team_with_credits('Ghost Protocol', 'GHP', '#7a8fb5', 'You cannot fight what you cannot see.', 6);
    v_t4  := (v_res->'team'->>'id')::uuid;

    -- 2. Fetch Round IDs
    SELECT id INTO v_r1 FROM rounds WHERE round_number = 1;
    SELECT id INTO v_r2 FROM rounds WHERE round_number = 2;
    SELECT id INTO v_r3 FROM rounds WHERE round_number = 3;

    -- 3. Sample Demo Scores
    PERFORM record_round_score(v_t1, v_r1, 85, 'Demo Round 1 Score');
    PERFORM record_round_score(v_t1, v_r2, 120, 'Demo Round 2 Score');
    PERFORM record_round_score(v_t1, v_r3, 160, 'Demo Round 3 Score');

    PERFORM record_round_score(v_t2, v_r1, 72, 'Demo Round 1 Score');
    PERFORM record_round_score(v_t2, v_r2, 135, 'Demo Round 2 Score');
    PERFORM record_round_score(v_t2, v_r3, 145, 'Demo Round 3 Score');

    PERFORM record_round_score(v_t3, v_r1, 90, 'Demo Round 1 Score');
    PERFORM record_round_score(v_t3, v_r2, 110, 'Demo Round 2 Score');
    PERFORM record_round_score(v_t3, v_r3, 170, 'Demo Round 3 Score');
END $$;
*/
