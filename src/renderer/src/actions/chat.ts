import { ALL_PROVIDERS } from '../../../shared/providers'
import type { OrchestratorSelection, ProviderId, SessionInfo } from '../../../shared/types'
import { api } from '../lib/api'
import { focusComposer } from '../lib/composer'
import {
  chatKeyFor,
  closeDrawer,
  currentMode,
  getChat,
  getState,
  hideSlashMenu,
  isInstalled,
  mutate,
  showToast,
  updateChat,
  type ChatViewState
} from '../store'
import { ensureCapabilities } from './capabilities'
import { t } from '../../../shared/i18n'

export function createChatState(
  key: string,
  p: ProviderId,
  opts: { sessionId?: string; newSessionId?: string; cwd?: string; title: string; loaded: boolean }
): ChatViewState {
  let savedOrch: OrchestratorSelection | undefined
  if (p === 'agy') {
    try {
      const raw = localStorage.getItem('opt:orch:agy')
      if (raw) savedOrch = JSON.parse(raw) as OrchestratorSelection
    } catch {
      /* 忽略 */
    }
  }
  return {
    key,
    provider: p,
    sessionId: opts.sessionId,
    newSessionId: opts.newSessionId,
    cwd: opts.cwd,
    title: opts.title,
    messages: [],
    loaded: opts.loaded,
    running: false,
    attention: false,
    queued: '',
    queuedImages: [],
    draft: '',
    attachments: [],
    skills: [],
    skillsLoaded: false,
    model: localStorage.getItem(`opt:model:${p}`) || '',
    mode: '',
    effort: localStorage.getItem(`opt:effort:${p}`) || '',
    orchestrator: savedOrch
  }
}

export async function ensureSkillsLoaded(key: string): Promise<void> {
  const c = getChat(key)
  if (!c || c.skillsLoaded) return
  updateChat(key, (d) => {
    d.skillsLoaded = true
  })
  let skills: ChatViewState['skills'] = []
  try {
    skills = await api.listSkills(c.provider, c.cwd)
  } catch {
    /* 維持空白 */
  }
  updateChat(key, (d) => {
    // 保留清單載入期間 CLI 主動公布的指令。
    const names = new Set(skills.map((x) => x.name))
    d.skills = [...skills, ...d.skills.filter((x) => !names.has(x.name))]
  })
}

export async function showChat(key: string | null): Promise<void> {
  mutate((s) => {
    s.activeKey = key
    s.activeKeyByProvider[s.view] = key
    s.mention = null
    const c = key ? s.chats[key] : undefined
    if (c) {
      c.attention = false
      // 新對話預設沿用最後使用的 CLI
      if (s.provider !== c.provider) {
        s.provider = c.provider
        localStorage.setItem('provider', c.provider)
      }
    }
  })
  closeDrawer()
  hideSlashMenu()
  const c = getChat(key)
  if (!key || !c) return
  focusComposer(true)

  void ensureSkillsLoaded(key)
  const cap = getState().capabilities[c.provider]
  if (!cap || cap.models.length === 0 || (!c.mode && c.cwd && (c.provider === 'claude' || c.provider === 'opencode'))) {
    void ensureCapabilities(c.provider, true, c.cwd)
  }

  if (!c.loaded && c.sessionId) {
    let res: Awaited<ReturnType<typeof api.loadTranscript>> | undefined
    try {
      res = await api.loadTranscript(c.provider, c.sessionId)
    } catch {
      /* 顯示空的對話 */
    }
    mutate((s) => {
      const chat = s.chats[key]
      if (!chat) return
      if (res?.cwd && !chat.cwd) {
        chat.cwd = res.cwd
        const sess = s.sessions[chat.provider].find((x) => x.id === chat.sessionId)
        if (sess && !sess.cwd) sess.cwd = res.cwd
      }
      if (res && chat.messages.length === 0) chat.messages = res.messages
      chat.loaded = true
    })
  }
}

export function openSession(sess: SessionInfo): void {
  const key = chatKeyFor(getState(), sess)
  mutate((s) => {
    const c = s.chats[key]
    if (!c) {
      s.chats[key] = createChatState(key, sess.provider, {
        sessionId: sess.id,
        cwd: sess.cwd,
        title: sess.title,
        loaded: false
      })
    } else {
      c.title = sess.title
      if (sess.cwd && !c.cwd) c.cwd = sess.cwd
    }
  })
  void showChat(key)
}

