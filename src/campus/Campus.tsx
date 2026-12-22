import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, Map as MapIcon, Download } from 'lucide-react'
import { base, readPlan, revision, type Plan } from './data/prepare'
import { installPlan, planData } from './data/plan'
import css from './styles.css?inline'

const Viewer = React.lazy(() => import('./main'))
let memoryOnly = false
const cacheName = 'togu-campus-v1'
const key = '/offline-campus/' + revision
type Props = { room: string; exit: () => void }

async function saved() {
  if (planData) return planData
  const response = await (await caches.open(cacheName)).match(key)
  if (!response) return
  const data: Plan = await response.json()
  if (data.floors?.length === 6 && data.network?.edges.length === 3257 && data.catalog?.length === 197)
    return data
}

async function download(signal: AbortSignal) {
  const data = await readPlan(async (file) => {
    const response = await fetch(base + file, {
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal,
      cache: 'no-store',
    })
    if (!response.ok) throw Error('HTTP ' + response.status)
    return response.arrayBuffer()
  })
  if (signal.aborted) throw Error('Прервано')
  try {
    await (await caches.open(cacheName)).put(key, new Response(JSON.stringify(data)))
    return { data, persistent: true }
  } catch {
    return { data, persistent: false }
  }
}

class MapError extends React.Component<React.PropsWithChildren<{ exit: () => void }>> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    return this.state.failed ? (
      <div className="welcome">
        <p>Не удалось отобразить карту. Попробуйте обновить Android System WebView.</p>
        <button className="primary" onClick={this.props.exit}>
          К расписанию
        </button>
      </div>
    ) : (
      this.props.children
    )
  }
}

function Screen(props: Props) {
  const [status, set] = useState<'checking' | 'ask' | 'loading' | 'ready' | 'error'>('checking')
  const [temporary, warn] = useState(memoryOnly)
  const request = useRef<AbortController>()
  useEffect(() => {
    let active = true
    saved()
      .catch(() => undefined)
      .then((data) => {
        if (!active) return
        if (data) installPlan(data)
        set(data ? 'ready' : 'ask')
      })
    return () => {
      active = false
      request.current?.abort()
    }
  }, [])
  async function start() {
    set('loading')
    const controller = new AbortController()
    request.current = controller
    const timeout = setTimeout(() => controller.abort(), 35000)
    try {
      const { data, persistent } = await download(controller.signal)
      if (controller.signal.aborted) throw Error()
      installPlan(data)
      memoryOnly = !persistent
      warn(memoryOnly)
      set('ready')
    } catch {
      controller.abort()
      set('error')
    } finally {
      clearTimeout(timeout)
    }
  }
  if (status === 'ready')
    return (
      <MapError exit={props.exit}>
        <React.Suspense fallback={<div className="welcome">Открываем карту…</div>}>
          <Viewer {...props} temporary={temporary} />
        </React.Suspense>
      </MapError>
    )
  return (
    <div className="welcome">
      <button className="return" onClick={props.exit}>
        <ArrowLeft size={18} />К расписанию
      </button>
      <div className="intro">
        <MapIcon size={34} color="#ff9b50" />
        <h1>Карта ТОГУ</h1>
        <p>Главный корпус · Тихоокеанская, 136</p>
        {props.room && <strong>Из расписания · {props.room}</strong>}
        <p>
          Шесть этажей по открытой схеме{' '}
          <a
            href={'https://github.com/RomixTheCat/togu-map-gis/tree/' + revision}
            target="_blank"
            rel="noreferrer"
          >
            RomixTheCat
          </a>
          . Проходы не проверены на месте.
        </p>
        <p>
          При первой загрузке приложение получит файлы с GitHub и сохранит карту для работы без сети.
          Сведения о занятиях не отправляются.
        </p>
        {status === 'error' && (
          <p role="alert">
            Не удалось загрузить или проверить схему. Проверьте подключение и повторите попытку.
          </p>
        )}
        <button
          className="primary"
          onClick={start}
          disabled={status === 'checking' || status === 'loading'}
        >
          <Download size={18} />
          {status === 'checking'
            ? 'Проверяем карту…'
            : status === 'loading'
              ? 'Загружаем…'
              : status === 'error'
                ? 'Повторить'
                : 'Загрузить карту · 2 МБ'}
        </button>
      </div>
    </div>
  )
}

// Isolate the map controls and styles from the schedule's Tailwind reset.
export default function Campus(props: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const host = useRef<HTMLDivElement>(null)
  const [root, mount] = useState<ShadowRoot>()
  useLayoutEffect(() => {
    const el = dialog.current!,
      target = host.current!
    mount(target.shadowRoot || target.attachShadow({ mode: 'open' }))
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    el.showModal()
    return () => {
      el.close()
      document.body.style.overflow = previous
    }
  }, [])
  return (
    <dialog
      className="campusDialog"
      aria-label="Карта ТОГУ"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault()
        props.exit()
      }}
    >
      <div ref={host} />
      {root &&
        createPortal(
          <>
            <style>{css}</style>
            <Screen {...props} />
          </>,
          root,
        )}
    </dialog>
  )
}
