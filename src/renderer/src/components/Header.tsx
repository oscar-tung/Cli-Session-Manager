import { providerName } from '../../../shared/providers'
import { deleteSession, openRenameModal, togglePin } from '../actions/sessions'
import { api } from '../lib/api'
import { shortPath } from '../lib/util'
import { currentMode, findSession, isInstalled, selectActiveChat, useStore } from '../store'
import { t } from '../../../shared/i18n'

export function Header() {
  const c = useStore(selectActiveChat)
  const session = useStore((s) => (s.activeKey ? findSession(s, s.activeKey) : undefined))
  const mode = useStore((s) => {
    const chat = selectActiveChat(s)
    return chat ? currentMode(s, chat) : ''
  })
  const installed = useStore((s) => {
    const chat = selectActiveChat(s)
    return chat ? isInstalled(s, chat.provider) : false
  })

  if (!c) return <header id="header" hidden />

  const sub = [
    providerName(c.provider),
    c.cwd ? shortPath(c.cwd) : '',
    session?.id ?? c.sessionId ?? t('新對話'),
    `mode: ${mode}`,
    c.running ? t('執行中…') : ''
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <header id="header">
      <div className="h-text">
        <div id="h-title">{session?.title ?? c.title}</div>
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
          onClick={() => void api.openInTerminal(c.provider, c.sessionId, c.cwd)}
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
