-- Accounts, editable settings, shared alarms, notes and login sessions
BEGIN;

-- Account types are checked in permissions.js, so a plain text column is enough
ALTER TABLE users ALTER COLUMN role DROP DEFAULT;
ALTER TABLE users ALTER COLUMN role TYPE text USING role::text;
ALTER TABLE users ALTER COLUMN role SET DEFAULT 'viewer';
DROP TYPE user_role;
ALTER TABLE users
  ADD COLUMN permissions text[] NOT NULL DEFAULT '{}',      -- only used by the "custom" type
  ADD COLUMN must_change boolean NOT NULL DEFAULT true,     -- must pick a new password
  ADD COLUMN version int NOT NULL DEFAULT 1,                -- goes up to log out old sessions
  ADD COLUMN last_login timestamptz;
CREATE UNIQUE INDEX one_admin ON users (role) WHERE role = 'admin';

-- The log keeps the name, even when the account is deleted
ALTER TABLE audit_log ADD COLUMN username text;
ALTER TABLE audit_log DROP CONSTRAINT audit_log_user_id_fkey;
ALTER TABLE audit_log ADD FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL;

-- Only what was changed; the defaults are in settings.js
CREATE TABLE settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL
);

CREATE TABLE alarms (
  id uuid PRIMARY KEY,
  key text NOT NULL,
  side text,
  level text NOT NULL,
  value real,
  limit_value real,
  started_at timestamptz NOT NULL,
  ended_at timestamptz,
  acked_by text,
  acked_at timestamptz
);
CREATE INDEX alarms_started ON alarms (started_at DESC);

CREATE TABLE notes (
  id bigserial PRIMARY KEY,
  username text NOT NULL,
  text text NOT NULL,
  ts timestamptz NOT NULL DEFAULT now()
);

-- Login sessions (layout needed by connect-pg-simple)
CREATE TABLE session (
  sid varchar PRIMARY KEY,
  sess json NOT NULL,
  expire timestamp(6) NOT NULL
);
CREATE INDEX session_expire ON session (expire);

COMMIT;
