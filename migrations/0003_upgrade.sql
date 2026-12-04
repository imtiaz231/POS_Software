-- Upgrade for existing shops. Safe to run more than once: it only ADDS things and never changes or deletes existing data.

-- Photos kept in the database (used when no R2 bucket is connected)
CREATE TABLE IF NOT EXISTS files (key TEXT PRIMARY KEY, type TEXT NOT NULL, data TEXT NOT NULL);

-- Offline sync: a request that was sent twice is saved only once
CREATE TABLE IF NOT EXISTS idempotency (
  shop_id INTEGER NOT NULL, key TEXT NOT NULL, status INTEGER NOT NULL, body TEXT NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY (shop_id, key)
);

-- Edits: lets other phones notice that a bill or ledger entry was corrected
CREATE TABLE IF NOT EXISTS row_updates (
  shop_id INTEGER NOT NULL, kind TEXT NOT NULL, row_id INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  PRIMARY KEY (shop_id, kind, row_id)
);

-- Login / password-reset rate limiting
CREATE TABLE IF NOT EXISTS rate_limits (key TEXT PRIMARY KEY, count INTEGER NOT NULL, exp INTEGER NOT NULL);
