import { outlines, inside, levels, plan } from './data/geometry.ts'
import { places, pointAt } from './data/places.ts'
import type { Place } from './data/places.ts'
import { overlay } from './overlay.ts'
import type { Content } from './overlay.ts'
import { MapRenderer, project, shade, unproject } from './render.ts'
import type { Camera, Layer, XY } from './render.ts'

type Settings = Content & {
  flat: boolean
  spread: number
  fit: number
  obstruction: number
  focus?: Place
}
type Frame = Camera & { layers: Layer[] }
const mix = (a: number, b: number, t: number) => a + (b - a) * t
const clamp = (v: number, l: number, h: number) => Math.max(l, Math.min(v, h))
const top = Math.PI / 2 - 0.0001
function interpolate(a: Frame, b: Frame, t: number): Frame {
  const angle = Math.atan2(Math.sin(b.yaw - a.yaw), Math.cos(b.yaw - a.yaw))
  const layers: Layer[] = []
  for (const f of levels) {
    const f0 = a.layers.find((l) => l.f === f),
      f1 = b.layers.find((l) => l.f === f)
    if (!f0 && !f1) continue
    const gap = (f - (f1 ? a.layers[0].f : b.layers[0].f)) * 4
    layers.push({
      f,
      y: mix(f0?.y ?? gap, f1?.y ?? gap, t),
      alpha: mix(f0?.alpha ?? 0, f1?.alpha ?? 0, t),
    })
  }
  return {
    cx: mix(a.cx, b.cx, t),
    cy: mix(a.cy, b.cy, t),
    yaw: a.yaw + angle * t,
    tilt: mix(a.tilt, b.tilt, t),
    scale: mix(a.scale, b.scale, t),
    layers,
  }
}
type Nodes = {
  base: HTMLCanvasElement
  model: HTMLCanvasElement
  hud: HTMLCanvasElement
  compass: HTMLElement
}
export class Viewer {
  nodes: Nodes
  onPick: (v: Place | undefined) => void
  renderer: MapRenderer
  options: Settings
  view!: Frame
  w = 0
  h = 0
  dpr = 1
  markers = new Map<string, XY>()
  touches = new Map<number, XY>()
  moved = false
  operation?: { a: Frame; b: Frame; start: number; duration: number }
  raf = 0
  origin?: XY
  right = false
  observer: ResizeObserver
  reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  constructor(n: Nodes, config: Settings, pick: (v: Place | undefined) => void) {
    this.options = config
    this.nodes = n
    this.onPick = pick
    this.renderer = new MapRenderer(n.model)
    this.observer = new ResizeObserver(this.resize)
    this.observer.observe(n.hud)
    this.resize()
    const el = n.hud
    el.addEventListener('pointerdown', this.down)
    el.addEventListener('pointermove', this.move)
    el.addEventListener('pointerup', this.up)
    el.addEventListener('pointercancel', this.cancel)
    el.addEventListener('contextmenu', this.prevent)
    el.addEventListener('wheel', this.wheel, { passive: false })
    el.addEventListener('dblclick', this.double)
    n.model.addEventListener('webglcontextrestored', this.request)
    document.fonts.ready.then(() => {
      if (this.w) this.paintHud()
    })
  }
  disconnect() {
    this.w = 0
    cancelAnimationFrame(this.raf)
    this.observer.disconnect()
    this.renderer.dispose()
    const el = this.nodes.hud
    el.removeEventListener('pointerdown', this.down)
    el.removeEventListener('pointermove', this.move)
    el.removeEventListener('pointerup', this.up)
    el.removeEventListener('pointercancel', this.cancel)
    el.removeEventListener('wheel', this.wheel)
    el.removeEventListener('dblclick', this.double)
    el.removeEventListener('contextmenu', this.prevent)
    this.nodes.model.removeEventListener('webglcontextrestored', this.request)
  }
  resize = () => {
    const { clientWidth: w, clientHeight: h } = this.nodes.hud
    if (!w || !h || (w === this.w && h === this.h)) return
    this.w = w
    this.h = h
    this.dpr = Math.min(window.devicePixelRatio || 1, 2)
    for (const c of [this.nodes.base, this.nodes.hud]) {
      c.width = w * this.dpr
      c.height = h * this.dpr
      c.getContext('2d')!.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)
    }
    this.renderer.size(w, h, this.dpr)
    this.view = this.fit()
    this.operation = undefined
    this.paint()
  }
  fit(): Frame {
    const { w, h, options: s } = this
    const portrait = w < 720 && h >= 515
    const tall = h > w * 1.04
    const vertical = (portrait || tall) && !s.all
    const single = !s.all
    const gap = 5.1 + s.spread * (portrait ? 111 : 84)
    const layers = single
      ? [{ f: s.floor, y: 0, alpha: 1 }]
      : levels.map((f) => ({ f, y: (f - 3.5) * gap, alpha: 1 }))
    const compactDesktop = !portrait && !tall && h < 830
    const v = {
      scale: 1,
      yaw: s.flat
        ? vertical
          ? -Math.PI / 2
          : 0
        : vertical
          ? -1.48
          : compactDesktop && single
            ? 0.39
            : single
              ? 0.34
              : 0.18,
      tilt: s.flat ? top : !single ? 0.345 : vertical ? 1.06 : compactDesktop ? 0.64 : 0.72,
      cx: 0,
      cy: 0,
      layers,
    }
    let xmin = Infinity,
      xmax = -Infinity,
      ymin = Infinity,
      ymax = -Infinity
    for (const { f, y } of layers)
      for (const [x, z] of outlines(f))
        for (const dy of [-2.9, 1.9]) {
          const p = project(v, x, z, y + dy)
          xmin = Math.min(xmin, p.x)
          xmax = Math.max(xmax, p.x)
          ymin = Math.min(ymin, p.y)
          ymax = Math.max(ymax, p.y)
        }
    const small = h < 515
    const panel = portrait || tall ? Math.min(s.obstruction, h * 0.4) : 0
    const sidebar = w <= 1100 ? 366 : 410
    const avoid =
      !portrait && !tall && s.obstruction > 85 && (s.flat || s.all || s.obstruction > 282 || small)
    const left = portrait
      ? 17
      : avoid
        ? Math.min(small ? 299 : sidebar, w * 0.4)
        : w < 1120 && !tall
          ? 125
          : w * 0.048
    const right = portrait ? w - 64 : w - (small ? 60 : 102)
    const high = portrait ? (s.all ? 160 : 113) : small ? (s.all ? 100 : 64) : s.all ? 151 : 102
    const low = portrait ? h - panel - 28 : h - panel - (small ? 19 : 50)
    v.scale = Math.max(0.4, Math.min((right - left) / (xmax - xmin), (low - high) / (ymax - ymin)))
    v.cx = (left + right) / 2 - ((xmin + xmax) * v.scale) / 2
    v.cy = (high + low) / 2 - ((ymin + ymax) * v.scale) / 2
    if (!avoid && !portrait && !tall && h < 820 && s.obstruction > 200)
      v.cy -= Math.min(42, (820 - h) * 0.36)
    // For a route, fit only this floor's part of the route, with space for the pins.
    if (s.route && single && (!s.traveller || s.floor === s.traveller.f)) {
      const points = s.route.edges.flatMap((e) => [e.a, e.b]).filter((q) => q.f === s.floor)
      if (points.length) {
        const refs = points.map((q) => project({ ...v, scale: 1, cx: 0, cy: 0 }, q.x, q.z))
        const x = refs.map((q) => q.x),
          y = refs.map((q) => q.y)
        const x0 = Math.min(...x),
          x1 = Math.max(...x),
          y0 = Math.min(...y),
          y1 = Math.max(...y)
        const edge = !portrait && s.obstruction > 85 ? Math.min(small ? 299 : sidebar, w * 0.4) : left
        const scale = Math.min(
          portrait ? 11 : 15,
          (right - edge - 63) / Math.max(x1 - x0, 1),
          (low - high - 110) / Math.max(y1 - y0, 1),
        )
        if (scale > v.scale * 1.15) {
          v.scale = scale
          v.cx = (edge + right - (x0 + x1) * scale) / 2
          v.cy = (high + low - (y0 + y1) * scale) / 2
        }
      }
    }
    const p = s.focus
    if (p && single && p.f === s.floor) {
      v.scale = Math.max(portrait ? 12 : 19, Math.min(25, v.scale * 3.1))
      v.cx = w * (portrait ? 0.455 : w < 980 ? 0.6 : 0.53)
      v.cy = (high + low) / 2
      const o = project(v, p.x, p.z)
      v.cx += v.cx - o.x
      v.cy += v.cy - o.y
    }
    return v
  }
  update(next: Settings) {
    const old = this.options
    this.options = next
    if (
      next.route !== old.route ||
      !!next.traveller !== !!old.traveller ||
      next.fit !== old.fit ||
      next.all !== old.all ||
      next.flat !== old.flat ||
      old.focus !== next.focus ||
      next.spread !== old.spread ||
      (next.obstruction !== old.obstruction &&
        (this.w < 720 ||
          this.h > this.w * 1.04 ||
          next.obstruction > 282 ||
          old.obstruction > 282 ||
          next.flat ||
          next.all))
    ) {
      this.animate(this.fit(), next.spread !== old.spread ? 115 : 440)
    } else if (!next.all && next.floor !== old.floor) {
      this.animate(this.fit(), 385)
    } else if (next.selected !== old.selected || next.end !== old.end) this.request()
    else if (
      next.traveller !== old.traveller ||
      next.route !== old.route ||
      next.start !== old.start ||
      next.done !== old.done
    )
      this.paintHud()
  }
  animate(next: Frame, duration = 330) {
    this.operation = {
      a: this.view,
      b: next,
      start: performance.now(),
      duration: this.reduced ? 1 : duration,
    }
    this.request()
  }
  paintHud() {
    const v = this.view
    this.markers = overlay(
      this.nodes.hud.getContext('2d')!,
      v,
      v.layers,
      this.options,
      this.w,
      this.h,
      this.options.obstruction,
    )
  }
  paint() {
    const v = this.view,
      c = this.nodes.base.getContext('2d')!
    c.clearRect(0, 0, this.w, this.h)
    if (v.layers[0]) shade(c, v, v.layers[0])
    this.renderer.draw(this.w, this.h, v, v.layers, this.options.selected || this.options.end)
    this.nodes.compass.style.transform = 'rotate(' + (v.yaw * 180) / Math.PI + 'deg)'
    this.paintHud()
  }
  request = () => {
    if (!this.raf) this.raf = requestAnimationFrame(this.tick)
  }
  tick = (now: number) => {
    this.raf = 0
    if (this.operation) {
      const { start, duration, a, b } = this.operation
      const t = clamp((now - start) / duration, 0, 1)
      if (t >= 1) {
        this.view = b
        this.operation = undefined
      } else {
        this.view = interpolate(a, b, 1 - (1 - t) ** 3)
        this.request()
      }
    }
    this.paint()
  }
  stop() {
    if (this.operation) {
      this.view.layers = this.operation.b.layers
      this.operation = undefined
      this.request()
    }
  }
  rotate(d: number, reset = false) {
    const v = this.view
    this.animate({ ...v, yaw: reset ? 0 : v.yaw + d })
  }
  zoom(k: number) {
    this.adjust({ x: this.w / 2, y: this.h / 2 }, k, 0, 0, true)
  }
  adjust(center: XY, factor: number, rot: number, angle: number, smooth = false, dx = 0, dy = 0) {
    this.stop()
    const v = this.view
    const p = unproject(v, center.x, center.y)
    const next = {
      ...v,
      scale: clamp(v.scale * factor, 0.42, 75),
      yaw: v.yaw + rot,
      tilt: this.options.flat ? top : clamp(v.tilt + angle, 0.21, 1.48),
    }
    const o = project(next, p.x, p.z)
    next.cx += center.x - o.x + dx
    next.cy += center.y - o.y + dy
    if (smooth) this.animate(next, 250)
    else {
      this.view = next
      this.request()
    }
  }
  prevent = (e: Event) => e.preventDefault()
  wheel = (e: WheelEvent) => {
    e.preventDefault()
    this.adjust(
      { x: e.clientX, y: e.clientY },
      e.shiftKey ? 1 : Math.exp(-clamp(e.deltaY, -200, 200) * 0.00165),
      e.shiftKey ? e.deltaY * 0.002 : 0,
      0,
    )
  }
  double = (e: MouseEvent) => this.adjust({ x: e.clientX, y: e.clientY }, 1.42, 0, 0, true)
  down = (e: PointerEvent) => {
    this.nodes.hud.setPointerCapture(e.pointerId)
    this.stop()
    const p = { x: e.clientX, y: e.clientY }
    if (!this.touches.size) {
      this.moved = false
      this.origin = p
      this.right = e.button !== 0 || e.shiftKey || e.altKey
    } else this.moved = true
    this.touches.set(e.pointerId, p)
  }
  move = (e: PointerEvent) => {
    const p = this.touches.get(e.pointerId)
    if (!p) {
      if (e.pointerType === 'mouse')
        this.nodes.hud.style.cursor = this.pick(e.clientX, e.clientY) ? 'pointer' : 'grab'
      return
    }
    const q = { x: e.clientX, y: e.clientY }
    if (!this.moved && this.origin && Math.hypot(q.x - this.origin.x, q.y - this.origin.y) < 5) return
    this.moved = true
    this.nodes.hud.style.cursor = 'grabbing'
    const other = [...this.touches.entries()].find(([id]) => id !== e.pointerId)?.[1]
    if (other) {
      const a = p.x - other.x,
        b = p.y - other.y,
        c = q.x - other.x,
        d = q.y - other.y
      const rot = Math.atan2(a * d - b * c, a * c + b * d)
      const pitch = this.options.flat ? 0 : -(q.y - p.y) * 0.0028
      this.adjust(
        { x: (p.x + other.x) / 2, y: (p.y + other.y) / 2 },
        Math.hypot(c, d) / Math.max(8, Math.hypot(a, b)),
        rot,
        pitch,
        false,
        (q.x - p.x) / 2,
        this.options.flat ? (q.y - p.y) / 2 : 0,
      )
    } else if (this.right) {
      this.adjust({ x: this.w / 2, y: this.h / 2 }, 1, (q.x - p.x) * 0.009, (q.y - p.y) * 0.006)
    } else {
      this.view.cx += q.x - p.x
      this.view.cy += q.y - p.y
      this.request()
    }
    this.touches.set(e.pointerId, q)
  }
  cancel = (e: PointerEvent) => {
    this.touches.delete(e.pointerId)
    this.moved = true
  }
  up = (e: PointerEvent) => {
    if (!this.touches.has(e.pointerId)) return
    this.touches.delete(e.pointerId)
    this.nodes.hud.style.cursor = 'grab'
    if (!this.moved && !this.right) this.onPick(this.pick(e.clientX, e.clientY))
  }
  pick(x: number, y: number): Place | undefined {
    for (const l of [...this.view.layers].reverse()) {
      const f = l.f
      if (!this.options.all && this.options.floor !== f) continue
      const p = { ...unproject(this.view, x, y, l.y), f }
      if (!this.options.all) {
        for (const [id, m] of this.markers) {
          const active = this.options.selected || this.options.end
          if (active?.id === id && Math.abs(m.x - x) < 14 && y < m.y && y > m.y - 38) return active
          if (Math.hypot(x - m.x, y - m.y) < Math.min(14, this.view.scale * 1.7)) {
            const item = places.find((a) => a.id === id)
            if (item) return item
          }
        }
      }

      const place = places.find((a) => a.f === f && a.rings && inside(a.rings, p.x, p.z))
      if (place) return place
      const custom = pointAt(p)
      if (custom) return custom
      if (plan(f).shell.some((r) => inside(r, p.x, p.z))) return
    }
  }
}
