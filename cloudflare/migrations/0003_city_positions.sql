-- Where each city sits on the map. NULL = not drawn, such as cities overseas.
ALTER TABLE cities ADD COLUMN lat REAL;
ALTER TABLE cities ADD COLUMN lon REAL;
