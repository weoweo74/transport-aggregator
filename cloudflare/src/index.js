import { lagosDay, refresh, refreshSummary } from './refresh.js'

// The API behind the website. Three read-only endpoints:
//   GET /api/routes                    cities and every route that has a price
//   GET /api/route?from=LOS&to=ABV     one route: ranges, evidence, traveller reports
//   GET /api/updates                   what is going on: warnings, discounts, suspensions, headlines, reports
// The daily refresh in refresh.js runs on a timer and cannot be started from the web.
const MODES = ['road', 'train', 'air']

const json = (body, status = 200) => Response.json(body, {
  status,
  headers: { 'Cache-Control': status === 200 ? 'public, max-age=300' : 'no-store', 'X-Content-Type-Options': 'nosniff' },
})

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (request.method !== 'GET' && request.method !== 'HEAD') return json({ error: 'Only GET is supported.' }, 405)
    try {
      if (url.pathname === '/api/routes') return json(await listRoutes(env.DB))
      if (url.pathname === '/api/route') return await oneRoute(env.DB, url.searchParams)
      if (url.pathname === '/api/updates') return json(await listUpdates(env.DB))
      return json({ error: 'There is nothing at this address.' }, 404)
    } catch (err) {
      console.error(err)
      return json({ error: 'The price database did not answer. Try again in a minute.' }, 500)
    }
  },
  async scheduled(_event, env) { await refresh(env.DB) },
}

const lagosToday = () => lagosDay()

async function listRoutes(db) {
  const [cities, fares, notices, status] = await db.batch([
    db.prepare('SELECT code, name, lat, lon, airport_ground_min FROM cities ORDER BY name'),
    db.prepare('SELECT origin, destination, mode, low_ngn, low_until, low_after_ngn, duration_min, is_sample FROM current_ranges ORDER BY origin, destination, low_ngn'),
    db.prepare('SELECT mode, until, text FROM notices'),
    db.prepare('SELECT * FROM refresh_status'),
  ])
  const today = lagosToday()
  return { refresh: refreshSummary(status.results), cities: cities.results, notices: notices.results.filter((n) => today <= n.until), fares: fares.results.map(({ low_until, low_after_ngn, ...f }) => ({ ...f, low_ngn: low_until && today > low_until ? low_after_ngn : f.low_ngn })) }
}

async function listUpdates(db) {
  const today = lagosToday()
  const [notices, services, reports, news, status, byHand] = await db.batch([
    db.prepare('SELECT mode, until, text FROM notices WHERE until >= ?1').bind(today),
    db.prepare('SELECT * FROM current_ranges WHERE low_ngn IS NULL OR low_until >= ?1 ORDER BY origin, destination').bind(today),
    db.prepare('SELECT * FROM traveller_reports ORDER BY posted_on DESC, id LIMIT 40'),
    db.prepare('SELECT published_on, source, url, title, mode, topic, origin, destination FROM news_items WHERE published_on >= ?1 ORDER BY published_on DESC, id DESC LIMIT 40').bind(lagosDay(-21)),
    db.prepare('SELECT * FROM refresh_status'),
    db.prepare("SELECT MAX(as_of) AS as_of FROM current_ranges WHERE mode <> 'road'"),
  ])
  // Both directions of a service usually change together, so each pair is listed once.
  const once = new Map()
  for (const r of services.results) {
    const key = [r.mode, ...[r.origin, r.destination].sort()].join()
    if (!once.has(key)) once.set(key, r)
  }
  const service = (r) => ({ mode: r.mode, origin: r.origin, destination: r.destination, as_of: r.as_of })
  return {
    notices: notices.results,
    suspended: [...once.values()].filter((r) => r.low_ngn === null).map((r) => ({ ...service(r), text: r.basis })),
    discounts: [...once.values()].filter((r) => r.low_ngn !== null).map((r) => ({ ...service(r), low_ngn: r.low_ngn, until: r.low_until, then_ngn: r.low_after_ngn })),
    reports: reports.results,
    news: news.results,
    refresh: { ...refreshSummary(status.results), by_hand: byHand.results[0]?.as_of ?? null },
  }
}

