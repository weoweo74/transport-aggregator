# NaijaFares website and app on Cloudflare

One small Cloudflare Worker that serves the website and a read-only price API,
backed by one D1 database. The same site installs on a phone as an app and opens
offline with the last prices it saw. It does not use the Kafka, Redis,
PostgreSQL or FastAPI parts of the original project.

| Piece | In plain terms |
|---|---|
| `public/` | The website: plain HTML, CSS and JavaScript, no build step |
| `public/map.js` | Draws the map. No map service, key or cost: outlines are in `map-data.js`, city positions in the database |
| `src/index.js` | The API. Runs the SQL queries and returns JSON |
| `migrations/` | The table definitions. D1 is SQLite, so the SQL differs a little from T-SQL |
| `data/` | The fares as CSV files, easy to write from R with `readr::write_csv()` |
| `scripts/build-seed.mjs` | Checks the CSVs and turns them into `seed.sql` |

## Sample and real prices

`data/sample/` holds made-up prices so the site can be tested. The site shows a
red warning whenever they are in use. As soon as `data/real/fare_ranges.csv` has
one row, every sample price is dropped.

| File in `data/real/` | Columns |
|---|---|
| `fare_ranges.csv` | origin, destination, mode, low_ngn, typical_ngn, high_ngn, duration_min, confidence, as_of, basis, low_until, low_after_ngn |
| `fare_observations.csv` | origin, destination, mode, operator, service_class, price_low_ngn, price_high_ngn, observed_on, source_type, source_name, source_url, note, season |
| `traveller_reports.csv` | posted_on, platform, url, mode, origin, destination, sentiment, topic, summary |

A range with blank low and high means the service is suspended, and `basis` says why.
`low_until` and `low_after_ngn` describe a discount: after that date the site switches
to the second price by itself. `season` is `festive` for Christmas-period prices.

`festive_peaks.csv` holds holiday prices per route, and `notices.csv` a warning per mode
with its last day. Until that day the site shows both beside the ordinary range.

City codes are in `data/cities.csv`, with `lat` and `lon` in degrees for the map. Leave both blank
for a city that should not be drawn, such as one overseas. The airport ground times there come from the
original project for Lagos, Abuja and Port Harcourt. London uses its Heathrow figure.
The other cities use the same 90 minutes as Abuja, which is an assumption.

The map shows dated prices and reports. It has no live vehicle positions: those would need operators
to share their vehicles' GPS.

Ranges are replaced on each load. Observations and reports accumulate, so a daily
refresh can build up price history.

## Run it

Needs Node 22.13 or newer.

```bash
cd cloudflare
npm install
npm run dev      # local copy with a local database
npm test
npm run deploy   # checks the CSVs, updates the live database, publishes the site
```
