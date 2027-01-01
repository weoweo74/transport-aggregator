import { createMap } from '/map.js'

const $ = (id) => document.getElementById(id)
const naira = (n) => `₦${Number(n).toLocaleString('en-NG')}`
const range = (low, high) => (low === high ? naira(low) : `${naira(low)} to ${naira(high)}`)
const day = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-NG', { day: 'numeric', month: 'long', year: 'numeric' })
const MODE = {
  road: { name: 'Road', icon: 'M5 17V6.5C5 5 6 4 7.500 4h9C18 4 19 5 19 6.500V17zM5 12h14M7.500 17v2.500M16.500 17v2.500M8 14.500h1M15 14.500h1' },
  train: { name: 'Train', icon: 'M6 15V7c0-2 2-3.500 6-3.500S18 5 18 7v8c0 1-1 2-2 2H8c-1 0-2-1-2-2zM6 11h12M12 3.500V11M8.500 17L6 20.500M15.500 17l2.500 3.500M9 14h.5M14.500 14h.5' },
  air: { name: 'Air', icon: 'M12 3c-1 0-1.500 1-1.500 2.500V9.500L3 14v2l7.500-2v4L8 20v1.500l4-1 4 1V20l-2.500-2v-4l7.500 2v-2l-7.500-4.500v-4C13.500 4 13 3 12 3z' },
}
const MODES = ['road', 'train', 'air']
const BEND = { road: -0.12, train: 0.04, air: 0.25 } // keeps the lines of one route apart
// When city labels compete for space on the map, these come first.
const BIG = ['LOS', 'ABV', 'PHC', 'KAN', 'ENU', 'BNI', 'IBA', 'KAD', 'QOW', 'CBQ', 'JOS', 'QRW']
const size = (code) => (BIG.includes(code) ? BIG.indexOf(code) : BIG.length)
const START = 'LOS'
const NATION = [[3.4, 6.5], [8.5, 12], [8.3, 5]] // shown when a place is off the map
const TOPIC = { price: 'prices', availability: 'seats running out', delay: 'delays', safety: 'safety' }

const map = createMap($('map'))
let data
let latest = 0
let mode = 'all' // the Road, Train, Air filter on the list
let here = { view: 'explore', from: START, to: null }

function hours(min) {
  const h = Math.floor(min / 60), m = min % 60
  if (!h) return `${m} min`
  return m ? `${h}h ${m}m` : `${h} ${h === 1 ? 'hour' : 'hours'}`
}

// Build elements with text, never HTML strings, so scraped text cannot inject markup.
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) k === 'style' ? Object.assign(node.style, v) : node.setAttribute(k, v)
  node.append(...children.filter((c) => c !== null && c !== undefined))
  return node
}
function icon(path) {
  const t = document.createElement('template')
  t.innerHTML = `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`
  return t.content.firstChild
}
function link(url, text) {
  return /^https?:\/\//i.test(url ?? '') ? el('a', { href: url, rel: 'noopener nofollow', target: '_blank' }, text) : text
}

async function getJson(url) {
  let res
  try { res = await fetch(url) } catch { throw new Error('You seem to be offline, and this route is not saved on this device.') }
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body.error ?? 'Prices did not load.')
  return { ...body, saved: res.headers.get('X-Saved-Copy') === '1' }
}

const city = (code) => data.cities.find((c) => c.code === code)
const cityName = (code) => city(code)?.name ?? code
const place = (code) => { const c = city(code); return c && Number.isFinite(c.lon) && Number.isFinite(c.lat) ? [c.lon, c.lat] : null }
const covered = (code) => data.fares.some((f) => f.origin === code || f.destination === code)
// A fare works in both directions, so either end of a route can be the start.
const reach = (code) => [...new Set(data.fares.flatMap((f) => (f.origin === code ? [f.destination] : f.destination === code ? [f.origin] : [])))]
const pathFor = (from, to) => (to ? `/${from}-${to}` : from === START ? '/' : `/${from}`).toLowerCase()

