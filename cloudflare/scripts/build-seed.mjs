// Turns the CSV files in data/ into seed.sql, which loads the database.
// Real fares live in data/real/. While there are none, the sample fares in
// data/sample/ are loaded instead and the site labels them as samples. The two
// are never mixed: one real row switches every sample off.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const MODES = ['road', 'train', 'air']

export function parseCsv(text) {
  const rows = []
  let row = [], cell = '', quoted = false
  const src = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const endRow = () => {
    row.push(cell)
    if (row.some((c) => c.trim() !== '')) rows.push(row)
    row = []
    cell = ''
  }
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++ }
      else if (ch === '"') quoted = false
      else cell += ch
    } else if (ch === '"') quoted = true
    else if (ch === ',') { row.push(cell); cell = '' }
    else if (ch === '\n') endRow()
    else cell += ch
  }
  if (quoted) throw new Error('CSV has an unclosed quote')
  endRow()
  const [head, ...body] = rows
  if (!head) return []
  return body.map((r, i) => {
    if (r.length !== head.length) throw new Error(`CSV data row ${i + 1} has ${r.length} cells, expected ${head.length}`)
    return Object.fromEntries(head.map((h, j) => [h.trim(), r[j].trim()]))
  })
}

const sql = (v) => (v === null ? 'NULL' : typeof v === 'number' ? String(v) : `'${v.replaceAll("'", "''")}'`)
const text = (v) => (v ? v : null)

