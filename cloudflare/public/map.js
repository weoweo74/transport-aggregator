// Draws Nigeria, the cities and the lines between them. There is no map service
// behind it: outlines are in map-data.js and city positions come from the API.
import { NIGERIA, NEIGHBOURS } from '/map-data.js'

const SVG = 'http://www.w3.org/2000/svg'
const SQUEEZE = 0.988 // a degree of longitude is this much of a degree of latitude at 9° north
const GAP = 12 // between a dot and its label
const clamp = (n, a, b) => Math.min(b, Math.max(a, n))

// Put each label beside its dot where it fits. One that fits nowhere is left out
// until the person zooms in; its dot still works.
function placeLabels(points, width, height, blocked) {
  const taken = [...blocked], placed = []
  const overlap = (a, b) => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3]
  const dots = points.filter((p) => p.dot)
  for (const p of points) {
    const { x, y, w, h } = p
    const spots = [[x + GAP, y - h / 2], [x - GAP - w, y - h / 2], [x - w / 2, y - GAP - h], [x - w / 2, y + GAP],
      [x + 9, y - 9 - h], [x + 9, y + 9], [x - 9 - w, y - 9 - h], [x - 9 - w, y + 9]]
    const spot = spots.find(([left, top]) => {
      const box = [left, top, w, h]
      return left >= 4 && top >= 4 && left + w <= width - 4 && top + h <= height - 4
        && !taken.some((t) => overlap(box, t)) && !dots.some((d) => d !== p && overlap(box, [d.x - 7, d.y - 7, 14, 14]))
    })
    if (!spot) continue
    taken.push([spot[0] - 3, spot[1] - 3, w + 6, h + 6])
    placed.push({ ...p, left: Math.round(spot[0]), top: Math.round(spot[1]) })
  }
  return placed
}

