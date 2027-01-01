import { ALL_PROVIDERS, buildResumeCommandLine, providerName } from '../../../shared/providers'
import type { ProviderId, SessionInfo } from '../../../shared/types'
import { api } from '../lib/api'
import { fmtSize } from '../lib/util'
import {
  chatKeyFor,
  getState,
  isInstalled,
  mutate,
  setStatus,
  visibleSessions,
  type ConfirmOptions,
  type GroupMode,
  type ListView
} from '../store'
import { ensureCapabilities } from './capabilities'
import { forgetChat, openSession, showChat, stopChat, syncChatTranscript } from './chat'
import { locale, t } from '../../../shared/i18n'

export async function detectClis(force = false): Promise<void> {
  // 模型能力探測（agy / opencode 等）較耗時，改為背景預熱，不阻塞版本檢測與 session 列表載入
  for (const p of ALL_PROVIDERS) {
    void ensureCapabilities(p, force).catch(() => {})
  }
  try {
    const res = await api.checkClis(force)
    mutate((s) => {
      Object.assign(s.cliStatuses, res)
    })
  } catch {
    /* 忽略 */
  }
}

/** 重新載入 session 清單；不指定 CLI 時載入目前檢視（全部檢視時載入每個 CLI）。 */
export async function refresh(
  p?: ProviderId,
  quiet = false,
  opts?: { skipChatKey?: string }
): Promise<void> {
  if (!p) {
    const view = getState().view
    if (view !== 'all') return refresh(view, quiet, opts)
    if (!quiet) setStatus(t('載入中…'))
    await Promise.all(ALL_PROVIDERS.map((x) => refreshOne(x, true, opts?.skipChatKey)))
    if (!quiet) {
      const n = ALL_PROVIDERS.reduce((acc, x) => acc + getState().sessions[x].length, 0)
      setStatus(t('{0} 個 session · 更新於 {1}', n, new Date().toLocaleTimeString(locale())))
    }
    return
  }
  return refreshOne(p, quiet, opts?.skipChatKey)
}

const refreshSeq: Partial<Record<ProviderId, number>> = {}

async function refreshOne(p: ProviderId, quiet: boolean, skipChatKey?: string): Promise<void> {
  const seq = (refreshSeq[p] = (refreshSeq[p] ?? 0) + 1)
  const setList = (list: SessionInfo[]) => {
    if (refreshSeq[p] !== seq) return
    mutate((s) => {
      s.sessions[p] = list
      s.loaded[p] = true
    })
  }

  if (!quiet) setStatus(t('載入中…'))
  try {
    const list = await api.listSessions(p)
    if (refreshSeq[p] !== seq) return
    setList(list)
    if (!quiet || p === getState().view) {
      const st = getState().cliStatuses[p]
      if (st && !st.installed && list.length === 0) {
        setStatus(t('{0} 尚未安裝', providerName(p)))
      } else {
        setStatus(t('{0} 個 session · 更新於 {1}', list.length, new Date().toLocaleTimeString(locale())))
      }
    }
    const state = getState()
    if (skipChatKey) {
      const skipped = state.chats[skipChatKey]
      if (skipped && skipped.provider === p && skipped.sessionId) {
        const hit = list.find((x) => x.id === skipped.sessionId)
        if (hit) {
          mutate((s) => {
            const c = s.chats[skipChatKey]
            if (!c) return
            c.syncedUpdatedAt = hit.updatedAt
            c.syncedSizeBytes = hit.sizeBytes
          })
        }
      }
    } else if (state.activeKey) {
      const active = state.chats[state.activeKey]
      const recentlyFinished = Boolean(active?.lastDoneAt && Date.now() - active.lastDoneAt < 3000)
      if (active && active.provider === p && active.loaded && active.sessionId && !active.running && !recentlyFinished) {
        void syncChatTranscript(state.activeKey, !quiet || p === 'agy')
      }
    }
  } catch (e: any) {
    if (refreshSeq[p] !== seq) return
    mutate((s) => {
      s.loaded[p] = true
    })
    setStatus(t('載入失敗：{0}', e?.message ?? e), true)
  }
}