export function buildSeed({ cities, ranges, observations = [], reports = [], peaks = [], notices = [], isSample }) {
  // A city can be given by code or by name.
  const codes = new Map(cities.flatMap((c) => [[c.code, c.code], [c.name, c.code]]))
  const problems = []
  const check = (label, rows, fn) => rows.map((r, i) => {
    const fail = (msg) => problems.push(`${label} row ${i + 1}: ${msg}`)
    return fn(r, {
      fail,
      int: (k, required) => {
        if (!r[k]) { if (required) fail(`${k} is missing`); return null }
        // Plain digits only, so "35,000" or "35k" is caught rather than misread.
        if (!/^\d+$/.test(r[k])) { fail(`${k} "${r[k]}" is not a whole number`); return null }
        return Number(r[k])
      },
      city: (k, required) => {
        if (!r[k]) { if (required) fail(`${k} is missing`); return null }
        if (!codes.has(r[k])) fail(`${k} "${r[k]}" is not in cities.csv`)
        return codes.get(r[k]) ?? null
      },
      day: (k) => { if (!/^\d{4}-\d{2}-\d{2}$/.test(r[k] ?? '')) fail(`${k} "${r[k]}" is not YYYY-MM-DD`); return r[k] },
      oneOf: (k, list, required) => {
        if (!r[k]) { if (required) fail(`${k} is missing`); return null }
        if (!list.includes(r[k])) fail(`${k} "${r[k]}" is not one of ${list.join(', ')}`)
        return r[k]
      },
      // Links are shown on the page, so only real web addresses get through.
      url: (k, required) => {
        if (!r[k]) { if (required) fail(`${k} is missing`); return '' }
        if (!/^https?:\/\//i.test(r[k])) fail(`${k} "${r[k]}" is not a web address`)
        return r[k]
      },
      need: (k) => { if (!r[k]) fail(`${k} is missing`); return r[k] ?? '' },
    })
  })

  const values = {
    cities: check('cities', cities, (r, c) => {
      const place = (k) => {
        if (!r[k]) return null
        if (!/^-?\d+(\.\d+)?$/.test(r[k])) c.fail(`${k} "${r[k]}" is not a number of degrees`)
        return Number(r[k])
      }
      if (!r.lat !== !r.lon) c.fail('lat and lon go together')
      return [r.code, r.name, Number(r.has_airport), Number(r.airport_ground_min), Number(r.overseas), place('lat'), place('lon')]
    }),
    fare_ranges: check('fare_ranges', ranges, (r, c) => {
      const low = c.int('low_ngn'), typical = c.int('typical_ngn'), high = c.int('high_ngn'), after = c.int('low_after_ngn')
      if ((low === null) !== (high === null)) c.fail('low_ngn and high_ngn must both be filled, or both blank for a suspended service')
      if (low === null && !r.basis) c.fail('a suspended service needs a basis that says why')
      if (Boolean(r.low_until) !== (after !== null)) c.fail('low_until and low_after_ngn go together')
      if (after !== null && (after < low || after > high)) c.fail('low_after_ngn is outside the range')
      if (low > high) c.fail('low_ngn is above high_ngn')
      if (typical !== null && (typical < low || typical > high)) c.fail('typical_ngn is outside the range')
      return [c.city('origin', true), c.city('destination', true), c.oneOf('mode', MODES, true), low, typical, high,
        c.int('duration_min'), c.oneOf('confidence', ['high', 'medium', 'low']), c.day('as_of'), text(r.basis), isSample ? 1 : 0,
        r.low_until ? c.day('low_until') : null, after]
    }),
    fare_observations: check('fare_observations', observations, (r, c) => {
      const low = c.int('price_low_ngn', true), high = c.int('price_high_ngn') ?? low
      if (low > high) c.fail('price_low_ngn is above price_high_ngn')
      return [c.city('origin', true), c.city('destination', true), c.oneOf('mode', MODES, true), r.operator ?? '', r.service_class ?? '',
        low, high, c.day('observed_on'), c.oneOf('source_type', ['operator', 'official', 'listing', 'news', 'social'], true),
        c.need('source_name'), c.url('source_url'), r.note ?? '', r.season ?? '']
    }),
    traveller_reports: check('traveller_reports', reports, (r, c) => [
      c.day('posted_on'), c.need('platform'), c.url('url', true), c.oneOf('mode', MODES), c.city('origin'), c.city('destination'),
      c.oneOf('sentiment', ['positive', 'neutral', 'negative'], true), text(r.topic), c.need('summary')]),
    fare_peaks: check('festive_peaks', peaks, (r, c) => {
      const low = c.int('low_ngn', true), high = c.int('high_ngn', true)
      if (low > high) c.fail('low_ngn is above high_ngn')
      return [c.city('origin', true), c.city('destination', true), c.oneOf('mode', MODES, true), low, high, c.day('as_of')]
    }),
    notices: check('notices', notices, (r, c) => [c.oneOf('mode', MODES, true), c.day('until'), c.need('text')]),
  }
  if (problems.length) throw new Error(`The data files have problems:\n  ${problems.join('\n  ')}`)

  const columns = {
    cities: 'code, name, has_airport, airport_ground_min, overseas, lat, lon',
    fare_ranges: 'origin, destination, mode, low_ngn, typical_ngn, high_ngn, duration_min, confidence, as_of, basis, is_sample, low_until, low_after_ngn',
    fare_observations: 'origin, destination, mode, operator, service_class, price_low_ngn, price_high_ngn, observed_on, source_type, source_name, source_url, note, season',
    traveller_reports: 'posted_on, platform, url, mode, origin, destination, sentiment, topic, summary',
    fare_peaks: 'origin, destination, mode, low_ngn, high_ngn, as_of',
    notices: 'mode, until, text',
  }
  const insert = (table, tail) => values[table].map((v) => `INSERT INTO ${table} (${columns[table]}) VALUES (${v.map(sql).join(', ')}) ${tail};`)
  return [
    ...insert('cities', 'ON CONFLICT (code) DO UPDATE SET name = excluded.name, has_airport = excluded.has_airport, airport_ground_min = excluded.airport_ground_min, overseas = excluded.overseas, lat = excluded.lat, lon = excluded.lon'),
    // These are the current picture, so they are replaced. Observations and reports only accumulate.
    ...['fare_ranges', 'fare_peaks', 'notices'].flatMap((t) => [`DELETE FROM ${t};`, ...insert(t, '')]),
    ...insert('fare_observations', 'ON CONFLICT DO NOTHING'),
    ...insert('traveller_reports', 'ON CONFLICT DO NOTHING'),
  ].join('\n') + '\n'
}

export function loadData(root) {
  const read = (f) => (existsSync(path.join(root, f)) ? parseCsv(readFileSync(path.join(root, f), 'utf8')) : [])
  const real = read('real/fare_ranges.csv')
  const isSample = real.length === 0
  return {
    cities: read('cities.csv'),
    ranges: isSample ? read('sample/fare_ranges.csv') : real,
    observations: read('real/fare_observations.csv'),
    reports: read('real/traveller_reports.csv'),
    peaks: isSample ? [] : read('real/festive_peaks.csv'),
    notices: isSample ? [] : read('real/notices.csv'),
    isSample,
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
  const data = loadData(path.join(root, 'data'))
  writeFileSync(path.join(root, 'seed.sql'), buildSeed(data))
  console.log(`seed.sql: ${data.ranges.length} ${data.isSample ? 'SAMPLE' : 'real'} ranges, ${data.observations.length} observations, ${data.reports.length} reports`)
}
