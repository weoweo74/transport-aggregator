const $ = (id) => document.getElementById(id)
const naira = (n) => `₦${Number(n).toLocaleString('en-NG')}`
const TOP = 11 // other routes shown before the person asks for all
const day = (iso) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-NG', { day: 'numeric', month: 'long', year: 'numeric' })
const MODE = {
  road: { name: 'Road', time: (o) => `About ${hours(o.total_min)} on the road`, icon: 'M5 17V6.5C5 5 6 4 7.500 4h9C18 4 19 5 19 6.500V17zM5 12h14M7.500 17v2.500M16.500 17v2.500M8 14.500h1M15 14.500h1' },
  train: { name: 'Train', time: (o) => `About ${hours(o.total_min)} on the train`, icon: 'M6 15V7c0-2 2-3.500 6-3.500S18 5 18 7v8c0 1-1 2-2 2H8c-1 0-2-1-2-2zM6 11h12M12 3.500V11M8.500 17L6 20.500M15.500 17l2.500 3.500M9 14h.5M14.500 14h.5' },
  air: { name: 'Air', time: (o) => `About ${hours(o.total_min)} door to door, ${hours(o.duration_min)} of it flying`, icon: 'M12 3c-1 0-1.500 1-1.500 2.500V9.500L3 14v2l7.500-2v4L8 20v1.500l4-1 4 1V20l-2.500-2v-4l7.500 2v-2l-7.500-4.500v-4C13.500 4 13 3 12 3z' },
}
let data
let latest = 0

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

// A fare works in both directions, so either end of a route can be the start.
const neighbours = (code) => new Set(data.fares.flatMap((f) => (f.origin === code ? [f.destination] : f.destination === code ? [f.origin] : [])))
const cityName = (code) => data.cities.find((c) => c.code === code)?.name ?? code

function fill(select, codes, chosen) {
  select.replaceChildren(...data.cities.filter((c) => codes.has(c.code)).map((c) => el('option', { value: c.code }, c.name)))
  select.value = codes.has(chosen) ? chosen : select.options[0]?.value
}
function setCities(from, to) {
  fill($('from'), new Set(data.fares.flatMap((f) => [f.origin, f.destination])), from)
  fill($('to'), neighbours($('from').value), to)
}
const pathFor = (from, to) => `/${from}-${to}`.toLowerCase()
function fromPath() {
  const m = location.pathname.match(/^\/([a-z]{3})-([a-z]{3})$/i)
  return m ? [m[1].toUpperCase(), m[2].toUpperCase()] : ['LOS', 'ABV']
}

function summary(route, open) {
  if (open.length < 2) return open.length ? `We only have ${MODE[open[0].mode].name.toLowerCase()} prices for this route so far.` : 'No prices for this route right now.'
  const cheap = open.reduce((a, b) => (b.low_ngn < a.low_ngn ? b : a))
  const timed = open.filter((o) => o.total_min)
  const text = `${MODE[cheap.mode].name} is ${cheap.holiday ? 'normally ' : ''}cheapest, from ${naira(cheap.low_ngn)}.`
  if (timed.length < 2) return text
  const fast = timed.reduce((a, b) => (b.total_min < a.total_min ? b : a))
  return fast === cheap ? `${text} It is also the quickest.` : `${text} ${MODE[fast.mode].name} is quickest, about ${hours(fast.total_min)} in all.`
}

function holidayText(h) {
  if (!h.low_ngn) return `${h.text} You may pay more than this range.`
  return `${h.text} We found ${h.low_ngn === h.high_ngn ? naira(h.low_ngn) : `${naira(h.low_ngn)} to ${naira(h.high_ngn)}`} for holiday travel on this route.`
}

function modeRow(route, o, max) {
  const m = MODE[o.mode]
  const title = el('h3', {}, icon(m.icon), m.name)
  if (!o.available) return el('li', { class: 'mode mode--none' }, title, el('p', {}, o.reason))
  const pct = (n) => `${(n / max) * 100}%`
  const range = o.low_ngn === o.high_ngn ? naira(o.low_ngn) : `${naira(o.low_ngn)} to ${naira(o.high_ngn)}`
  const notes = [
    o.discount ? `The lowest price is a discount that ends on ${day(o.discount.until)}. After that it is ${naira(o.discount.then_ngn)}.` : null,
    o.typical_ngn ? `${o.mode === 'air' ? 'The cheapest seat is usually around' : 'Usually around'} ${naira(o.typical_ngn)}.` : null,
    o.mode === 'air' ? 'These are the cheapest seats found, so booking late can cost more.' : null,
    o.other_direction ? `Based on ${route.to.name} to ${route.from.name} prices.` : null,
    o.confidence === 'low' ? 'We found few sources for this one, so treat it as a rough guide.' : null,
  ].filter(Boolean).join(' ')
  return el('li', { class: 'mode' }, title, el('div', {},
    el('p', { class: 'price' }, range),
    o.total_min ? el('p', { class: 'time' }, m.time(o)) : null,
    el('div', { class: 'bar', 'aria-hidden': 'true' },
      el('i', { style: { left: pct(o.low_ngn), width: pct(o.high_ngn - o.low_ngn) } }),
      o.typical_ngn ? el('b', { style: { left: pct(o.typical_ngn) } }) : null),
    o.holiday ? el('p', { class: 'holiday' }, holidayText(o.holiday)) : null,
    notes ? el('p', { class: 'detail' }, notes) : null,
    o.basis ? el('p', { class: 'detail' }, `${o.basis} Last checked ${day(o.as_of)}.`) : null))
}

