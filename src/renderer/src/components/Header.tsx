import { providerName } from '../../../shared/providers'
import { deleteSession, openRenameModal, togglePin } from '../actions/sessions'
import { api } from '../lib/api'
import { shortPath } from '../lib/util'
import { currentMode, findSession, isInstalled, selectActiveChat, useStore } from '../store'
import { t } from '../../../shared/i18n'

export function Header() {
  const hasChat = useStore((s) => Boolean(selectActiveChat(s)))
  const provider = useStore((s) => selectActiveChat(s)?.provider)
  const title = useStore((s) => selectActiveChat(s)?.title ?? '')
  const cwd = useStore((s) => selectActiveChat(s)?.cwd)
  const sessionId = useStore((s) => selectActiveChat(s)?.sessionId)
  const running = useStore((s) => selectActiveChat(s)?.running ?? false)
  const session = useStore((s) => (s.activeKey ? findSession(s, s.activeKey) : undefined))
  const mode = useStore((s) => {
    const chat = selectActiveChat(s)
    return chat ? currentMode(s, chat) : ''
  })
  const modeLabel = useStore((s) => {
    const chat = selectActiveChat(s)
    if (!chat) return ''
    const m = currentMode(s, chat)
    return s.capabilities[chat.provider]?.modes.find((opt) => opt.id === m)?.name ?? m
  })
  const installed = useStore((s) => {
    const chat = selectActiveChat(s)
    return chat ? isInstalled(s, chat.provider) : false
  })

  if (!hasChat || !provider) return <header id="header" hidden />

  const sub = [
    providerName(provider),
    cwd ? shortPath(cwd) : '',
    session?.id ?? sessionId ?? t('新對話'),
    `mode: ${modeLabel || mode}`,
    running ? t('執行中…') : ''
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <header id="header">
      <div className="h-text">
        <div id="h-title">{session?.title ?? title}</div>
        <div id="h-sub">{sub}</div>
      </div>
      <div className="h-actions">
        <button
          id="btn-pin"
          className={`btn icon${session?.pinned ? ' active' : ''}`}
          hidden={!session}
          title={session?.pinned ? t('取消釘選') : t('釘選到最上方')}
          onClick={() => session && void togglePin(session)}
        >
          📌
        </button>
        <button id="btn-rename" className="btn icon" hidden={!session} title={t('重新命名')} onClick={() => session && openRenameModal(session)}>
          ✎
        </button>
        <button
          id="btn-terminal"
          className="btn"
          title={t('在系統原生終端機開啟此對話')}
          disabled={!installed}
          onClick={() => void api.openInTerminal(provider, sessionId, cwd)}
        >
          {t('>_ 終端機開啟')}
        </button>
        <button id="btn-delete" className="btn danger" hidden={!session} title={t('刪除 session')} onClick={() => session && void deleteSession(session)}>
          {t('刪除')}
        </button>
      </div>
    </header>
  )
}
