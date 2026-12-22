import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createServer } from 'vite'

const dir = process.env.TOGU_PLAN_DIR
if (!dir) throw Error('Укажите каталог семи исходных GeoJSON в TOGU_PLAN_DIR')
const server = await createServer({
  server: { middlewareMode: true, ws: false, hmr: false, watch: null },
})
const load = (name) => server.ssrLoadModule('/src/campus/' + name + '.ts')
const { readPlan } = await load('data/prepare')
const data = await readPlan((name) => readFileSync(join(dir, name)))
const { installPlan } = await load('data/plan')
installPlan(data)
const { places, canRoute, getPlace, findPlaces, pointAt, featured, unmapped } =
  await load('data/places')
const { computeRoute, locate } = await load('navigation')
const { nodes, links } = await load('data/graph')
const { inside, plan, levels } = await load('data/geometry')
await server.close()

const all = places.filter(canRoute)
const get = (a, b, s = false) => computeRoute(getPlace(a), getPlace(b), s)
test('Public catalogue, place codes, unlocated codes and doors', () => {
  assert.equal(all.length, 180)
  assert.equal(places.length, 197)
  assert(featured.every(canRoute))
  assert.equal(places.filter((p) => p.refs.length).length, 30)
  assert.equal(getPlace('257ц').ids.length, 2)
  assert.equal(findPlaces(' 218 ПА ')[0].num, '218па')
  assert.equal(findPlaces('257c')[0].num, '257ц')
  assert.equal(findPlaces('429ц')[0].f, 4)
  assert.equal(getPlace('116цв'), undefined)
  assert.equal(getPlace('113ла').ids.length, 0)
  assert.match(getPlace('113ла').note, /113л/)
  assert.match(getPlace('239л').note, /медпункт/)
  assert(!getPlace('239л').title.includes('Аудитория'))
  assert(unmapped['116цв'] && unmapped['144ц'] && unmapped['15п'])
  for (const p of places) {
    assert(findPlaces(p.num)[0].id === p.id)
    assert(inside(p.rings, p.x, p.z))
    for (const id of p.ids) assert.equal(nodes[id].f, p.f)
    if (!canRoute(p)) assert.equal(computeRoute(p, all[0]), null)
  }
})
test('Landings and changes of level', () => {
  for (const [i, j, t] of links) {
    const a = nodes[i],
      b = nodes[j]
    assert.equal(Math.abs(a.f - b.f), Number(t === 2))
    if (t !== 2) continue
    for (const q of [a, b]) assert(plan(q.f).steps.some((r) => inside(r, q.x, q.z)))
  }
  assert.equal(links.filter((e) => e[2] === 2).length, 39)
})
test('Two doors, choice of nearer door, same landing, floor changes and a gap in accessibility', () => {
  const near = get('227л', '257ц')
  const opts = getPlace('257ц').ids.map(
    (id) => computeRoute(getPlace('227л'), { ...getPlace('257ц'), ids: [id] }).length,
  )
  assert.equal(near.length, Math.min(...opts))
  assert.notEqual(opts[0], opts[1])
  assert.equal(get('257ц', '257ц'), null)
  const multi = get('257ц', '429ц')
  assert.equal(Math.round(multi.length), 116)
  assert.deepEqual([...new Set(multi.edges.flatMap((e) => [e.a.f, e.b.f]))], [2, 3, 4])
  assert.equal(get('257ц', '429ц', true), null)
  assert(Math.abs(get('227л', '257ц', true).length - near.length) < 1e-7)
  assert.equal(get('101ца', '121п', true), null)
  assert(get('101ца', '121п').steps.some((s) => s.type === 'stairs'))
})
test('Arbitrary corridor pins on all six levels, including two pins on one edge', () => {
  for (const f of levels) {
    const [u, v] = links.find(
      ([i, j, k]) =>
        !k && nodes[i].f === f && Math.hypot(nodes[i].x - nodes[j].x, nodes[i].z - nodes[j].z) > 1.5,
    )
    const a = nodes[u],
      b = nodes[v]
    const pick = (t) => pointAt({ f, x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t })
    const p = pick(0.2),
      q = pick(0.8)
    assert(p && q)
    const r = computeRoute(p, q, true)
    assert(Math.abs(r.length - Math.hypot(p.x - q.x, p.z - q.z)) < 1e-6)
    assert.equal(pointAt({ f, x: 500, z: 500 }), undefined)
  }
})
// Independent queue-based Bellman-Ford checks shortest paths without the production search code.
const raw = data.network
for (const stepFree of [false, true])
  test('All ordered pairs, stepFree=' + stepFree, () => {
    const net = raw.nodes.map(() => [])
    for (const [i, j, t] of raw.edges) {
      if (stepFree && t !== 0) continue
      const [, x, z] = raw.nodes[i],
        [, u, v] = raw.nodes[j]
      const w = t === 2 ? 10 : Math.sqrt((x - u) ** 2 + (z - v) ** 2)
      net[i].push([j, w])
      net[j].push([i, w])
    }
    let found = 0,
      unreachable = 0
    for (const a of all) {
      const d = raw.nodes.map(() => Infinity),
        q = [...a.ids]
      const queued = new Set(q)
      for (const i of q) d[i] = 0
      for (let h = 0; h < q.length; h++) {
        const i = q[h]
        queued.delete(i)
        for (const [j, w] of net[i]) {
          if (d[i] + w >= d[j]) continue
          d[j] = d[i] + w
          if (!queued.has(j)) {
            queued.add(j)
            q.push(j)
          }
        }
      }
      for (const b of all) {
        if (a === b) continue
        const best = Math.min(...b.ids.map((id) => d[id]))
        const route = computeRoute(a, b, stepFree)
        if (!Number.isFinite(best)) {
          assert.equal(route, null)
          unreachable++
        } else {
          assert(route, a.num + ' to ' + b.num + ' length ' + best)
          assert(Math.abs(route.length - best) < 1e-6)
          assert(Math.abs(route.steps.reduce((d, s) => d + s.length, 0) - best) < 1e-6)
          assert.deepEqual(locate(route, best).p, route.edges.at(-1).b)
          if (stepFree) assert(route.edges.every((e) => e.type === 'walk'))
          found++
        }
      }
    }
    console.log({ stepFree, found, unreachable, total: found + unreachable })
    assert.equal(found + unreachable, 32220)
    if (!stepFree) assert.equal(unreachable, 0)
  })
