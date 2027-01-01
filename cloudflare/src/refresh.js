// The daily refresh. Cloudflare runs it every three hours (see "triggers" in
// wrangler.jsonc). Each run looks up a few bus routes that have not been checked
// today, so the whole list is covered daily without hurrying GUO's website.
//
// Left out on purpose, because their terms do not allow it: Google News feeds
// (personal use only) and Telegram channels (no automated collection).

export const lagosDay = (offset = 0) => new Date(Date.now() + 3600e3 + offset * 86400e3).toISOString().slice(0, 10) // Nigeria is always UTC+1

const AGENT = 'NaijaFares/1.0 (+https://naijafares.izehieghogho.workers.dev)'
const ROUTES_PER_RUN = 10
const DAYS_AHEAD = 14 // far enough out to be an ordinary fare

// ---- GUO Transport, through the same search a visitor uses ----
const GUO = 'https://www.guotransport.com'
const GUO_SOURCE = 'GUO Transport booking search'
// Departure terminal: its number on GUO's site, then the name the answer must carry.
const TERMINALS = {
  LOS: ['84', 'JIBOWU'], ABV: ['3', 'UTAKO'], PHC: ['29', 'PORT HARCOURT'], ENU: ['12', 'ENUGU'], QOW: ['28', 'OWERRI'],
  ONI: ['25', 'ONITSHA'], BNI: ['106', 'BENIN'], ABB: ['79', 'ASABA'], ABA: ['1', 'ABA'], QUO: ['113', 'UYO'],
}
const STOPS = {
  LOS: ['164', 'LAGOS - JIBOWU'], ABV: ['162', 'ABUJA - UTAKO'], PHC: ['19', 'PORT HARCOURT'], ENU: ['9', 'ENUGU'], QOW: ['18', 'OWERRI'],
  ONI: ['16', 'ONITSHA'], BNI: ['128', 'BENIN'], ABB: ['28', 'ASABA'], ABA: ['1', 'ABA'], QUO: ['202', 'UYO'], QRW: ['34', 'WARRI'], IBA: ['22', 'IBADAN'],
}
export const GUO_ROUTES = Object.entries({
  LOS: 'ABA QUO ONI ABB BNI ENU ABV QOW PHC', ABV: 'LOS ABA QUO ONI ABB BNI ENU QOW PHC IBA',
  BNI: 'LOS ABA QUO ONI ABB ENU ABV QOW PHC QRW', QUO: 'LOS ONI ABB BNI ENU ABV QOW',
  PHC: 'LOS ABV', ENU: 'LOS BNI ABV', QOW: 'LOS BNI ABV', ONI: 'LOS BNI ABV', ABB: 'LOS BNI ABV', ABA: 'LOS',
}).flatMap(([from, list]) => list.split(' ').map((to) => [from, to]))

const pause = (ms) => new Promise((done) => setTimeout(done, ms))

async function guoSession(get) {
  const jar = new Map()
  const keep = (res) => { for (const c of res.headers.getSetCookie()) { const [pair] = c.split(';'); jar.set(pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)) } }
  const cookies = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ')
  const page = await get(`${GUO}/booking`, { headers: { 'User-Agent': AGENT }, signal: AbortSignal.timeout(20000) })
  await page.body?.cancel()
  if (!page.ok) throw new Error(`booking page answered ${page.status}`)
  keep(page)
  if (!jar.has('XSRF-TOKEN')) throw new Error('booking page gave no session')
  return async (from, to, date) => {
    const res = await get(`${GUO}/itinerary`, {
      method: 'POST', signal: AbortSignal.timeout(20000),
      headers: { 'User-Agent': AGENT, 'Content-Type': 'application/json', Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest', Cookie: cookies(), 'X-XSRF-TOKEN': decodeURIComponent(jar.get('XSRF-TOKEN')) },
      body: JSON.stringify({ one_way: true, selectedTerminal: TERMINALS[from][0], selectedDestination: STOPS[to][0], selectedTripDate: date, selectedReturnTerminal: null, selectedReturnDestination: null, selectedReturnTripDate: null, isInterRoute: false, tripType: 1 }),
    })
    if (!res.ok) throw new Error(`search answered ${res.status}`)
    keep(res)
    return readGuo(await res.json(), from, to, date)
  }
}