export function selectView(next: ListView): void {
  mutate((s) => {
    s.providerMenuOpen = false
  })
  if (next === getState().view) return
  localStorage.setItem('view', next)
  if (next !== 'all') localStorage.setItem('provider', next)
  mutate((s) => {
    s.view = next
    if (next !== 'all') s.provider = next
    s.selectMode = false
    s.selectedIds = []
  })
  const { activeKeyByProvider, chats } = getState()
  const restored = activeKeyByProvider[next]
  void showChat(restored && chats[restored] ? restored : null)
  void refresh()
}

export function toggleGroup(gid: string): void {
  mutate((s) => {
    const i = s.collapsed.indexOf(gid)
    if (i >= 0) s.collapsed.splice(i, 1)
    else s.collapsed.push(gid)
  })
  localStorage.setItem('collapsed', JSON.stringify(getState().collapsed))
}

function patchSession(sess: SessionInfo, fn: (x: SessionInfo) => void): void {
  mutate((s) => {
    const hit = s.sessions[sess.provider].find((x) => x.id === sess.id)
    if (hit) fn(hit)
  })
}

export async function togglePin(sess: SessionInfo): Promise<void> {
  const next = !sess.pinned
  patchSession(sess, (x) => {
    x.pinned = next
  })
  await api.updateMeta(sess.provider, sess.id, { pinned: next })
}

/** 設定自訂標題；空標題會還原成 CLI 自己的標題。 */
export async function renameSession(sess: SessionInfo, title: string): Promise<void> {
  const next = title.trim()
  await api.updateMeta(sess.provider, sess.id, { title: next })
  const original = sess.originalTitle ?? sess.title
  const shown = next || sess.originalTitle || sess.title
  patchSession(sess, (x) => {
    if (next && !x.originalTitle) x.originalTitle = original
    x.title = shown
  })
  mutate((s) => {
    const c = s.chats[chatKeyFor(s, sess)]
    if (c) c.title = shown
  })
  if (!next) void refresh(sess.provider, true)
}

export function openRenameModal(sess: SessionInfo): void {
  mutate((s) => {
    s.modal = { type: 'rename', session: sess }
  })
}

export function closeModal(): void {
  mutate((s) => {
    s.modal = null
  })
}

export function enterSelectMode(): void {
  mutate((s) => {
    s.modal = null
    s.selectMode = true
    s.selectedIds = []
  })
}

export function exitSelectMode(): void {
  mutate((s) => {
    s.selectMode = false
    s.selectedIds = []
  })
}

export function toggleSelected(id: string): void {
  mutate((s) => {
    const i = s.selectedIds.indexOf(id)
    if (i >= 0) s.selectedIds.splice(i, 1)
    else s.selectedIds.push(id)
  })
}

// ---------------------------------------------------------------- 確認對話框
let confirmResolve: ((ok: boolean) => void) | null = null

/** 顯示確認對話框；確認時 resolve 為 true。 */
export function confirmDialog(opts: ConfirmOptions): Promise<boolean> {
  confirmResolve?.(false)
  mutate((s) => {
    s.confirm = opts
  })
  return new Promise((resolve) => {
    confirmResolve = resolve
  })
}

export function settleConfirm(ok: boolean): void {
  mutate((s) => {
    s.confirm = null
  })
  const resolve = confirmResolve
  confirmResolve = null
  resolve?.(ok)
}

// ---------------------------------------------------------------- 刪除
export async function deleteSession(sess: SessionInfo): Promise<void> {
  const ok = await confirmDialog({
    title: t('確定要刪除這個 session？'),
    itemTitle: sess.title,
    itemSub: sess.id,
    okLabel: t('刪除')
  })
  if (!ok) return
  await stopChat(chatKeyFor(getState(), sess))
  forgetChat(sess)
  setStatus(t('刪除中…'))
  try {
    await api.deleteSession(sess.provider, sess.id)
    mutate((s) => {
      s.sessions[sess.provider] = s.sessions[sess.provider].filter((x) => x.id !== sess.id)
    })
    setStatus(t('已刪除'))
  } catch (e: any) {
    setStatus(t('刪除失敗：{0}', e?.message ?? e), true)
  }
  void refresh(sess.provider, true)
}