function priceRow(o) {
  const note = [o.season === 'festive' ? 'Holiday price, not counted in the range' : null, o.note].filter(Boolean).join('. ')
  return el('li', {},
    el('strong', {}, o.price_low_ngn === o.price_high_ngn ? naira(o.price_low_ngn) : `${naira(o.price_low_ngn)} to ${naira(o.price_high_ngn)}`),
    ` ${[MODE[o.mode].name, o.operator, o.service_class].filter(Boolean).join(', ')}`,
    note ? el('span', { class: 'meta' }, `${note}.`) : null,
    el('span', { class: 'meta' }, `${cityName(o.origin)} to ${cityName(o.destination)}. `, link(o.source_url, o.source_name), `, ${day(o.observed_on)}`))
}

function render(route) {
  const open = route.options.filter((o) => o.available)
  const max = Math.max(...open.map((o) => o.high_ngn), 1)
  const sample = open.some((o) => o.is_sample)
  $('sample').hidden = !sample
  document.title = `${route.from.name} to ${route.to.name} fares | NaijaFares`
  const parts = [
    el('h1', {}, `${route.from.name} to ${route.to.name}`),
    el('p', { class: 'lead' }, summary(route, open)),
    route.saved ? el('p', { class: 'lead' }, 'You are offline. These are the prices saved on this device.') : null,
    el('ul', { class: 'modes' }, ...route.options.map((o) => modeRow(route, o, max))),
    open.length ? el('p', { class: 'scale' }, `Each bar runs from ₦0 to ${naira(max)}.${open.some((o) => o.typical_ngn) ? ' The black mark is the usual price.' : ''}`) : null,
  ]
  if (route.reports.length) parts.push(el('div', { class: 'block' }, el('h2', {}, 'What travellers are saying'),
    el('ul', { class: 'list' }, ...route.reports.map((r) => el('li', {}, r.summary,
      el('span', { class: 'meta' }, [r.mode && MODE[r.mode].name, r.topic].filter(Boolean).join(', '), r.mode || r.topic ? '. ' : '', link(r.url, r.platform), `, ${day(r.posted_on)}`))))))
  if (route.observations.length) {
    const rows = route.observations.map((o) => priceRow(o))
    const block = el('div', { class: 'block' }, el('h2', {}, 'Where these prices come from'), el('ul', { class: 'list' }, ...rows.slice(0, 5)))
    if (rows.length > 5) block.append(el('details', {}, el('summary', {}, `Show ${rows.length - 5} more`), el('ul', { class: 'list' }, ...rows.slice(5))))
    parts.push(block)
  }
  $('main').replaceChildren(...parts.filter(Boolean))
}

function renderRoutes(from, to) {
  const best = new Map()
  const near = (f) => (f.origin === from || f.destination === from) * 2 + (f.origin === to || f.destination === to) // routes touching these cities first
  for (const f of data.fares) {
    const key = [f.origin, f.destination].sort().join()
    if (key === [from, to].sort().join()) continue
    if (f.low_ngn === null) { if (!best.has(key)) best.set(key, f); continue }
    if (!best.has(key) || best.get(key).low_ngn === null || f.low_ngn < best.get(key).low_ngn) best.set(key, f)
  }
  const links = [...best.values()].sort((a, b) => near(b) - near(a)).map((f) => el('li', {}, el('a', { href: pathFor(f.origin, f.destination) },
    el('span', {}, `${cityName(f.origin)} to ${cityName(f.destination)}`), el('span', {}, f.low_ngn === null ? 'not running' : `from ${naira(f.low_ngn)}`))))
  $('routes').replaceChildren(...links.slice(0, TOP))
  $('more-routes').replaceChildren(...links.slice(TOP))
  $('more').hidden = links.length <= TOP
  $('others').hidden = best.size === 0
}

function showError(message, retry) {
  const button = el('button', { class: 'retry', type: 'button' }, 'Try again')
  button.addEventListener('click', retry)
  $('main').replaceChildren(el('h1', {}, 'No prices to show'), el('p', { class: 'lead' }, message), button)
}

async function show(from, to, push) {
  setCities(from, to)
  from = $('from').value
  to = $('to').value
  if (push) history.pushState(null, '', pathFor(from, to))
  renderRoutes(from, to)
  const mine = ++latest // ignore a slow answer for a route the person has already left
  try {
    const route = await getJson(`/api/route?from=${from}&to=${to}`)
    if (mine === latest) render(route)
  } catch (err) {
    if (mine === latest) showError(err.message, () => show(from, to, false))
  }
}

async function start() {
  try { data = await getJson('/api/routes') } catch (err) { return showError(err.message, start) }
  if (!data.fares.length) return showError('The price list is empty.', start)
  await show(...fromPath(), false)
}

$('from').addEventListener('change', () => show($('from').value, $('to').value, true))
$('to').addEventListener('change', () => show($('from').value, $('to').value, true))
$('swap').addEventListener('click', () => data?.fares.length && show($('to').value, $('from').value, true))
$('search').addEventListener('submit', (e) => e.preventDefault())
$('others').addEventListener('click', (e) => {
  const a = e.target.closest('a')
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey) return
  e.preventDefault()
  show(...a.pathname.slice(1).toUpperCase().split('-'), true)
  scrollTo(0, 0)
})
addEventListener('popstate', () => data?.fares.length && show(...fromPath(), false))

// Installing as an app.
let installEvent
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvent = e; $('install').hidden = false })
$('install').addEventListener('click', async () => { $('install').hidden = true; await installEvent.prompt() })
if (/iPhone|iPad/.test(navigator.userAgent) && !navigator.standalone) $('install-ios').hidden = false
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js')

start()
