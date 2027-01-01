import { ALL_PROVIDERS } from '../../../shared/providers'
import { filePathKey } from '../../../shared/fileRefs'
import type { ChatMessage, ProviderId, SessionInfo } from '../../../shared/types'
import { api } from '../lib/api'
import { focusComposer } from '../lib/composer'
import { flushPendingStreamDeltas } from '../lib/streamBuffer'
import { findCurrentModelOption } from '../lib/util'
import {
  chatKeyFor,
  closeDrawer,
  currentMode,
  findSession,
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

function createChatState(
  key: string,
  p: ProviderId,
  opts: {
    sessionId?: string
    newSessionId?: string
    forkFromSessionId?: string
    resumeSessionAt?: string
    customTitle?: boolean
    cwd?: string
    extraDirs?: string[]
    title: string
    loaded: boolean
    model?: string
  }
): ChatViewState {
  return {
    key,
    provider: p,
    sessionId: opts.sessionId,
    newSessionId: opts.newSessionId,
    forkFromSessionId: opts.forkFromSessionId,
    resumeSessionAt: opts.resumeSessionAt,
    customTitle: opts.customTitle,
    cwd: opts.cwd,
    extraDirs: opts.extraDirs ? [...opts.extraDirs] : [],
    title: opts.title,
    messages: [],
    loaded: opts.loaded,
    running: false,
    attention: false,
    queued: '',
    queuedImages: [],
    queuedFiles: [],
    draft: '',
    attachments: [],
    fileAttachments: [],
    skills: [],
    skillsLoaded: false,
    model: opts.model ?? '',
    modelTouched: false,
    mode: '',
    effort: ''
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
  if (!cap || cap.models.length === 0 || !c.mode) {
    void ensureCapabilities(c.provider, true, c.cwd).then((nextCap) => {
      if (nextCap.provider === 'claude' || nextCap.provider === 'codex') {
        updateChat(key, (d) => {
          if (!d.modelTouched && !d.running) d.model = nextCap.configuredModel ?? ''
        })
      }
    })
  }

  if (c.sessionId && !c.running) {
    if (!c.loaded) {
      await syncChatTranscript(key, true)
    } else {
      void syncChatTranscript(key, true)
    }
  }
}

const transcriptSeq = new Map<string, number>()

function messagesEqual(a: ChatMessage[], b: ChatMessage[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const x = a[i]
    const y = b[i]
    if (
      x.id !== y.id ||
      x.role !== y.role ||
      x.text !== y.text ||
      x.thinking !== y.thinking ||
      x.imageCount !== y.imageCount ||
      x.isError !== y.isError ||
      x.model !== y.model
    ) {
      return false
    }
    const xf = x.files ?? []
    const yf = y.files ?? []
    if (xf.length !== yf.length) return false
    for (let j = 0; j < xf.length; j++) {
      if (xf[j] !== yf[j]) return false
    }
    const xt = x.tools ?? []
    const yt = y.tools ?? []
    if (xt.length !== yt.length) return false
    for (let j = 0; j < xt.length; j++) {
      if (
        xt[j].id !== yt[j].id ||
        xt[j].name !== yt[j].name ||
        xt[j].summary !== yt[j].summary ||
        xt[j].status !== yt[j].status
      ) {
        return false
      }
    }
  }
  return true
}

/** 從磁碟同步既有對話紀錄；已有內容且未變更時不重繪，以免畫面閃爍或打斷捲動。 */
export async function syncChatTranscript(key: string, force = false): Promise<boolean> {
  const state = getState()
  const c = state.chats[key]
  if (!c || !c.sessionId || c.running) return false

  const sess = findSession(state, key)
  if (
    !force &&
    c.loaded &&
    sess &&
    c.syncedUpdatedAt !== undefined &&
    c.syncedSizeBytes !== undefined &&
    sess.updatedAt === c.syncedUpdatedAt &&
    sess.sizeBytes === c.syncedSizeBytes
  ) {
    return false
  }

  const seq = (transcriptSeq.get(key) ?? 0) + 1
  transcriptSeq.set(key, seq)

  let res: Awaited<ReturnType<typeof api.loadTranscript>> | undefined
  try {
    res = await api.loadTranscript(c.provider, c.sessionId)
  } catch {
    if (!c.loaded) {
      mutate((s) => {
        const chat = s.chats[key]
        if (chat) chat.loaded = true
      })
    }
    return false
  }

  let changed = false
  mutate((s) => {
    if (transcriptSeq.get(key) !== seq) return
    const chat = s.chats[key]
    if (!chat || chat.running) return
    if (res?.cwd && !chat.cwd) {
      chat.cwd = res.cwd
      const found = s.sessions[chat.provider].find((x) => x.id === chat.sessionId)
      if (found && !found.cwd) found.cwd = res.cwd
    }
    const latestSess = findSession(s, key)
    if (latestSess) {
      chat.syncedUpdatedAt = latestSess.updatedAt
      chat.syncedSizeBytes = latestSess.sizeBytes
    }
    if (!chat.loaded) {
      if (res && chat.messages.length === 0) chat.messages = res.messages
      chat.loaded = true
      changed = Boolean(res?.messages.length)
    } else if (res && res.messages.length > 0 && !messagesEqual(chat.messages, res.messages)) {
      chat.messages = res.messages
      changed = true
    }
  })
  return changed
}

export function openSession(sess: SessionInfo): void {
  const key = chatKeyFor(getState(), sess)
  mutate((s) => {
    const c = s.chats[key]
    if (!c) {
      s.chats[key] = createChatState(key, sess.provider, {
        sessionId: sess.id,
        cwd: sess.cwd,
        extraDirs: sess.extraDirs,
        title: sess.title,
        loaded: false,
        model: s.capabilities[sess.provider]?.configuredModel
      })
    } else {
      c.title = sess.title
      if (sess.cwd && !c.cwd) c.cwd = sess.cwd
      if (sess.extraDirs?.length && c.extraDirs.length === 0) c.extraDirs = [...sess.extraDirs]
    }
  })
  void showChat(key)
}

export function startNewSession(cwd: string, p: ProviderId = getState().provider, extraDirs?: string[]): void {
  const id = crypto.randomUUID()
  const key = p === 'claude' ? id : `new-${id}`
  mutate((s) => {
    s.chats[key] = createChatState(key, p, {
      newSessionId: p === 'claude' ? id : undefined,
      cwd,
      extraDirs,
      title: t('新對話'),
      loaded: true,
      model: s.capabilities[p]?.configuredModel
    })
  })
  void showChat(key)
}

/** 從既有對話建立分支或回溯（延遲至下次送出訊息才真正於 CLI 建立分支）。 */
export function createForkedChat(
  source: ChatViewState,
  opts: {
    title: string
    customTitle?: boolean
    messages: ChatViewState['messages']
    draft?: string
    resumeSessionAt?: string
    switchTo: boolean
  }
): string {
  const key = crypto.randomUUID()
  mutate((s) => {
    const c = createChatState(key, source.provider, {
      forkFromSessionId: source.sessionId,
      resumeSessionAt: opts.resumeSessionAt,
      customTitle: opts.customTitle,
      cwd: source.cwd,
      extraDirs: source.extraDirs,
      title: opts.title,
      loaded: true
    })
    c.messages = opts.messages
    c.draft = opts.draft ?? ''
    c.model = source.model
    c.modelTouched = source.modelTouched
    c.mode = source.mode
    c.effort = source.effort
    c.orchestrator = source.orchestrator ? { ...source.orchestrator } : undefined
    s.chats[key] = c
  })
  if (opts.switchTo) void showChat(key)
  return key
}

/** 重新從本機 CLI 紀錄載入對話訊息（用於 /undo、/redo 後同步畫面）。 */
export async function reloadChatTranscript(key: string): Promise<ChatViewState['messages']> {
  const c = getChat(key)
  if (!c?.sessionId) return []
  const seq = (transcriptSeq.get(key) ?? 0) + 1
  transcriptSeq.set(key, seq)
  const res = await api.loadTranscript(c.provider, c.sessionId)
  mutate((s) => {
    if (transcriptSeq.get(key) !== seq) return
    const chat = s.chats[key]
    if (!chat) return
    chat.messages = res.messages
    chat.loaded = true
    const latestSess = findSession(s, key)
    if (latestSess) {
      chat.syncedUpdatedAt = latestSess.updatedAt
      chat.syncedSizeBytes = latestSess.sizeBytes
    }
    if (res.cwd && !chat.cwd) chat.cwd = res.cwd
  })
  return res.messages
}

/** 開啟「新 session」對話框。 */
export function newSession(): void {
  const s = getState()
  if (s.view !== 'all' && !isInstalled(s, s.view)) return
  const firstInstalled = ALL_PROVIDERS.find((p) => isInstalled(s, p))
  if (!firstInstalled) return
  mutate((d) => {
    // 單一 CLI 檢視時新對話就用那個 CLI；全部檢視時若目前預設 CLI 未安裝，改選第一個已安裝者
    if (d.view !== 'all') {
      d.provider = d.view
    } else if (!isInstalled(d, d.provider)) {
      d.provider = firstInstalled
      localStorage.setItem('provider', firstInstalled)
    }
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
  if (!c?.queued && !c?.queuedImages.length && !c?.queuedFiles.length) return false
  updateChat(key, (d) => {
    if (d.queued) d.draft = d.draft.trim() ? `${d.queued}\n${d.draft}` : d.queued
    d.attachments = [...d.queuedImages, ...d.attachments]
    const seen = new Set<string>()
    d.fileAttachments = [...d.queuedFiles, ...d.fileAttachments].filter((p) => {
      const k = filePathKey(p)
      if (seen.has(k)) return false
      seen.add(k)
      return true
    })
    d.queued = ''
    d.queuedImages = []
    d.queuedFiles = []
  })
  if (getState().activeKey === key) focusComposer(true)
  return true
}

export async function stopChat(key: string): Promise<void> {
  if (!getChat(key)) return
  flushPendingStreamDeltas(key)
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
  const cap = (() => {
    const s = getState()
    const c = s.chats[key]
    return c ? s.capabilities[c.provider] : undefined
  })()
  updateChat(key, (c) => {
    c[field] = value
    if (field === 'model') {
      c.modelTouched = true
      if (c.effort) {
        const nextOpt = findCurrentModelOption(cap, value)
        if (!nextOpt?.efforts?.includes(c.effort)) c.effort = ''
      }
    }
  })
}

const CODEX_MODE_SETTINGS: Record<string, { approval: string; sandbox: string }> = {
  ask: { approval: 'untrusted', sandbox: 'workspace-write' },
  'full-auto': { approval: 'never', sandbox: 'workspace-write' },
  bypass: { approval: 'never', sandbox: 'danger-full-access' },
  'read-only': { approval: 'on-request', sandbox: 'read-only' }
}

/** 將 Codex 權限模式同步寫入 config.toml（approval_policy 與 sandbox_mode）。 */
export async function persistCodexMode(modeId: string, cwd?: string): Promise<void> {
  const cfg = CODEX_MODE_SETTINGS[modeId]
  if (!cfg) return
  await api.setCliSetting('codex', 'approval_policy', cfg.approval)
  await api.setCliSetting('codex', 'sandbox_mode', cfg.sandbox)
  await ensureCapabilities('codex', true, cwd)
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
  const label = next.name || next.id
  showToast(next.description ? t('模式已切換：{0}（{1}）', label, next.description) : t('模式已切換：{0}', label))
  if (c.provider === 'codex') {
    void persistCodexMode(next.id, c.cwd).catch((e) =>
      showToast(t('寫入設定檔失敗：{0}', (e as Error).message), true)
    )
  }
}

export function replyPermission(key: string, optionId: string): void {
  const req = getChat(key)?.pendingPerm
  if (!req) return
  updateChat(key, (c) => {
    c.pendingPerm = undefined
  })
  void api.replyPermission(key, req.requestId, optionId)
}
