import { plan, outlines } from './data/geometry.ts'
import type { Point } from './data/geometry.ts'
import { getPlace, door, places } from './data/places.ts'
import type { Place } from './data/places.ts'
import type { Route } from './navigation.ts'
import { project } from './render.ts'
import type { Camera, Layer, XY } from './render.ts'

type Ctx = CanvasRenderingContext2D
export const amber = '#ff9b50'
export type Content = {
  floor: number
  all: boolean
  selected?: Place
  start?: Place
  end?: Place
  route: Route | null
  traveller?: Point
  done?: boolean
}
const icons: Record<string, string> = {
  stairs: 'M2 19h5v-5h5V9h5V4h5 M3 11l7-7m0 0H5m5 0v5',
  library: 'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14',
}
const paths = new Map(Object.entries(icons).map(([k, v]) => [k, new Path2D(v)]))
const circle = (c: Ctx, x: number, y: number, r: number, fill: string) => {
  c.beginPath()
  c.arc(x, y, r, 0, Math.PI * 2)
  c.fillStyle = fill
  c.fill()
}
function shadow(c: Ctx, size: number, dy = 2) {
  c.shadowColor = '#000000a6'
  c.shadowBlur = size
  c.shadowOffsetY = dy
}
function text(c: Ctx, s: string, x: number, y: number, size: number, color = '#f7f7f7', weight = 580) {
  c.save()
  shadow(c, 4, 1)
  c.fillStyle = color
  c.font = weight + ' ' + size + 'px Inter, sans-serif'
  c.textAlign = 'center'
  c.textBaseline = 'middle'
  c.fillText(s, x, y)
  c.restore()
}
function icon(c: Ctx, kind: string, x: number, y: number, size: number, badge = false) {
  if (kind === 'wc') {
    text(c, 'WC', x, y, size * 0.76, '#e1e2e4', 660)
    return
  }
  const path = paths.get(kind)
  if (!path) return
  c.save()
  if (badge) {
    c.fillStyle = '#35363ae6'
    const a = size * 0.81
    c.beginPath()
    c.roundRect(x - a, y - a, 2 * a, 2 * a, a * 0.56)
    c.fill()
  }
  c.translate(x - size / 2, y - size / 2)
  c.scale(size / 24, size / 24)
  c.strokeStyle = '#f6f6f6'
  c.lineJoin = 'round'
  c.lineCap = 'round'
  c.lineWidth = 2
  c.stroke(path)
  c.restore()
}
function pin(c: Ctx, o: XY, scale: number) {
  c.save()
  c.translate(o.x, o.y)
  c.scale(scale, scale)
  shadow(c, 7, 3)
  c.beginPath()
  c.moveTo(0, 0)
  c.bezierCurveTo(-3, -1, -17, -17, -17, -27)
  c.arc(0, -27, 17, Math.PI, 0)
  c.bezierCurveTo(17, -17, 3, -1, 0, 0)
  c.fillStyle = amber
  c.fill()
  c.shadowColor = 'transparent'
  c.strokeStyle = '#ffc48f'
  c.lineWidth = 1
  c.stroke()
  circle(c, 0, -27, 6.6, '#361c0a')
  c.restore()
}
function polyline(c: Ctx, points: XY[], width: number, alpha: number) {
  if (points.length < 2) return
  c.save()
  c.globalAlpha *= alpha
  c.lineCap = 'round'
  c.lineJoin = 'round'
  const path = new Path2D()
  path.moveTo(points[0].x, points[0].y)
  for (let i = 1; i < points.length - 1; i++) {
    path.lineTo(points[i].x, points[i].y)
  }
  path.lineTo(points.at(-1)!.x, points.at(-1)!.y)
  shadow(c, 5, 2)
  c.lineWidth = width + 2.6
  c.strokeStyle = '#683513'
  c.stroke(path)
  c.shadowColor = 'transparent'
  c.lineWidth = width
  c.strokeStyle = amber
  c.stroke(path)
  c.strokeStyle = '#944815'
  c.lineWidth = 1.6
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i],
      b = points[i + 1],
      d = Math.hypot(a.x - b.x, a.y - b.y)
    if (d < 48) continue
    const n = Math.max(1, Math.floor(d / 74))
    for (let j = 0; j < n; j++) {
      c.save()
      c.translate(a.x, a.y)
      c.rotate(Math.atan2(b.y - a.y, b.x - a.x))
      c.translate((d * (j + 0.5)) / n, 0)
      const w = width * 0.32
      c.beginPath()
      c.moveTo(-w * 0.8, -w)
      c.lineTo(w * 0.4, 0)
      c.lineTo(-w * 0.8, w)
      c.stroke()
      c.restore()
    }
  }
  c.restore()
}
function badge(c: Ctx, o: XY, caption: string, bright = false, size = 13) {
  c.save()
  c.font = '670 ' + size + 'px Inter, sans-serif'
  const half = c.measureText(caption).width / 2 + 7
  c.fillStyle = bright ? '#462a18' : '#1f2022'
  c.strokeStyle = bright ? '#d17c3e' : '#65676b'
  c.beginPath()
  c.roundRect(o.x - half, o.y - size * 0.84, half * 2, size * 1.68, 7)
  c.fill()
  c.lineWidth = 0.8
  c.stroke()
  text(c, caption, o.x, o.y, size, bright ? '#ffbf90' : '#f6f6f6', 660)
  c.restore()
}
const center = (r: number[][]) => ({
  x: (Math.max(...r.map((p) => p[0])) + Math.min(...r.map((p) => p[0]))) * 0.5,
  z: (Math.max(...r.map((p) => p[1])) + Math.min(...r.map((p) => p[1]))) * 0.5,
})
function simplify(a: XY[]) {
  const p: XY[] = []
  for (const q of a) {
    if (p.length > 1) {
      const b = p.at(-1)!,
        c = p.at(-2)!
      const cross = (b.x - c.x) * (q.y - b.y) - (b.y - c.y) * (q.x - b.x)
      if (Math.abs(cross) < 0.00001) p.pop()
    }
    p.push(q)
  }
  return p
}
export function overlay(
  c: Ctx,
  v: Camera,
  layers: Layer[],
  state: Content,
  w: number,
  h: number,
  panel: number,
) {
  c.clearRect(0, 0, w, h)
  const compact = w < 720
  const { floor, all, route, selected, end, start, traveller } = state
  const active = selected || end
  const size = Math.max(10.2, Math.min(v.scale * 0.65 + 8.9, compact ? 14 : 16))
  const markers = new Map<string, XY>()
  for (const layer of layers) {
    const f = layer.f
    const pos = (p: Point, elevation = 0) => project(v, p.x, p.z, layer.y + elevation)
    c.save()
    c.globalAlpha = layer.alpha
    const from = route?.edges[0].a || start
    const to = route?.edges.at(-1)?.b || active
    const width = all ? 3.7 : Math.max(4.3, Math.min(7.7, v.scale * 1.33))
    const blocked: { x: number; y: number; w: number; h: number }[] = []
    const reserve = (p: XY, r: number, t: number) => blocked.push({ ...p, w: r, h: t })
    const free = (o: XY, r: number, t: number) =>
      o.x > r &&
      o.x < w - r &&
      o.y > t + (compact && h >= 515 ? 105 : 65) &&
      o.y < h - t - (compact ? panel + 8 : 12) &&
      !blocked.some((b) => Math.abs(o.x - b.x) < b.w + r && Math.abs(o.y - b.y) < b.h + t)
    if (from?.f === f) reserve(pos(from), 34, 28)
    if (to?.f === f) reserve(pos(to), 33, 44)
    if (route) {
      let points: XY[] = []
      const flush = () => {
        polyline(c, simplify(points), width, 1)
        points = []
      }
      const jumps: { o: XY; label: string }[] = []
      for (const e of route.edges) {
        if (e.a.f === f && e.b.f === f) {
          if (!points.length) points.push(pos(e.a, 0.19))
          points.push(pos(e.b, 0.19))
          const a = pos(e.a),
            b = pos(e.b)
          reserve(
            { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 },
            Math.abs(a.x - b.x) / 2 + 4,
            Math.abs(a.y - b.y) / 2 + 4,
          )
        } else {
          flush()
          if (e.a.f !== e.b.f && (e.a.f === f || e.b.f === f)) {
            const a = e.a.f === f ? e.a : e.b
            const o = pos(a, 0.19)
            circle(c, o.x, o.y, width, amber)
            if (!all) {
              const direction = a.f === e.a.f ? (e.b.f > e.a.f ? '↑ ' : '↓ ') + e.b.f : 'с ' + e.a.f
              const prior = jumps.find((j) => Math.hypot(j.o.x - o.x, j.o.y - o.y) < 20)
              if (prior) prior.label += ' ' + direction
              else jumps.push({ o, label: direction })
            }
          }
        }
      }
      flush()
      for (const { o, label } of jumps) {
        reserve(o, 23, 27)
        badge(c, { x: o.x, y: o.y - 22 }, label, true, 12)
      }
    }
    if (!all && f === floor) {
      const rows = places.filter((p) => p.f === f)
      const score = (r: Place) =>
        r.refs.length * 10 + (r.kind === 'room' ? 0 : 2) + (r.ids.length ? 5 : 0)
      rows.sort((a, b) => score(b) - score(a))
      for (const p of rows) {
        if (active?.id === p.id || start?.id === p.id) continue
        const o = pos(p, 0.6)
        const key = p.kind === 'wc' || (p.kind === 'library' && v.scale > 2.65)
        if (v.scale < 2.45 && p.kind === 'wc') continue
        if (v.scale < 1.3 && !p.refs.length) continue
        const width = p.num!.length * size * 0.29
        if (!free(o, width + 3, key ? 11 : 8.5)) continue
        const both = key && v.scale > 6
        if (key) {
          icon(c, p.kind, o.x, o.y - (both ? 6 : 0), Math.max(14, size * 1.18), p.kind === 'library')
          if (both) text(c, p.num!, o.x, o.y + 14, size - 1)
        } else {
          text(
            c,
            p.num!,
            o.x,
            o.y,
            size,
            p.ids.length ? '#f8f8fa' : '#c3c4ca',
            p.refs.length ? 680 : 570,
          )
        }
        markers.set(p.id, o)
        reserve(o, width + 3, both ? 18 : 9)
      }
      if (v.scale >= 2.4)
        for (const r of plan(f).steps) {
          const o = pos({ ...center(r[0]), f }, 0.6)
          if (!free(o, 10, 10)) continue
          icon(c, 'stairs', o.x, o.y, Math.min(18, Math.max(12, v.scale * 3.1)), true)
          reserve(o, 12, 12)
        }
      if (f <= 4 && v.scale > 1.3) {
        const labels: [number, number, string][] = [
          [-80, -25, 'ЛЕВОЕ КРЫЛО'],
          [80, -25, 'ПРАВОЕ КРЫЛО'],
          [0, 53, 'ЦЕНТР'],
        ]
        for (const [x, z, id] of labels) {
          const o = project(v, x, z)
          if (
            !free(o, compact ? 36 : 55, 14) ||
            (compact && Math.abs(v.yaw) > 1 && Math.abs(v.yaw) < 2)
          )
            continue
          c.save()
          c.letterSpacing = compact ? '1px' : '1.55px'
          text(c, id, o.x, o.y, compact ? 9 : 10.7, '#a4a6aa', 580)
          c.restore()
        }
      }
    }
    if (all) {
      const ps = outlines(f).map(([x, z]) => project(v, x, z, layer.y))
      const left = ps.reduce((a, b) => (a.x < b.x ? a : b))
      badge(c, { x: Math.max(17, left.x - 18), y: left.y - 5 }, f + '', false, compact ? 10 : 12)
    }
    if (start && from?.f === f && start.id !== active?.id) {
      const o = pos(from, 0.19),
        r = all ? 4.8 : compact ? 7.4 : 9
      c.save()
      shadow(c, 6, 2)
      circle(c, o.x, o.y, r + 2, '#262626')
      circle(c, o.x, o.y, r, '#fafafa')
      circle(c, o.x, o.y, r * 0.45, '#232323')
      c.restore()
      markers.set(start.id, o)
      if (!all && start.num) badge(c, { x: o.x, y: o.y - 25 }, start.num, false, compact ? 11 : 13)
    }
    if (active && to?.f === f) {
      const o = pos(to, 0.19)
      if (!all && selected?.num) {
        const base = getPlace(selected.num)
        base.ids.forEach((id, i) => {
          const q = pos(door(base, i), 0.15)
          if (base.ids.length > 1) badge(c, q, String(i + 1), selected.ids.includes(id), 12)
          else {
            circle(c, q.x, q.y, 6, '#342411')
            circle(c, q.x, q.y, 4, amber)
          }
        })
      }
      markers.set(active.id, o)
      if (active.num && !all) badge(c, { x: o.x, y: o.y + 13 }, active.num, true, compact ? 11 : 13)
      pin(c, o, all ? 0.46 : compact ? 0.74 : 0.93)
    }
    if (traveller?.f === f && !state.done) {
      const o = pos(traveller, 0.19)
      circle(c, o.x, o.y, 17, '#ff994748')
      circle(c, o.x, o.y, 10, '#1d1b19')
      circle(c, o.x, o.y, 8, 'white')
      circle(c, o.x, o.y, 5, amber)
    }
    c.restore()
  }
  if (all && route)
    for (const e of route.edges.filter((e) => e.a.f !== e.b.f)) {
      const a = layers.find((l) => l.f === e.a.f),
        b = layers.find((l) => l.f === e.b.f)
      if (!a || !b) continue
      const p = project(v, e.a.x, e.a.z, a.y),
        q = project(v, e.b.x, e.b.z, b.y)
      c.save()
      c.strokeStyle = amber
      c.lineWidth = 2
      c.setLineDash([4, 5])
      c.beginPath()
      c.moveTo(p.x, p.y)
      c.lineTo(q.x, q.y)
      c.stroke()
      c.restore()
    }
  return markers
}