async function oneRoute(db, params) {
  const from = (params.get('from') ?? '').toUpperCase()
  const to = (params.get('to') ?? '').toUpperCase()
  if (from === to) return json({ error: 'Choose two different cities.' }, 400)

  const pair = '((origin = ?1 AND destination = ?2) OR (origin = ?2 AND destination = ?1))'
  const [cities, ranges, observations, reports, peaks, notices] = await db.batch([
    db.prepare('SELECT * FROM cities WHERE code IN (?1, ?2)').bind(from, to),
    db.prepare(`SELECT * FROM current_ranges WHERE ${pair}`).bind(from, to),
    db.prepare(`SELECT * FROM fare_observations WHERE ${pair} ORDER BY observed_on DESC, id LIMIT 60`).bind(from, to),
    // Reports about this route first, then those about one of its cities, then general
    // ones. A report naming any other city is left out, as is a mode the route lacks.
    db.prepare(`SELECT * FROM traveller_reports
                WHERE COALESCE(origin, ?1) IN (?1, ?2) AND COALESCE(destination, ?2) IN (?1, ?2)
                  AND (mode IS NULL OR mode IN (SELECT mode FROM current_ranges WHERE ${pair}))
                ORDER BY (origin IS NULL) + (destination IS NULL), posted_on DESC, id LIMIT 8`).bind(from, to),
    db.prepare('SELECT * FROM fare_peaks WHERE origin = ?1 AND destination = ?2').bind(from, to),
    db.prepare('SELECT * FROM notices'),
  ])
  const today = lagosToday()
  const city = Object.fromEntries(cities.results.map((c) => [c.code, c]))
  if (!city[from] || !city[to]) return json({ error: 'We do not cover one of those cities.' }, 404)

  const modes = city[from].overseas || city[to].overseas ? ['air'] : MODES
  const options = modes.map((mode) => {
    const rows = ranges.results.filter((r) => r.mode === mode)
    // Prefer a price for this direction. Otherwise use the return direction and say so.
    const exact = rows.find((r) => r.origin === from)
    const r = exact ?? rows[0]
    if (!r) {
      const noAirport = mode === 'air' ? [city[from], city[to]].find((c) => !c.has_airport) : null
      return { mode, available: false, reason: noAirport ? `${noAirport.name} has no airport.` : `We have no ${mode} price for this route yet.` }
    }
    if (r.low_ngn === null) return { mode, available: false, reason: r.basis }
    // While a discount runs, the usual full price would mislead, so it is left out.
    const discounted = r.low_until !== null && today <= r.low_until
    // Holiday prices count only for the direction asked, since the rush runs one way.
    const notice = notices.results.find((n) => n.mode === mode && today <= n.until)
    const peak = peaks.results.find((p) => p.mode === mode)
    const ground = mode === 'air' ? city[from].airport_ground_min + city[to].airport_ground_min : 0
    return {
      mode, available: true,
      low_ngn: r.low_until && !discounted ? r.low_after_ngn : r.low_ngn,
      typical_ngn: discounted ? null : r.typical_ngn, high_ngn: r.high_ngn,
      duration_min: r.duration_min,
      total_min: r.duration_min === null ? null : r.duration_min + ground,
      discount: discounted ? { until: r.low_until, then_ngn: r.low_after_ngn } : null,
      holiday: notice ? { text: notice.text, low_ngn: peak?.low_ngn ?? null, high_ngn: peak?.high_ngn ?? null } : null,
      confidence: r.confidence, as_of: r.as_of, basis: r.basis,
      is_sample: r.is_sample === 1, other_direction: !exact,
    }
  })
  return json({
    from: { code: from, name: city[from].name },
    to: { code: to, name: city[to].name },
    options, observations: observations.results, reports: reports.results,
  })
}