// Turns one answer into prices. Throws if the answer is not for the route and day
// asked, because GUO could renumber its terminals without telling anyone.
export function readGuo(body, from, to, date) {
  if (!body?.schedule) return [] // no bus that day
  if (body.customerDestination !== STOPS[to][1]) throw new Error(`asked for ${STOPS[to][1]}, got ${body.customerDestination}`)
  if (!Array.isArray(body.schedule.BusList)) throw new Error('the answer has no bus list')
  const prices = new Map()
  for (const bus of body.schedule.BusList) {
    if (bus.Loading_Office !== TERMINALS[from][1] || !String(bus.Trip_Date).startsWith(date)) throw new Error('the answer is for another terminal or day')
    const fare = Number(bus.FareAmount)
    if (!Number.isInteger(fare) || fare <= 0) throw new Error(`unreadable fare "${bus.FareAmount}"`)
    const name = String(bus.VehicleGroupTag_Name).toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase())
    const vehicle = `${name}, ${Number(bus.NOfPassengers)} seats`
    const seen = prices.get(vehicle)
    prices.set(vehicle, seen ? [Math.min(seen[0], fare), Math.max(seen[1], fare)] : [fare, fare])
  }
  return [...prices].map(([vehicle, [low, high]]) => ({ vehicle, low, high }))
}

const shortDay = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })

async function refreshGuo(db, get, wait) {
  const today = lagosDay()
  const [checks, notices] = await db.batch([
    db.prepare('SELECT origin, destination, checked_on FROM route_checks'),
    db.prepare("SELECT until FROM notices WHERE mode = 'road'"),
  ])
  const last = new Map(checks.results.map((c) => [`${c.origin}-${c.destination}`, c.checked_on]))
  const when = ([a, b]) => last.get(`${a}-${b}`) ?? ''
  const due = GUO_ROUTES.filter((r) => when(r) < today).sort((a, b) => when(a).localeCompare(when(b))).slice(0, ROUTES_PER_RUN)
  if (!due.length) return null // today's list is done

  // During a holiday rush, look past it, so a holiday fare never enters the normal range.
  const rushEnds = notices.results[0]?.until ?? ''
  let travel = lagosDay(DAYS_AHEAD)
  if (travel <= rushEnds) travel = new Date(Date.parse(`${rushEnds}T12:00:00Z`) + 86400e3).toISOString().slice(0, 10)

  const search = await guoSession(get)
  let done = 0, held = 0, missed = 0, inARow = 0, why = ''
  for (const [from, to] of due) {
    let found
    try {
      found = await search(from, to, travel)
      inARow = 0
    } catch (err) {
      why = err.message
      missed++
      if (++inARow === 3) break // the site is having trouble, so leave it alone until the next run
      continue
    } finally { await wait(1000) }
    held += await savePrices(db, from, to, found, today, travel)
    done++
  }
  if (!done) throw new Error(why)
  return `${done} routes checked${missed ? `, ${missed} failed (${why})` : ''}${held ? `, ${held} odd prices held back` : ''}`
}

