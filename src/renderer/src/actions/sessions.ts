import { ALL_PROVIDERS, providerName } from '../../../shared/providers'
import type { ProviderId, SessionInfo } from '../../../shared/types'
import { api } from '../lib/api'
import { fmtSize } from '../lib/util'
import { chatKeyFor, getState, mutate, setStatus, type ConfirmOptions } from '../store'
import { ensureCapabilities } from './capabilities'
import { forgetChat, showChat, stopChat } from './chat'

export async function detectClis(force = false): Promise<void> {
  try {
    const [res] = await Promise.all([api.checkClis(force), ...ALL_PROVIDERS.map((p) => ensureCapabilities(p, force))])
    mutate((s) => {
      Object.assign(s.cliStatuses, res)
    })
  } catch {
    /* 忽略 */
  }
}

export async function refresh(p: ProviderId = getState().provider, quiet = false): Promise<void> {
  {
    const s = getState()
    if (!s.cliStatuses[p] || !s.capabilities[p]) await detectClis(false)
  }
  const setList = (list: SessionInfo[]) =>
    mutate((s) => {
      s.sessions[p] = list
      s.loaded[p] = true
    })

  const st = getState().cliStatuses[p]
  if (st && !st.installed) {
    setList(await api.listSessions(p).catch(() => []))
    if (p === getState().provider) setStatus(`${providerName(p)} 尚未安裝`)
    return
  }

  if (!quiet) setStatus('載入中…')
  try {
    const list = await api.listSessions(p)
    setList(list)
    setStatus(`${list.length} 個 session · 更新於 ${new Date().toLocaleTimeString('zh-TW')}`)
  } catch (e: any) {
    mutate((s) => {
      s.loaded[p] = true
    })
    setStatus(`載入失敗：${e?.message ?? e}`, true)
  }
}

export function selectProvider(next: ProviderId): void {
  mutate((s) => {
    s.providerMenuOpen = false
  })
  if (next === getState().provider) return
  localStorage.setItem('provider', next)
  mutate((s) => {
    s.provider = next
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

/** 顯示刪除確認對話框；確認時 resolve 為 true。 */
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
    title: '確定要刪除這個 session？',
    itemTitle: sess.title,
    itemSub: sess.id,
    okLabel: '刪除'
  })
  if (!ok) return
  await stopChat(chatKeyFor(getState(), sess))
  forgetChat(sess)
  setStatus('刪除中…')
  try {
    await api.deleteSession(sess.provider, sess.id)
    mutate((s) => {
      s.sessions[sess.provider] = s.sessions[sess.provider].filter((x) => x.id !== sess.id)
    })
    setStatus('已刪除')
  } catch (e: any) {
    setStatus(`刪除失敗：${e?.message ?? e}`, true)
  }
  void refresh(sess.provider, true)
}

export async function batchDeleteSessions(targets: SessionInfo[], label: string): Promise<void> {
  if (targets.length === 0) return
  const bytes = targets.reduce((acc, x) => acc + (x.sizeBytes ?? 0), 0)
  const ok = await confirmDialog({
    title: `確定要刪除這 ${targets.length} 個 session？`,
    itemTitle: label,
    itemSub: bytes > 0 ? `共 ${targets.length} 個項目 · 約 ${fmtSize(bytes)}` : `共 ${targets.length} 個項目`,
    okLabel: `刪除 ${targets.length} 個`
  })
  if (!ok) return
  const p = targets[0].provider
  for (const sess of targets) {
    await stopChat(chatKeyFor(getState(), sess))
    forgetChat(sess)
  }
  setStatus(`正在刪除 ${targets.length} 個 session…`)
  const ids = targets.map((x) => x.id)
  const { deleted, failed } = await api.deleteSessions(p, ids)
  const idSet = new Set(ids)
  mutate((s) => {
    s.sessions[p] = s.sessions[p].filter((x) => !idSet.has(x.id))
  })
  exitSelectMode()
  setStatus(failed > 0 ? `已刪除 ${deleted} 個，失敗 ${failed} 個` : `已刪除 ${deleted} 個 session`, failed > 0)
  void refresh(p, true)
}

/** 清理對話框中的快速清理預設選項（已釘選的 session 一律保留）。 */
export function cleanPresets(sessions: SessionInfo[]): { label: string; items: SessionInfo[] }[] {
  const list = sessions.filter((x) => !x.pinned)
  const now = Date.now()
  const day = 86400 * 1000
  return [
    { label: '清理 7 天前的 session', items: list.filter((x) => x.updatedAt < now - 7 * day) },
    { label: '清理 30 天前的 session', items: list.filter((x) => x.updatedAt < now - 30 * day) }
  ]
}
