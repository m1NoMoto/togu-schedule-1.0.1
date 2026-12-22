import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import {
  Search,
  X,
  Layers3,
  LocateFixed,
  Navigation,
  ArrowDownUp,
  ListOrdered,
  Pause,
  Play,
  SkipForward,
  SkipBack,
  Footprints,
  ArrowUpRight,
  ChevronRight,
  ChevronDown,
  MapPin,
  Accessibility,
  Settings2,
  Check,
  Route as RouteIcon,
  DoorOpen,
  MousePointer2,
  Landmark,
  HelpCircle,
  GraduationCap,
  BookOpen,
  Dumbbell,
  LockKeyhole,
  RotateCcw,
  MoveVertical,
  Flag,
  Plus,
  Minus,
  Building2,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import {
  details,
  origin,
  destination,
  featured,
  canRoute,
  references,
  canon,
  unmapped,
  findPlaces,
  getPlace,
  places,
} from './data/places.ts'
import type { Place, Kind } from './data/places.ts'
import { levels } from './data/geometry.ts'
import { computeRoute, duration, locate, meters } from './navigation.ts'
import { Viewer } from './viewer.ts'

type Target = 'start' | 'end' | 'select'
const iconFor: Record<Kind, LucideIcon> = {
  room: DoorOpen,
  library: BookOpen,
  museum: Landmark,
  office: Building2,
  sport: Dumbbell,
  theatre: GraduationCap,
  wc: Building2,
  admission: Building2,
  point: MapPin,
}
function SpotIcon({ p }: { p: Place }) {
  const Icon = iconFor[p.kind]
  return <Icon size={20} />
}
function Ref({ code, children }: { code: string; children?: React.ReactNode }) {
  const row = references[code]
  return (
    <a className="ref" target="_blank" rel="noopener noreferrer" href={row[2]}>
      {children || row[0]} <ArrowUpRight size={13} />
    </a>
  )
}
function Evidence({ place, set }: { place: Place; set: (p: Place) => void }) {
  if (!place.num)
    return <div className="evidence">Точка привязана к ближайшей линии прохода в коридоре.</div>
  const base = getPlace(place.num)
  const source = place.refs[0]
  const evidence =
    source === 'yandex'
      ? 'Номер на Яндекс Картах'
      : source === 'life'
        ? 'Памятка TOGULIFE'
        : source === 'schedule'
          ? 'Архив расписания'
          : source === 'book'
            ? 'Справочник ТОГУ'
            : 'Номер в публикации ТОГУ'
  return (
    <div className="evidence">
      {place.note ? (
        <div className="caution">{place.note}</div>
      ) : (
        place.label !== 'Аудитория' && <div className="subtitle">{place.label}</div>
      )}
      <div className="proof">
        {place.refs.length ? (
          <>
            <Ref code={source}>{evidence}</Ref>
            <span>{references[place.refs[0]][1]}</span>
          </>
        ) : (
          <Ref code="map">Номер только по схеме</Ref>
        )}
      </div>
      {base.ids.length > 1 && (
        <div className="choice">
          <small>Дверь по схеме</small>
          <div>
            <button aria-pressed={place.ids.length > 1} onClick={() => set(base)}>
              Ближайшая
            </button>
            {base.ids.map((id, i) => (
              <button
                key={id}
                aria-label={'Дверь ' + (i + 1)}
                aria-pressed={place.ids.length === 1 && place.ids[0] === id}
                onClick={() => set({ ...base, ids: [id] })}
              >
                {i + 1}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
const stepTitle = (n: number) => n + ' этаж'
export default function CampusMap({
  room,
  exit,
  temporary,
}: {
  room: string
  exit: () => void
  temporary: boolean
}) {
  const initial = room ? getPlace(room) : undefined
  const routable = initial && canRoute(initial)
  const [missing, dismiss] = useState(Boolean(room && !initial))
  const [floor, setFloor] = useState(initial?.f || 2),
    [all, setAll] = useState(false),
    [flat, setFlat] = useState(false)
  const [spread, setSpread] = useState(0.71),
    [fit, refresh] = useState(0)
  const [start, setStart] = useState<Place | undefined>(),
    [end, setEnd] = useState<Place | undefined>(routable ? initial : undefined)
  const [selected, select] = useState<Place | undefined>(routable ? undefined : initial),
    [routeMode, setMode] = useState(!!routable)
  const [expanded, expand] = useState(false),
    [noStairs, accessible] = useState(false)
  const [target, setTarget] = useState<Target>('select'),
    [search, setSearch] = useState(false),
    [query, type] = useState('')
  const [info, help] = useState(false),
    [options, settings] = useState(false)
  const [play, run] = useState(false),
    [progress, jump] = useState<number | null>(null)
  const [autoFocus, focus] = useState<Place | undefined>(initial)
  const route = useMemo(
    () => (start && end ? computeRoute(start, end, noStairs) : null),
    [start, end, noStairs],
  )
  const preview = progress !== null && !!route
  const current = useMemo(() => (preview ? locate(route, progress) : null), [route, progress])
  const done = preview && progress >= route.length
  const results = useMemo(() => (query.trim() ? findPlaces(query) : featured), [query])
  const warning = unmapped[canon(query)]
  const map = useRef<Viewer | null>(null),
    base = useRef<HTMLCanvasElement>(null),
    model = useRef<HTMLCanvasElement>(null)
  const hud = useRef<HTMLCanvasElement>(null),
    compass = useRef<HTMLDivElement>(null),
    panel = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null),
    downY = useRef(0),
    wasDragging = useRef(false)
  const visibleRoute = routeMode && !selected
  const [obstruction, setHeight] = useState(216)
  const resetFit = () => {
    focus(undefined)
    refresh((n) => n + 1)
  }
  const goFloor = (n: number) => {
    setFloor(n)
    setAll(false)
    if (autoFocus?.f !== n) focus(undefined)
  }
  function stop() {
    run(false)
    jump(null)
  }
  function resetPick() {
    input.current?.blur()
    setTarget('select')
    setSearch(false)
    type('')
  }
  function clearSelection() {
    select(undefined)
    focus(undefined)
    resetPick()
  }
  function resetRoute() {
    stop()
    setMode(false)
    setStart(undefined)
    setEnd(undefined)
    expand(false)
    clearSelection()
    settings(false)
  }
  function example() {
    settings(false)
    dismiss(false)
    setStart(origin)
    setEnd(destination)
    accessible(false)
    setMode(true)
    expand(false)
    stop()
    clearSelection()
    help(false)
    setFlat(false)
    goFloor(2)
    resetFit()
  }
  function field(t: Target) {
    run(false)
    setTarget(t)
    type('')
    setSearch(true)
    settings(false)
    if (t !== 'select') expand(false)
  }
  function endpoint(p: Place, t: Target) {
    if (!canRoute(p)) return
    if (t === 'start') setStart(p)
    else setEnd(p)
    stop()
    clearSelection()
    setMode(true)
    expand(false)
    goFloor(p.f)
    resetFit()
  }
  function choose(p?: Place) {
    dismiss(false)
    if (!p) {
      if (selected) clearSelection()
      if (search) resetPick()
      settings(false)
      return
    }
    if (target !== 'select' && canRoute(p)) {
      endpoint(p, target)
      return
    }
    stop()
    resetPick()
    select(p)
    settings(false)
    expand(false)
    setAll(false)
    setFloor(p.f)
    focus(p)
  }
  const onPick = useRef(choose)
  onPick.current = choose
  function viewStep(i: number) {
    if (!route) return
    const j = Math.max(0, Math.min(route.steps.length, i))
    const pos = j === route.steps.length ? route.length : route.steps[j].offset
    run(false)
    jump(pos)
    expand(false)
    setAll(false)
    setFloor(locate(route, pos).p.f)
    resetFit()
  }
  function launch() {
    if (!route) return
    if (progress === null || progress >= route.length) {
      jump(0)
      setFloor(start!.f)
    } else setFloor(locate(route, progress).p.f)
    resetPick()
    setAll(false)
    expand(false)
    resetFit()
    run(true)
  }
  function flip() {
    setStart(end)
    setEnd(start)
    stop()
    if (end) goFloor(end.f)
    resetFit()
  }
  function toggleAccess() {
    stop()
    accessible(!noStairs)
  }
  function close() {
    if (info) help(false)
    else if (options) settings(false)
    else if (search || target !== 'select') resetPick()
    else if (expanded) expand(false)
    else if (preview) stop()
    else if (selected) clearSelection()
    else if (all) setAll(false)
  }
  const view = {
    floor,
    all,
    flat,
    spread,
    fit,
    obstruction,
    focus: autoFocus,
    selected,
    start: visibleRoute ? start : undefined,
    end: visibleRoute ? end : undefined,
    route: visibleRoute ? route : null,
    traveller: current?.p,
    done,
  }
  useLayoutEffect(() => {
    map.current = new Viewer(
      { base: base.current!, model: model.current!, hud: hud.current!, compass: compass.current! },
      view,
      (p) => onPick.current(p),
    )
    return () => map.current?.disconnect()
  }, [])
  useLayoutEffect(() => {
    map.current?.update(view)
  })
  useLayoutEffect(() => {
    const el = panel.current!
    const resize = () => setHeight(el.offsetHeight)
    resize()
    const obs = new ResizeObserver(resize)
    obs.observe(el)
    return () => obs.disconnect()
  }, [])
  useEffect(() => {
    if (!play || !route) return
    let id = 0,
      last = performance.now(),
      pos = progress || 0
    function step(t: number) {
      const dt = Math.max(0, Math.min(0.1, (t - last) / 1000))
      last = t
      const { mode } = locate(route!, pos)
      pos = Math.min(route!.length, pos + dt * (mode === 'walk' ? 9.0 : 4.5))
      jump(pos)
      if (pos >= route!.length) {
        run(false)
        return
      }
      id = requestAnimationFrame(step)
    }
    id = requestAnimationFrame(step)
    return () => cancelAnimationFrame(id)
  }, [play, route])
  useEffect(() => {
    if (current && play) setFloor(current.p.f)
    else if (done && end) setFloor(end.f)
  }, [current?.p.f, play, done])
  useEffect(() => {
    if (search) input.current?.focus()
    else input.current?.blur()
  }, [search])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (
          info ||
          options ||
          search ||
          target !== 'select' ||
          expanded ||
          preview ||
          selected ||
          all
        ) {
          e.preventDefault()
          close()
        }
        return
      }
      if (e.composedPath()[0] instanceof HTMLInputElement || info) return
      if (e.key === '/') {
        e.preventDefault()
        field('select')
      }
      if (e.key === '+' || e.key === '=') map.current?.zoom(1.3)
      if (e.key === '-') map.current?.zoom(0.77)
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight')
        map.current?.rotate(e.key === 'ArrowLeft' ? -0.23 : 0.23)
      if (levels.includes(Number(e.key))) {
        run(false)
        if (selected?.f !== +e.key) select(undefined)
        goFloor(+e.key)
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  const pickHint = target === 'start' ? 'Откуда' : 'Куда'
  const activeStep = route && current ? route.steps[current.index] : undefined
  const toggleStack = () => {
    run(false)
    setFlat(false)
    setAll(!all)
    focus(undefined)
    expand(false)
  }
  const panelHandlers = {
    onPointerDown: (e: React.PointerEvent) => {
      downY.current = e.clientY
      wasDragging.current = false
      e.currentTarget.setPointerCapture(e.pointerId)
    },
    onPointerUp: (e: React.PointerEvent) => {
      const d = e.clientY - downY.current
      if (Math.abs(d) > 16) {
        expand(d < 0)
        wasDragging.current = true
      }
    },
    onClick: () => {
      if (!wasDragging.current) expand(!expanded)
    },
  }
  return (
    <div className={expanded ? 'app sheetOpen' : 'app'}>
      <div className="scene" aria-label="Главный корпус ТОГУ · рабочая схема">
        <canvas className="base" ref={base} />
        <canvas ref={model} />
        <canvas
          ref={hud}
          className="hud"
          data-testid="map"
          aria-label="Карта ТОГУ, Тихоокеанская, 136"
        />
      </div>
      <div className="identity">
        <button className="return" aria-label="К расписанию" onClick={exit}>
          <ArrowLeft size={18} />
          Назад
        </button>
        <button
          className="draft"
          onClick={() => {
            run(false)
            help(true)
          }}
          title="Источники и ограничения"
        >
          Черновик
        </button>
      </div>
      {temporary && (
        <div className="temp" role="status">
          Карта не сохранилась для работы без сети
        </div>
      )}
      <div className="rightTop">
        <button
          className="compass surface"
          title="Вернуть ориентацию плана"
          aria-label="Вернуть ориентацию плана"
          onClick={() => map.current?.rotate(0, true)}
        >
          <div ref={compass}>
            <svg width="26" height="30" viewBox="0 0 26 30">
              <path d="M13 1 4 25 13 19Z" fill="#fafafa" />
              <path d="M13 1 22 25 13 19Z" fill="#98999c" />
            </svg>
          </div>
        </button>
      </div>
      <div className="rail">
        <div className="floors surface">
          <button
            title="Все этажи"
            aria-label="Все этажи"
            aria-pressed={all}
            className={all ? 'active' : ''}
            onClick={toggleStack}
          >
            <Layers3 size={21} />
          </button>
          <span className="divider" />
          {[...levels].reverse().map((f) => (
            <button
              key={f}
              onClick={() => {
                run(false)
                goFloor(f)
                if (selected?.f !== f) select(undefined)
              }}
              aria-label={stepTitle(f)}
              aria-pressed={!all && f === floor}
              className={!all && f === floor ? 'active' : ''}
            >
              {f}
            </button>
          ))}
        </div>
        <div className="views surface">
          <button
            className="dimension"
            title={flat ? 'Изометрический вид' : 'Вид сверху'}
            onClick={() => {
              setAll(false)
              setFlat(!flat)
              focus(undefined)
            }}
          >
            {flat ? '3D' : '2D'}
          </button>
          <span className="divider" />
          <button title="Вернуть камеру" aria-label="Вернуть камеру" onClick={resetFit}>
            <LocateFixed size={21} />
          </button>
        </div>
        <div className="zoom surface">
          <button title="Приблизить" onClick={() => map.current?.zoom(1.35)}>
            <Plus size={19} />
          </button>
          <span className="divider" />
          <button title="Отдалить" onClick={() => map.current?.zoom(1 / 1.35)}>
            <Minus size={19} />
          </button>
        </div>
      </div>
      {all && !search && (
        <div className="spacing surface">
          <MoveVertical size={17} />
          <label htmlFor="spread">Раздвинуть этажи</label>
          <input
            id="spread"
            aria-label="Раздвинуть этажи"
            type="range"
            min="0"
            max="1"
            step=".01"
            value={spread}
            onChange={(e) => setSpread(+e.target.value)}
          />
        </div>
      )}
      <div className="footnote">
        <span>ТОГУ · Тихоокеанская, 136</span>
        <button
          aria-label="Справка"
          title="Справка"
          onClick={() => {
            run(false)
            help(true)
          }}
        >
          <HelpCircle size={20} />
        </button>
      </div>
      <div className="sheet" ref={panel}>
        {missing ? (
          <section className="surface card place">
            <h2>{room}</h2>
            <p className="caution">
              {unmapped[room]?.message || 'Этого номера пока нет на карте главного корпуса.'}
            </p>
            <button className="primary" onClick={() => dismiss(false)}>
              Посмотреть карту
            </button>
          </section>
        ) : selected ? (
          <section className="surface card place">
            <div className="placeHead">
              <span className="roundIcon">
                <SpotIcon p={selected} />
              </span>
              <div>
                <h2>{selected.title}</h2>
                <p>{details(selected)}</p>
              </div>
              <button className="clear" title="Закрыть" onClick={clearSelection}>
                <X size={20} />
              </button>
            </div>
            <Evidence place={selected} set={select} />
            {!canRoute(selected) ? (
              <div className="blocked">
                <LockKeyhole size={16} />
                Нет проверенной связи с коридором
              </div>
            ) : (
              <div className="actions equal">
                <button className="quiet" onClick={() => endpoint(selected, 'start')}>
                  <Navigation size={17} />
                  Отсюда
                </button>
                <button className="primary" onClick={() => endpoint(selected, 'end')}>
                  <MapPin size={18} />
                  Сюда
                </button>
              </div>
            )}
          </section>
        ) : visibleRoute ? (
          <section
            className={'surface card route' + (expanded ? ' open' : '') + (preview ? ' preview' : '')}
          >
            <button
              className="handle"
              aria-label={expanded ? 'Свернуть панель' : 'Развернуть панель'}
              {...panelHandlers}
            >
              <i />
            </button>
            {preview && current && activeStep ? (
              <>
                <div className="guideHeader">
                  <span className="roundIcon">
                    {done ? <Check /> : activeStep.type === 'stairs' ? <Footprints /> : <Navigation />}
                  </span>
                  <div className="guideText">
                    <small>
                      {done
                        ? 'Конец просмотра'
                        : 'Шаг ' +
                          (current.index + 1) +
                          ' из ' +
                          route.steps.length +
                          ' · ' +
                          stepTitle(current.p.f)}
                    </small>
                    <h3>{done ? end?.title : activeStep.label}</h3>
                  </div>
                  <button className="clear" title="Завершить просмотр" onClick={stop}>
                    <X size={20} />
                  </button>
                </div>
                <input
                  aria-label="Позиция на маршруте"
                  type="range"
                  min={0}
                  step=".01"
                  max={route.length}
                  value={progress}
                  onChange={(e) => {
                    run(false)
                    const p = +e.target.value
                    jump(p)
                    goFloor(locate(route, p).p.f)
                  }}
                />
                <div className="playControls">
                  <span>{done ? 'Финиш на схеме' : meters(route.length - progress) + ' до цели'}</span>
                  <button
                    title="Назад"
                    onClick={() => viewStep(done ? route.steps.length - 1 : current.index - 1)}
                  >
                    <SkipBack size={18} />
                  </button>
                  <button
                    className="primary"
                    title={play ? 'Пауза' : done ? 'Повторить' : 'Продолжить'}
                    onClick={() => (play ? run(false) : launch())}
                  >
                    {play ? (
                      <Pause size={18} fill="currentColor" />
                    ) : done ? (
                      <RotateCcw size={19} />
                    ) : (
                      <Play size={18} fill="currentColor" />
                    )}
                  </button>
                  <button title="Далее" disabled={done} onClick={() => viewStep(current.index + 1)}>
                    <SkipForward size={18} />
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="summary">
                  <Footprints className="walking" size={23} />
                  {route ? (
                    <>
                      <h2>≈ {duration(route.seconds)}</h2>
                      <i />
                      <span className="distance">{meters(route.length)}</span>
                    </>
                  ) : (
                    <h2>Маршрут</h2>
                  )}
                  <button
                    className={'filter' + (noStairs ? ' enabled' : '')}
                    aria-label="Параметры маршрута"
                    title="Параметры маршрута"
                    onClick={() => settings(!options)}
                  >
                    {noStairs ? <Accessibility size={19} /> : <Settings2 size={19} />}
                  </button>
                  <button
                    className="clear"
                    aria-label="Закрыть маршрут"
                    title="Закрыть маршрут"
                    onClick={resetRoute}
                  >
                    <X size={19} />
                  </button>
                </div>
                <div className="statusLine">
                  {!start && end
                    ? 'Укажите, откуда идти · Путь не проверен на месте'
                    : 'По схеме · Путь не проверен на месте'}
                </div>
                {(options || expanded) && (
                  <button
                    role="switch"
                    aria-checked={noStairs}
                    className="switch"
                    onClick={toggleAccess}
                  >
                    <Accessibility size={18} />
                    Без лестниц
                    <i />
                  </button>
                )}
                <div className="points">
                  <div className="symbols">
                    <i />
                    <em />
                    <MapPin size={17} fill="var(--accent)" color="var(--accent)" />
                    <b />
                  </div>
                  <div className="fields">
                    {(['start', 'end'] as const).map((t, i) => {
                      const p = t === 'start' ? start : end,
                        label = i ? 'Куда' : 'Откуда'
                      return (
                        <button key={t} aria-label={label} title={label} onClick={() => field(t)}>
                          <span className={!p ? 'muted' : ''}>
                            {p?.num && p.title.includes(' · ') ? (
                              <>
                                <b>{p.num}</b>
                                <span className="namePart"> · {p.title.split(' · ')[0]}</span>
                              </>
                            ) : (
                              p?.title || label
                            )}
                          </span>
                          {p && (
                            <small>
                              {p.num && p.ids.length === 1 && getPlace(p.num).ids.length > 1
                                ? 'дв. ' + (getPlace(p.num).ids.indexOf(p.ids[0]) + 1) + ' · '
                                : ''}
                              {p.f} эт.
                            </small>
                          )}
                        </button>
                      )
                    })}
                  </div>
                  <button
                    title="Поменять местами"
                    aria-label="Поменять местами"
                    onClick={flip}
                    className="swap"
                  >
                    <ArrowDownUp size={19} />
                  </button>
                </div>
                {start && end && !route && (
                  <p className="alert">
                    {start.id === end.id
                      ? 'Выберите разные точки маршрута'
                      : noStairs
                        ? 'Связь без лестниц не подтверждена. Остановки лифта не нанесены.'
                        : 'На схеме нет пути между точками'}
                  </p>
                )}
              </>
            )}
            {expanded && route && (
              <div className="steps">
                {route.steps.map((s, i) => (
                  <button
                    key={i}
                    className={current?.index === i ? 'current' : ''}
                    onClick={() => viewStep(i)}
                  >
                    <i>{i + 1}</i>
                    <span>
                      {s.label}
                      <small>
                        {stepTitle(s.a.f)} · {meters(s.length)}
                      </small>
                    </span>
                    <ChevronRight size={17} />
                  </button>
                ))}
                <button onClick={() => viewStep(route.steps.length)}>
                  <Flag size={17} />
                  {end?.title}
                </button>
              </div>
            )}
            {!preview && (
              <div className="actions">
                <button className="primary" disabled={!route} onClick={launch}>
                  <Navigation size={18} fill="currentColor" />
                  Начать
                </button>
                <button
                  className="quiet"
                  disabled={!route && !expanded}
                  onClick={() => expand(!expanded)}
                >
                  {expanded ? <ChevronDown size={20} /> : <ListOrdered size={20} />}
                  {expanded ? 'Свернуть' : 'Шаги'}
                </button>
              </div>
            )}
          </section>
        ) : (
          <button
            className="newRoute primary"
            onClick={() => {
              setMode(true)
              field('start')
            }}
          >
            <RouteIcon size={20} />
            Маршрут
          </button>
        )}
      </div>
      {search && <div className="backdrop" onClick={resetPick} />}
      <div className={'searchBox' + (search ? ' searching' : '')}>
        <div className="finder surface">
          <Search size={21} />
          <input
            ref={input}
            placeholder={target === 'select' ? 'Найти аудиторию или место' : pickHint}
            aria-label="Поиск"
            value={query}
            onChange={(e) => type(e.target.value)}
            onFocus={() => {
              setSearch(true)
              run(false)
              settings(false)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && results.length) choose(results[0])
            }}
          />
          {search ? (
            <button aria-label="Закрыть поиск" onClick={resetPick}>
              <X size={20} />
            </button>
          ) : (
            <button className="keycap" title="Поиск" onClick={() => field('select')}>
              /
            </button>
          )}
        </div>
        {search && (
          <div className="results surface">
            <button
              className="onMap"
              onClick={() => {
                setSearch(false)
                type('')
              }}
            >
              <MousePointer2 size={19} />
              {target === 'select' ? 'Выбрать на карте' : pickHint + ' · Выбрать на карте'}
              <ChevronRight size={17} />
            </button>
            <h4>{query.trim() ? 'Результаты' : 'Ориентиры главного корпуса'}</h4>
            {warning && (
              <div className="missing">
                {warning.message}
                <Ref code={warning.ref}>Источник</Ref>
              </div>
            )}
            {results.map((p) => (
              <button className="result" key={p.id} onClick={() => choose(p)}>
                <span className="kind">
                  <SpotIcon p={p} />
                </span>
                <span>
                  {p.title}
                  <small>
                    {details(p)}
                    {!canRoute(p) ? ' · Только просмотр' : ''}
                  </small>
                </span>
                <ArrowUpRight size={16} />
              </button>
            ))}
            {!results.length && !warning && <p className="empty">В справочнике карты совпадений нет</p>}
          </div>
        )}
        {!search && target !== 'select' && (
          <div className="hint surface">
            {pickHint} · Нажмите на карту
            <button title="Отмена" onClick={resetPick}>
              <X size={18} />
            </button>
          </div>
        )}
      </div>
      {info && (
        <div className="dialogLayer" onClick={() => help(false)}>
          <article
            role="dialog"
            aria-modal="true"
            aria-label="О карте"
            className="surface info"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="summary">
              <h2>Главный корпус ТОГУ</h2>
              <button className="clear" title="Закрыть" onClick={() => help(false)}>
                <X size={20} />
              </button>
            </div>
            <p>
              Тихоокеанская, 136 · Хабаровск. Рабочая схема шести уровней. Путь до двери рассчитан по
              открытым данным. На месте не проверен. Не используйте для эвакуации.
            </p>
            <h3>Управление</h3>
            <p>
              Касанием выберите помещение или точку коридора. Перемещайте карту одним пальцем,
              масштабируйте и вращайте двумя. Чтобы наклонить сцену, проведите двумя пальцами вверх или
              вниз.
            </p>
            <p>
              На компьютере поворачивайте и наклоняйте модель правой кнопкой мыши, меняйте масштаб
              колесом. Стрелки вправо и влево поворачивают карту.
            </p>
            <h3>Границы данных</h3>
            <p>
              Светлые участки — коридоры, серые — доступные для просмотра помещения. Тёмная штриховка
              скрывает остальную планировку. Высота стен и расстояние между слоями условны. В паспорте
              2019 года указано семь этажей, в схеме их шесть. Стрелка показывает ориентацию исходного
              плана.
            </p>
            <p>
              В справочнике {places.length} помещений. К {places.filter(canRoute).length} из них есть
              путь по графу. Подсветка номера означает выбор. Публикации подтверждают использование
              номера. Линия заканчивается у двери по схеме. В карточке можно выбрать одну из нескольких
              дверей, номера дверей условны.
            </p>
            <p>
              Режим «Без лестниц» исключает лестничные участки. Ровность пола и доступность проходов не
              проверены. Для оценки времени принята скорость 1,25 м/с, переход между этажами условно
              равен 10 м.
            </p>
            <h3>Источники</h3>
            <p>
              <Ref code="map">Поэтажные планы RomixTheCat</Ref> от 13.12.2026. Сторонний проект.
              Актуальность исходных обмеров неизвестна. Лицензия на распространение не найдена. Версия
              для личной проверки.
            </p>
            <p>
              <Ref code="num">Памятка ТОГУ о номерах</Ref>
              <br />
              <Ref code="library">Библиотека ТОГУ</Ref>
              <br />
              <Ref code="access">Архивный паспорт доступности</Ref>
            </p>
            <button className="primary" onClick={example}>
              <RotateCcw size={18} />
              Показать 227л → 257ц
            </button>
          </article>
        </div>
      )}
    </div>
  )
}
