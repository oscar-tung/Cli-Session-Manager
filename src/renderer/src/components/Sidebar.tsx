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
  selectView,
  toggleGroup,
  togglePin,
  toggleSelected
} from '../actions/sessions'
import { switchLanguage } from '../actions/lang'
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
  viewSessions,
  visibleSessions,
  type ChatViewState,
  type ListView
} from '../store'
import { CloseIcon, StopIcon, TrashIcon } from './icons'
import { getLang, t } from '../../../shared/i18n'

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
  if (!st.installed) return t('未安裝')
  return st.version ? st.version.split(/\s+/)[0] : t('已安裝')
}

const VIEWS: readonly ListView[] = ['all', ...ALL_PROVIDERS]
const viewName = (v: ListView) => (v === 'all' ? t('全部 CLI') : providerName(v))

function ProviderSwitcher() {
  const view = useStore((s) => s.view)
  const open = useStore((s) => s.providerMenuOpen)
  const statuses = useStore((s) => s.cliStatuses)
  const rootRef = useRef<HTMLDivElement>(null)
  const st = view === 'all' ? undefined : statuses[view]
  const name = viewName(view)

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
          st ? (st.installed ? t('{0} ({1}) — 點擊切換 AI', name, st.version || t('已安裝')) : t('{0}（未安裝）— 點擊切換 AI', name)) : t('{0} — 點擊切換 AI', name)
        }
        onClick={(ev) => {
          ev.stopPropagation()
          setOpen(!open)
        }}
      >
        <span className="ps-dot" id="ps-dot" data-provider={view}></span>
        <span className="ps-label" id="ps-label">
          {name}
        </span>
        <span className={`ps-meta${st && !st.installed ? ' uninstalled' : ''}`} id="ps-meta">
          {st && !st.installed ? t('未安裝') : st?.version ? st.version.split(/\s+/)[0] : ''}
        </span>
        <span className="ps-chevron" aria-hidden="true">
          ▾
        </span>
      </button>
      <div className="ps-menu" id="ps-menu" role="listbox" hidden={!open}>
        {open &&
          VIEWS.map((p) => (
            <button
              key={p}
              type="button"
              className={`ps-option${p === view ? ' active' : ''}${p !== 'all' && statuses[p] && !statuses[p]!.installed ? ' uninstalled' : ''}`}
              data-provider={p}
              role="option"
              aria-selected={p === view}
              onClick={() => selectView(p)}
            >
              <span className="ps-dot" data-provider={p}></span>
              <span className="ps-opt-name">{viewName(p)}</span>
              <span className="ps-opt-status">{p === 'all' ? '' : versionText(p)}</span>
              <span className="ps-check">{p === view ? '✓' : ''}</span>
            </button>
          ))}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------- 工具列 / 搜尋 / 批次操作列
