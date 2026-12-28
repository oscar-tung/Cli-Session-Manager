import { useEffect, useRef } from 'react'
import { getLang } from '../../shared/i18n'
import { ALL_PROVIDERS } from '../../shared/providers'
import { ensureCapabilities } from './actions/capabilities'
import { installGlobalKeys } from './actions/keys'
import { detectClis, refresh } from './actions/sessions'
import { registerStreamHandlers } from './actions/stream'
import { checkForUpdate } from './actions/update'
import { MainPane } from './components/ChatPane'
import { Modals } from './components/Modals'
import { Sidebar } from './components/Sidebar'
import { getState, mutate, selectActiveChat, useStore } from './store'

export function App() {
  useAppEffects()
  return (
    <>
      <div id="app">
        <Sidebar />
        <Resizer />
        <MainPane />
      </div>
      <Modals />
    </>
  )
}

/** 屬於整個視窗的副作用：IPC 監聽、快捷鍵、主題、定時輪詢。 */
function useAppEffects(): void {
  const provider = useStore((s) => s.provider)
  const fontSize = useStore((s) => s.chatFontSize)

  // 強調色跟隨所選的 AI。
  useEffect(() => {
    for (const p of ALL_PROVIDERS) if (p !== 'claude') document.body.classList.toggle(p, p === provider)
  }, [provider])

  useEffect(() => {
    document.documentElement.lang = getLang()
  }, [])

  useEffect(() => {
    document.documentElement.style.setProperty('--chat-fs', `${fontSize}px`)
  }, [fontSize])

  useEffect(() => {
    registerStreamHandlers()
    const removeKeys = installGlobalKeys()
    void (async () => {
      await detectClis(false)
      await refresh()
      // 只在啟動時檢查一次新版本，放在 session 清單之後，避免拖慢首次載入。
      void checkForUpdate()
    })()

    let lastCapSync = 0
    const onFocus = () => {
      const s = getState()
      const active = selectActiveChat(s)
      if (active?.attention) {
        mutate((d) => {
          d.chats[active.key].attention = false
        })
      }
      if (Date.now() - lastCapSync >= 5000) {
        lastCapSync = Date.now()
        void ensureCapabilities(s.provider, true, active?.cwd)
      }
      void refresh(undefined, true)
    }
    window.addEventListener('focus', onFocus)
    const poll = setInterval(() => {
      if (document.hasFocus()) void refresh(undefined, true)
    }, 15000)
    const clock = setInterval(
      () =>
        mutate((s) => {
          s.clock++
        }),
      60000
    )
    return () => {
      removeKeys()
      window.removeEventListener('focus', onFocus)
      clearInterval(poll)
      clearInterval(clock)
    }
  }, [])
}

/** 側欄與對話區之間的拖曳把手；寬度會被記住。 */
function Resizer() {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const saved = localStorage.getItem('sideW')
    if (saved) document.documentElement.style.setProperty('--side-w', saved)
  }, [])

  const onMouseDown = (e: React.MouseEvent) => {
    e.preventDefault()
    ref.current?.classList.add('dragging')
    document.body.classList.add('resizing')
    let lastW = ''
    const move = (m: MouseEvent) => {
      lastW = `${Math.min(560, Math.max(240, m.clientX))}px`
      document.documentElement.style.setProperty('--side-w', lastW)
    }
    const up = () => {
      if (lastW) localStorage.setItem('sideW', lastW)
      ref.current?.classList.remove('dragging')
      document.body.classList.remove('resizing')
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  return <div id="resizer" ref={ref} onMouseDown={onMouseDown} />
}