// The cheapest way between two cities, using this direction's price where there is one.
function cheapest(from, to, only = 'all') {
  const found = (only === 'all' ? MODES : [only]).map((m) => {
    const rows = data.fares.filter((f) => f.mode === m && ((f.origin === from && f.destination === to) || (f.origin === to && f.destination === from)))
    return rows.find((f) => f.origin === from) ?? rows[0]
  }).filter(Boolean)
  const open = found.filter((f) => f.low_ngn !== null).sort((a, b) => a.low_ngn - b.low_ngn)
  return open[0] ?? found[0] ?? null
}
function totalMinutes(f) {
  if (!f.duration_min) return null
  return f.duration_min + (f.mode === 'air' ? city(f.origin).airport_ground_min + city(f.destination).airport_ground_min : 0)
}

function fill(...nodes) { $('main').replaceChildren(...nodes.filter(Boolean)) }
function heading(text) { return el('h1', { tabindex: '-1' }, text) }
const mapPoint = (code, extra) => ({ at: place(code), name: cityName(code), dot: true, ...extra })

// ---- Everywhere you can go from one city ----
function showExplore({ from }) {
  const places = reach(from).map((code) => ({ code, fare: cheapest(from, code, mode) })).filter((p) => p.fare)
    .sort((a, b) => (a.fare.low_ngn ?? Infinity) - (b.fare.low_ngn ?? Infinity))
  const notices = data.notices ?? []
  const chips = el('div', { class: 'chips', role: 'group', 'aria-label': 'Way to travel' }, ...['all', ...MODES].map((m) => {
    const chip = el('button', { type: 'button', 'aria-pressed': String(m === mode) }, MODE[m]?.name ?? 'All')
    chip.addEventListener('click', () => { mode = m; showExplore(here); $('main').querySelector('[aria-pressed="true"]').focus() })
    return chip
  }))
  const warnings = notices.filter((n) => places.some((p) => p.fare.mode === n.mode)).map((n) => n.text).join(' ')
  const title = places.length ? `${mode === 'all' ? 'Cheapest way' : MODE[mode].name} from ${cityName(from)}` : `No ${mode === 'all' ? '' : `${mode} `}prices from ${cityName(from)} yet`
  $('sample').hidden = !data.fares.some((f) => f.is_sample)
  document.title = `${here.from === START ? '' : `From ${cityName(from)} | `}NaijaFares: road, train and air fares in Nigeria`
  fill(chips, heading(title),
    data.saved ? el('p', { class: 'soft' }, 'You are offline. These are the prices saved on this device.') : null,
    warnings ? el('p', { class: 'soft' }, `These are normal prices. ${warnings}`) : null,
    el('ul', { class: 'rows' }, ...places.map(({ code, fare }) => {
      const minutes = totalMinutes(fare), off = fare.low_ngn === null
      return el('li', {}, el('a', { class: 'row', href: pathFor(from, code) }, icon(MODE[fare.mode].icon),
        el('span', { class: 'row__main' }, el('span', { class: 'row__name' }, cityName(code)),
          el('span', { class: 'row__sub' }, off ? `${MODE[fare.mode].name} suspended` : `${MODE[fare.mode].name}${minutes ? `, about ${hours(minutes)}` : ''}`)),
        el('span', { class: 'row__price' }, off ? '' : 'from', el('b', {}, off ? 'Not running' : naira(fare.low_ngn)))))
    })),
    data.refresh?.buses ? el('p', { class: 'soft' }, freshness(data.refresh.buses, 'GUO bus fares')) : null)

  const drawn = places.filter((p) => place(p.code)), home = place(from)
  map.show({
    fit: home && drawn.length ? [home, ...drawn.map((p) => place(p.code))] : NATION,
    lines: home ? drawn.map((p) => ({ from: home, to: place(p.code), bend: 0 })) : [],
    points: [...(home ? [mapPoint(from, { kind: 'main', pick: () => {} })] : []), ...drawn.sort((a, b) => size(a.code) - size(b.code)).map((p) =>
      mapPoint(p.code, { sub: p.fare.low_ngn === null ? 'not running' : naira(p.fare.low_ngn), pick: () => go(pathFor(from, p.code)) }))],
    caption: home ? 'Lines join cities. They are not exact roads or live positions.' : `${cityName(from)} is off this map.`,
  })
}

