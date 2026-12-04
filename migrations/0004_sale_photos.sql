-- Photos of sale bills. Safe to run more than once: it only ADDS a table and never changes existing data.
CREATE TABLE IF NOT EXISTS sale_photos (
  sale_id INTEGER PRIMARY KEY, shop_id INTEGER NOT NULL, name TEXT NOT NULL
);
