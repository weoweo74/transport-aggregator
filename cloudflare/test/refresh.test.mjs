import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import worker from '../src/index.js'
import { buildSeed, parseCsv } from '../scripts/build-seed.mjs'
import { GUO_ROUTES, readFeed, readGdelt, readGuo, refresh, refreshSummary, roadRange, sortHeadline } from '../src/refresh.js'
import { database } from './database.mjs'

const cities = parseCsv(readFileSync(new URL('../data/cities.csv', import.meta.url), 'utf8'))
const range = (o) => ({ origin: 'LOS', destination: 'ABA', mode: 'road', low_ngn: '30000', typical_ngn: '', high_ngn: '60000', duration_min: '540', confidence: 'low', as_of: '2027-01-01', basis: 'CSV', ...o })
const seed = (o = {}) => buildSeed({ cities, ranges: [range({})], ...o })
const sorted = (t) => sortHeadline(t, cities.map((c) => ({ ...c, overseas: Number(c.overseas) })))

// A stand-in for every outside site. `fares` decides the price of each GUO bus.
function sites({ fare = () => '46000.00', guo = 200, feed = '<rss><channel></channel></rss>', gdelt = '{}' } = {}) {
  const asked = []
  const get = async (url, init = {}) => {
    if (url.endsWith('/booking')) return new Response('', { status: guo, headers: [['set-cookie', 'XSRF-TOKEN=a%3D; path=/'], ['set-cookie', 'guo=s; path=/']] })
    if (url.endsWith('/itinerary')) {
      const q = JSON.parse(init.body)
      asked.push({ ...q, cookie: init.headers.Cookie, token: init.headers['X-XSRF-TOKEN'] })
      const [from, to] = route(q)
      const price = fare(from, to, asked.length)
      if (price instanceof Response) return price
      return Response.json({ customerDestination: to, schedule: { BusList: [{ Loading_Office: from, Trip_Date: `${q.selectedTripDate} 00:00:00`, FareAmount: price, VehicleGroupTag_Name: 'HIACE ULTRA', NOfPassengers: '12' }] } })
    }
    return new Response(url.includes('gdelt') ? gdelt : feed)
  }
  return { get, asked, wait: async () => {} }
}
const OFFICE = { 84: 'JIBOWU', 3: 'UTAKO', 29: 'PORT HARCOURT', 12: 'ENUGU', 28: 'OWERRI', 25: 'ONITSHA', 106: 'BENIN', 79: 'ASABA', 1: 'ABA', 113: 'UYO' }
const STOP = { 164: 'LAGOS - JIBOWU', 162: 'ABUJA - UTAKO', 19: 'PORT HARCOURT', 9: 'ENUGU', 18: 'OWERRI', 16: 'ONITSHA', 128: 'BENIN', 28: 'ASABA', 1: 'ABA', 202: 'UYO', 34: 'WARRI', 22: 'IBADAN' }
const route = (q) => [OFFICE[q.selectedTerminal], STOP[q.selectedDestination]]
const at = (t, iso) => { t.mock.timers.reset(); t.mock.timers.enable({ apis: ['Date'], now: new Date(iso) }) }
const api = async (db, path) => (await worker.fetch(new Request(`https://x${path}`), { DB: db })).json()
const all = (db, sql) => db.prepare(sql).all().results

test('every route is checked once a day, a few at a time, past the holiday rush', async (t) => {
  const db = database(seed({ notices: [{ mode: 'road', until: '2027-01-20', text: 'Rush.' }] })), web = sites()
  at(t, '2027-01-02T03:00:00Z')
  const runs = Math.ceil(GUO_ROUTES.length / 10)
  for (let i = 0; i < runs + 1; i++) await refresh(db, web)
  assert.equal(web.asked.length, GUO_ROUTES.length)
  assert.ok(runs <= 8, 'the timer runs 8 times a day')
  assert.ok(web.asked.every((q) => q.selectedTripDate === '2027-01-21'))
  assert.deepEqual([web.asked[0].cookie, web.asked[0].token], ['XSRF-TOKEN=a%3D; guo=s', 'a='])
})