function Toolbar() {
  const view = useStore((s) => s.view)
  const installed = useStore((s) => (s.view === 'all' ? ALL_PROVIDERS.some((p) => isInstalled(s, p)) : isInstalled(s, s.view)))
  const notifyEnabled = useStore((s) => s.notifyEnabled)
  return (
    <div className="toolbar">
      <button
        id="btn-new"
        className="btn primary"
        data-view={view}
        disabled={!installed}
        title={installed ? t('開新 session (Ctrl+N)') : view === 'all' ? t('尚未安裝任何 CLI') : t('尚未安裝 {0}', providerName(view))}
        onClick={newSession}
      >
        {t('＋ 新 session')}
      </button>
      <button
        id="btn-clean"
        className="btn icon"
        title={t('批次刪除 / 快速清理')}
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
        title={notifyEnabled ? t('桌面通知：開啟（點一下靜音）') : t('桌面通知：已靜音（點一下開啟）')}
        onClick={() => {
          const next = !notifyEnabled
          localStorage.setItem('notifyEnabled', next ? '1' : '0')
          mutate((s) => {
            s.notifyEnabled = next
          })
          setStatus(next ? t('已開啟桌面通知') : t('已靜音桌面通知'))
        }}
      >
        🔔
      </button>
      <button
        id="btn-refresh"
        className="btn icon"
        title={t('重新整理與重新檢測 CLI')}
        onClick={async () => {
          await detectClis(true)
          await refresh()
        }}
      >
        ⟳
      </button>
      <button
        id="btn-lang"
        className="btn icon lang-btn"
        title={getLang() === 'en' ? '介面語言：切換成繁體中文' : 'Language: switch to English'}
        onClick={() => void switchLanguage()}
      >
        {getLang() === 'en' ? '中' : 'EN'}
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
        placeholder={t('搜尋標題、目錄或 ID…')}
        value={filter}
        onChange={(ev) =>
          mutate((s) => {
            s.filter = ev.target.value
          })
        }
      />
      <div className="view-switch" id="view-switch" title={t('切換分組方式')}>
        {(['time', 'project'] as const).map((mode) => (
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
            {mode === 'project' ? t('專案') : t('時間')}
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
      <span id="batch-count">{t('已選 ')}{count}{t(' 個')}</span>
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
        {t('全選')}
      </button>
      <button
        id="btn-batch-delete"
        className="btn sm danger"
        disabled={count === 0}
        onClick={() => {
          const s = getState()
          const targets = viewSessions(s).filter((x) => s.selectedIds.includes(x.id))
          void batchDeleteSessions(targets, t('手動勾選的 session'))
        }}
      >
        {t('刪除')}
      </button>
      <button id="btn-batch-cancel" className="btn sm" onClick={exitSelectMode}>
        {t('取消')}
      </button>
    </div>
  )
}

/** 有新版本時顯示在側欄底部，點擊開啟更新對話框。 */
function UpdateBanner() {
  const latest = useStore((s) => s.update?.latest)
  if (!latest) return null
  return (
    <button id="update-banner" className="update-banner" onClick={openUpdateModal} title={t('查看更新內容')}>
      <span className="update-dot" aria-hidden="true"></span>
      <span>{t('有新版本 v')}{latest}</span>
      <span className="update-cta">{t('更新')}</span>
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

function groupSessions(items: SessionInfo[], view: ListView, byTime: boolean): Group[] {
  const groups = new Map<string, Group>()
  const add = (gk: string, label: string, title: string, s: SessionInfo) => {
    if (!groups.has(gk)) groups.set(gk, { gid: `${view}:${byTime ? 't' : 'p'}:${gk}`, label, title, items: [] })
    groups.get(gk)!.items.push(s)
  }
  for (const s of items) if (s.pinned) add(PINNED_GROUP, t('📌 已釘選'), '', s)
  for (const s of items) {
    if (s.pinned) continue
    if (byTime) {
      const bucket = dateBucket(s.updatedAt)
      add(bucket, bucket, '', s)
    } else if (!s.cwd || isScratch(s.cwd)) {
      add(NO_FOLDER, t('無資料夾 / 暫存'), t('未指定資料夾、暫存工作區或未記錄目錄的對話'), s)
    } else {
      const root = projectRoot(s.cwd)
      add(api.platform === 'win32' ? root.toLowerCase() : root, isHomeDir(root) ? t('~ (家目錄)') : basename(root), root, s)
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
  return `${c.running ? 'r' : ''}${c.attention ? 'a' : ''}${c.pendingPerm ? 'p' : ''}`
}

/** 依對話旗標組出清單項目的 class：執行中、需要注意、等待權限確認。 */
function itemStateClass(flags: string): string {
  return `${flags.includes('r') ? ' running' : ''}${flags.includes('a') ? ' attention' : ''}${flags.includes('p') ? ' waiting' : ''}`
}

/** 全部檢視時標示這個 session 屬於哪個 CLI（左側圓點留給狀態）。 */
const CLI_SHORT: Record<ProviderId, string> = { claude: 'Claude', agy: 'Antigravity', codex: 'Codex', opencode: 'OpenCode' }
function CliTag({ provider }: { provider: ProviderId }) {
  return (
    <span className="item-cli" data-provider={provider}>
      {CLI_SHORT[provider]}
    </span>
  )
}

function StateBadge({ flags }: { flags: string }) {
  if (flags.includes('p')) return <span className="state-badge waiting">{t('等待確認')}</span>
  return null
}

function SessionList() {
  const view = useStore((s) => s.view)
  const sessions = useStore((s) => s.sessions)
  const filter = useStore((s) => s.filter)
  const groupMode = useStore((s) => s.groupMode)
  const collapsed = useStore((s) => s.collapsed)
  const loaded = useStore((s) => (s.view === 'all' ? ALL_PROVIDERS.every((p) => s.loaded[p]) : s.loaded[s.view]))
  const status = useStore((s) => (s.view === 'all' ? undefined : s.cliStatuses[s.view]))
  const activeKey = useStore((s) => s.activeKey)
  const selectMode = useStore((s) => s.selectMode)
  const selectedIds = useStore((s) => s.selectedIds)
  const alias = useStore((s) => s.alias)
  useStore((s) => s.clock) // 每分鐘重新渲染相對時間
  const flags = useStore(
    useShallow((s) => Object.fromEntries(Object.values(s.chats).map((c) => [c.key, chatFlags(c)])))
  )
  const pending = useStore(
    useShallow((s) => Object.values(s.chats).filter((c) => (s.view === 'all' || c.provider === s.view) && !c.sessionId))
  )

  const visible = useMemo(() => visibleSessions(getState()), [sessions, view, filter])
  const byTime = groupMode === 'time'
  const groups = useMemo(() => groupSessions(visible, view, byTime), [visible, view, byTime])
  const showProvider = view === 'all'
  const notInstalled = Boolean(status && !status.installed)

  const empty = !notInstalled && pending.length === 0 && groups.length === 0
  return (
    <div id="list">
      {notInstalled && view !== 'all' && <NotInstalledCard provider={view} hint={t(status!.installHint)} />}

      {pending.length > 0 && (
        <div className="group">
          <div className="group-h">
            <span className="caret">▾</span>{t('新 session')}
          </div>
          {pending.map((c) => (
            <div
              key={c.key}
              className={`item pending${itemStateClass(flags[c.key] ?? '')}${activeKey === c.key ? ' active' : ''}`}
              data-key={c.key}
              data-pending="1"
              onClick={() => void showChat(c.key)}
            >
              <span className="dot"></span>
              <div className="body">
                <div className="title">
                  {c.title}
                </div>
                <div className="meta">
                  {showProvider && <CliTag provider={c.provider} />}
                  <StateBadge flags={flags[c.key] ?? ''} />
                  {c.cwd ? shortPath(c.cwd) : ''}
                </div>
              </div>
              <div className="actions">
                <button
                  className="stop"
                  title={t('關閉新對話')}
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
                showProvider={showProvider}
              />
            )
          })}
        </div>
      ))}

      {empty && (
        <div className="group-h" style={{ cursor: 'default' }}>
          {loaded ? (filter ? t('沒有符合的 session') : t('目前沒有 session')) : t('載入中…')}
        </div>
      )}
    </div>
  )
}

function NotInstalledCard({ provider, hint }: { provider: ProviderId; hint: string }) {
  return (
    <div className="not-installed-card">
      <div className="ni-title">{t('尚未安裝 ')}{providerName(provider)}</div>
      <div className="ni-desc">
        {t('此電腦目前未偵測到 ')}<b>{provider}</b>{t(' 指令。安裝完成後按右上角「⟳」即可開始使用：')}
      </div>
      <code>{hint}</code>
      <div className="ni-actions">
        <button
          className="btn sm"
          onClick={() => {
            api.copyText(hint)
            setStatus(t('已複製安裝指令'))
          }}
        >
          {t('複製指令')}
        </button>
        <button
          className="btn sm"
          onClick={async () => {
            setStatus(t('正在重新檢測 CLI…'))
            await detectClis(true)
            await refresh()
          }}
        >
          {t('重新檢測')}
        </button>
      </div>
    </div>
  )
}

async function onSessionContextMenu(s: SessionInfo): Promise<void> {
  const action = await api.sessionMenu({ pinned: Boolean(s.pinned) })
  if (action === 'open') openSession(s)
  else if (action === 'open-terminal') {
    if (!isInstalled(getState(), s.provider)) setStatus(t('尚未安裝 {0}', providerName(s.provider)), true)
    else await api.openInTerminal(s.provider, s.id, s.cwd)
  } else if (action === 'pin') await togglePin(s)
  else if (action === 'rename') openRenameModal(s)
  else if (action === 'copy-command') {
    api.copyText(resumeCommand(s))
    setStatus(t('已複製 resume 指令'))
  } else if (action === 'reveal') {
    if (s.cwd) api.revealFolder(s.cwd)
    else setStatus(t('不知道這個 session 的工作目錄'), true)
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
  showProvider: boolean
}) {
  const { session: s, chatKey, flags, active, selectMode, checked, meta, showProvider } = props
  const running = flags.includes('r')
  return (
    <div
      className={`item${itemStateClass(flags)}${active ? ' active' : ''}`}
      data-key={chatKey}
      data-id={s.id}
      title={`${s.title}\n${providerName(s.provider)} · ${s.cwd ?? ''}\n${s.id}`}
      onClick={() => (selectMode ? toggleSelected(s.id) : openSession(s))}
      onContextMenu={(ev) => {
        if (selectMode) return
        ev.preventDefault()
        void onSessionContextMenu(s)
      }}
    >
      {selectMode ? <input className="chk" type="checkbox" checked={checked} readOnly /> : <span className="dot"></span>}
      <div className="body">
        <div className="title">
          {s.title}
        </div>
        <div className="meta">
          {showProvider && <CliTag provider={s.provider} />}
          <StateBadge flags={flags} />
          {meta}
        </div>
      </div>
      {!selectMode && (
        <div className="actions">
          {running && (
            <button
              className="stop"
              title={t('停止生成')}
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
            title={t('刪除')}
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
