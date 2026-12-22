import {
  BufferGeometry,
  CanvasTexture,
  Color,
  Float32BufferAttribute,
  Group,
  Mesh,
  MeshBasicMaterial,
  OrthographicCamera,
  PlaneGeometry,
  Scene,
  SRGBColorSpace,
  WebGLRenderer,
} from 'three'
import { plan } from './data/geometry.ts'
import type { Place } from './data/places.ts'
import { H, W, makeSolids, paintSurface, trace } from './model.ts'
import type { Solid } from './model.ts'

export type Camera = { cx: number; cy: number; scale: number; yaw: number; tilt: number }
export type Layer = { f: number; y: number; alpha: number }
export type XY = { x: number; y: number }
export function project(v: Camera, x: number, z: number, y = 0): XY {
  const s = Math.sin(v.yaw),
    c = Math.cos(v.yaw)
  return {
    x: v.cx + v.scale * (x * c - z * s),
    y: v.cy + v.scale * ((x * s + z * c) * Math.sin(v.tilt) - y * Math.cos(v.tilt)),
  }
}
export function unproject(v: Camera, u: number, w: number, y = 0) {
  const s = Math.sin(v.yaw),
    c = Math.cos(v.yaw)
  const a = (u - v.cx) / v.scale,
    b = ((w - v.cy) / v.scale + y * Math.cos(v.tilt)) / Math.sin(v.tilt)
  return { x: a * c + b * s, z: b * c - a * s }
}
function geometry(boxes: Solid[]) {
  const pos: number[] = [],
    colors: number[] = []
  const color = new Color()
  function quad(a: number[], b: number[], c: number[], d: number[], hex: string, amount = 1, fade = 1) {
    color.set(hex).multiplyScalar(amount)
    for (const v of [a, b, c, a, c, d]) {
      pos.push(...v)
      const lum = v === a || v === b ? fade : 1
      colors.push(color.r * lum, color.g * lum, color.b * lum)
    }
  }
  for (const { corners, top, bottom, cap, side } of boxes) {
    const t = corners.map(([x, z]) => [x, top, z])
    const b = corners.map(([x, z]) => [x, bottom, z])
    quad(t[3], t[2], t[1], t[0], cap)
    for (let i = 0; i < 4; i++) {
      const n = (i + 1) % 4
      const x = t[n][0] - t[i][0],
        z = t[n][2] - t[i][2]
      const light = 0.84 + (0.18 * x + 0.12 * z) / Math.hypot(x, z)
      quad(b[n], b[i], t[i], t[n], side, light, 0.41)
    }
  }
  const geo = new BufferGeometry()
  geo.setAttribute('position', new Float32BufferAttribute(pos, 3))
  geo.setAttribute('color', new Float32BufferAttribute(colors, 3))
  return geo
}
function floorModel(f: number) {
  const group = new Group(),
    solids = makeSolids(f)
  const surface = document.createElement('canvas')
  const texture = new CanvasTexture(surface)
  texture.colorSpace = SRGBColorSpace
  texture.anisotropy = 2
  const walls = new Mesh(geometry(solids), new MeshBasicMaterial({ vertexColors: true }))
  const floor = new Mesh(
    new PlaneGeometry(W, H),
    new MeshBasicMaterial({ map: texture, alphaTest: 0.3 }),
  )
  floor.rotation.x = -Math.PI / 2
  group.add(walls, floor)
  let highlight: string | undefined
  return {
    group,
    solids,
    surface,
    f,
    update(y: number, alpha: number, v: Camera, selected?: Place) {
      group.position.y = y
      group.scale.y = Math.max(0.06, Math.min(1, Math.cos(v.tilt) * 2.65))
      group.visible = true
      for (const m of [walls, floor]) {
        m.material.transparent = alpha < 1
        m.material.opacity = alpha
        m.material.depthWrite = alpha >= 0.25
        m.renderOrder = f * 2 + (m === walls ? 1 : 0)
      }
      if (highlight !== (selected?.id || '')) {
        paintSurface(surface, f, selected)
        texture.needsUpdate = true
        highlight = selected?.id || ''
      }
    },
    dispose() {
      texture.dispose()
      for (const m of [walls, floor]) {
        m.geometry.dispose()
        m.material.dispose()
      }
    },
  }
}
type Model = ReturnType<typeof floorModel>
export class MapRenderer {
  scene = new Scene()
  camera = new OrthographicCamera()
  gl?: WebGLRenderer
  cpu?: CanvasRenderingContext2D
  cache = new Map<number, Model>()
  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      antialias: true,
      premultipliedAlpha: true,
      powerPreference: 'low-power',
    })
    if (gl) {
      this.gl = new WebGLRenderer({
        canvas,
        context: gl,
        alpha: true,
        antialias: true,
        premultipliedAlpha: true,
      })
      this.gl.setClearColor(0, 0)
    } else this.cpu = canvas.getContext('2d')!
    canvas.dataset.renderer = gl ? 'webgl2' : 'cpu'
  }
  size(w: number, h: number, dpr: number) {
    this.gl?.setPixelRatio(dpr)
    this.gl?.setSize(w, h, false)
    if (this.cpu) {
      this.cpu.canvas.width = w * dpr
      this.cpu.canvas.height = h * dpr
      this.cpu.setTransform(dpr, 0, 0, dpr, 0, 0)
    }
  }
  draw(w: number, h: number, v: Camera, layers: Layer[], selected?: Place) {
    const cam = this.camera,
      k = v.scale
    cam.left = -v.cx / k
    cam.right = (w - v.cx) / k
    cam.top = v.cy / k
    cam.bottom = (v.cy - h) / k
    cam.near = 0.1
    cam.far = 1600
    const c = Math.cos(v.tilt)
    cam.position.set(Math.sin(v.yaw) * c * 600, Math.sin(v.tilt) * 600, Math.cos(v.yaw) * c * 600)
    cam.lookAt(0, 0, 0)
    cam.updateProjectionMatrix()
    for (const m of this.cache.values()) m.group.visible = false
    this.cpu?.clearRect(0, 0, w, h)
    for (const { f, y, alpha } of layers) {
      let m = this.cache.get(f)
      if (!m) {
        m = floorModel(f)
        this.cache.set(f, m)
        this.scene.add(m.group)
      }
      m.update(y, alpha, v, selected?.f === f ? selected : undefined)
      if (this.cpu) drawSoftware(this.cpu, m, v, y, alpha)
    }
    this.gl?.render(this.scene, cam)
  }
  dispose() {
    this.cache.forEach((m) => m.dispose())
    this.gl?.dispose()
  }
}
// Orthographic face rasterizer for WebViews with hardware acceleration disabled.
function drawSoftware(c: CanvasRenderingContext2D, m: Model, v: Camera, base: number, alpha: number) {
  c.save()
  c.globalAlpha = alpha
  const sy = m.group.scale.y
  const at = (x: number, z: number, y: number) => project(v, x, z, base + y * sy)
  const poly = (q: XY[], color: string) => {
    c.beginPath()
    for (const p of q) c.lineTo(p.x, p.y)
    c.closePath()
    c.fillStyle = color
    c.fill()
  }
  const order = (r: Solid) =>
    (r.corners[0][0] + r.corners[2][0]) * Math.sin(v.yaw) +
    (r.corners[0][1] + r.corners[2][1]) * Math.cos(v.yaw)
  const sorted = m.solids.slice().sort((a, b) => order(a) - order(b))
  for (const pass of [0, 1]) {
    if (pass) {
      c.save()
      const o = at(0, 0, 0),
        x = at(1, 0, 0),
        z = at(0, 1, 0)
      c.transform(x.x - o.x, x.y - o.y, z.x - o.x, z.y - o.y, o.x, o.y)
      c.drawImage(m.surface, -W / 2, -H / 2, W, H)
      c.restore()
    }
    for (const b of sorted) {
      if (b.bottom < 0 !== !pass) continue
      const t = b.corners.map(([x, z]) => at(x, z, b.top))
      const q = b.corners.map(([x, z]) => at(x, z, b.bottom))
      for (let i = 0; i < 4; i++) poly([t[i], t[(i + 1) % 4], q[(i + 1) % 4], q[i]], b.side)
      poly(t, b.cap)
    }
  }
  c.restore()
}
export function shade(c: CanvasRenderingContext2D, v: Camera, l: Layer) {
  c.save()
  const origin = project(v, 0, 0, l.y - 2.0),
    x = project(v, 1, 0, l.y - 2.0),
    z = project(v, 0, 1, l.y - 2.0)
  c.transform(x.x - origin.x, x.y - origin.y, z.x - origin.x, z.y - origin.y, origin.x, origin.y)
  c.fillStyle = '#070707'
  c.globalAlpha = l.alpha * 0.81
  c.shadowColor = 'rgba(0,0,0,.98)'
  c.shadowBlur = Math.min(70, v.scale * 6.5)
  for (const a of plan(l.f).shell) c.fill(trace(a), 'evenodd')
  c.restore()
}