async function savePrices(db, from, to, found, today, travel) {
  const [known] = await db.batch([db.prepare("SELECT low_ngn, high_ngn FROM current_ranges WHERE origin = ?1 AND destination = ?2 AND mode = 'road' AND is_sample = 0").bind(from, to)])
  const range = known.results[0]
  // A price far outside what is known is more likely a mistake than a fare.
  const sane = found.filter((p) => p.low >= 1000 && p.high <= 500000 && (!range || (p.low >= range.low_ngn / 3 && p.high <= range.high_ngn * 3)))
  const note = `Travel ${shortDay(travel)}`
  const same = "origin = ?1 AND destination = ?2 AND mode = 'road' AND source_name = ?3 AND service_class = ?4 AND price_low_ngn = ?5 AND price_high_ngn = ?6 AND first_seen IS NOT NULL"
  // Same price as last time: move its date forward. New price: add a row, so the history stays.
  const isLatest = `id = (SELECT id FROM fare_observations WHERE origin = ?1 AND destination = ?2 AND mode = 'road' AND source_name = ?3 AND service_class = ?4 ORDER BY observed_on DESC, id DESC LIMIT 1)`
  await db.batch([
    ...sane.flatMap((p) => [
      db.prepare(`UPDATE OR IGNORE fare_observations SET observed_on = ?7, note = ?8 WHERE ${same} AND ${isLatest}`).bind(from, to, GUO_SOURCE, p.vehicle, p.low, p.high, today, note),
      db.prepare(`INSERT INTO fare_observations (origin, destination, mode, operator, service_class, price_low_ngn, price_high_ngn, observed_on, source_type, source_name, source_url, note, season, first_seen)
                  SELECT ?1, ?2, 'road', 'GUO Transport', ?4, ?5, ?6, ?7, 'operator', ?3, '${GUO}/booking', ?8, 'current listing', ?7
                  WHERE NOT EXISTS (SELECT 1 FROM fare_observations WHERE ${same} AND observed_on = ?7) ON CONFLICT DO NOTHING`).bind(from, to, GUO_SOURCE, p.vehicle, p.low, p.high, today, note),
    ]),
    db.prepare('INSERT INTO route_checks (origin, destination, checked_on) VALUES (?1, ?2, ?3) ON CONFLICT DO UPDATE SET checked_on = excluded.checked_on').bind(from, to, today),
  ])
  if (sane.length) await recalculate(db, from, to)
  return found.length - sane.length
}

// The same rule as build_fares.R: quantiles match R's default type 7.
const quantile = (sorted, q) => { const at = (sorted.length - 1) * q, i = Math.floor(at); return sorted[i] + (at - i) * ((sorted[i + 1] ?? sorted[i]) - sorted[i]) }
const numbers = (rows, f) => rows.map(f).sort((a, b) => a - b)
const round500 = (n) => Math.round(n / 500) * 500

export function roadRange(rows, today) {
  const ago = (days) => new Date(Date.parse(`${today}T12:00:00Z`) - days * 86400e3).toISOString().slice(0, 10)
  const ordinary = rows.filter((r) => r.season !== 'festive' && r.observed_on >= ago(120) && !/looks unusually low|Far above the/.test(r.note))
  // One vote per GUO vehicle, its newest price, so daily checks do not drown out the other sources.
  const newest = new Map()
  const used = []
  for (const r of ordinary.sort((a, b) => b.observed_on.localeCompare(a.observed_on) || b.id - a.id)) {
    if (r.source_name === GUO_SOURCE) { if (newest.has(r.service_class)) continue; newest.set(r.service_class, r) }
    used.push(r)
  }
  if (!used.length) return null
  const n = used.length, sources = new Set(used.map((r) => r.source_name)).size, many = n >= 3
  const lows = numbers(used, (r) => r.price_low_ngn), highs = numbers(used, (r) => r.price_high_ngn)
  const fresh = used[0].observed_on
  return {
    low: round500(many ? quantile(lows, 0.2) : lows[0]),
    typical: many ? round500(quantile(numbers(used, (r) => (r.price_low_ngn + r.price_high_ngn) / 2), 0.5)) : null,
    high: round500(many ? quantile(highs, 0.8) : highs.at(-1)),
    confidence: sources >= 3 && n >= 5 && fresh >= ago(30) ? 'high' : sources >= 2 && many ? 'medium' : 'low',
    as_of: fresh,
    basis: `${n} price${n > 1 ? 's' : ''} outside the holidays from ${sources} source${sources > 1 ? 's' : ''}: ${many ? 'the range leaves out the most extreme prices at each end' : 'lowest and highest price found; too few prices for a typical figure'}.`,
  }
}

async function recalculate(db, from, to) {
  const [rows] = await db.batch([db.prepare("SELECT id, service_class, price_low_ngn, price_high_ngn, observed_on, source_name, note, season FROM fare_observations WHERE origin = ?1 AND destination = ?2 AND mode = 'road'").bind(from, to)])
  const r = roadRange(rows.results, lagosDay())
  if (!r) return
  await db.batch([db.prepare(`INSERT OR REPLACE INTO fare_live (origin, destination, mode, low_ngn, typical_ngn, high_ngn, confidence, as_of, basis)
                              VALUES (?1, ?2, 'road', ?3, ?4, ?5, ?6, ?7, ?8)`).bind(from, to, r.low, r.typical, r.high, r.confidence, r.as_of, r.basis)])
}