// ---- One route, every way to travel it ----
function verdict(open, cheap, fast) {
  if (!open.length) return 'Nothing is running on this route right now'
  const name = MODE[cheap.mode].name, normally = cheap.holiday ? 'normally ' : ''
  if (open.length === 1) return `${name} ${normally}from ${naira(cheap.low_ngn)}`
  if (fast && fast !== cheap) return `${name} is ${normally}cheapest. ${MODE[fast.mode].name} is quickest.`
  return `${name} is ${normally}cheapest${fast ? ' and quickest' : ''}, from ${naira(cheap.low_ngn)}`
}
function holidayText(h) {
  if (!h.low_ngn) return `${h.text} You may pay more than this range.`
  return `${h.text} We found ${h.low_ngn === h.high_ngn ? naira(h.low_ngn) : `${naira(h.low_ngn)} to ${naira(h.high_ngn)}`} for holiday travel on this route.`
}

// Names worth showing. The price files also hold descriptions such as "3 operators".
const isOperator = (name) => name && !/operator|cheapest|named|various|private|unofficial|unlicensed|portals|luxury buses/i.test(name)

function details(route, o) {
  const names = route.observations.filter((x) => x.mode === o.mode && isOperator(x.operator)).map((x) => x.operator)
  const count = (n) => names.filter((x) => x === n).length
  const top = [...new Set(names)].sort((a, b) => count(b) - count(a)).slice(0, 4)
  const line = (text, strong) => el('p', strong ? { class: 'strong' } : {}, text)
  return [
    o.holiday ? line(holidayText(o.holiday), true) : null,
    o.discount ? line(`The lowest price is a discount that ends on ${day(o.discount.until)}. After that it is ${naira(o.discount.then_ngn)}.`, true) : null,
    o.mode === 'air' && o.total_min ? line(`The time includes getting to the airport, check-in and the ride into town. ${hours(o.duration_min)} of it is flying.`) : null,
    o.mode === 'air' ? line('These are the cheapest seats found, so booking late can cost more.') : null,
    top.length ? line(`Operators with prices here: ${top.join(', ')}.`) : null,
    o.other_direction ? line(`Based on ${route.to.name} to ${route.from.name} prices.`) : null,
    o.confidence === 'low' ? line('We found few sources for this one, so treat it as a rough guide.') : null,
    line(`${o.basis ? `${o.basis} ` : ''}Last checked ${day(o.as_of)}.`),
  ].filter(Boolean)
}

function priceRow(o) {
  const note = [o.season === 'festive' ? 'Holiday price, not counted in the range' : null, o.note].filter(Boolean).join('. ')
  return el('li', {},
    el('strong', {}, o.price_low_ngn === o.price_high_ngn ? naira(o.price_low_ngn) : `${naira(o.price_low_ngn)} to ${naira(o.price_high_ngn)}`),
    ` ${[MODE[o.mode].name, o.operator, o.service_class].filter(Boolean).join(', ')}`,
    note ? el('span', { class: 'meta' }, `${note}.`) : null,
    el('span', { class: 'meta' }, `${cityName(o.origin)} to ${cityName(o.destination)}. `, link(o.source_url, o.source_name), `, ${day(o.observed_on)}`))
}

function reportMeta(r) { return el('span', { class: 'meta' }, `${day(r.posted_on)}. `, link(r.url, r.platform)) }

