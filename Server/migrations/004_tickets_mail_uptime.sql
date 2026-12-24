-- Alert mails, repair tickets and uptime
BEGIN;

ALTER TABLE users
  ADD COLUMN popup boolean NOT NULL DEFAULT true,           -- the admin allows pop-ups
  ADD COLUMN mail boolean NOT NULL DEFAULT true,            -- the admin allows alert mails
  ADD COLUMN email text,                                    -- only stored after it was confirmed
  ADD COLUMN mail_level text NOT NULL DEFAULT 'alarm';      -- warning, alarm or off

CREATE TABLE tickets (
  id bigserial PRIMARY KEY,
  area text NOT NULL,                                       -- air, climate, power or devices
  problem text NOT NULL,
  alerts jsonb NOT NULL DEFAULT '[]',                       -- the alerts that caused it
  reading jsonb NOT NULL DEFAULT '{}',                      -- all sensor values at that moment
  types text[] NOT NULL,                                    -- account types it was sent to
  created_by text,                                          -- empty = made automatically
  created_at timestamptz NOT NULL DEFAULT now(),
  fixed_by text,
  fixed_how text,
  closed_by text,
  fixed_at timestamptz
);
-- Only one open automatic ticket per area
CREATE UNIQUE INDEX one_auto_ticket ON tickets (area) WHERE created_by IS NULL AND fixed_at IS NULL;

CREATE TABLE options (
  key text PRIMARY KEY,
  value jsonb NOT NULL
);

-- Seconds online per hour
CREATE TABLE uptime (
  name text NOT NULL,                                       -- server, gateway, sensor or motors
  hour timestamptz NOT NULL,
  up real NOT NULL,
  PRIMARY KEY (name, hour)
);

-- Makes exports by date fast
CREATE INDEX readings_ts ON readings (ts);

COMMIT;
