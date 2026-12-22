CREATE TYPE user_role AS ENUM ('admin', 'operator', 'viewer');

CREATE TABLE users (
  id bigserial PRIMARY KEY,
  username text UNIQUE NOT NULL,
  password_hash text NOT NULL,
  role user_role NOT NULL DEFAULT 'viewer',
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE devices (
  id bigserial PRIMARY KEY,
  name text UNIQUE NOT NULL,
  label text,
  kind text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE readings (
  device_id bigint NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  ts timestamptz NOT NULL DEFAULT now(),
  payload jsonb NOT NULL
);
CREATE INDEX readings_device_ts ON readings (device_id, ts DESC);

CREATE TABLE audit_log (
  id bigserial PRIMARY KEY,
  user_id bigint REFERENCES users(id),
  action text NOT NULL,
  detail jsonb,
  ts timestamptz NOT NULL DEFAULT now()
);
