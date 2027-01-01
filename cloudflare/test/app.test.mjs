import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import worker from '../src/index.js'
import { buildSeed, loadData, parseCsv } from '../scripts/build-seed.mjs'

const here = (p) => new URL(`../${p}`, import.meta.url)
const cities = parseCsv(readFileSync(here('data/cities.csv'), 'utf8'))
const range = (o) => ({ origin: 'LOS', destination: 'IBA', mode: 'train', low_ngn: '100', typical_ngn: '', high_ngn: '200', duration_min: '', confidence: 'high', as_of: '2027-01-01', basis: '', ...o })

// Real SQLite behind the small part of the D1 interface the Worker uses.
function database(seed) {
  const db = new DatabaseSync(':memory:')
  for (const m of ['0001_schema', '0002_holiday_prices', '0003_city_positions']) db.exec(readFileSync(here(`migrations/${m}.sql`), 'utf8'))
  for (const s of [seed].flat()) db.exec(s)
  const prepare = (sql, args = []) => ({ bind: (...a) => prepare(sql, a), all: () => ({ results: db.prepare(sql).all(...args) }) })
  return { prepare, batch: async (list) => list.map((s) => s.all()) }
}
const call = (db, path, init) => worker.fetch(new Request(`https://x${path}`, init), { DB: db })
const mode = (body, m) => body.options.find((o) => o.mode === m)

test('the data files in the repository load', async () => {
  const db = database(buildSeed(loadData(here('data').pathname)))
  const body = await (await call(db, '/api/routes')).json()
  assert.ok(body.fares.length > 0)
})

test('flight time counts the airport, and a missing mode says why', async () => {
  const db = database(buildSeed({ cities, isSample: true, ranges: [
    range({ destination: 'ABV', mode: 'air', duration_min: '75' }), range({ destination: 'ONI', mode: 'road' })] }))
  const abuja = await (await call(db, '/api/route?from=los&to=abv')).json()
  assert.equal(mode(abuja, 'air').total_min, 75 + 150 + 90)
  assert.equal(mode(abuja, 'air').is_sample, true)
  const onitsha = await (await call(db, '/api/route?from=LOS&to=ONI')).json()
  assert.equal(mode(onitsha, 'air').reason, 'Onitsha has no airport.')
  assert.equal(mode(onitsha, 'train').available, false)
})

test('the return direction is used only when the exact one is missing', async () => {
  const one = [range({})]
  const both = [range({}), range({ origin: 'IBA', destination: 'LOS', low_ngn: '150' })]
  const get = async (ranges) => mode(await (await call(database(buildSeed({ cities, ranges })), '/api/route?from=IBA&to=LOS')).json(), 'train')
  assert.deepEqual([(await get(one)).low_ngn, (await get(one)).other_direction], [100, true])
  assert.deepEqual([(await get(both)).low_ngn, (await get(both)).other_direction], [150, false])
})

test('general reports appear only for modes that serve the route', async () => {
  const report = (o) => ({ posted_on: '2027-01-01', platform: 'News', url: 'https://e.com', mode: '', origin: '', destination: '', sentiment: 'neutral', topic: '', summary: 's', ...o })
  const db = database(buildSeed({ cities, ranges: [range({})], reports: [
    report({ mode: 'train', summary: 'general train' }), report({ mode: 'air', summary: 'general air' }),
    report({ origin: 'LOS', destination: 'IBA', posted_on: '2026-01-01', summary: 'this route' }), report({ origin: 'LOS', destination: 'ABV', summary: 'other route' })] }))
  const body = await (await call(db, '/api/route?from=LOS&to=IBA')).json()
  assert.deepEqual(body.reports.map((r) => r.summary), ['this route', 'general train'])
})

test('bad requests get a clear answer', async () => {
  const db = database(buildSeed({ cities, ranges: [range({})] }))
  assert.equal((await call(db, '/api/route?from=LOS&to=LOS')).status, 400)
  assert.equal((await call(db, "/api/route?from=LOS&to=' OR 1=1")).status, 404)
  assert.equal((await call(db, '/api/nope')).status, 404)
  assert.equal((await call(db, '/api/routes', { method: 'POST' })).status, 405)
})

test('loading twice adds no duplicates, and quotes survive', async () => {
  const seed = buildSeed({ cities, ranges: [range({})], observations: [{ origin: 'LOS', destination: 'IBA', mode: 'train', operator: "Driver's Co", service_class: '', price_low_ngn: '100', price_high_ngn: '', observed_on: '2027-01-01', source_type: 'news', source_name: 'N', source_url: '', note: '' }] })
  const body = await (await call(database([seed, seed]), '/api/route?from=LOS&to=IBA')).json()
  assert.equal(body.observations.length, 1)
  assert.equal(body.observations[0].operator, "Driver's Co")
})

