import { planData } from './plan.ts'
import sources from './sources.json'
const { catalog } = planData,
  refs = sources.links
import { inside, plan } from './geometry.ts'
import type { Point, Rings } from './geometry.ts'
import { nodes, snap } from './graph.ts'
import type { Anchor } from './graph.ts'
export const references: Record<string, string[]> = refs
export type Kind =
  | 'room'
  | 'wc'
  | 'office'
  | 'library'
  | 'sport'
  | 'theatre'
  | 'admission'
  | 'museum'
  | 'point'
export type Place = Point & {
  id: string
  title: string
  num?: string
  kind: Kind
  label: string
  note?: string
  rings?: Rings
  ids: number[]
  refs: string[]
  anchor?: Anchor
}
export const places: Place[] = catalog.map(
  ({ num, kind, label, note, f, center: [x, z], rings, ids, refs }) => ({
    id: num,
    num,
    x,
    z,
    f,
    rings,
    ids,
    refs,
    note,
    kind: kind as Kind,
    label,
    title:
      kind === 'room'
        ? (note ? 'Помещение ' : 'Аудитория ') + num
        : kind === 'library'
          ? (label === 'Интеллектуальный центр'
              ? 'Интеллектуальный центр · '
              : label === 'Библиотека'
                ? 'Библиотека · '
                : 'Читальный зал · ') + num
          : kind === 'wc'
            ? 'Туалет · ' + num
            : kind === 'sport'
              ? 'Спортзал · ' + num
              : kind === 'museum'
                ? 'Музей · ' + num
                : kind === 'admission'
                  ? 'Приём · ' + num
                  : label + ' · ' + num,
  }),
)
export const getPlace = (id: string) => places.find((q) => q.id === id)!
export const origin = getPlace('227л'),
  destination = getPlace('257ц')
export const featured = [
  '257ц',
  '227л',
  '233ц',
  '429ц',
  '235ц',
  '218па',
  '315л',
  '224л',
  '226л',
  '114п',
  '117л',
  '101ца',
  '437ц',
  '405л',
].map(getPlace)
export function wing(p: Place) {
  const code = p.num?.match(/\d+([лцп])/u)?.[1]
  return code === 'п'
    ? 'Правое крыло'
    : code === 'л'
      ? 'Левое крыло'
      : code === 'ц'
        ? 'Центр'
        : 'Коридор'
}
export const details = (p: Place) => wing(p) + ' · ' + p.f + ' этаж'
export const canRoute = (p: Place) => !!(p.ids.length || p.anchor)
export const canon = (s: string) =>
  s
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^а-яa-z0-9]/g, '')
    .replace(/c/g, 'ц')
    .replace(/l/g, 'л')
    .replace(/p/g, 'п')
export function findPlaces(value: string) {
  const key = canon(value)
  const matches = places.filter((p) =>
    [
      p.num!,
      p.label,
      p.title,
      details(p),
      p.kind === 'wc' ? 'туалет WC' : '',
      p.kind === 'library' ? 'библиотека' : '',
    ].some((q) => canon(q).includes(key)),
  )
  const score = (p: Place) => (p.num === key ? 100 : p.num!.startsWith(key) ? 10 : 0)
  return matches.sort((a, b) => score(b) - score(a) || a.id.localeCompare(b.id, 'ru'))
}
export const unmapped: Record<string, { message: string; ref: string }> = {
  '116цв': {
    message: 'Приёмная комиссия упоминается на сайте ТОГУ. Точная дверь на схеме не определена.',
    ref: 'dept',
  },
  '144ц': {
    message: 'Библиотека упоминает 144ц. Координаты помещения не подтверждены.',
    ref: 'library',
  },
  '15п': {
    message: 'ТОГУ упоминает 15п рядом с холлом. Точное положение не установлено.',
    ref: 'post',
  },
  лифт: {
    message: 'Лифт указан в документах вуза. Его положение и остановки требуют проверки.',
    ref: 'access',
  },
  пятак: {
    message: 'Холл находится на втором этаже в центре. Точка на схеме пока не сверена.',
    ref: 'hall2',
  },
  главныйвход: {
    message: 'Не удалось подтвердить связь входа с коридором. Выберите точку внутри здания.',
    ref: 'map',
  },
}
export function pointAt(p: Point): Place | undefined {
  const aisle = plan(p.f)?.aisles.find((r) => inside(r, p.x, p.z))
  if (!aisle) return
  const q = snap(p, (x, z) => inside(aisle, x, z))
  if (!q) return
  const pt = q.point
  return {
    ...pt,
    id: ['pin', pt.f, pt.x, pt.z].join(':'),
    anchor: q.anchor,
    ids: [],
    refs: [],
    kind: 'point',
    title: 'Точка в коридоре',
    label: 'На ближайшей линии прохода',
  }
}
export const door = (p: Place, index: number) => nodes[p.ids[index]]
