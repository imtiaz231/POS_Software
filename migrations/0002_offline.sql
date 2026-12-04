-- Offline sync: remembers answers to requests that were sent twice (e.g. after the internet dropped), so nothing is saved twice
CREATE TABLE IF NOT EXISTS idempotency (
  shop_id INTEGER NOT NULL, key TEXT NOT NULL, status INTEGER NOT NULL, body TEXT NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY (shop_id, key)
);