// ---- News headlines ----
const FEEDS = {
  'Daily Trust': 'https://dailytrust.com/feed/',
  Nairametrics: 'https://nairametrics.com/feed/',
  Vanguard: 'https://www.vanguardngr.com/feed/',
}
const GDELT = `https://api.gdeltproject.org/api/v2/doc/doc?query=${encodeURIComponent('("transport fare" OR "transport fares" OR "bus fares" OR airfare OR "train service" OR "flight delays") sourcecountry:NI')}&mode=artlist&format=json&timespan=3d&maxrecords=50&sort=datedesc`

const TRAVEL = [
  ['train', /\btrain (services?|fares?|derail\w*|passengers?|stations?|tickets?|attack|crash|rides?|operations)\b|\brail(way|ways)?\b|\bNRC\b|\b(Ibadan|Kaduna|Itakpe|Warri|Lagos|Abuja) train\b/i],
  ['air', /\b(air ?fares?|airlines?|flights?|airports?|aviation|air passengers?|air travel(lers?)?|Air Peace|Ibom Air|Arik|United Nigeria|Enugu Air|FAAN|plane crash)\b/i],
  ['road', /\b(bus(es)?|transport fares?|transporters?|motor ?parks?|highways?|expressways?|road (crash|accident|travel\w*)|FRSC|NURTW|commuters?|interstate)\b/i],
]
const TOPICS = [
  ['safety', /\b(crash\w*|derail\w*|kidnap\w*|abduct\w*|attack\w*|accidents?|ambush\w*|robber\w*|bandits?|collision|collide\w*|killed|kills?|dead|dies?)\b/i],
  ['price', /\b(fares?|air ?fares?|ticket prices?|prices?|tickets?|hikes?|slash\w*|discounts?)\b/i],
  ['delay', /\b(delay\w*|cancel\w*|strand\w*|disrupt\w*|suspen\w*|shut\w*|clos(es?|ed|ure)|resum\w*|strikes?|reschedul\w*|gridlock|diver(t|ts|ted|sion))\b/i],
]
const ABROAD = /\b(UK|US|USA|U\.S|London|Britain|British|America\w*|India\w*|China|Chinese|Ghana\w*|Kenya\w*|South Africa\w*|Russia\w*|Ukraine|Iran\w*|Israel\w*|Spain|Spanish|France|French|German\w*|Turk\w+|Dubai|Saudi|Pakistan\w*|Egypt\w*|Canad\w+|Japan\w*|Brazil\w*)\b/

// Decides what a headline is about, or returns null when it is not travel news from Nigeria.
export function sortHeadline(title, cities) {
  const mode = TRAVEL.find(([, r]) => r.test(title))?.[0]
  const topic = TOPICS.find(([, r]) => r.test(title))?.[0]
  if (!mode || !topic) return null
  const found = cities.filter((c) => !c.overseas).map((c) => ({ code: c.code, at: title.search(new RegExp(`\\b${c.name.replace(' City', '')}\\b`, 'i')) }))
    .filter((c) => c.at >= 0).sort((a, b) => a.at - b.at)
  if (ABROAD.test(title) && !found.length && !/Nigeria/i.test(title)) return null
  const named = found.length <= 2 ? found : [] // a list of places is not a route
  return { mode, topic, origin: named[0]?.code ?? null, destination: named[1]?.code ?? null }
}

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
const clean = (s) => s.replace(/^\s*<!\[CDATA\[|\]\]>\s*$/g, '').replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (all, d, h, n) => {
  const code = d ? Number(d) : h ? parseInt(h, 16) : null
  return code ? (code <= 0x10ffff ? String.fromCodePoint(code) : '') : NAMED[n.toLowerCase()] ?? all
}).replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()