test('bad data is rejected with every problem listed', () => {
  assert.throws(() => buildSeed({ cities, ranges: [range({ low_ngn: '35,000' }), range({ destination: 'XXX' }), range({ low_ngn: '300' })] }),
    (e) => /"35,000" is not a whole number/.test(e.message) && /"XXX"/.test(e.message) && /above high_ngn/.test(e.message))
  assert.throws(() => buildSeed({ cities, ranges: [], reports: [{ url: 'javascript:alert(1)', posted_on: '2027-01-01', platform: 'x', sentiment: 'neutral', summary: 's' }] }), /not a web address/)
  assert.deepEqual(parseCsv('a,b\n"x, ""y""","1\n2"\n'), [{ a: 'x, "y"', b: '1\n2' }])
})

test('a discount applies until its last day, then the full price takes over', async (t) => {
  const db = database(buildSeed({ cities, ranges: [range({ typical_ngn: '150', low_until: '2027-01-18', low_after_ngn: '150' })] }))
  const at = async (iso) => {
    t.mock.timers.enable({ apis: ['Date'], now: new Date(iso) })
    const o = mode(await (await call(db, '/api/route?from=LOS&to=IBA')).json(), 'train')
    const list = (await (await call(db, '/api/routes')).json()).fares[0].low_ngn
    t.mock.timers.reset()
    return [o.low_ngn, o.typical_ngn, o.discount?.until ?? null, list]
  }
  assert.deepEqual(await at('2027-01-18T22:30:00Z'), [100, null, '2027-01-18', 100])
  assert.deepEqual(await at('2027-01-18T23:30:00Z'), [150, 150, null, 150]) // already the 19th in Nigeria
})

test('a suspended service says why, and a city can be given by name', async () => {
  const db = database(buildSeed({ cities, ranges: [range({ low_ngn: '', high_ngn: '', basis: 'Suspended.' }), range({ destination: 'London', mode: 'air' })] }))
  assert.equal(mode(await (await call(db, '/api/route?from=LOS&to=IBA')).json(), 'train').reason, 'Suspended.')
  assert.equal(mode(await (await call(db, '/api/route?from=LOS&to=LON')).json(), 'air').available, true)
  assert.equal((await (await call(db, '/api/route?from=LOS&to=LON')).json()).options.length, 1)
})

test('holiday prices show beside the range until the notice ends, for that direction only', async (t) => {
  const db = database(buildSeed({ cities, ranges: [range({ mode: 'road' })], notices: [{ mode: 'road', until: '2027-01-15', text: 'Holiday fares.' }],
    peaks: [{ origin: 'LOS', destination: 'IBA', mode: 'road', low_ngn: '300', high_ngn: '400', as_of: '2027-01-01' }] }))
  const at = async (iso, path) => {
    t.mock.timers.enable({ apis: ['Date'], now: new Date(iso) })
    const o = mode(await (await call(db, path)).json(), 'road')
    t.mock.timers.reset()
    return o.holiday
  }
  assert.deepEqual(await at('2027-01-15T12:00:00Z', '/api/route?from=LOS&to=IBA'), { text: 'Holiday fares.', low_ngn: 300, high_ngn: 400 })
  assert.equal((await at('2027-01-15T12:00:00Z', '/api/route?from=IBA&to=LOS')).low_ngn, null)
  assert.equal(await at('2027-01-16T12:00:00Z', '/api/route?from=LOS&to=IBA'), null)
})

test('updates list current warnings, discounts and suspensions once per pair', async (t) => {
  const pair = (o) => [range(o), range({ ...o, origin: o?.destination ?? 'IBA', destination: 'LOS' })]
  const db = database(buildSeed({ cities, notices: [{ mode: 'road', until: '2027-01-15', text: 'Holiday fares.' }], ranges: [
    ...pair({ low_until: '2027-01-18', low_after_ngn: '150' }), ...pair({ destination: 'ABV', low_ngn: '', high_ngn: '', basis: 'Suspended.' }), range({ destination: 'PHC', mode: 'road' })] }))
  const at = async (iso) => {
    t.mock.timers.enable({ apis: ['Date'], now: new Date(iso) })
    const u = await (await call(db, '/api/updates')).json()
    const routes = await (await call(db, '/api/routes')).json()
    t.mock.timers.reset()
    return [u.notices.length, u.discounts.length, u.suspended.length, routes.notices.length]
  }
  assert.deepEqual(await at('2027-01-10T12:00:00Z'), [1, 1, 1, 1])
  assert.deepEqual(await at('2027-01-20T12:00:00Z'), [0, 0, 1, 0])
})

test('every city in Nigeria has a place on the map', () => {
  for (const c of cities.filter((c) => c.overseas === '0')) assert.ok(c.lat > 4 && c.lat < 14 && c.lon > 2.6 && c.lon < 14.7, c.name)
  assert.throws(() => buildSeed({ cities: [{ ...cities[0], lon: '' }], ranges: [] }), /lat and lon go together/)
})
