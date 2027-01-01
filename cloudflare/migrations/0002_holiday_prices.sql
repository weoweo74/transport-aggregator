-- Holiday prices sit beside the ordinary range, because the two differ a lot.
CREATE TABLE fare_peaks (
  origin      TEXT NOT NULL REFERENCES cities (code),
  destination TEXT NOT NULL REFERENCES cities (code),
  mode        TEXT NOT NULL CHECK (mode IN ('road', 'train', 'air')),
  low_ngn     INTEGER NOT NULL CHECK (low_ngn > 0),
  high_ngn    INTEGER NOT NULL,
  as_of       TEXT NOT NULL,
  PRIMARY KEY (origin, destination, mode),
  CHECK (high_ngn >= low_ngn)
);

-- A warning shown on every route for one mode, up to and including a date.
CREATE TABLE notices (
  mode  TEXT PRIMARY KEY CHECK (mode IN ('road', 'train', 'air')),
  until TEXT NOT NULL,
  text  TEXT NOT NULL
);
