-- The push relay's database (functions/_push.ts, docs/push-relay.md). No message is ever stored here,
-- and a phone's Apple token only encrypted with a key made from the Apple key, which isn't here.
-- `hour` and `minute` are counted from 1970; `*_n` is how many notifications went in the current one.

-- Bubble AI servers that send through the relay, with a hash of each one's secret.
CREATE TABLE IF NOT EXISTS push_servers (
  id TEXT PRIMARY KEY, secret_hash TEXT NOT NULL,
  hour INTEGER NOT NULL, hour_n INTEGER NOT NULL DEFAULT 0
) WITHOUT ROWID;

-- Phones that said yes, by the handle one server knows them by. A handle works for that server only.
CREATE TABLE IF NOT EXISTS push_phones (
  handle TEXT PRIMARY KEY, server_id TEXT NOT NULL REFERENCES push_servers(id) ON DELETE CASCADE,
  -- the token scrambled, to find it by, and encrypted, to use it
  phone TEXT NOT NULL, token TEXT NOT NULL, topic TEXT NOT NULL, environment TEXT NOT NULL,
  hour INTEGER NOT NULL DEFAULT 0, hour_n INTEGER NOT NULL DEFAULT 0,
  minute INTEGER NOT NULL DEFAULT 0, minute_n INTEGER NOT NULL DEFAULT 0,
  UNIQUE (server_id, phone, topic)
) WITHOUT ROWID;

-- Phones that were sent a code and haven't answered with it yet. Which server it's for, the phone says then.
CREATE TABLE IF NOT EXISTS push_waiting (
  id TEXT PRIMARY KEY, code_hash TEXT NOT NULL,
  phone TEXT NOT NULL, token TEXT NOT NULL, topic TEXT NOT NULL, environment TEXT NOT NULL, until INTEGER NOT NULL
) WITHOUT ROWID;

-- How often something happened in the current hour, for the limits on newcomers.
CREATE TABLE IF NOT EXISTS push_counts (key TEXT PRIMARY KEY, until INTEGER NOT NULL, n INTEGER NOT NULL) WITHOUT ROWID;

-- The sign-in Apple wants, shared so every copy of the relay uses the same one. Encrypted like the tokens.
CREATE TABLE IF NOT EXISTS push_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID;
