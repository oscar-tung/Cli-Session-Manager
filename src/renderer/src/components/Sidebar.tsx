import { memo, useEffect, useMemo, useRef } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { ALL_PROVIDERS, providerName } from '../../../shared/providers'
import type { ProviderId, SessionInfo } from '../../../shared/types'
import { discardPendingChat, newSession, openSession, showChat, stopChat } from '../actions/chat'
import {
  batchDeleteSessions,
  deleteSession,
  detectClis,
  exitSelectMode,
  openRenameModal,
  refresh,
  selectProvider,
  toggleGroup,
  togglePin,
  toggleSelected
} from '../actions/sessions'
import { openUpdateModal } from '../actions/update'
import { api } from '../lib/api'
import {
  basename,
  dateBucket,
  fmtSize,
  isHomeDir,
  isScratch,
  projectLabel,
  projectRoot,
  relTime,
  resumeCommand,
  shortPath
} from '../lib/util'
import {
  NO_FOLDER,
  PINNED_GROUP,
  getState,
  isInstalled,
  mutate,
  setStatus,
  useStore,
  visibleSessions,
  type ChatViewState
} from '../store'
import { CloseIcon, StopIcon, TrashIcon } from './icons'

export function Sidebar() {
  return (
    <aside id="sidebar">
      <ProviderSwitcher />
      <Toolbar />
      <SearchRow />
      <BatchBar />
      <SessionList />
      <UpdateBanner />
      <StatusLine />
    </aside>
  )
}

// ---------------------------------------------------------------- provider 切換器
function versionText(p: ProviderId): string {
  const st = getState().cliStatuses[p]
  if (!st) return ''
  if (!st.installed) return '未安裝'
  return st.version ? st.version.split(/\s+/)[0] : '已安裝'
}

