-- Filled by the daily refresh (src/refresh.js), never by the CSV files.

-- NULL = loaded from a CSV. A date = collected by the refresh, which then moves
-- observed_on forward for as long as the price stays the same.
ALTER TABLE fare_observations ADD COLUMN first_seen TEXT;

-- Ranges worked out again from the newest prices. The CSV ranges stay in
-- fare_ranges, so publishing the site does not wipe what the refresh learned.
CREATE TABLE fare_live (
  origin      TEXT NOT NULL REFERENCES cities (code),
  destination TEXT NOT NULL REFERENCES cities (code),
  mode        TEXT NOT NULL CHECK (mode IN ('road', 'train', 'air')),
  low_ngn     INTEGER NOT NULL CHECK (low_ngn > 0),
  typical_ngn INTEGER,
  high_ngn    INTEGER NOT NULL,
  confidence  TEXT NOT NULL CHECK (confidence IN ('high', 'medium', 'low')),
  as_of       TEXT NOT NULL,
  basis       TEXT NOT NULL,
  PRIMARY KEY (origin, destination, mode),
  CHECK (high_ngn >= low_ngn)
);

-- What the site shows: whichever of the two is newer for each route and mode.
CREATE VIEW current_ranges AS
SELECT r.origin, r.destination, r.mode, r.low_ngn, r.typical_ngn, r.high_ngn, r.duration_min, r.confidence,
       r.as_of, r.basis, r.is_sample, r.low_until, r.low_after_ngn
FROM fare_ranges r
WHERE NOT EXISTS (SELECT 1 FROM fare_live l WHERE l.origin = r.origin AND l.destination = r.destination AND l.mode = r.mode AND l.as_of >= r.as_of)
UNION ALL
SELECT l.origin, l.destination, l.mode, l.low_ngn, l.typical_ngn, l.high_ngn, r.duration_min, l.confidence,
       l.as_of, l.basis, 0, NULL, NULL
FROM fare_live l
LEFT JOIN fare_ranges r ON r.origin = l.origin AND r.destination = l.destination AND r.mode = l.mode
WHERE r.as_of IS NULL OR l.as_of >= r.as_of;

-- Headlines, word for word, with a link. No price is ever read out of one.
CREATE TABLE news_items (
  id           INTEGER PRIMARY KEY,
  published_on TEXT NOT NULL,
  source       TEXT NOT NULL,
  url          TEXT NOT NULL UNIQUE,
  title        TEXT NOT NULL,
  title_key    TEXT NOT NULL UNIQUE,      -- letters and digits only, so one story is not listed twice
  mode         TEXT NOT NULL CHECK (mode IN ('road', 'train', 'air')),
  topic        TEXT NOT NULL CHECK (topic IN ('price', 'delay', 'safety')),
  origin       TEXT REFERENCES cities (code),
  destination  TEXT REFERENCES cities (code)
);
CREATE INDEX idx_news_date ON news_items (published_on DESC);

-- When each route was last looked up, so the day's runs can share the work.
CREATE TABLE route_checks (
  origin      TEXT NOT NULL,
  destination TEXT NOT NULL,
  checked_on  TEXT NOT NULL,
  PRIMARY KEY (origin, destination)
);

-- One row per source. last_ok stays put when a run fails.
CREATE TABLE refresh_status (
  source   TEXT PRIMARY KEY,
  last_try TEXT NOT NULL,
  last_ok  TEXT,
  ok       INTEGER NOT NULL CHECK (ok IN (0, 1)),
  note     TEXT NOT NULL DEFAULT ''
);
