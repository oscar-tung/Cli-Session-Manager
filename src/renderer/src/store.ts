import { create } from 'zustand'
import { immer } from 'zustand/middleware/immer'
import type { Draft } from 'immer'
import { PROVIDERS } from '../../shared/providers'
import type {
  ChatMessage,
  CliStatus,
  McpServerInfo,
  OrchestratorSelection,
  PermissionRequestPayload,
  PickerChoice,
  PickerKind,
  PluginInfo,
  ProviderCapabilities,
  ProviderId,
  SessionInfo,
  SlashSkill,
  UpdateInfo,
  UsageInfo
} from '../../shared/types'
import { api } from './lib/api'

// ---------------------------------------------------------------- 型別
export interface ChatViewState {
  key: string
  provider: ProviderId
  sessionId?: string
  newSessionId?: string
  cwd?: string
  title: string
  messages: ChatMessage[]
  loaded: boolean
  running: boolean
  attention: boolean
  /** 回覆進行中輸入的文字；回覆結束時以一個 prompt 送出（比照各 CLI）。 */
  queued: string
  /** 此對話的輸入框文字。 */
  draft: string
  skills: SlashSkill[]
  skillsLoaded: boolean
  /** 透過下拉選單或 `/model`、`/mode`、`/effort` 設定的單一對話覆寫值 */
  model: string
  mode: string
  effort: string
  orchestrator?: OrchestratorSelection
  pendingPerm?: PermissionRequestPayload
}

export interface SlashCandidate {
  insert: string
  submitDirectly?: boolean
  name: string
  argsHint?: string
  tag: string
  isCommand?: boolean
  description?: string
}

export type GroupMode = 'project' | 'time'

export interface DrawerAction {
  id: string
  label: string
  primary?: boolean
}

/** 資訊面板顯示的內容。 */
export type DrawerBody =
  | { type: 'pre'; text: string }
  | { type: 'note'; text: string }
  | { type: 'kv'; rows: [string, string][]; raw?: string }
  | { type: 'usage'; info: UsageInfo; userTurns: number; toolCalls: number }

export interface DrawerState {
  chatKey: string
  id: string
  kind: 'picker' | 'orchestrator' | 'info'
  pickerKind?: PickerKind
  title: string
  sub?: string
  choices?: PickerChoice[]
  index: number
  orchDraft?: OrchestratorSelection
  orchField?: 0 | 1 | 2 | 3
  servers?: McpServerInfo[]
  server?: McpServerInfo
  plugins?: PluginInfo[]
  plugin?: PluginInfo
  body?: DrawerBody
  copyText?: string
  configPath?: string
  actions?: DrawerAction[]
  loading?: boolean
  openedAt?: number
}

export type ModalState =
  | { type: 'new' }
  | { type: 'rename'; session: SessionInfo }
  | { type: 'clean' }
  | { type: 'update' }

export interface ConfirmOptions {
  title: string
  itemTitle?: string
  itemSub?: string
  warn?: string
  okLabel?: string
}

export interface AppState {
  provider: ProviderId
  groupMode: GroupMode
  notifyEnabled: boolean
  chatFontSize: number
  filter: string
  collapsed: string[]
  selectMode: boolean
  selectedIds: string[]
  providerMenuOpen: boolean

  cliStatuses: Partial<Record<ProviderId, CliStatus>>
  capabilities: Partial<Record<ProviderId, ProviderCapabilities>>
  sessions: Record<ProviderId, SessionInfo[]>
  loaded: Record<ProviderId, boolean>

  chats: Record<string, ChatViewState>
  /** CLI session id -> chat key，用於在 CLI 指派 id 之前就開始的對話。 */
  alias: Record<string, string>
  activeKey: string | null
  /** 每個 provider 目前的對話，讓切換 provider 時顯示該 AI 自己的對話與模型。 */
  activeKeyByProvider: Record<ProviderId, string | null>

  drawer: DrawerState | null
  /** slash 選單已被關閉（Esc / 已選取），在輸入框文字改變前保持隱藏。 */
  slashHidden: boolean
  slashIndex: number
  modal: ModalState | null
  confirm: ConfirmOptions | null

  status: { text: string; error: boolean }
  toast: { text: string; error: boolean; id: number } | null
  /** 每分鐘遞增一次，讓相對時間（「3 分鐘前」）重新渲染。 */
  clock: number
  /** 啟動時查到的新版本（沒有新版時為 null）。 */
  update: UpdateInfo | null
}

// ---------------------------------------------------------------- 常數
export const DEFAULT_FONT_SIZE = 15
export const NO_FOLDER = '\u0000no-folder'
export const PINNED_GROUP = '\u0000pinned'

const clampFont = (n: number) => Math.min(22, Math.max(12, n))
const perProvider = <T,>(v: T): Record<ProviderId, T> => ({ claude: v, agy: v, codex: v, opencode: v })