export function readFeed(xml, source) {
  if (!/<rss[\s>]/i.test(xml)) throw new Error('the answer is not a news feed')
  return [...xml.matchAll(/<item[\s>][\s\S]*?<\/item>/gi)].map(([item]) => {
    const tag = (name) => clean(item.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, 'i'))?.[1] ?? '')
    return { source, title: tag('title'), url: tag('link'), at: Date.parse(tag('pubDate')) }
  })
}
export function readGdelt(text) {
  let body
  try { body = JSON.parse(text) } catch { throw new Error(text.slice(0, 80)) } // its rate limit answer is plain text
  return (body.articles ?? []).map((a) => ({
    source: String(a.domain).replace(/^www\./, ''), url: a.url, title: clean(String(a.title)).replace(/ ([,.:;?!%’])/g, '$1'),
    at: Date.parse(String(a.seendate).replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, '$1-$2-$3T$4:$5:$6Z')),
  }))
}

async function fetchText(get, url) {
  const res = await get(url, { headers: { 'User-Agent': AGENT }, signal: AbortSignal.timeout(20000) })
  if (!res.ok) throw new Error(`answered ${res.status}`)
  return res.text()
}

async function saveNews(db, items) {
  const [cities] = await db.batch([db.prepare('SELECT code, name, overseas FROM cities')])
  const now = Date.now()
  const rows = items.filter((i) => i.title && i.title.length <= 250 && /^https?:\/\//i.test(i.url) && i.at <= now + 3600e3 && i.at > now - 14 * 86400e3)
    .map((i) => ({ ...i, ...(sortHeadline(i.title, cities.results) ?? { mode: null }) })).filter((i) => i.mode)
  const day = (ms) => new Date(ms + 3600e3).toISOString().slice(0, 10)
  const result = rows.length ? await db.batch(rows.map((i) => db.prepare(`INSERT INTO news_items (published_on, source, url, title, title_key, mode, topic, origin, destination)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9) ON CONFLICT DO NOTHING RETURNING id`)
    .bind(day(i.at), i.source, i.url, i.title, i.title.toLowerCase().replace(/[^a-z0-9]/g, ''), i.mode, i.topic, i.origin, i.destination))) : []
  return `${items.length} headlines read, ${result.filter((r) => r.results.length).length} new about travel`
}

// ---- Running it ----
export async function refresh(db, { get = fetch, wait = pause } = {}) {
  const jobs = {
    guo: () => refreshGuo(db, get, wait),
    ...Object.fromEntries(Object.entries(FEEDS).map(([name, url]) => [name, async () => saveNews(db, readFeed(await fetchText(get, url), name))])),
    gdelt: async () => saveNews(db, readGdelt(await fetchText(get, GDELT))),
  }
  const report = {}
  // One after another, and each on its own, so one broken source never stops the rest.
  for (const [source, job] of Object.entries(jobs)) {
    let ok = 1, note
    try { note = await job() } catch (err) { ok = 0; note = String(err?.message ?? err).slice(0, 200) }
    if (note === null) continue
    report[source] = { ok, note }
    const now = new Date().toISOString()
    await db.batch([db.prepare(`INSERT INTO refresh_status (source, last_try, last_ok, ok, note) VALUES (?1, ?2, CASE WHEN ?3 = 1 THEN ?2 END, ?3, ?4)
      ON CONFLICT DO UPDATE SET last_try = excluded.last_try, last_ok = COALESCE(excluded.last_ok, last_ok), ok = excluded.ok, note = excluded.note`).bind(source, now, ok, note)])
  }
  console.log(JSON.stringify({ refresh: report }))
  await db.batch([db.prepare('DELETE FROM news_items WHERE published_on < ?1').bind(lagosDay(-90))])
  return report
}

// What the site says about freshness. "late" means the newest good run is too old
// to call daily, which also covers the refresh not running at all.
export function refreshSummary(rows) {
  const group = (list) => {
    if (!list.length) return null
    const good = list.map((r) => r.last_ok).filter(Boolean).sort().at(-1) ?? null
    return { last_ok: good, last_try: list.map((r) => r.last_try).sort().at(-1), late: !good || Date.now() - Date.parse(good) > 36 * 3600e3, failed: list.every((r) => !r.ok) }
  }
  return { buses: group(rows.filter((r) => r.source === 'guo')), news: group(rows.filter((r) => r.source !== 'guo')) }
}