function ProviderSwitcher() {
  const provider = useStore((s) => s.provider)
  const open = useStore((s) => s.providerMenuOpen)
  const statuses = useStore((s) => s.cliStatuses)
  const rootRef = useRef<HTMLDivElement>(null)
  const st = statuses[provider]
  const name = providerName(provider)

  useEffect(() => {
    if (!open) return
    const onClick = (ev: MouseEvent) => {
      if (!rootRef.current?.contains(ev.target as Node)) setOpen(false)
    }
    document.addEventListener('click', onClick)
    return () => document.removeEventListener('click', onClick)
  }, [open])

  const setOpen = (v: boolean) =>
    mutate((s) => {
      s.providerMenuOpen = v
    })

  return (
    <div className="provider-switcher" id="provider-switcher" ref={rootRef}>
      <button
        type="button"
        className={`ps-trigger${open ? ' open' : ''}`}
        id="ps-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        title={
          st ? (st.installed ? `${name} (${st.version || '已安裝'}) — 點擊切換 AI` : `${name}（未安裝）— 點擊切換 AI`) : '點擊切換 AI'
        }
        onClick={(ev) => {
          ev.stopPropagation()
          setOpen(!open)
        }}
      >
        <span className="ps-dot" id="ps-dot" data-provider={provider}></span>
        <span className="ps-label" id="ps-label">
          {name}
        </span>
        <span className={`ps-meta${st && !st.installed ? ' uninstalled' : ''}`} id="ps-meta">
          {st && !st.installed ? '未安裝' : st?.version ? st.version.split(/\s+/)[0] : ''}
        </span>
        <span className="ps-chevron" aria-hidden="true">
          ▾
        </span>
      </button>
      <div className="ps-menu" id="ps-menu" role="listbox" hidden={!open}>
        {open &&
          ALL_PROVIDERS.map((p) => (
            <button
              key={p}
              type="button"
              className={`ps-option${p === provider ? ' active' : ''}${statuses[p] && !statuses[p]!.installed ? ' uninstalled' : ''}`}
              data-provider={p}
              role="option"
              aria-selected={p === provider}
              onClick={() => selectProvider(p)}
            >
              <span className="ps-dot" data-provider={p}></span>
              <span className="ps-opt-name">{providerName(p)}</span>
              <span className="ps-opt-status">{versionText(p)}</span>
              <span className="ps-check">{p === provider ? '✓' : ''}</span>
            </button>
          ))}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------- 工具列 / 搜尋 / 批次操作列
function Toolbar() {
  const provider = useStore((s) => s.provider)
  const installed = useStore((s) => isInstalled(s, s.provider))
  const notifyEnabled = useStore((s) => s.notifyEnabled)
  return (
    <div className="toolbar">
      <button
        id="btn-new"
        className="btn primary"
        disabled={!installed}
        title={installed ? '開新 session (Ctrl+N)' : `尚未安裝 ${providerName(provider)}`}
        onClick={newSession}
      >
        ＋ 新 session
      </button>
      <button
        id="btn-clean"
        className="btn icon"
        title="批次刪除 / 快速清理"
        onClick={() =>
          mutate((s) => {
            s.modal = { type: 'clean' }
          })
        }
      >
        🧹
      </button>
      <button
        id="btn-notify"
        className={`btn icon${notifyEnabled ? '' : ' muted'}`}
        title={notifyEnabled ? '桌面通知：開啟（點一下靜音）' : '桌面通知：已靜音（點一下開啟）'}
        onClick={() => {
          const next = !notifyEnabled
          localStorage.setItem('notifyEnabled', next ? '1' : '0')
          mutate((s) => {
            s.notifyEnabled = next
          })
          setStatus(next ? '已開啟桌面通知' : '已靜音桌面通知')
        }}
      >
        🔔
      </button>
      <button
        id="btn-refresh"
        className="btn icon"
        title="重新整理與重新檢測 CLI"
        onClick={async () => {
          await detectClis(true)
          await refresh()
        }}
      >
        ⟳
      </button>
    </div>
  )
}

function SearchRow() {
  const filter = useStore((s) => s.filter)
  const groupMode = useStore((s) => s.groupMode)
  return (
    <div className="search-row">
      <input
        id="search"
        type="search"
        placeholder="搜尋標題、目錄或 ID…"
        value={filter}
        onChange={(ev) =>
          mutate((s) => {
            s.filter = ev.target.value
          })
        }
      />
      <div className="view-switch" id="view-switch" title="切換分組方式">
        {(['project', 'time'] as const).map((mode) => (
          <button
            key={mode}
            data-mode={mode}
            className={`vs-btn${groupMode === mode ? ' active' : ''}`}
            onClick={() => {
              localStorage.setItem('groupMode', mode)
              mutate((s) => {
                s.groupMode = mode
              })
            }}
          >
            {mode === 'project' ? '專案' : '時間'}
          </button>
        ))}
      </div>
    </div>
  )
}

function BatchBar() {
  const selectMode = useStore((s) => s.selectMode)
  const count = useStore((s) => s.selectedIds.length)
  return (
    <div id="batch-bar" hidden={!selectMode}>
      <span id="batch-count">已選 {count} 個</span>
      <button
        id="btn-select-all"
        className="btn sm"
        onClick={() => {
          const vis = visibleSessions(getState())
          mutate((s) => {
            const all = vis.length > 0 && vis.every((x) => s.selectedIds.includes(x.id))
            s.selectedIds = all ? [] : vis.map((x) => x.id)
          })
        }}
      >
        全選
      </button>
      <button
        id="btn-batch-delete"
        className="btn sm danger"
        disabled={count === 0}
        onClick={() => {
          const s = getState()
          const targets = s.sessions[s.provider].filter((x) => s.selectedIds.includes(x.id))
          void batchDeleteSessions(targets, '手動勾選的 session')
        }}
      >
        刪除
      </button>
      <button id="btn-batch-cancel" className="btn sm" onClick={exitSelectMode}>
        取消
      </button>
    </div>
  )
}

/** 有新版本時顯示在側欄底部，點擊開啟更新對話框。 */
function UpdateBanner() {
  const latest = useStore((s) => s.update?.latest)
  if (!latest) return null
  return (
    <button id="update-banner" className="update-banner" onClick={openUpdateModal} title="查看更新內容">
      <span className="update-dot" aria-hidden="true"></span>
      <span>有新版本 v{latest}</span>
      <span className="update-cta">更新</span>
    </button>
  )
}

function StatusLine() {
  const status = useStore((s) => s.status)
  return (
    <div id="status" className={status.error ? 'error' : undefined}>
      {status.text}
    </div>
  )
}

// ---------------------------------------------------------------- session 清單
interface Group {
  gid: string
  label: string
  title: string
  items: SessionInfo[]
}

function groupSessions(items: SessionInfo[], provider: ProviderId, byTime: boolean): Group[] {
  const groups = new Map<string, Group>()
  const add = (gk: string, label: string, title: string, s: SessionInfo) => {
    if (!groups.has(gk)) groups.set(gk, { gid: `${provider}:${byTime ? 't' : 'p'}:${gk}`, label, title, items: [] })
    groups.get(gk)!.items.push(s)
  }
  for (const s of items) if (s.pinned) add(PINNED_GROUP, '📌 已釘選', '', s)
  for (const s of items) {
    if (s.pinned) continue
    if (byTime) {
      const bucket = dateBucket(s.updatedAt)
      add(bucket, bucket, '', s)
    } else if (!s.cwd || isScratch(s.cwd)) {
      add(NO_FOLDER, '無資料夾 / 暫存', '未指定資料夾、暫存工作區或未記錄目錄的對話', s)
    } else {
      const root = projectRoot(s.cwd)
      add(api.platform === 'win32' ? root.toLowerCase() : root, isHomeDir(root) ? '~ (家目錄)' : basename(root), root, s)
    }
  }
  // 「無資料夾」一律放最後。
  const noFolder = groups.get(NO_FOLDER)
  if (noFolder) {
    groups.delete(NO_FOLDER)
    groups.set(NO_FOLDER, noFolder)
  }
  return [...groups.values()]
}

/** 清單需要的各對話旗標，以字串表示，讓不相關的對話變更不會造成重繪。 */
function chatFlags(c: ChatViewState): string {
  return `${c.running ? 'r' : ''}${c.attention ? 'a' : ''}`
}

function SessionList() {
  const provider = useStore((s) => s.provider)
  const sessions = useStore((s) => s.sessions[s.provider])
  const filter = useStore((s) => s.filter)
  const groupMode = useStore((s) => s.groupMode)
  const collapsed = useStore((s) => s.collapsed)
  const loaded = useStore((s) => s.loaded[s.provider])
  const status = useStore((s) => s.cliStatuses[s.provider])
  const activeKey = useStore((s) => s.activeKey)
  const selectMode = useStore((s) => s.selectMode)
  const selectedIds = useStore((s) => s.selectedIds)
  const alias = useStore((s) => s.alias)
  useStore((s) => s.clock) // 每分鐘重新渲染相對時間
  const flags = useStore(
    useShallow((s) => Object.fromEntries(Object.values(s.chats).map((c) => [c.key, chatFlags(c)])))
  )
  const pending = useStore(
    useShallow((s) => Object.values(s.chats).filter((c) => c.provider === s.provider && !c.sessionId))
  )

  const visible = useMemo(() => visibleSessions(getState()), [sessions, filter])
  const byTime = groupMode === 'time'
  const groups = useMemo(() => groupSessions(visible, provider, byTime), [visible, provider, byTime])
  const notInstalled = Boolean(status && !status.installed)

  const empty = !notInstalled && pending.length === 0 && groups.length === 0
  return (
    <div id="list">
      {notInstalled && <NotInstalledCard provider={provider} hint={status!.installHint} />}

      {pending.length > 0 && (
        <div className="group">
          <div className="group-h">
            <span className="caret">▾</span>新 session
          </div>
          {pending.map((c) => (
            <div
              key={c.key}
              className={`item pending${c.running ? ' running' : ''}${c.attention ? ' attention' : ''}${activeKey === c.key ? ' active' : ''}`}
              data-key={c.key}
              data-pending="1"
              onClick={() => void showChat(c.key)}
            >
              <span className="dot"></span>
              <div className="body">
                <div className="title">{c.title}</div>
                <div className="meta">{c.cwd ? shortPath(c.cwd) : ''}</div>
              </div>
              <div className="actions">
                <button
                  className="stop"
                  title="關閉新對話"
                  onClick={(ev) => {
                    ev.stopPropagation()
                    void discardPendingChat(c.key)
                  }}
                >
                  <CloseIcon />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {groups.map((g) => (
        <div key={g.gid} className={`group${collapsed.includes(g.gid) ? ' collapsed' : ''}`} data-gid={g.gid}>
          <div className="group-h" title={g.title} onClick={() => toggleGroup(g.gid)}>
            <span className="caret">▾</span>
            {g.label}
            <span className="count">{g.items.length}</span>
          </div>
          {g.items.map((s) => {
            const key = alias[s.id] ?? s.id
            const parts: string[] = []
            if ((byTime || s.pinned) && s.cwd) parts.push(projectLabel(s.cwd))
            parts.push(relTime(s.updatedAt))
            if (s.sizeBytes !== undefined) parts.push(fmtSize(s.sizeBytes))
            return (
              <SessionItem
                key={s.id}
                session={s}
                chatKey={key}
                flags={flags[key] ?? ''}
                active={activeKey === key}
                selectMode={selectMode}
                checked={selectedIds.includes(s.id)}
                meta={parts.join(' · ')}
              />
            )
          })}
        </div>
      ))}

      {empty && (
        <div className="group-h" style={{ cursor: 'default' }}>
          {loaded ? (filter ? '沒有符合的 session' : '目前沒有 session') : '載入中…'}
        </div>
      )}
    </div>
  )
}

function NotInstalledCard({ provider, hint }: { provider: ProviderId; hint: string }) {
  return (
    <div className="not-installed-card">
      <div className="ni-title">尚未安裝 {providerName(provider)}</div>
      <div className="ni-desc">
        此電腦目前未偵測到 <b>{provider}</b> 指令。安裝完成後按右上角「⟳」即可開始使用：
      </div>
      <code>{hint}</code>
      <div className="ni-actions">
        <button
          className="btn sm"
          onClick={() => {
            api.copyText(hint)
            setStatus('已複製安裝指令')
          }}
        >
          複製指令
        </button>
        <button
          className="btn sm"
          onClick={async () => {
            setStatus('正在重新檢測 CLI…')
            await detectClis(true)
            await refresh()
          }}
        >
          重新檢測
        </button>
      </div>
    </div>
  )
}

async function onSessionContextMenu(s: SessionInfo): Promise<void> {
  const action = await api.sessionMenu({ pinned: Boolean(s.pinned) })
  if (action === 'open') openSession(s)
  else if (action === 'open-terminal') {
    if (!isInstalled(getState(), s.provider)) setStatus(`尚未安裝 ${providerName(s.provider)}`, true)
    else await api.openInTerminal(s.provider, s.id, s.cwd)
  } else if (action === 'pin') await togglePin(s)
  else if (action === 'rename') openRenameModal(s)
  else if (action === 'copy-command') {
    api.copyText(resumeCommand(s))
    setStatus('已複製 resume 指令')
  } else if (action === 'reveal') {
    if (s.cwd) api.revealFolder(s.cwd)
    else setStatus('不知道這個 session 的工作目錄', true)
  } else if (action === 'delete') await deleteSession(s)
}

const SessionItem = memo(function SessionItem(props: {
  session: SessionInfo
  chatKey: string
  flags: string
  active: boolean
  selectMode: boolean
  checked: boolean
  meta: string
}) {
  const { session: s, chatKey, flags, active, selectMode, checked, meta } = props
  const running = flags.includes('r')
  return (
    <div
      className={`item${running ? ' running' : ''}${flags.includes('a') ? ' attention' : ''}${active ? ' active' : ''}`}
      data-key={chatKey}
      data-id={s.id}
      title={`${s.title}\n${s.cwd ?? ''}\n${s.id}`}
      onClick={() => (selectMode ? toggleSelected(s.id) : openSession(s))}
      onContextMenu={(ev) => {
        if (selectMode) return
        ev.preventDefault()
        void onSessionContextMenu(s)
      }}
    >
      {selectMode ? <input className="chk" type="checkbox" checked={checked} readOnly /> : <span className="dot"></span>}
      <div className="body">
        <div className="title">{s.title}</div>
        <div className="meta">{meta}</div>
      </div>
      {!selectMode && (
        <div className="actions">
          {running && (
            <button
              className="stop"
              title="停止生成"
              onClick={(ev) => {
                ev.stopPropagation()
                void stopChat(chatKey)
              }}
            >
              <StopIcon />
            </button>
          )}
          <button
            className="del"
            title="刪除"
            onClick={(ev) => {
              ev.stopPropagation()
              void deleteSession(s)
            }}
          >
            <TrashIcon />
          </button>
        </div>
      )}
    </div>
  )
})