test('an unchanged price moves its date, a new one adds a row, and publishing keeps both', async (t) => {
  const db = database(seed()), rows = () => all(db, "SELECT price_low_ngn p, first_seen f, observed_on o FROM fare_observations WHERE origin = 'LOS' AND destination = 'ABA' ORDER BY id")
  at(t, '2027-01-02T03:00:00Z'); await refresh(db, sites())
  at(t, '2027-01-03T03:00:00Z'); for (let i = 0; i < 7; i++) await refresh(db, sites())
  assert.deepEqual(rows().map((r) => ({ ...r })), [{ p: 46000, f: '2027-01-02', o: '2027-01-03' }])
  at(t, '2027-01-04T03:00:00Z'); for (let i = 0; i < 7; i++) await refresh(db, sites({ fare: () => '50000.00' }))
  assert.deepEqual(rows().map((r) => [r.p, r.o]), [[46000, '2027-01-03'], [50000, '2027-01-04']])
  db.exec(seed()) // what publishing the site does
  const road = (await api(db, '/api/route?from=LOS&to=ABA')).options[0]
  assert.deepEqual([road.low_ngn, road.as_of, road.duration_min], [50000, '2027-01-04', 540])
  db.exec(seed({ ranges: [range({ as_of: '2027-02-01' })] })) // a newer hand-checked file wins
  assert.equal((await api(db, '/api/route?from=LOS&to=ABA')).options[0].low_ngn, 30000)
})

test('a price far outside the known range is held back', async (t) => {
  at(t, '2027-01-02T03:00:00Z')
  for (const odd of ['460.00', '460000.00']) {
    const db = database(seed())
    const report = await refresh(db, sites({ fare: (from, to) => (to === 'ABA' ? odd : '46000.00') }))
    assert.match(report.guo.note, /1 odd prices held back/)
    assert.equal((await api(db, '/api/route?from=LOS&to=ABA')).options[0].basis, 'CSV')
  }
})

test('answers for the wrong route, day or shape are refused', () => {
  const bus = { Loading_Office: 'JIBOWU', Trip_Date: '2027-01-20 00:00:00', FareAmount: '39000.00', VehicleGroupTag_Name: 'LUXURY', NOfPassengers: '51' }
  const body = (b = {}, to = 'ONITSHA') => ({ customerDestination: to, schedule: { BusList: [{ ...bus, ...b }] } })
  assert.deepEqual(readGuo(body(), 'LOS', 'ONI', '2027-01-20'), [{ vehicle: 'Luxury, 51 seats', low: 39000, high: 39000 }])
  assert.deepEqual(readGuo({ schedule: null }, 'LOS', 'ONI', '2027-01-20'), [])
  for (const bad of [body({}, 'ENUGU'), body({ Loading_Office: 'AJAH' }), body({ Trip_Date: '2027-01-21' }), body({ FareAmount: '39k' }), body({ FareAmount: null }), { customerDestination: 'ONITSHA', schedule: {} }]) {
    assert.throws(() => readGuo(bad, 'LOS', 'ONI', '2027-01-20'))
  }
})

test('a broken source is reported, stops early, and does not stop the others', async (t) => {
  const db = database(seed())
  at(t, '2027-01-02T03:00:00Z'); await refresh(db, sites())
  at(t, '2027-01-03T03:00:00Z')
  const down = sites({ fare: () => new Response('no', { status: 500 }), gdelt: 'Please limit requests' })
  const report = await refresh(db, down)
  assert.equal(down.asked.length, 3)
  assert.deepEqual([report.guo.ok, report.gdelt.ok, report.Vanguard.ok], [0, 0, 1])
  const { refresh: r } = await api(db, '/api/updates')
  assert.deepEqual([r.buses.failed, r.buses.last_ok.slice(0, 10), r.news.failed], [true, '2027-01-02', false])
  at(t, '2027-01-05T03:00:00Z') // the timer stopped altogether
  assert.equal((await api(db, '/api/routes')).refresh.news.late, true)
  assert.deepEqual(refreshSummary([]), { buses: null, news: null })
})

