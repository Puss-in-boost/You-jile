-- Disposable integration-test fixture only. Never run against an existing ledger.
DO $$ BEGIN
  IF current_database() !~ '^youjile_test_[a-z0-9_]+$' THEN
    RAISE EXCEPTION 'A disposable youjile_test_* database is required';
  END IF;
  IF to_regclass('public.app_users') IS NOT NULL OR to_regclass('public.transactions') IS NOT NULL THEN
    RAISE EXCEPTION 'The integration fixture requires an empty database';
  END IF;
END $$;

CREATE TABLE app_users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  is_demo boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE app_sessions (
  token text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE TABLE transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  type text NOT NULL CHECK (type IN ('expense', 'income')),
  amount numeric(12,2) NOT NULL CHECK (amount > 0),
  category text NOT NULL,
  subcategory text NOT NULL DEFAULT '',
  emoji text NOT NULL,
  merchant text NOT NULL DEFAULT '',
  detail text NOT NULL DEFAULT '',
  title text NOT NULL,
  transaction_date date NOT NULL,
  source text NOT NULL DEFAULT 'manual' CHECK (source IN ('text', 'manual', 'voice', 'photo')),
  account text NOT NULL DEFAULT '未指定',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX transactions_user_date_idx ON transactions(user_id, transaction_date);
CREATE TABLE user_category_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  keyword text NOT NULL,
  normalized_keyword text NOT NULL,
  category text NOT NULL,
  subcategory text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX rules_user_keyword_idx ON user_category_rules(user_id, normalized_keyword);

DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'ledger_user') THEN
    CREATE ROLE ledger_user NOLOGIN NOSUPERUSER NOBYPASSRLS;
  END IF;
  EXECUTE format('GRANT ledger_user TO %I', current_user);
END $$;
GRANT USAGE ON SCHEMA public TO ledger_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON transactions, user_category_rules TO ledger_user;
ALTER TABLE transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE transactions FORCE ROW LEVEL SECURITY;
ALTER TABLE user_category_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_category_rules FORCE ROW LEVEL SECURITY;
CREATE POLICY fixture_transaction_owner ON transactions FOR ALL TO ledger_user
  USING (user_id = nullif(current_setting('request.jwt.claim.sub', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('request.jwt.claim.sub', true), '')::uuid);
CREATE POLICY fixture_rule_owner ON user_category_rules FOR ALL TO ledger_user
  USING (user_id = nullif(current_setting('request.jwt.claim.sub', true), '')::uuid)
  WITH CHECK (user_id = nullif(current_setting('request.jwt.claim.sub', true), '')::uuid);