function renderRoute(route) {
  const from = route.from.code, to = route.to.code
  const open = route.options.filter((o) => o.available)
  const cheap = open.reduce((a, b) => (!a || b.low_ngn < a.low_ngn ? b : a), null)
  const timed = open.filter((o) => o.total_min)
  const fast = timed.length > 1 ? timed.reduce((a, b) => (b.total_min < a.total_min ? b : a)) : null
  const max = Math.max(...open.map((o) => o.high_ngn), 1)
  const pct = (n) => `${(n / max) * 100}%`
  let chosen = cheap?.mode ?? null
  $('sample').hidden = !open.some((o) => o.is_sample)
  document.title = `${route.from.name} to ${route.to.name} fares | NaijaFares`

  const cards = open.map((o) => {
    const badge = open.length < 2 ? null : o === cheap && o === fast ? 'Cheapest and quickest' : o === cheap ? 'Cheapest' : o === fast ? 'Quickest' : null
    const head = el('button', { type: 'button', class: 'option__head', 'aria-controls': `more-${o.mode}` },
      el('span', { class: 'option__top' }, icon(MODE[o.mode].icon), MODE[o.mode].name, badge ? el('em', {}, badge) : null,
        o.total_min ? el('time', { datetime: `PT${o.total_min}M` }, `About ${hours(o.total_min)}`) : null),
      el('span', { class: 'price' }, range(o.low_ngn, o.high_ngn)),
      el('span', { class: 'bar', 'aria-hidden': 'true' },
        el('i', { style: { left: pct(o.low_ngn), width: pct(o.high_ngn - o.low_ngn) } }),
        o.typical_ngn ? el('b', { style: { left: pct(o.typical_ngn) } }) : null),
      el('span', { class: 'usual' }, o.typical_ngn ? `${o.mode === 'air' ? 'The cheapest seat is usually around' : 'Usually around'} ${naira(o.typical_ngn)}` : o.discount ? 'Includes a discount' : 'Too few prices for a usual figure'))
    const more = el('div', { class: 'option__more', id: `more-${o.mode}` }, ...details(route, o))
    head.addEventListener('click', () => choose(chosen === o.mode ? null : o.mode))
    return { o, head, more, node: el('div', { class: 'option' }, head, more) }
  })
  function choose(next, keepView = true) {
    chosen = next
    for (const c of cards) { c.head.setAttribute('aria-expanded', String(c.o.mode === chosen)); c.more.hidden = c.o.mode !== chosen }
    drawRoute(from, to, open, chosen, choose, keepView)
  }

  const reports = route.reports.length ? [el('h2', {}, 'What travellers are saying'),
    el('ul', { class: 'list' }, ...route.reports.map((r) => el('li', {}, r.summary, reportMeta(r))))] : []
  const evidence = route.observations.map((o) => priceRow(o))
  fill(
    el('a', { class: 'back', href: pathFor(from) }, icon('M15 5l-7 7 7 7'), `Everywhere from ${route.from.name}`),
    heading(verdict(open, cheap, fast)),
    route.saved ? el('p', { class: 'soft' }, 'You are offline. These are the prices saved on this device.') : null,
    el('div', { class: 'options' }, ...cards.map((c) => c.node),
      ...route.options.filter((o) => !o.available).map((o) => el('p', { class: 'none' }, el('b', {}, `${MODE[o.mode].name}: `), o.reason))),
    open.length ? el('p', { class: 'scale' }, `Each bar runs from ₦0 to ${naira(max)}.${open.some((o) => o.typical_ngn) ? ' The black mark is the usual price.' : ''}`) : null,
    ...reports,
    evidence.length ? el('h2', {}, 'Where these prices come from') : null,
    evidence.length ? el('ul', { class: 'list' }, ...evidence.slice(0, 5)) : null,
    evidence.length > 5 ? el('details', {}, el('summary', {}, `Show ${evidence.length - 5} more`), el('ul', { class: 'list' }, ...evidence.slice(5))) : null)
  choose(chosen, false)
}