test('ranges follow the rule used for the first data set', () => {
  const o = (low, high, source_name, extra) => ({ id: low, service_class: '', price_low_ngn: low, price_high_ngn: high, observed_on: '2027-01-01', source_name, note: '', season: '', ...extra })
  const rows = [o(10000, 20000, 'A'), o(20000, 30000, 'B'), o(30000, 40000, 'C'), o(90000, 90000, 'D', { season: 'festive' }), o(1000, 1000, 'E', { note: 'looks unusually low' }), o(5000, 5000, 'F', { observed_on: '2026-08-01' })]
  // R: quantile(c(10,20,30), .2) = 14 and quantile(c(20,30,40), .8) = 36
  assert.deepEqual(roadRange(rows, '2027-01-02'), { low: 14000, typical: 25000, high: 36000, confidence: 'medium', as_of: '2027-01-01', basis: '3 prices outside the holidays from 3 sources: the range leaves out the most extreme prices at each end.' })
  const guo = (id, p, d) => o(p, p, 'GUO Transport booking search', { id, service_class: 'Luxury, 51 seats', observed_on: d })
  assert.equal(roadRange([guo(1, 9000, '2027-01-01'), guo(2, 12000, '2027-01-02')], '2027-01-02').low, 12000)
  assert.equal(roadRange([], '2027-01-02'), null)
})

test('headlines are sorted by way of travel, topic and city', () => {
  const s = (t) => { const r = sorted(t); return r && [r.mode, r.topic, r.origin, r.destination] }
  assert.deepEqual(s('NRC suspends Warri-Itakpe train service after fresh derailment'), ['train', 'safety', 'QRW', 'ITK'])
  assert.deepEqual(s('Airfares hit N500,000 as Christmas rush begins'), ['air', 'price', null, null])
  assert.deepEqual(s('Gridlock on Lagos-Ibadan Expressway strands travellers'), ['road', 'delay', 'LOS', 'IBA'])
  assert.deepEqual(s('Transport fares rise in Lagos, Abuja, Kano'), ['road', 'price', null, null])
  for (const no of ['NGO trains 200 youths in Kano', 'London train services suspended after attack', 'US airline cancels 400 flights', 'Man Utd sign striker']) assert.equal(s(no), null, no)
})

test('headlines are kept word for word, once each, and never become fares', async (t) => {
  at(t, '2027-01-02T03:00:00Z')
  const item = (title, url, date = 'Fri, 01 Jan 2027 06:00:00 +0000') => `<item><title><![CDATA[${title}]]></title><link>${url}</link><pubDate>${date}</pubDate></item>`
  const feed = `<rss><channel>${item('Lagos &#8211; Onitsha bus fares now N5 &amp; rising', 'https://e.com/1')}${item('Bus fares rise', 'javascript:alert(1)')}${item('Old bus fares story', 'https://e.com/2', 'Fri, 01 Jan 2021 06:00:00 +0000')}${item('Bus fares undated', 'https://e.com/3', 'soon')}</channel></rss>`
  const gdelt = JSON.stringify({ articles: [{ url: 'https://other.ng/x', domain: 'other.ng', seendate: '20270101T120000Z', title: 'Lagos – Onitsha bus fares now N5 & rising' }, { url: 'https://other.ng/y', domain: 'other.ng', seendate: '20270101T120000Z', title: 'Airlines cancel flights , blame weather' }] })
  const db = database(seed())
  const before = all(db, 'SELECT COUNT(*) n FROM fare_observations')[0].n
  await refresh(db, sites({ feed, gdelt, fare: () => new Response('', { status: 500 }) }))
  const { news } = await api(db, '/api/updates')
  assert.deepEqual(news.map((n) => n.title).sort(), ['Airlines cancel flights, blame weather', 'Lagos – Onitsha bus fares now N5 & rising'])
  assert.equal(all(db, 'SELECT COUNT(*) n FROM fare_observations')[0].n, before)
  assert.throws(() => readFeed('<html>Just a moment...</html>', 'x'), /not a news feed/)
  assert.throws(() => readGdelt('Please limit requests to one every 5 seconds'), /Please limit/)
})
