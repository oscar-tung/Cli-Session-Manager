/** 把 CLI 串流事件（來自主程序）套用到所屬的對話。 */
import { providerName } from '../../../shared/providers'
import type { ChatMessage, StreamEvent } from '../../../shared/types'
import { api } from '../lib/api'
import { flushPendingStreamDeltas, queueStreamDelta } from '../lib/streamBuffer'
import { findSession, getChat, getState, mutate, showToast } from '../store'
import { showChat } from './chat'
import { sendQueuedPrompt } from './send'
import { refresh } from './sessions'
import { t } from '../../../shared/i18n'

function notifyIfBackground(key: string, body: string): boolean {
  const s = getState()
  const c = s.chats[key]
  const isBg = key !== s.activeKey || !document.hasFocus()
  if (c && isBg && s.notifyEnabled) {
    const title = findSession(s, key)?.title ?? c.title
    api.notify(`${providerName(c.provider)} · ${title}`, body, key)
  }
  return isBg
}

function onStreamEvent(ev: StreamEvent): void {
  const key = ev.key
  if (!getChat(key)) return

  if (ev.type === 'text_delta') {
    queueStreamDelta(key, 'text', ev.delta)
    return
  }
  if (ev.type === 'thinking_delta') {
    queueStreamDelta(key, 'thinking', ev.delta)
    return
  }

  // 所有結構性事件（session、tool、replace_text、error、done、permission、mode_changed）前先同步 flush，維持嚴格事件順序。
  flushPendingStreamDeltas(key)

  if (ev.type === 'permission_request') {
    const isBg = notifyIfBackground(key, t('需要確認權限：{0}', ev.request.toolName))
    mutate((s) => {
      const c = s.chats[key]
      c.pendingPerm = ev.request
      if (isBg) c.attention = true
    })
    return
  }
  if (ev.type === 'permission_resolved') {
    mutate((s) => {
      const c = s.chats[key]
      if (c.pendingPerm?.requestId === ev.requestId) c.pendingPerm = undefined
    })
    return
  }
  if (ev.type === 'commands') {
    mutate((s) => {
      const c = s.chats[key]
      if (!c) return
      for (const cmd of ev.commands) {
        const hit = c.skills.find((x) => x.name === cmd.name)
        if (hit) {
          hit.native = true
          hit.description ??= cmd.description
          hit.argsHint ??= cmd.argsHint
        } else c.skills.push({ ...cmd })
      }
    })
    return
  }
  if (ev.type === 'mode_changed') {
    mutate((s) => {
      s.chats[key].mode = ev.mode
    })
    if (key === getState().activeKey) showToast(t('已切換為 {0}（本對話自動允許編輯）', ev.mode))
    return
  }

  let finishedWithError = false
  mutate((s) => {
    const c = s.chats[key]
    let last = c.messages[c.messages.length - 1] as ChatMessage | undefined
    if (!last || last.role !== 'assistant') {
      last = { id: `a-${Date.now()}`, role: 'assistant', text: '', tools: [], streaming: true }
      c.messages.push(last)
      last = c.messages[c.messages.length - 1]
    }

    switch (ev.type) {
      case 'session': {
        if (ev.sessionId && !c.sessionId) {
          c.sessionId = ev.sessionId
          c.forkFromSessionId = undefined
          c.resumeSessionAt = undefined
          if (ev.sessionId !== c.key) s.alias[ev.sessionId] = c.key
          if (c.customTitle || c.extraDirs.length > 0 || c.cwd) {
            void api.updateMeta(c.provider, ev.sessionId, {
              ...(c.cwd ? { cwd: c.cwd } : {}),
              ...(c.customTitle ? { title: c.title } : {}),
              ...(c.extraDirs.length ? { extraDirs: c.extraDirs } : {})
            })
            c.customTitle = false
          }
        }
        if (ev.model && !last.model) last.model = ev.model
        const cap = s.capabilities[c.provider]
        if (ev.mode && !c.mode && cap?.modes.some((m) => m.id === ev.mode)) cap.defaultMode = ev.mode
        return
      }
      case 'replace_text':
        if (!last.text || ev.text.length >= last.text.length) last.text = ev.text
        return
      case 'tool_start': {
        if (!last.tools) last.tools = []
        const hit = last.tools.find((t) => t.id === ev.id)
        if (hit) {
          if (ev.summary) hit.summary = ev.summary
        } else if (last.text.trim()) {
          last.streaming = false
          for (const t of last.tools) if (t.status === 'running') t.status = 'done'
          c.messages.push({
            id: `a-${Date.now()}-${c.messages.length}`,
            role: 'assistant',
            text: '',
            model: last.model,
            tools: [{ id: ev.id, name: ev.name, summary: ev.summary, status: 'running' }],
            timestamp: Date.now(),
            streaming: true
          })
          return
        } else {
          last.tools.push({ id: ev.id, name: ev.name, summary: ev.summary, status: 'running' })
        }
        return
      }
      case 'tool_done': {
        if (ev.id) {
          for (let i = c.messages.length - 1; i >= 0; i--) {
            const msg = c.messages[i]
            if (msg.role === 'user') break
            const hit = msg.tools?.find((t) => t.id === ev.id)
            if (hit) {
              hit.status = ev.isError ? 'error' : 'done'
              return
            }
          }
          return
        }
        const hit = last.tools?.[last.tools.length - 1]
        if (hit) hit.status = ev.isError ? 'error' : 'done'
        return
      }
      case 'error': {
        last.isError = true
        const errLine = `> ⚠️ ${ev.message}`
        last.text = last.text ? `${last.text}\n\n${errLine}` : errLine
        return
      }
      case 'done': {
        c.running = false
        c.pendingPerm = undefined
        c.lastDoneAt = Date.now()
        last.streaming = false
        for (const t of last.tools ?? []) if (t.status === 'running') t.status = 'done'
        finishedWithError = Boolean(last.isError)
        return
      }
    }
  })

  if (ev.type === 'done') {
    if (notifyIfBackground(key, finishedWithError ? t('執行發生錯誤') : t('已完成回覆'))) {
      mutate((s) => {
        s.chats[key].attention = true
      })
    }
    const c = getChat(key)
    if (c) void refresh(c.provider, true, { skipChatKey: key })
    if (c?.queued || c?.queuedImages.length || c?.queuedFiles.length) setTimeout(() => sendQueuedPrompt(key), 60)
  }
}

let registered = false

/** 只訂閱一次主程序事件（IPC bridge 沒有取消訂閱的方法）。 */
export function registerStreamHandlers(): void {
  if (registered) return
  registered = true
  api.onStreamEvent(onStreamEvent)
  api.onFocusSession((key) => {
    const c = getChat(key)
    if (!c) return
    const view = getState().view
    if (view !== 'all' && view !== c.provider) {
      localStorage.setItem('view', c.provider)
      mutate((s) => {
        s.view = c.provider
      })
    }
    void showChat(key)
  })
}
