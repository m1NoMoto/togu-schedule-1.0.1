import checksums from './digests.json'
import sources from './sources.json'

export const revision = 'fc1afffb3a0b02fb361489fe6066d0434c026c19'
export const base = 'https://raw.githubusercontent.com/RomixTheCat/togu-map-gis/' + revision + '/'
type XY = number[]
type Shape = XY[][]
type Layer<T> = {
  id: number
  geometry: { coordinates: T }
  properties: {
    floor: number
    number?: string
    name?: string
    door_id?: number
    room_ids?: number[]
    corridor?: boolean
    object_type?: string
    from: number
    to: number
    to_floor?: number
  }
}[]
type Layers = {
  building: Layer<Shape[]>
  corridors: Layer<Shape>
  stairs: Layer<Shape>
  rooms: Layer<Shape>
  doors: Layer<XY[]>
  waypoints: Layer<XY>
  paths: Layer<XY[]>
}

// Accept only the seven exact files used for the geometry and routing audit.
export async function readPlan(read: (name: string) => Promise<ArrayBuffer>) {
  const entries = await Promise.all(
    Object.entries(checksums).map(async ([name, expected]) => {
      const bytes = await read(name + '.geojson')
      const digest = await crypto.subtle.digest('SHA-256', bytes)
      const hex = Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, '0')).join('')
      if (hex !== expected) throw Error('Неожиданная версия схемы')
      return [name, JSON.parse(new TextDecoder().decode(bytes)).features]
    }),
  )
  return prepare(Object.fromEntries(entries) as Layers)
}

const round = (x: number) => Math.round(x * 1e6) / 1e6
const point = ([x, y]: XY) => [round(x - 114), round(74 - y)]
const polygon = (shape: Shape) => shape.map((r) => r.slice(0, -1).map(point))
const named: Record<string, string[]> = {
  '257ц': ['library', 'Электронный читальный зал'],
  '227л': ['library', 'Интеллектуальный центр'],
  '114п': ['library', 'Читальный зал'],
  '218па': ['library', 'Библиотека'],
  '239л': ['room', 'Назначение уточняется'],
  '117л': ['library', 'Интеллектуальный центр'],
  '233ц': ['admission', 'Департамент приёма'],
  '429ц': ['museum', 'Выставочный зал'],
  '235ц': ['theatre', 'Актовый зал'],
  '315л': ['theatre', 'Конференц-зал'],
}
const refs: Record<string, string[]> = sources.codes
const notes: Record<string, string> = sources.notes
function purpose(num: string, name: string) {
  if (named[num]) return named[num]
  if (/^Туалет (мужской|женский)/.test(name)) return ['wc', name]
  if (
    /^(Учебная аудитория|Аудитория |Компьютерный класс|Лекционная аудитория|Учебный зал )/.test(name) ||
    refs[num]?.includes('schedule')
  )
    return ['room', 'Аудитория']
  if (name.startsWith('Спортивный зал')) return ['sport', name]
  if (name.startsWith('Студенческий офис')) return ['office', 'Студенческий офис']
  if (/^(Студенческий совет|Профком студентов|Центр студенческого самоуправления)/.test(name))
    return ['office', name]
}

// Find an interior label point even for concave rooms.
function center([ring]: Shape) {
  const ys = ring.map((p) => p[1]),
    y = (Math.min(...ys) + Math.max(...ys)) / 2
  const xs: number[] = []
  ring.forEach(([x1, y1], i) => {
    const [x2, y2] = ring[(i + 1) % ring.length]
    if (y1 > y !== y2 > y) xs.push(x1 + ((x2 - x1) * (y - y1)) / (y2 - y1))
  })
  xs.sort((a, b) => a - b)
  let best = 0
  for (let i = 2; i < xs.length; i += 2) if (xs[i + 1] - xs[i] > xs[best + 1] - xs[best]) best = i
  return [(xs[best] + xs[best + 1]) / 2, y]
}

