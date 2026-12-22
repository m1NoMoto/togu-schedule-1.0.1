import { planData } from './plan.ts'
const { floors } = planData
export type Point = { x: number; z: number; f: number }
export type Rings = number[][][]
export const levels = floors.map((f) => f.f)
export const plan = (f: number) => floors[f - 1]
export const outlines = (f: number) => plan(f).shell.flatMap((p) => p[0])
export const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z)
export function inside(rings: Rings, x: number, z: number) {
  let hit = false
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [a, b] = ring[i],
        [c, d] = ring[j]
      if (b > z !== d > z && x < ((c - a) * (z - b)) / (d - b) + a) hit = !hit
    }
  }
  return hit
}
