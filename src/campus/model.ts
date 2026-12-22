import { plan } from './data/geometry.ts'
import type { Rings } from './data/geometry.ts'
import { places } from './data/places.ts'
import type { Place } from './data/places.ts'
export const W = 256,
  H = 156
export type Solid = { corners: number[][]; bottom: number; top: number; cap: string; side: string }
export function makeSolids(f: number) {
  const data = plan(f),
    list: Solid[] = []
  const used = new Set<string>()
  function wall(line: number[][], width: number, base: number, top: number, cap: string, side: string) {
    for (let i = 1; i < line.length; i++) {
      const [x, y] = line[i - 1],
        [u, v] = line[i],
        len = Math.hypot(u - x, v - y)
      if (len < 0.013) continue
      const id = [line[i - 1].join(':'), line[i].join(':')].sort().join('/') + '-' + top
      if (used.has(id)) continue
      used.add(id)
      const a = ((u - x) * width) / len,
        b = ((v - y) * width) / len
      const corners = [
        [x - a * 0.6 + b, y - b * 0.6 - a],
        [u + a * 0.6 + b, v + b * 0.6 - a],
        [u + a * 0.6 - b, v + b * 0.6 + a],
        [x - a * 0.6 - b, y - b * 0.6 + a],
      ]
      list.push({ corners, bottom: base, top, cap, side })
    }
  }
  for (const p of data.shell)
    for (const r of p) {
      const closed = [...r, r[0]]
      wall(closed, 0.25, -2.75, 0.48, '#a5a9ae', '#6b6e74')
      wall(closed, 0.32, -0.64, -0.34, '#909398', '#92949b')
    }
  for (const line of data.walls) wall(line, 0.195, 0, 1.8, '#e1e3e7', '#90929a')
  return list
}
export function trace(r: Rings) {
  const path = new Path2D()
  for (const g of r) {
    path.moveTo(g[0][0], g[0][1])
    for (const [x, y] of g.slice(1)) path.lineTo(x, y)
    path.closePath()
  }
  return path
}
export function paintSurface(canvas: HTMLCanvasElement, f: number, selected?: Place) {
  const res = 5
  canvas.width = W * res
  canvas.height = H * res
  const c = canvas.getContext('2d')!
  c.setTransform(res, 0, 0, res, (W * res) / 2, (H * res) / 2)
  const data = plan(f)
  const shell = new Path2D()
  for (const shape of data.shell) shell.addPath(trace(shape))
  c.save()
  c.clip(shell, 'evenodd')
  const gradient = c.createLinearGradient(-115, -73, 90, 75)
  gradient.addColorStop(0, '#44474d')
  gradient.addColorStop(0.6, '#393c41')
  gradient.addColorStop(1, '#34363b')
  c.fillStyle = gradient
  c.fillRect(-W / 2, -H / 2, W, H)
  c.beginPath()
  for (let x = -300; x < 200; x += 1.55) {
    c.moveTo(x, 80)
    c.lineTo(x + 160, -80)
  }
  c.strokeStyle = '#ffffff0b'
  c.lineWidth = 0.14
  c.stroke()
  c.restore()
  const occupied = new Path2D()
  for (const r of places) {
    if (r.f !== f || !r.rings) continue
    const path = trace(r.rings)
    occupied.addPath(path)
    const fill = c.createLinearGradient(r.x - 5, r.z - 5, r.x + 6, r.z + 6)
    const on = selected?.id === r.id
    fill.addColorStop(0, on ? '#c88044' : r.ids.length ? '#696e76' : '#565960')
    fill.addColorStop(1, on ? '#905229' : r.ids.length ? '#565961' : '#494c52')
    c.fillStyle = fill
    c.fill(path, 'evenodd')
    if (on) {
      c.strokeStyle = '#ffa354'
      c.lineWidth = 1.25
      c.stroke(path)
    }
  }
  for (const s of data.aisles) {
    const path = trace(s)
    occupied.addPath(path)
    c.fillStyle = '#9699a1'
    c.fill(path, 'evenodd')
  }
  for (const s of data.steps) {
    const path = trace(s)
    occupied.addPath(path)
    c.fillStyle = '#757983'
    c.fill(path, 'evenodd')
    const xs = s[0].map((v) => v[0]),
      ys = s[0].map((v) => v[1])
    c.save()
    c.clip(path, 'evenodd')
    for (let z = Math.min(...ys); z < Math.max(...ys); z += 0.75) {
      c.fillStyle = '#b9bdc6'
      c.fillRect(Math.min(...xs), z, Math.max(...xs) - Math.min(...xs), 0.21)
    }
    c.restore()
  }
  c.save()
  c.clip(occupied)
  c.fillStyle = '#00000010'
  for (let i = -128; i <= 128; i += 1.35) c.fillRect(i, -78, 0.065, H)
  for (let i = -78; i <= 78; i += 1.35) c.fillRect(-128, i, W, 0.065)
  c.restore()
  const strokes = new Path2D()
  for (const line of data.walls) {
    strokes.moveTo(line[0][0], line[0][1])
    for (let i = 1; i < line.length; i++) strokes.lineTo(line[i][0], line[i][1])
  }
  c.shadowBlur = 1.1 * res
  c.shadowColor = '#080a0fdf'
  c.shadowOffsetX = res * 0.33
  c.shadowOffsetY = res * 0.6
  c.strokeStyle = '#34363a'
  c.lineWidth = 0.43
  c.stroke(strokes)
  c.shadowBlur = 0.36 * res
  c.shadowOffsetX = 0
  c.shadowOffsetY = 0
  c.shadowColor = '#14151afc'
  c.stroke(strokes)
  c.shadowColor = 'transparent'
  c.strokeStyle = '#dadbe0'
  c.lineWidth = 0.27
  for (const a of data.openings) {
    c.beginPath()
    c.moveTo(a[0][0], a[0][1])
    c.lineTo(a.at(-1)![0], a.at(-1)![1])
    c.stroke()
  }
}