export async function batchDeleteSessions(targets: SessionInfo[], label: string): Promise<void> {
  if (targets.length === 0) return
  const bytes = targets.reduce((acc, x) => acc + (x.sizeBytes ?? 0), 0)
  const ok = await confirmDialog({
    title: t('確定要刪除這 {0} 個 session？', targets.length),
    itemTitle: label,
    itemSub: bytes > 0 ? t('共 {0} 個項目 · 約 {1}', targets.length, fmtSize(bytes)) : t('共 {0} 個項目', targets.length),
    okLabel: t('刪除 {0} 個', targets.length)
  })
  if (!ok) return
  for (const sess of targets) {
    await stopChat(chatKeyFor(getState(), sess))
    forgetChat(sess)
  }
  setStatus(t('正在刪除 {0} 個 session…', targets.length))
  // 全部檢視時可能混了多個 CLI，各自交給對應的 CLI 刪除
  let deleted = 0
  let failed = 0
  for (const p of ALL_PROVIDERS) {
    const ids = targets.filter((x) => x.provider === p).map((x) => x.id)
    if (!ids.length) continue
    const res = await api.deleteSessions(p, ids)
    deleted += res.deleted
    failed += res.failed
    const idSet = new Set(ids)
    mutate((s) => {
      s.sessions[p] = s.sessions[p].filter((x) => !idSet.has(x.id))
    })
    void refresh(p, true)
  }
  exitSelectMode()
  setStatus(failed > 0 ? t('已刪除 {0} 個，失敗 {1} 個', deleted, failed) : t('已刪除 {0} 個 session', deleted), failed > 0)
}

export function setProviderMenuOpen(open: boolean): void {
  mutate((s) => {
    s.providerMenuOpen = open
  })
}

export function openCleanModal(): void {
  mutate((s) => {
    s.modal = { type: 'clean' }
  })
}

export function toggleNotifyEnabled(): void {
  const next = !getState().notifyEnabled
  localStorage.setItem('notifyEnabled', next ? '1' : '0')
  mutate((s) => {
    s.notifyEnabled = next
  })
  setStatus(next ? t('已開啟桌面通知') : t('已靜音桌面通知'))
}

export function setSearchFilter(filter: string): void {
  mutate((s) => {
    s.filter = filter
  })
}

export function setGroupMode(mode: GroupMode): void {
  localStorage.setItem('groupMode', mode)
  mutate((s) => {
    s.groupMode = mode
  })
}

export function toggleSelectAll(): void {
  const vis = visibleSessions(getState())
  mutate((s) => {
    const all = vis.length > 0 && vis.every((x) => s.selectedIds.includes(x.id))
    s.selectedIds = all ? [] : vis.map((x) => x.id)
  })
}

export async function onSessionContextMenu(s: SessionInfo): Promise<void> {
  const action = await api.sessionMenu({ pinned: Boolean(s.pinned) })
  if (action === 'open') openSession(s)
  else if (action === 'open-terminal') {
    if (!isInstalled(getState(), s.provider)) setStatus(t('尚未安裝 {0}', providerName(s.provider)), true)
    else await api.openInTerminal(s.provider, s.id, s.cwd)
  } else if (action === 'pin') await togglePin(s)
  else if (action === 'rename') openRenameModal(s)
  else if (action === 'copy-command') {
    api.copyText(buildResumeCommandLine(s.provider, s.id))
    setStatus(t('已複製 resume 指令'))
  } else if (action === 'reveal') {
    if (s.cwd) api.revealFolder(s.cwd)
    else setStatus(t('不知道這個 session 的工作目錄'), true)
  } else if (action === 'delete') await deleteSession(s)
}

/** 清理對話框中的快速清理預設選項（已釘選的 session 一律保留）。 */
export function cleanPresets(sessions: SessionInfo[]): { label: string; items: SessionInfo[] }[] {
  const list = sessions.filter((x) => !x.pinned)
  const now = Date.now()
  const day = 86400 * 1000
  return [
    { label: t('清理 7 天前的 session'), items: list.filter((x) => x.updatedAt < now - 7 * day) },
    { label: t('清理 30 天前的 session'), items: list.filter((x) => x.updatedAt < now - 30 * day) }
  ]
}
