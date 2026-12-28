import type { ChatMessage } from '../../../shared/types'
import { getChat, mutate } from '../store'

interface PendingDelta {
  text: string
  thinking: string
}

const pendingDeltas = new Map<string, PendingDelta>()
let rafId: number | null = null

function applyPendingToDraft(key: string, delta: PendingDelta): void {
  if (!delta.text && !delta.thinking) return
  mutate((s) => {
    const c = s.chats[key]
    if (!c) return
    let last = c.messages[c.messages.length - 1] as ChatMessage | undefined
    if (!last || last.role !== 'assistant') {
      last = { id: `a-${Date.now()}`, role: 'assistant', text: '', tools: [], streaming: true }
      c.messages.push(last)
      last = c.messages[c.messages.length - 1]
    }
    if (delta.text) last.text += delta.text
    if (delta.thinking) last.thinking = (last.thinking || '') + delta.thinking
  })
}

/** 立即將指定對話（或全部對話）累積的串流 delta 寫入 store。 */
export function flushPendingStreamDeltas(targetKey?: string): void {
  if (targetKey) {
    const d = pendingDeltas.get(targetKey)
    if (!d) return
    pendingDeltas.delete(targetKey)
    applyPendingToDraft(targetKey, d)
    return
  }
  if (rafId !== null) {
    cancelAnimationFrame(rafId)
    rafId = null
  }
  if (pendingDeltas.size === 0) return
  const entries = [...pendingDeltas.entries()]
  pendingDeltas.clear()
  mutate((s) => {
    for (const [key, delta] of entries) {
      if (!delta.text && !delta.thinking) continue
      const c = s.chats[key]
      if (!c) continue
      let last = c.messages[c.messages.length - 1] as ChatMessage | undefined
      if (!last || last.role !== 'assistant') {
        last = { id: `a-${Date.now()}`, role: 'assistant', text: '', tools: [], streaming: true }
        c.messages.push(last)
        last = c.messages[c.messages.length - 1]
      }
      if (delta.text) last.text += delta.text
      if (delta.thinking) last.thinking = (last.thinking || '') + delta.thinking
    }
  })
}

/** 將串流 delta 緩衝至下一個 animation frame 批次寫入，降低高頻小 chunk 的重繪開銷。 */
export function queueStreamDelta(key: string, kind: 'text' | 'thinking', chunk: string): void {
  if (!chunk || !getChat(key)) return
  let entry = pendingDeltas.get(key)
  if (!entry) {
    entry = { text: '', thinking: '' }
    pendingDeltas.set(key, entry)
  }
  if (kind === 'text') entry.text += chunk
  else entry.thinking += chunk

  if (rafId === null) {
    rafId = requestAnimationFrame(() => {
      rafId = null
      flushPendingStreamDeltas()
    })
  }
}