function drawRoute(from, to, open, chosen, choose, keepView) {
  const a = place(from), b = place(to)
  const others = reach(from).filter((c) => c !== to && place(c)).sort((x, y) => size(x) - size(y))
  const ends = [from, to].filter(place).map((c) => mapPoint(c, { kind: 'main', pick: () => go(pathFor(c)) }))
  const lines = a && b ? open.map((o) => ({ from: a, to: b, bend: BEND[o.mode], mode: o.mode, chosen: o.mode === chosen })) : []
  const prices = [...lines].sort((x, y) => y.chosen - x.chosen).map((l) => ({ line: l, name: MODE[l.mode].name, kind: l.chosen ? 'chosen' : '',
    sub: `from ${naira(open.find((o) => o.mode === l.mode).low_ngn)}`, pick: () => choose(l.mode) }))
  map.show({
    fit: a && b ? [a, b] : NATION, lines,
    points: [...ends, ...prices, ...others.map((c) => mapPoint(c, { kind: 'far', pick: () => go(pathFor(from, c)) }))],
    caption: a && b ? 'Lines join cities. They are not exact roads or live positions.' : `${cityName(a ? to : from)} is off this map.`,
  }, keepView)
}

async function showRoute({ from, to }) {
  const mine = latest
  fill(heading(`${cityName(from)} to ${cityName(to)}`), el('p', { class: 'quiet' }, 'Loading prices…'))
  drawRoute(from, to, [], null, () => {}, false)
  try {
    const route = await getJson(`/api/route?from=${from}&to=${to}`)
    if (mine === latest) { renderRoute(route); announce() }
  } catch (err) {
    if (mine === latest) showError(err.message, render)
  }
}

// ---- What is going on ----
// Says plainly when the data is old, rather than letting it pass for fresh.
function freshness(r, what) {
  if (!r) return null
  const on = r.last_ok && day(new Date(Date.parse(r.last_ok) + 3600e3).toISOString().slice(0, 10))
  if (!on) return `We could not check ${what} yet.`
  return r.failed || r.late ? `Our latest check of ${what} did not work. The last good one was on ${on}.` : `We last checked ${what} on ${on}.`
}
function updateItems(u) {
  const pair = (r) => `${cityName(r.origin)} to ${cityName(r.destination)}`
  const item = (r, head, text, meta) => ({ cities: [r.origin, r.destination].filter(Boolean), icon: MODE[r.mode]?.icon ?? NEWS, head, text, meta })
  const plain = (text) => el('span', { class: 'meta' }, text)
  return [
    ...u.notices.map((n) => item(n, `${MODE[n.mode].name} fares`, n.text, null)),
    ...u.suspended.map((r) => item(r, `${pair(r)}: ${r.mode} suspended`, r.text, plain(`Last checked ${day(r.as_of)}.`))),
    ...u.discounts.map((r) => item(r, `${pair(r)}: ${r.mode} from ${naira(r.low_ngn)}`, `This discount ends on ${day(r.until)}. After that the lowest price is ${naira(r.then_ngn)}.`, plain(`Last checked ${day(r.as_of)}.`))),
    ...(u.news ?? []).map((n) => item(n, n.title, null, el('span', { class: 'meta' }, `${day(n.published_on)}. `, link(n.url, n.source)))),
    ...u.reports.map((r) => item(r, `${r.origin && r.destination ? pair(r) : r.origin || r.destination ? cityName(r.origin ?? r.destination) : 'Nationwide'}: ${TOPIC[r.topic] ?? r.topic ?? 'news'}`, r.summary, reportMeta(r))),
  ]
}
const NEWS = 'M4 5h13v14H6c-1.100 0-2-.9-2-2zM17 9h3v8c0 1.100-.9 2-2 2M7.500 9h6M7.500 12.500h6M7.500 16h4'

