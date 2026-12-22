import { planData } from './plan.ts'
const graph = planData.network
import { distance } from './geometry.ts'
import type { Point } from './geometry.ts'
export const nodes: Point[] = graph.nodes.map(([f, x, z]) => ({ x, z, f }))
export const links = graph.edges
export type Kind = 0 | 1 | 2
export type Leg = { i: number; j: number; length: number; kind: Kind }
export const stairLength = 10 // published change-of-level weight, an estimate, not a measurement
export function pair(i: number, j: number, kind: Kind, coords: Point[]): Leg[] {
  const length = kind === 2 ? stairLength : distance(coords[i], coords[j])
  return [
    { i, j, kind, length },
    { i: j, j: i, kind, length },
  ]
}
export const adj: Leg[][] = nodes.map(() => [])
for (const [i, j, t] of links) for (const e of pair(i, j, t as Kind, nodes)) adj[e.i].push(e)
export type Anchor = { edge: number; t: number }
// Project only onto a visible segment in the same corridor. The marker is snapped to the graph.
export function snap(p: Point, visible: (x: number, z: number) => boolean) {
  let best = Infinity,
    anchor: Anchor | undefined,
    point: Point | undefined
  for (let k = 0; k < links.length; k++) {
    const [i, j, type] = links[k]
    const a = nodes[i],
      b = nodes[j]
    if (type !== 0 || a.f !== p.f) continue
    const dx = b.x - a.x,
      dz = b.z - a.z
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / (dx * dx + dz * dz || 1)))
    const q = { x: a.x + dx * t, z: a.z + dz * t, f: p.f }
    const d = distance(p, q)
    if (d >= best) continue
    let clear = true
    for (let u = 0.04; u < d; u += 0.08)
      if (!visible(p.x + ((q.x - p.x) * u) / d, p.z + ((q.z - p.z) * u) / d)) {
        clear = false
        break
      }
    if (clear) {
      anchor = { edge: k, t }
      point = q
      best = d
    }
  }
  if (!point || !anchor) return
  return { point, anchor }
}