export function startNewSession(cwd: string, rememberLast: boolean, p: ProviderId = getState().provider): void {
  if (rememberLast) localStorage.setItem(`lastCwd:${p}`, cwd)
  const id = crypto.randomUUID()
  const key = p === 'claude' ? id : `new-${id}`
  mutate((s) => {
    s.chats[key] = createChatState(key, p, {
      newSessionId: p === 'claude' ? id : undefined,
      cwd,
      title: t('新對話'),
      loaded: true
    })
  })
  void showChat(key)
}

/** 開啟「新 session」對話框。 */
export function newSession(): void {
  const s = getState()
  if (!ALL_PROVIDERS.some((p) => isInstalled(s, p))) return
  mutate((d) => {
    // 單一 CLI 檢視時新對話就用那個 CLI
    if (d.view !== 'all') d.provider = d.view
    d.modal = { type: 'new' }
  })
}

/** 新 session 對話框中切換要使用的 CLI。 */
export function setNewSessionProvider(p: ProviderId): void {
  localStorage.setItem('provider', p)
  mutate((s) => {
    s.provider = p
  })
}

/** 把排隊中的文字移回輸入框，放在已輸入內容的上方，以便編輯。 */
export function restoreQueuedToComposer(key: string): boolean {
  const c = getChat(key)
  if (!c?.queued && !c?.queuedImages.length) return false
  updateChat(key, (d) => {
    if (d.queued) d.draft = d.draft.trim() ? `${d.queued}\n${d.draft}` : d.queued
    d.attachments = [...d.queuedImages, ...d.attachments]
    d.queued = ''
    d.queuedImages = []
  })
  if (getState().activeKey === key) focusComposer(true)
  return true
}

export async function stopChat(key: string): Promise<void> {
  if (!getChat(key)) return
  // 比照 Claude Code：中斷時把排隊訊息退回輸入框，而不是送出。
  restoreQueuedToComposer(key)
  await api.stopPrompt(key)
  updateChat(key, (c) => {
    c.running = false
    const last = c.messages[c.messages.length - 1]
    if (last?.streaming) last.streaming = false
  })
}

/** 關閉一個從未取得 CLI session id 的對話（側欄中的「新 session」群組）。 */
export async function discardPendingChat(key: string): Promise<void> {
  await stopChat(key)
  mutate((s) => {
    delete s.chats[key]
    if (s.activeKey === key) {
      s.activeKey = null
      s.activeKeyByProvider[s.view] = null
    }
  })
}

/** 忘掉 CLI session 已被刪除的對話。 */
export function forgetChat(sess: SessionInfo): void {
  mutate((s) => {
    const key = s.alias[sess.id] ?? sess.id
    delete s.chats[key]
    delete s.alias[sess.id]
    if (s.activeKey === key) s.activeKey = null
    if (s.activeKeyByProvider[sess.provider] === key) s.activeKeyByProvider[sess.provider] = null
    if (s.activeKeyByProvider.all === key) s.activeKeyByProvider.all = null
  })
}

export function setChatOption(key: string, field: 'model' | 'mode' | 'effort', value: string): void {
  updateChat(key, (c) => {
    c[field] = value
  })
  const c = getChat(key)
  if (c && field !== 'mode') localStorage.setItem(`opt:${field}:${c.provider}`, value)
}

export function cycleChatMode(key: string): void {
  const s = getState()
  const c = s.chats[key]
  if (!c) return
  const modes = s.capabilities[c.provider]?.modes ?? []
  if (modes.length === 0) return
  const cur = currentMode(s, c)
  const idx = modes.findIndex((m) => m.id === cur)
  const next = modes[(idx >= 0 ? idx + 1 : 0) % modes.length]
  setChatOption(key, 'mode', next.id)
  showToast(t('模式已切換：{0}{1}', next.id, next.description ? `（${next.description}）` : ''))
}

export function replyPermission(key: string, optionId: string): void {
  const req = getChat(key)?.pendingPerm
  if (!req) return
  updateChat(key, (c) => {
    c.pendingPerm = undefined
  })
  void api.replyPermission(key, req.requestId, optionId)
}
