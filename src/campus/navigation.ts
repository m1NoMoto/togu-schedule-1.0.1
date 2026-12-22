import { adj, links, nodes, pair } from './data/graph.ts'
import type { Leg } from './data/graph.ts'
import type { Point } from './data/geometry.ts'
import type { Place } from './data/places.ts'
export type Edge = {
  a: Point
  b: Point
  length: number
  type: 'walk' | 'landing' | 'stairs'
  offset: number
}
export type Step = Edge & { label: string }
export type Route = { edges: Edge[]; steps: Step[]; length: number; seconds: number }
export const meters = (d: number) => Math.max(1, Math.round(d)) + ' м'
export const duration = (s: number) => Math.max(1, Math.round(s / 60)) + ' мин'

function graphFor(a: Place, b: Place) {
  const points = nodes.slice(),
    net = adj.slice()
  const injected = new Set<number>()
  function add(i: number, j: number) {
    for (const e of pair(i, j, 0, points)) {
      if (!injected.has(e.i)) {
        net[e.i] = [...(net[e.i] || [])]
        injected.add(e.i)
      }
      net[e.i].push(e)
    }
  }
  function ends(p: Place) {
    if (!p.anchor) return p.ids
    const [u, v] = links[p.anchor.edge]
    const index = points.length
    points.push(p)
    add(u, index)
    add(index, v)
    return [index]
  }
  const source = ends(a),
    target = ends(b)
  if (a.anchor && a.anchor.edge === b.anchor?.edge) add(source[0], target[0])
  return { source, target: new Set(target), points, net }
}
export function computeRoute(from: Place, to: Place, accessible = false): Route | null {
  if (from.id === to.id || (accessible && from.f !== to.f)) return null
  const { source, target, points, net } = graphFor(from, to)
  if (!source.length || !target.size) return null
  // Multi-source Dijkstra chooses the closest pair of corridor doors.
  const costs = new Float64Array(points.length).fill(Infinity),
    prev: Leg[] = []
  const frontier = new Set<number>(source)
  source.forEach((i) => (costs[i] = 0))
  let goal = -1
  while (frontier.size) {
    let u = -1,
      best = Infinity
    for (const i of frontier)
      if (costs[i] < best) {
        u = i
        best = costs[i]
      }
    if (target.has(u)) {
      goal = u
      break
    }
    frontier.delete(u)
    for (const e of net[u]) {
      if (accessible && e.kind !== 0) continue
      const d = best + e.length
      if (d < costs[e.j]) {
        costs[e.j] = d
        prev[e.j] = e
        frontier.add(e.j)
      }
    }
  }
  if (goal < 0 || costs[goal] < 0.001) return null
  const legs: Leg[] = []
  for (let i = goal; prev[i]; i = prev[i].i) legs.push(prev[i])
  const edges: Edge[] = []
  let length = 0,
    seconds = 0
  for (const e of legs.reverse()) {
    if (e.length === 0) continue
    const a = points[e.i],
      b = points[e.j]
    edges.push({
      a,
      b,
      length: e.length,
      type: e.kind === 2 ? 'stairs' : e.kind === 1 ? 'landing' : 'walk',
      offset: length,
    })
    length += e.length
    seconds += e.length / (e.kind === 2 ? 0.7 : 1.25)
  }
  return { edges, steps: instructions(edges, to), length, seconds }
}
function angle(e: Edge) {
  return Math.atan2(e.b.z - e.a.z, e.b.x - e.a.x)
}
function delta(a: number, b: number) {
  return Math.atan2(Math.sin(b - a), Math.cos(b - a))
}
function instructions(edges: Edge[], to: Place): Step[] {
  const list: Step[] = []
  // Combine short chamfered bends in text only. Animation uses every original vertex.
  let bearing: number | undefined
  for (const e of edges) {
    const last = list.at(-1)
    if (e.type === 'stairs') {
      if (last?.type === 'stairs' && Math.sign(e.b.f - e.a.f) === Math.sign(last.b.f - last.a.f)) {
        last.b = e.b
        last.length += e.length
      } else list.push({ ...e, label: '' })
      const step = list.at(-1)!
      step.label =
        (step.b.f > step.a.f ? 'Поднимитесь' : 'Спуститесь') + ' по лестнице на ' + step.b.f + ' этаж'
      bearing = undefined
      continue
    }
    const dir = angle(e)
    const change = bearing === undefined ? 0 : delta(bearing, dir)
    if (
      last &&
      last.type !== 'stairs' &&
      (Math.abs(change) < 0.35 || e.length < 0.53 || (Math.abs(change) < 0.96 && e.length < 2.1))
    ) {
      last.b = e.b
      last.length += e.length
      continue
    }
    const label = !last
      ? 'Идите по коридору'
      : last.type === 'stairs'
        ? 'Выйдите с площадки'
        : Math.abs(change) > 2.7
          ? 'Развернитесь'
          : change > 0
            ? 'Поверните направо'
            : 'Поверните налево'
    list.push({ ...e, label })
    bearing = dir
  }
  // A last short dogleg is a single approach to the doorway.
  if (to.num)
    while (list.length > 1) {
      const b = list.at(-1)!,
        a = list.at(-2)!
      if (b.type === 'stairs' || a.type === 'stairs' || a.length + b.length >= 2.6) break
      a.length += b.length
      a.b = b.b
      list.pop()
    }
  const final = list.at(-1)
  if (final && final.type !== 'stairs' && to.num) final.label += ' к ' + to.num
  return list
}
export function locate(route: Route, metres: number) {
  const pos = Math.max(0, Math.min(route.length, metres))
  const e = route.edges[route.edges.findLastIndex((e) => e.offset <= pos)]
  const t = Math.min(1, (pos - e.offset) / e.length)
  const p =
    t > 1 - 1e-8
      ? e.b
      : e.type === 'stairs'
        ? t >= 0.5
          ? e.b
          : e.a
        : { x: e.a.x + (e.b.x - e.a.x) * t, z: e.a.z + (e.b.z - e.a.z) * t, f: e.a.f }
  return { p, mode: e.type, index: route.steps.findLastIndex((s) => s.offset <= pos) }
}