async function showUpdates() {
  const mine = latest
  document.title = 'Travel updates | NaijaFares'
  $('sample').hidden = true
  fill(heading('Travel updates'), el('p', { class: 'quiet' }, 'Loading updates…'))
  let items, saved, checked
  try {
    const body = await getJson('/api/updates')
    items = updateItems(body)
    saved = body.saved
    const r = body.refresh ?? {}
    checked = [freshness(r.buses, 'GUO bus fares'), freshness(r.news, 'the news'), r.by_hand ? `Air and train fares are checked by hand, last on ${day(r.by_hand)}.` : null].filter(Boolean).join(' ')
  } catch (err) {
    if (mine === latest) showError(err.message, render)
    return
  }
  if (mine !== latest) return
  const codes = [...new Set(items.flatMap((i) => i.cities))].filter(place).sort((a, b) => size(a) - size(b))
  function filter(code, keepView = true) {
    const shown = items.filter((i) => !code || i.cities.includes(code))
    const all = el('button', { type: 'button', class: 'outline' }, 'Show all cities')
    all.addEventListener('click', () => { filter(null); $('main').querySelector('h1').focus() })
    fill(heading(code ? `Travel updates for ${cityName(code)}` : 'Travel updates'),
      el('p', { class: 'soft' }, `${saved ? 'You are offline, so these may be old. ' : ''}From fares we checked, news headlines and traveller posts. These are not live.`),
      checked ? el('p', { class: 'soft' }, checked) : null,
      code ? all : null,
      el('ul', { class: 'rows' }, ...shown.map((i) => el('li', {}, el('div', { class: 'update row' }, icon(i.icon), el('div', {}, el('strong', {}, i.head), i.text ?? '', i.meta))))),
      shown.length ? null : el('p', {}, 'Nothing to report right now.'),
      el('p', { class: 'soft' }, 'Headlines are the publishers’ own words. Some were found through ', link('https://www.gdeltproject.org/', 'the GDELT Project'), '.'))
    $('status').textContent = code ? `${shown.length} updates for ${cityName(code)}` : ''
    map.show({
      fit: codes.length > 1 ? codes.map(place) : NATION, lines: [], tabStops: true,
      points: codes.map((c) => { const n = items.filter((i) => i.cities.includes(c)).length; return mapPoint(c, { kind: c === code ? 'main' : '', sub: `${n} ${n === 1 ? 'update' : 'updates'}`, pick: () => filter(c === code ? null : c) }) }),
      caption: 'Tap a city to see its updates.',
    }, keepView)
  }
  filter(null, false)
  announce()
}

// ---- Choosing a city ----
function choosing(field) {
  latest++
  document.body.classList.add('choosing')
  const { from, to } = here
  const options = (field === 'from' ? data.cities.map((c) => c.code).filter(covered) : reach(from)).sort((a, b) => cityName(a).localeCompare(cityName(b)))
  const pathTo = (code) => (field === 'to' ? pathFor(from, code) : pathFor(code, to && reach(code).includes(to) ? to : null))
  const input = el('input', { type: 'text', placeholder: 'Type a city', autocomplete: 'off', enterkeyhint: 'go' })
  const cancel = el('button', { type: 'button', class: 'plain' }, 'Cancel')
  const list = el('ul', { class: 'rows' })
  const close = () => { render(); $(field).focus() }
  let found = options
  const update = () => {
    found = options.filter((c) => cityName(c).toLowerCase().includes(input.value.trim().toLowerCase()))
    list.replaceChildren(...found.map((code) => {
      const fare = field === 'to' ? cheapest(from, code) : null
      return el('li', {}, el('a', { class: 'row', href: pathTo(code) }, el('span', { class: 'row__main row__name' }, cityName(code)),
        fare ? el('span', { class: 'soft' }, fare.low_ngn === null ? 'not running' : `from ${naira(fare.low_ngn)}`) : null))
    }), ...(found.length ? [] : [el('li', {}, el('p', { class: 'none' }, field === 'to' ? `We have no prices from ${cityName(from)} to that city yet.` : 'We do not cover that city yet.'))]))
  }
  input.addEventListener('input', update)
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') close()
    if (e.key === 'Enter' && found.length && input.value.trim()) go(pathTo(found[0]))
  })
  cancel.addEventListener('click', close)
  update()
  fill(el('div', { class: 'find' }, el('label', {}, field === 'from' ? 'Leaving from' : `Going to, from ${cityName(from)}`, input), cancel), list)
  scrollTo(0, 0)
  $('panel').scrollTo(0, 0)
  input.focus()
}

