import { createServer } from 'vite'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

const server = await createServer({
  server: { middlewareMode: true, ws: false, hmr: false, watch: null },
})
const load = (name) => server.ssrLoadModule('/src/campus/' + name + '.ts')
try {
  const { campusRoom, lessonDestination } = await load('room')
  const { readPlan } = await load('data/prepare')
  const lesson = { room: '257ц', building: 'Главный корпус (Центр), Тихоокеанская, 136' }
  assert.equal(lessonDestination(lesson), '257ц')
  assert.equal(
    lessonDestination({ ...lesson, overrideStatus: 'rescheduled', overrideNewRoomCode: '429ц' }),
    '429ц',
  )
  for (const skip of [
    { isOnline: true },
    { overrideStatus: 'cancelled' },
    { building: 'Тихоокеанская, 134' },
    { room: '123' },
    { building: 'Главный корпус, Тихоокеанская, 136/1' },
  ]) {
    assert.equal(lessonDestination({ ...lesson, ...skip }), undefined)
  }
  assert.equal(campusRoom('Ауд. 218 ПА'), '218па')
  for (const r of ['218', '257ц/429ц', '123 ИЭП', '257ц корпус 6', 'Онлайн'])
    assert.equal(campusRoom(r), undefined)
  await assert.rejects(
    readPlan(async () => new ArrayBuffer(16)),
    /версия схемы/,
  )
  console.log('Проверены номера, корпуса, переносы, отмены и отклонение повреждённой карты')
  if (process.env.TOGU_PLAN_DIR) {
    const data = await readPlan((name) => readFile(join(process.env.TOGU_PLAN_DIR, name)))
    ;(await load('data/plan')).installPlan(data)
    const { getPlace, canRoute, places } = await load('data/places')
    const { computeRoute, locate } = await load('navigation')
    assert.equal(places.length, 197)
    assert.equal(places.filter(canRoute).length, 180)
    const from = getPlace('257ц'),
      to = getPlace('429ц')
    const route = computeRoute(from, to)
    assert.equal(Math.round(route.length), 116)
    assert.equal(locate(route, route.length).p.f, 4)
    assert.deepEqual([...new Set(route.edges.map((e) => e.a.f))], [2, 3, 4])
    assert.equal(computeRoute(from, to, true), null)
    assert.equal(Math.round(computeRoute(getPlace('227л'), from, true).length), 193)
    assert.equal(canRoute(getPlace('113ла')), false)
    assert.equal(getPlace('144ц'), undefined)
    console.log('Проверены 7 исходных файлов, переходы по этажам и маршруты без лестниц')
  }
} finally {
  await server.close()
}
