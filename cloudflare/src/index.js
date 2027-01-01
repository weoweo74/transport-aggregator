// The API behind the website. Two read-only endpoints:
//   GET /api/routes                    cities and every route that has a price
//   GET /api/route?from=LOS&to=ABV     one route: ranges, evidence, traveller reports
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
      return json({ error: 'There is nothing at this address.' }, 404)
    } catch (err) {
      console.error(err)
      return json({ error: 'The price database did not answer. Try again in a minute.' }, 500)
    }
  },
}

async function listRoutes(db) {
  const [cities, fares] = await db.batch([
    db.prepare('SELECT code, name FROM cities ORDER BY name'),
    db.prepare('SELECT origin, destination, mode, low_ngn, high_ngn, as_of, is_sample FROM fare_ranges ORDER BY origin, destination, low_ngn'),
  ])
  return { cities: cities.results, fares: fares.results }
}

async function oneRoute(db, params) {
  const from = (params.get('from') ?? '').toUpperCase()
  const to = (params.get('to') ?? '').toUpperCase()
  if (from === to) return json({ error: 'Choose two different cities.' }, 400)

  const pair = '((origin = ?1 AND destination = ?2) OR (origin = ?2 AND destination = ?1))'
  const [cities, ranges, observations, reports] = await db.batch([
    db.prepare('SELECT * FROM cities WHERE code IN (?1, ?2)').bind(from, to),
    db.prepare(`SELECT * FROM fare_ranges WHERE ${pair}`).bind(from, to),
    db.prepare(`SELECT * FROM fare_observations WHERE ${pair} ORDER BY observed_on DESC, id LIMIT 40`).bind(from, to),
    // Reports about this route first, then general ones about modes that serve it.
    db.prepare(`SELECT * FROM traveller_reports
                WHERE ${pair}
                   OR (origin IS NULL AND destination IS NULL AND (mode IS NULL OR mode IN (SELECT mode FROM fare_ranges WHERE ${pair})))
                ORDER BY origin IS NULL, posted_on DESC, id LIMIT 12`).bind(from, to),
  ])
  const city = Object.fromEntries(cities.results.map((c) => [c.code, c]))
  if (!city[from] || !city[to]) return json({ error: 'We do not cover one of those cities.' }, 404)

  const options = MODES.map((mode) => {
    const rows = ranges.results.filter((r) => r.mode === mode)
    // Prefer a price for this direction. Otherwise use the return direction and say so.
    const exact = rows.find((r) => r.origin === from)
    const r = exact ?? rows[0]
    if (!r) {
      const noAirport = mode === 'air' ? [city[from], city[to]].find((c) => !c.has_airport) : null
      return { mode, available: false, reason: noAirport ? `${noAirport.name} has no airport.` : `We have no ${mode} price for this route yet.` }
    }
    const ground = mode === 'air' ? city[from].airport_ground_min + city[to].airport_ground_min : 0
    return {
      mode, available: true,
      low_ngn: r.low_ngn, typical_ngn: r.typical_ngn, high_ngn: r.high_ngn,
      duration_min: r.duration_min,
      total_min: r.duration_min === null ? null : r.duration_min + ground,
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