// ---- Moving around. Every view has its own address, so Back and sharing work. ----
function readPath() {
  const path = location.pathname.replace(/\/$/, '').toUpperCase()
  if (path === '/UPDATES') return { view: 'updates' }
  const m = path.match(/^\/([A-Z]{3})(?:-([A-Z]{3}))?$/)
  if (m && covered(m[1])) return m[2] && reach(m[1]).includes(m[2]) ? { view: 'route', from: m[1], to: m[2] } : { view: 'explore', from: m[1], to: null }
  return { view: 'explore', from: START, to: null }
}
let farePath = '/'
function render() {
  latest++ // a slow answer for a page the person has left is ignored
  document.body.classList.remove('choosing')
  const next = readPath()
  const updates = next.view === 'updates'
  here = updates ? { ...here, view: 'updates' } : next
  if (!updates) farePath = location.pathname
  $('nav-fares').href = farePath
  for (const [id, on] of [['nav-fares', !updates], ['nav-updates', updates]]) on ? $(id).setAttribute('aria-current', 'page') : $(id).removeAttribute('aria-current')
  $('ask').hidden = updates
  $('from').querySelector('b').textContent = cityName(here.from)
  $('to').querySelector('b').textContent = here.to ? cityName(here.to) : 'Where to?'
  $('to').querySelector('b').classList.toggle('empty', !here.to)
  $('swap').hidden = !here.to
  if (updates) return showUpdates()
  return here.view === 'route' ? showRoute(here) : showExplore(here)
}
// Keyboard and screen reader users land on the new heading after moving.
let moved = false
function announce() { if (moved) $('main').querySelector('h1')?.focus({ preventScroll: true }) }
function go(path) {
  moved = true
  if (path !== location.pathname) history.pushState(null, '', path)
  render()
  scrollTo(0, 0)
  $('panel').scrollTo(0, 0)
  announce()
}

function showError(message, retry) {
  const button = el('button', { class: 'solid', type: 'button' }, 'Try again')
  button.addEventListener('click', retry)
  fill(heading('No prices to show'), el('p', { class: 'soft' }, message), button)
}

async function start() {
  map.show({ fit: NATION, lines: [], points: [], caption: '' })
  try { data = await getJson('/api/routes') } catch (err) { return showError(err.message, start) }
  if (!data.fares.length) return showError('The price list is empty.', start)
  render()
}

$('from').addEventListener('click', () => data?.fares.length && choosing('from'))
$('to').addEventListener('click', () => data?.fares.length && choosing('to'))
$('swap').addEventListener('click', () => go(pathFor(here.to, here.from)))
document.addEventListener('click', (e) => {
  const a = e.target.closest('a')
  if (!a || !data?.fares.length || a.origin !== location.origin || a.target || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
  e.preventDefault()
  go(a.pathname)
})
addEventListener('popstate', () => data?.fares.length && render())

// Installing as an app.
let installEvent
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvent = e; $('install').hidden = false })
$('install').addEventListener('click', async () => { $('install').hidden = true; await installEvent.prompt() })
if (/iPhone|iPad/.test(navigator.userAgent) && !navigator.standalone) $('install-ios').hidden = false
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js')

start()
