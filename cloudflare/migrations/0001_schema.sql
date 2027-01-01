-- D1 is SQLite. Differences from T-SQL that matter here:
--   dates are ISO text ('2027-01-01'), booleans are 0/1,
--   INTEGER PRIMARY KEY is the IDENTITY column, LIMIT replaces TOP.

CREATE TABLE cities (
  code               TEXT PRIMARY KEY,           -- IATA code, or an internal one where there is no airport
  name               TEXT NOT NULL,
  has_airport        INTEGER NOT NULL CHECK (has_airport IN (0, 1)),
  airport_ground_min INTEGER NOT NULL DEFAULT 0, -- minutes a flyer spends on the ground at this end
  overseas           INTEGER NOT NULL DEFAULT 0  -- 1 = air only, so road and train are not offered
);

-- The price range the site shows: one row per route, direction and mode.
CREATE TABLE fare_ranges (
  origin       TEXT NOT NULL REFERENCES cities (code),
  destination  TEXT NOT NULL REFERENCES cities (code),
  mode         TEXT NOT NULL CHECK (mode IN ('road', 'train', 'air')),
  low_ngn      INTEGER CHECK (low_ngn > 0),      -- low and high both NULL = service suspended, basis says why
  typical_ngn  INTEGER,
  high_ngn     INTEGER,
  low_until     TEXT,                            -- last day of a discount that low_ngn depends on
  low_after_ngn INTEGER,                         -- the lowest price once that discount ends
  duration_min INTEGER CHECK (duration_min > 0),
  confidence   TEXT CHECK (confidence IN ('high', 'medium', 'low')),
  as_of        TEXT NOT NULL,
  basis        TEXT,
  is_sample    INTEGER NOT NULL DEFAULT 0 CHECK (is_sample IN (0, 1)),
  PRIMARY KEY (origin, destination, mode),
  CHECK (origin <> destination),
  CHECK ((low_ngn IS NULL) = (high_ngn IS NULL)),
  CHECK ((low_until IS NULL) = (low_after_ngn IS NULL)),
  CHECK (high_ngn >= low_ngn),
  CHECK (typical_ngn IS NULL OR typical_ngn BETWEEN low_ngn AND high_ngn)
);

-- The evidence: every individual price found. Append-only, so a daily refresh builds history.
CREATE TABLE fare_observations (
  id             INTEGER PRIMARY KEY,
  origin         TEXT NOT NULL REFERENCES cities (code),
  destination    TEXT NOT NULL REFERENCES cities (code),
  mode           TEXT NOT NULL CHECK (mode IN ('road', 'train', 'air')),
  operator       TEXT NOT NULL DEFAULT '',
  service_class  TEXT NOT NULL DEFAULT '',
  price_low_ngn  INTEGER NOT NULL CHECK (price_low_ngn > 0),
  price_high_ngn INTEGER NOT NULL,
  observed_on    TEXT NOT NULL,
  source_type    TEXT NOT NULL CHECK (source_type IN ('operator', 'official', 'listing', 'news', 'social')),
  source_name    TEXT NOT NULL,
  source_url     TEXT NOT NULL DEFAULT '',
  note           TEXT NOT NULL DEFAULT '',
  season         TEXT NOT NULL DEFAULT '',      -- 'festive' = Christmas-period price, left out of the ranges
  CHECK (price_high_ngn >= price_low_ngn),
  -- Loading the same file twice must not create duplicates.
  UNIQUE (origin, destination, mode, operator, service_class, observed_on, source_url, price_low_ngn, note)
);

-- What travellers and the press are saying. Paraphrased, never with usernames.
CREATE TABLE traveller_reports (
  id          INTEGER PRIMARY KEY,
  posted_on   TEXT NOT NULL,
  platform    TEXT NOT NULL,
  url         TEXT NOT NULL,
  mode        TEXT CHECK (mode IN ('road', 'train', 'air')),
  origin      TEXT REFERENCES cities (code),       -- NULL = about the mode in general
  destination TEXT REFERENCES cities (code),
  sentiment   TEXT NOT NULL CHECK (sentiment IN ('positive', 'neutral', 'negative')),
  topic       TEXT,
  summary     TEXT NOT NULL,
  UNIQUE (url, summary)
);

CREATE INDEX idx_reports_mode_date ON traveller_reports (mode, posted_on DESC);
