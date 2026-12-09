# Black Market Medical Competition — Supabase Database Architecture

This directory contains the production-ready PostgreSQL migration and seed data for the Black Market competition web application.

---

## 1. Architecture Highlights

- **Completely Public Participant Portal**: Anyone can view all teams, rounds, scores, credit balances, inventories, clues, and the dynamic leaderboard. No participant login, registration, or PINs required.
- **Strict Administrator Authorization**: 
  - Administrators authenticate using Supabase Auth (email and password).
  - Public registration does **not** grant administrative privileges. Only accounts explicitly listed in `admin_users` have database write access.
- **Score Maximum Validation & Concurrency Serialization**:
  - `record_round_score()` locks the team row (`FOR UPDATE`) and validates that entered scores do not exceed `rounds.max_score`.
- **Fixed Points-to-Credits Conversion & Anti-Double-Award Mechanism**:
  - Whenever an administrator enters or corrects a round score, credits are awarded or adjusted based on the points delta:
    $\text{points\_delta} = \text{new\_score} - \text{old\_score}$
    $\text{credit\_delta} = \text{ROUND}(\text{points\_delta} \times \text{conversion\_rate})$
  - Initial score entry awards credits for the points earned. Subsequent corrections award/deduct only the incremental difference, preventing credits from ever being awarded twice.
  - Every adjustment records a complete, immutable transaction entry in `credit_transactions`.
- **Granular Row Level Security (RLS)**:
  - **Public Read (`SELECT USING (true)`)**: `public_leaderboard`, `teams`, `rounds`, `round_scores`, `credits` (balances), `inventory_items`, `team_inventories`, and `auctions`.
  - **Admin Restricted Read (`SELECT TO authenticated USING (is_admin())`)**: Internal audit logs (`score_audit_logs`, `item_usage_history`), administrative transaction ledger (`credit_transactions`), and administrator whitelist (`admin_users`).
  - **Admin Write**: Restricted strictly to verified administrators. `score_audit_logs`, `credit_transactions`, and `item_usage_history` are protected by database triggers that explicitly forbid ordinary `UPDATE` and `DELETE` operations.
- **Comprehensive Oral Auction Validation**:
  - `resolve_oral_auction()` requires the auction to be in `active` status.
  - Final winning bid must be non-negative and $\ge$ both the starting bid and current bid.
  - Winner must be an active, eligible team that has **not** been eliminated from the competition.
  - Verifies affordability against the team's live credit balance using PostgreSQL `FOR UPDATE` row locks.
  - Prevents duplicate resolution and completes credit deduction, inventory delivery, and transaction logging in an atomic transaction.
- **Strict Power-Up Usage Rules**:
  - `consume_powerup()` validates that only items with `category = 'power-up'` can be consumed (clues and intelligence assets cannot be consumed).
  - Respects the `single_use` flag: single-use power-ups deduct inventory quantity; multi-use power-ups remain in inventory.
  - Prevents consumption when inventory quantity is zero and guarantees an audit transaction record is written.
  - Permanently records power-up activations in `item_usage_history` and `credit_transactions`.
- **Tournament Progression & Qualification Engine**:
  - Progression limits: **Top 15** advance to Round 2, **Top 8** to Round 3, **Top 4** to Round 4.
  - Active teams with zero points are included in qualification calculations via `LEFT JOIN`.
  - Eliminated teams are marked `is_eliminated = true` and cannot participate in future auctions.
  - Non-silent tie-handling: `resolve_round_qualification()` supports configurable rules (`advance_all_tied` to avoid unfair silent elimination, or `admin_decision` prompting manual administrator selection).
  - An administrative override procedure `set_team_qualification_status()` is available for appeals.
- **Fair Leaderboard Rankings**:
  - Equal point totals receive equal ranks via `RANK()`.
  - Alphabetical ordering is reserved for display presentation and never breaks ranking ties.
- **PostgreSQL Function Security**:
  - All `SECURITY DEFINER` procedures explicitly declare `SET search_path = public, pg_temp;` to mitigate search-path hijacking attacks.
  - Execution permissions on mutation functions are revoked from `PUBLIC` and granted strictly to `authenticated` users who satisfy `is_admin()`.

---

## 2. File Index

| File | Purpose |
|---|---|
| `supabase/migrations/001_initial_schema.sql` | Complete schema (tables, foreign keys, constraints, indexes, views, audit triggers, stored procedures, RLS policies, and realtime publication). |
| `supabase/seed.sql` | Official initial rounds (Rounds 1–4 with progression limits 15, 8, 4, 0) and the baseline item catalog. Contains optional demonstration data commented out for testing. |
| `supabase/README.md` | Deployment, bootstrap, and verification guide. |

---

## 3. How to Apply Migrations Safely

### Method A: Via the Supabase Web Dashboard (Recommended)

1. Open your project on [database.new](https://database.new) or the [Supabase Dashboard](https://supabase.com/dashboard).
2. Go to **SQL Editor** in the left sidebar.
3. Click **New Query**.
4. Copy the entire contents of [`supabase/migrations/001_initial_schema.sql`](file:///Users/lakshmikanthakalluru/Downloads/black-market-game/supabase/migrations/001_initial_schema.sql) and paste it into the query window.
5. Click **Run**.
6. Open another query window, paste the contents of [`supabase/seed.sql`](file:///Users/lakshmikanthakalluru/Downloads/black-market-game/supabase/seed.sql), and click **Run**.

### Method B: Via the Supabase CLI

```bash
# Link your local repo to your Supabase project
supabase link --project-ref <your-project-id>

# Apply the migration
supabase db push

# Apply seed data
supabase db reset
```

---

## 4. How to Bootstrap the First Administrator Account

Because ordinary users can never self-register as administrators, the initial administrator is enrolled manually through the Supabase SQL Editor:

1. In the Supabase Dashboard, create your user in **Authentication** $\rightarrow$ **Users** $\rightarrow$ **Add User** $\rightarrow$ **Create User** (e.g. `admin@medicalcollege.edu`).
2. Go to the **SQL Editor** in the Supabase Dashboard and run:
   ```sql
   INSERT INTO admin_users (user_id, email)
   SELECT id, email FROM auth.users WHERE email = 'admin@medicalcollege.edu'
   ON CONFLICT (user_id) DO NOTHING;
   ```
   *(The SQL Editor executes as PostgreSQL superuser `postgres`, safely bypassing RLS to initialize the first administrator).*

---

## 5. Adding Subsequent Administrators

Once an initial administrator is enrolled, existing administrators can enroll additional administrators using the controlled stored procedure:

```sql
SELECT add_admin_user('assistant_admin@medicalcollege.edu');
```
Or via the client:
```javascript
await supabase.rpc('add_admin_user', { p_new_admin_email: 'assistant_admin@medicalcollege.edu' });
```
*(This procedure enforces `is_admin()`; unauthenticated or non-admin callers are immediately rejected).*