// Split each wall at collinear door openings. Do not invent gaps for other rooms.
function walls(areas: Shape[], openings: XY[][]) {
  const result: XY[][] = []
  for (const area of areas)
    for (const ring of area)
      ring.forEach(([x, y], i) => {
        const [u, v] = ring[(i + 1) % ring.length]
        const len = Math.hypot(u - x, v - y)
        if (len < 0.001) return
        const dx = (u - x) / len,
          dy = (v - y) / len
        const cuts: number[][] = []
        for (const gap of openings) {
          if (gap.some(([a, b]) => Math.abs((a - x) * dy - (b - y) * dx) > 0.002)) continue
          const ts = gap.map(([a, b]) => (a - x) * dx + (b - y) * dy)
          const lo = Math.min(...ts) - 0.04,
            hi = Math.max(...ts) + 0.04
          if (hi > 0 && lo < len) cuts.push([lo, hi])
        }
        const at = (d: number) => [round(x + d * dx), round(y + d * dy)]
        let start = 0
        for (const [a, b] of cuts.sort((p, q) => p[0] - q[0])) {
          if (a > start) result.push([at(start), at(a)])
          start = Math.max(start, b)
        }
        if (start < len) result.push([at(start), [u, v]])
      })
  return result
}

function prepare(raw: Layers) {
  const catalog = raw.rooms.flatMap(({ properties: p, geometry, id }) => {
    const num = p.number
    if (!num) return []
    const role = purpose(num, p.name?.trim() || '')
    if (!role) return []
    const rings = polygon(geometry.coordinates)
    return [
      {
        id,
        num,
        f: p.floor,
        kind: role[0],
        label: role[1],
        rings,
        center: center(rings),
        refs: refs[num] || [],
        note: notes[num] || '',
        ids: [] as number[],
      },
    ]
  })
  const rooms = new Map(catalog.map((r) => [r.id, r]))
  const links: number[][] = []
  const next = new Map<number, Set<number>>()
  function join(a: number, b: number) {
    if (!next.has(a)) next.set(a, new Set())
    next.get(a)!.add(b)
  }
  for (const { properties: p } of raw.paths) {
    if (p.to_floor == null && p.object_type !== 'corridors' && p.object_type !== 'stairs') continue
    links.push([p.from, p.to, p.to_floor != null ? 2 : p.object_type === 'stairs' ? 1 : 0])
    join(p.from, p.to)
    join(p.to, p.from)
  }
  const nodes: number[][] = []
  const ids = new Map<number, number>()
  const doors = new Map(raw.doors.map((d) => [d.id, d.geometry.coordinates.map(point)]))
  const gaps = new Map<number, XY[][]>()
  for (const { id, geometry, properties: p } of raw.waypoints.sort((a, b) => a.id - b.id)) {
    const degree = next.get(id)?.size
    if (!degree) continue
    const accepted = (p.room_ids || []).flatMap((k) => {
      const r = rooms.get(k)
      return r && p.corridor && !sources.blocked.includes(r.num) ? [r] : []
    })
    if (!accepted.length && degree === 1 && p.room_ids?.length) continue
    for (const r of accepted) r.ids.push(nodes.length)
    ids.set(id, nodes.length)
    nodes.push([p.floor, ...point(geometry.coordinates)])
    if (p.door_id != null && (accepted.length || degree > 1)) {
      if (!gaps.has(p.floor)) gaps.set(p.floor, [])
      gaps.get(p.floor)!.push(doors.get(p.door_id)!)
    }
  }
  const edges = links
    .filter(([i, j]) => ids.has(i) && ids.has(j))
    .map(([i, j, k]) => [ids.get(i)!, ids.get(j)!, k])
  const floors = raw.building
    .map(({ properties: { floor: f }, geometry }) => {
      const shell = geometry.coordinates.map(polygon)
      const shapes = (layer: Layer<Shape>) =>
        layer.filter((r) => r.properties.floor === f).map((r) => polygon(r.geometry.coordinates))
      const aisles = shapes(raw.corridors),
        steps = shapes(raw.stairs),
        openings = gaps.get(f) || []
      const areas = [...aisles, ...steps, ...catalog.filter((r) => r.f === f).map((r) => r.rings)]
      return { f, shell, aisles, steps, openings, walls: walls(areas, openings) }
    })
    .sort((a, b) => a.f - b.f)
  if (
    catalog.length !== 197 ||
    catalog.filter((r) => r.ids.length).length !== 180 ||
    nodes.length !== 2550 ||
    edges.length !== 3257 ||
    floors.length !== 6
  )
    throw Error('Неполная схема')
  return { floors, catalog, network: { nodes, edges } }
}
export type Plan = ReturnType<typeof prepare>