// ---------------------------------------------------------------- store
export const useStore = create<AppState>()(
  immer(() => ({
    provider: (localStorage.getItem('provider') as ProviderId) || 'claude',
    groupMode: (localStorage.getItem('groupMode') as GroupMode) || 'project',
    notifyEnabled: localStorage.getItem('notifyEnabled') !== '0',
    chatFontSize: clampFont(parseInt(localStorage.getItem('chatFontSize') || '', 10) || DEFAULT_FONT_SIZE),
    filter: '',
    collapsed: JSON.parse(localStorage.getItem('collapsed') || '[]') as string[],
    selectMode: false,
    selectedIds: [],
    providerMenuOpen: false,

    cliStatuses: {},
    capabilities: {},
    sessions: perProvider<SessionInfo[]>([]),
    loaded: perProvider(false),

    chats: {},
    alias: {},
    activeKey: null,
    activeKeyByProvider: perProvider<string | null>(null),

    drawer: null,
    slashHidden: false,
    slashIndex: 0,
    modal: null,
    confirm: null,

    status: { text: '', error: false },
    toast: null,
    clock: 0,
    update: null
  }))
)

export const getState = useStore.getState

/** 透過修改 Immer draft 來變更狀態。 */
export function mutate(fn: (s: Draft<AppState>) => void): void {
  useStore.setState(fn)
}

export function getChat(key: string | null | undefined): ChatViewState | undefined {
  return key ? getState().chats[key] : undefined
}

/** 修改單一對話（若對話已不存在則不做任何事）。 */
export function updateChat(key: string, fn: (c: Draft<ChatViewState>, s: Draft<AppState>) => void): void {
  mutate((s) => {
    const c = s.chats[key]
    if (c) fn(c, s)
  })
}

// ---------------------------------------------------------------- selectors（純函式，傳入 state）
export function selectActiveChat(s: AppState): ChatViewState | undefined {
  return s.activeKey ? s.chats[s.activeKey] : undefined
}
export function isInstalled(s: AppState, p: ProviderId): boolean {
  return s.cliStatuses[p]?.installed !== false
}
export function defaultModeFor(s: AppState, p: ProviderId): string {
  return s.capabilities[p]?.defaultMode || PROVIDERS[p].defaultMode
}
/** 對話的模式覆寫值，若 CLI 已不提供該模式則忽略。 */
export function chatModeOverride(s: AppState, c: ChatViewState): string {
  const modes = s.capabilities[c.provider]?.modes
  return c.mode && modes?.length && !modes.some((m) => m.id === c.mode) ? '' : c.mode
}
export function currentMode(s: AppState, c: ChatViewState): string {
  return chatModeOverride(s, c) || defaultModeFor(s, c.provider)
}
export function isOrchestratorActive(s: AppState, c: ChatViewState): boolean {
  const cap = s.capabilities[c.provider]
  if (c.provider !== 'agy' || !cap?.orchestrator) return false
  return c.model === 'orchestrator' || (!c.model && cap.defaultModel === 'Orchestrator')
}
export function chatKeyFor(s: AppState, sess: SessionInfo): string {
  return s.alias[sess.id] ?? sess.id
}
export function findSession(s: AppState, key: string): SessionInfo | undefined {
  const id = s.chats[key]?.sessionId ?? key
  for (const list of Object.values(s.sessions)) {
    const hit = list.find((x) => x.id === id)
    if (hit) return hit
  }
  return undefined
}
export function visibleSessions(s: AppState): SessionInfo[] {
  const q = s.filter.toLowerCase()
  return s.sessions[s.provider].filter(
    (x) =>
      !q ||
      x.title.toLowerCase().includes(q) ||
      (x.originalTitle ?? '').toLowerCase().includes(q) ||
      (x.cwd ?? '').toLowerCase().includes(q) ||
      x.id.includes(q)
  )
}

// ---------------------------------------------------------------- 共用的小型 actions
export function setStatus(text: string, error = false): void {
  mutate((s) => {
    s.status = { text, error }
  })
}

let toastSeq = 0
export function showToast(text: string, error = false): void {
  mutate((s) => {
    s.toast = { text, error, id: ++toastSeq }
    s.status = { text, error }
  })
}

export function setChatFontSize(next: number): void {
  const size = clampFont(next)
  if (size === getState().chatFontSize) return
  localStorage.setItem('chatFontSize', String(size))
  mutate((s) => {
    s.chatFontSize = size
  })
  setStatus(`對話字體：${size}px`)
}

export function hideSlashMenu(): void {
  mutate((s) => {
    s.slashHidden = true
    s.slashIndex = 0
  })
}

export function closeDrawer(): void {
  const { drawer, provider } = getState()
  if (!drawer) return
  if (drawer.id === 'login-running') void api.cancelCliLogin(provider)
  mutate((s) => {
    s.drawer = null
  })
}

export function setDraft(key: string, text: string): void {
  updateChat(key, (c, s) => {
    c.draft = text
    s.slashHidden = false
  })
}

/** 持久化每個 provider 的輸入框選項（model / effort），讓新對話沿用。 */
export function rememberOption(kind: 'model' | 'effort', p: ProviderId, value: string): void {
  localStorage.setItem(`opt:${kind}:${p}`, value)
}