// A scene is { fit, points, lines }:
//   fit     positions that must be in view
//   points  { at, name, sub, kind: 'main' | 'far' | '', dot, pick }, most important first
//   lines   { from, to, bend, style: 'net' | 'other' | 'road' | 'train' | 'air' }
export function createMap(root) {
  const svg = root.querySelector('svg'), layer = root.querySelector('.map__labels'), caption = root.querySelector('.map__caption')
  const buttons = root.querySelector('.map__zoom')
  let scene = null, zoom = 1, dx = 0, dy = 0, dragged = false
  const pointers = new Map()
  const ruler = document.createElement('canvas').getContext('2d')

  const shape = (d, name) => {
    const path = document.createElementNS(SVG, 'path')
    path.setAttribute('d', d)
    path.setAttribute('class', name)
    return path
  }

  function draw() {
    const width = root.clientWidth, height = root.clientHeight
    if (!scene || !width || !height) return
    const small = width < 560
    const left = small ? 46 : 130, right = small ? 88 : 130, top = small ? 34 : 90, foot = small ? 64 : 90
    const xs = scene.fit.map((p) => p[0] * SQUEEZE), ys = scene.fit.map((p) => -p[1])
    const box = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
    const scale = zoom * Math.min((width - left - right) / Math.max(box[1] - box[0], 1.2), (height - top - foot) / Math.max(box[3] - box[2], 1.2), small ? 75 : 112)
    const at = ([lon, lat]) => [
      Math.round(((width + left - right) / 2 + (lon * SQUEEZE - (box[0] + box[1]) / 2) * scale + dx) * 10) / 10,
      Math.round(((height + top - foot) / 2 + (-lat - (box[2] + box[3]) / 2) * scale + dy) * 10) / 10]
    const ring = (points) => `M${points.map((p) => at(p).join(' ')).join('L')}Z`
    const middle = (l) => {
      const a = at(l.from), b = at(l.to)
      return [(a[0] + b[0]) / 2 + (b[1] - a[1]) * l.bend, (a[1] + b[1]) / 2 - (b[0] - a[0]) * l.bend]
    }
    const curve = (l) => `M${at(l.from).join(' ')}Q${middle(l).join(' ')} ${at(l.to).join(' ')}`

    const parts = [shape(NEIGHBOURS.map(ring).join(''), 'near'), shape(ring(NIGERIA), 'land')]
    // The chosen line goes last, so it sits on top. It is two strokes: black under yellow.
    for (const l of [...scene.lines].sort((a, b) => Boolean(a.chosen) - Boolean(b.chosen))) {
      if (l.chosen) parts.push(shape(curve(l), 'casing'))
      parts.push(shape(curve(l), l.chosen ? `line line--${l.mode}` : l.mode ? 'line--other' : 'line--net'))
    }
    svg.replaceChildren(...parts)

    const measure = (text, weight) => { ruler.font = `${weight} 13px Familjen, system-ui, sans-serif`; return ruler.measureText(text).width }
    const points = scene.points.map((p) => {
      let [x, y] = p.at ? at(p.at) : middle({ ...p.line, bend: p.line.bend / 2 })
      return { ...p, x, y, w: Math.ceil(Math.max(measure(p.name, 400), p.sub ? measure(p.sub, 700) : 0)) + 18, h: p.sub ? 36 : 26 }
    })
    const labels = placeLabels(points, width, height, [
      [buttons.offsetLeft - 6, 0, buttons.offsetWidth + 18, buttons.offsetTop + buttons.offsetHeight + 6],
      [0, height - caption.offsetHeight - 2, caption.offsetWidth + 4, caption.offsetHeight + 2]])
    const named = new Set(labels.map((l) => l.name))
    const button = (p, name) => {
      const node = document.createElement('button')
      node.type = 'button'
      node.className = name
      node.addEventListener('click', () => { if (!dragged) p.pick() })
      return node
    }
    layer.replaceChildren(
      ...points.filter((p) => p.dot).map((p) => {
        const node = button(p, `dot dot--${p.kind || 'city'}`)
        node.setAttribute('aria-label', [p.name, p.sub].filter(Boolean).join(', '))
        Object.assign(node.style, { left: `${p.x}px`, top: `${p.y}px` })
        // The list beside the map has the same links, so Tab only stops here when it is the only way in.
        node.tabIndex = scene.tabStops && !named.has(p.name) ? 0 : -1
        if (named.has(p.name)) node.setAttribute('aria-hidden', 'true')
        return node
      }),
      ...labels.map((p) => {
        const node = button(p, `tag tag--${p.kind || 'city'}`)
        Object.assign(node.style, { left: `${p.left}px`, top: `${p.top}px`, width: `${p.w}px`, height: `${p.h}px` })
        node.tabIndex = scene.tabStops ? 0 : -1
        node.append(p.name)
        if (p.sub) { const b = document.createElement('strong'); b.textContent = p.sub; node.append(b) }
        return node
      }))
    // At the starting size a finger still scrolls the page; once zoomed in it moves the map.
    root.classList.toggle('map--free', zoom > 1)
  }

  // Zoom about a point, given from the middle of the map.
  function zoomBy(k, x = 0, y = 0) {
    const next = clamp(zoom * k, 0.6, 8), r = next / zoom
    dx = x - (x - dx) * r
    dy = y - (y - dy) * r
    zoom = next
    draw()
  }
  const fromMiddle = (x, y) => { const b = root.getBoundingClientRect(); return [x - b.left - b.width / 2, y - b.top - b.height / 2] }
  buttons.children[0].addEventListener('click', () => zoomBy(1.6))
  buttons.children[1].addEventListener('click', () => zoomBy(1 / 1.6))
  root.addEventListener('wheel', (e) => {
    if (root.clientWidth < 560) return
    e.preventDefault()
    zoomBy(Math.exp(-clamp(e.deltaY, -60, 60) / 200), ...fromMiddle(e.clientX, e.clientY))
  }, { passive: false })

  root.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.map__zoom')) return
    if (!pointers.size) dragged = false
    pointers.set(e.pointerId, [e.clientX, e.clientY])
  })
  addEventListener('pointermove', (e) => {
    const was = pointers.get(e.pointerId)
    if (!was) return
    const now = [e.clientX, e.clientY]
    if (!dragged && Math.hypot(now[0] - was[0], now[1] - was[1]) < 6) return // a tap that wobbles is still a tap
    dragged = true
    const other = [...pointers].find(([id]) => id !== e.pointerId)?.[1]
    pointers.set(e.pointerId, now)
    if (other) {
      const gap = (p) => Math.max(20, Math.hypot(p[0] - other[0], p[1] - other[1]))
      return zoomBy(gap(now) / gap(was), ...fromMiddle((now[0] + other[0]) / 2, (now[1] + other[1]) / 2))
    }
    dx += now[0] - was[0]
    dy += now[1] - was[1]
    draw()
  })
  for (const end of ['pointerup', 'pointercancel']) addEventListener(end, (e) => pointers.delete(e.pointerId))

  new ResizeObserver(draw).observe(root)
  document.fonts?.ready.then(draw)
  return {
    show(next, keepView) {
      scene = next
      caption.textContent = next.caption
      if (!keepView) { zoom = 1; dx = 0; dy = 0 }
      draw()
    },
  }
}
