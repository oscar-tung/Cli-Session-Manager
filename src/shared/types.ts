import type { Lang } from './i18n'

export type ProviderId = 'claude' | 'agy' | 'codex' | 'opencode'

export interface CliStatus {
  provider: ProviderId
  installed: boolean
  version?: string
  installHint: string
}

export interface ModelOption {
  id: string
  name: string
  description?: string
  /** 此模型支援的思考強度等級；空值或 undefined 表示推理強度固定（不顯示強度選單）。 */
  efforts?: string[]
  defaultEffort?: string
  isOrchestrator?: boolean
}

export interface OrchestratorSelection {
  plannerModel: string
  plannerEffort: string
  executorModel: string
  executorEffort: string
}

export interface OrchestratorConfig {
  baseModelId: string
  variantModelIds?: string[]
  planners: ModelOption[]
  executors: ModelOption[]
  defaults: OrchestratorSelection
}

export interface ModeOption {
  id: string
  name: string
  description: string
}

export interface ProviderCapabilities {
  provider: ProviderId
  /** CLI 預設模型的顯示名稱（供 UI 顯示用；實際傳給 CLI 的模型 ID 請使用 defaultModelId）。 */
  defaultModel?: string
  /** CLI 官方／帳號預設模型 ID（例如 Claude 的 `claude-sonnet-5-6`）。 */
  defaultModelId?: string
  /** 使用者在 CLI 設定檔中自行指定的模型 ID（例如 `~/.claude/settings.json` 解析出的 `claude-opus-5-6`）。 */
  configuredModel?: string
  defaultMode?: string
  defaultEffort?: string
  models: ModelOption[]
  modes: ModeOption[]
  orchestrator?: OrchestratorConfig
}

export interface SessionInfo {
  id: string
  provider: ProviderId
  title: string
  originalTitle?: string
  pinned?: boolean
  cwd?: string
  extraDirs?: string[]
  updatedAt: number
  sizeBytes?: number
}

export interface SessionMeta {
  title?: string
  pinned?: boolean
  cwd?: string
  extraDirs?: string[]
}

export interface ToolCallItem {
  id: string
  name: string
  summary?: string
  status: 'running' | 'done' | 'error'
}

export type PickerKind =
  | 'model'
  | 'mode'
  | 'effort'
  | 'session'
  | 'message'
  | 'extra-dir'
  | 'output-style'
  | 'toggle'
  | 'permission'
  | 'memory'
  | 'experimental'
  | 'review'
  | 'app'
  | 'agent'
  | 'feedback'
  | 'mcp-server'
  | 'mcp-action'
  | 'plugin'
  | 'plugin-action'
  | 'skill'
  | 'help'

export interface PermissionRuleEntry {
  scope: 'user' | 'project' | 'local'
  bucket: 'allow' | 'ask' | 'deny'
  rule: string
  filePath: string
}

export interface HookGroupEntry {
  event: string
  items: Array<{
    name: string
    matcher?: string
    command: string
    source: string
    filePath?: string
    enabled?: boolean
  }>
}

export interface MemoryFileEntry {
  label: string
  scope: string
  path: string
  exists: boolean
  isDir?: boolean
}

export type CodexReviewTarget =
  | { type: 'uncommittedChanges' }
  | { type: 'baseBranch'; branch: string }
  | { type: 'commit'; sha: string; title?: string }
  | { type: 'custom'; instructions: string }

export interface ExperimentalFeatureItem {
  name: string
  displayName?: string
  description?: string
  stage: string
  enabled: boolean
  defaultEnabled: boolean
}

export interface CodexAppItem {
  id: string
  name: string
  description?: string
  isEnabled: boolean
  isAccessible: boolean
}

export interface CodexImportCandidate {
  itemType: string
  description: string
  cwd?: string | null
  raw: unknown
}

export interface AgentOption {
  id: string
  name: string
  description?: string
  source?: string
}

export interface OutputStyleOption {
  id: string
  name: string
  description?: string
  source: 'builtin' | 'user' | 'project'
}

export interface PickerChoice {
  kind: PickerKind
  value: string
  label: string
  description?: string
  active?: boolean
}

export interface McpServerInfo {
  name: string
  target: string
  /** connected | failed | pending | enabled | disabled | unknown */
  status: string
  statusText: string
  type?: string
}

export interface McpRunResult {
  code: number
  output: string
}

export interface PluginInfo {
  name: string
  enabled: boolean
  statusText: string
}

/** 設定面板的一個項目。label 是繁體中文原文，顯示前 t()。 */
export interface CliSettingItem {
  key: string
  label: string
  kind: 'bool' | 'enum' | 'text' | 'number'
  options?: string[]
  /** 設定檔裡目前的值；沒設定時為 undefined（使用預設） */
  value?: string
}

export interface UsageQuotaRow {
  group: string
  window: string
  percent?: number
  /** true：percent 是已使用（Claude）；否則是剩餘（agy、Codex） */
  used?: boolean
  statusText: string
  resetAt?: string
  /** CLI 給的重置時間文字（無法轉成日期時使用） */
  resetText?: string
}

export interface UsageInfo {
  provider: ProviderId
  quotas?: UsageQuotaRow[]
  account?: Record<string, string>
  raw: string
}

export interface CliConfigInfo {
  path: string
  exists: boolean
  content: string
}

export interface ChatMessage {
  id: string
  /** Claude JSONL 的訊息 UUID（供 `--resume-session-at` 回溯用）。 */
  checkpointId?: string
  role: 'user' | 'assistant' | 'system'
  text: string
  thinking?: string
  tools?: ToolCallItem[]
  timestamp?: number
  model?: string
  /** 使用者訊息附帶的圖片（data URL）；從紀錄載入時只記數量。 */
  images?: string[]
  imageCount?: number
  /** 使用者訊息附帶或開頭提及的檔案路徑。 */
  files?: string[]
  streaming?: boolean
  isError?: boolean
}

export interface SlashSkill {
  name: string
  argsHint?: string
  description?: string
  source: 'command' | 'app' | 'terminal' | 'project' | 'user' | 'builtin'
  /** CLI 自己公布的指令：送出時直接交給 CLI 執行。 */
  native?: boolean
}

/** 隨訊息送出的圖片（base64，不含 data: 前綴）。 */
export interface ImageAttachment {
  mimeType: string
  data: string
}

export interface SendPromptOptions {
  key: string
  provider: ProviderId
  prompt: string
  images?: ImageAttachment[]
  resumeId?: string
  newSessionId?: string
  forkFromSessionId?: string
  resumeSessionAt?: string
  extraDirs?: string[]
  codexReviewTarget?: CodexReviewTarget
  cwd?: string
  model?: string
  mode?: string
  effort?: string
}

export interface SideQuestionOptions {
  provider: ProviderId
  prompt: string
  sessionId?: string
  cwd?: string
  model?: string
  effort?: string
  extraDirs?: string[]
}

export interface PermissionOption {
  optionId: string
  name: string
  kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always'
}

export interface PermissionRequestPayload {
  requestId: string
  toolName: string
  title: string
  detail?: string
  options: PermissionOption[]
}

export type StreamEvent =
  | { type: 'session'; key: string; sessionId: string; model?: string; mode?: string }
  /** CLI 公布了它支援的 slash 指令 */
  | { type: 'commands'; key: string; commands: SlashSkill[] }
  | { type: 'text_delta'; key: string; delta: string }
  | { type: 'thinking_delta'; key: string; delta: string }
  | { type: 'tool_start'; key: string; id: string; name: string; summary?: string }
  | { type: 'tool_done'; key: string; id?: string; isError?: boolean }
  | { type: 'permission_request'; key: string; request: PermissionRequestPayload }
  | { type: 'permission_resolved'; key: string; requestId: string }
  | { type: 'mode_changed'; key: string; mode: string }
  | { type: 'replace_text'; key: string; text: string }
  | { type: 'error'; key: string; message: string }
  | { type: 'done'; key: string; exitCode: number }

/** App 的安裝方式：決定「更新」按鈕要執行什麼。manual 表示只能到 Release 頁面下載。 */
export type UpdateMethod = 'scoop' | 'brew' | 'script' | 'manual'

/** GitHub 上有比目前更新的版本時的資訊。 */
export interface UpdateInfo {
  current: string
  latest: string
  /** Release 頁面網址。 */
  url: string
  method: UpdateMethod
  /** 在終端機執行的更新指令（manual 時沒有）。 */
  command?: string
}

export interface AuthStatusInfo {
  provider: ProviderId
  loggedIn: boolean
  account?: string
  method?: string
  detail?: string
  raw: string
}

export type SessionMenuAction =
  | 'open'
  | 'open-terminal'
  | 'pin'
  | 'rename'
  | 'copy-command'
  | 'reveal'
  | 'delete'
  | null

export interface Api {
  homeDir: string
  /** 啟動時的介面語言（由主程序決定）。 */
  lang: Lang
  /** 儲存介面語言。 */
  setLang(lang: Lang): Promise<void>
  platform: NodeJS.Platform
  checkClis(force?: boolean): Promise<Record<ProviderId, CliStatus>>
  getCapabilities(provider: ProviderId, cwd?: string, force?: boolean): Promise<ProviderCapabilities>
  mcpList(provider: ProviderId, cwd?: string): Promise<{ servers: McpServerInfo[]; raw: string; code: number }>
  mcpRun(provider: ProviderId, args: string[], cwd?: string): Promise<McpRunResult>
  runCliCommand(provider: ProviderId, args: string[], cwd?: string): Promise<McpRunResult>
  listPlugins(provider: ProviderId, cwd?: string): Promise<{ plugins: PluginInfo[]; raw: string; code: number }>
  getUsage(provider: ProviderId): Promise<UsageInfo>
  readCliConfig(provider: ProviderId): Promise<CliConfigInfo>
  listSessions(provider: ProviderId): Promise<SessionInfo[]>
  loadTranscript(
    provider: ProviderId,
    id: string
  ): Promise<{ messages: ChatMessage[]; cwd?: string }>
  /** 工作目錄的 git 變更（Codex 的 /diff）。 */
  gitDiff(cwd: string): Promise<string>
  /** Claude /context 的輸出（Markdown），不寫入對話紀錄。 */
  claudeContext(sessionId?: string, cwd?: string): Promise<string>
  /** 各 CLI 設定面板（/config）的項目與目前的值。 */
  getCliSettings(provider: ProviderId): Promise<CliSettingItem[]>
  /** 寫入一個設定，回傳要顯示的訊息；值為空字串時移除設定（回到預設）。 */
  setCliSetting(provider: ProviderId, key: string, value: string): Promise<string>
  /** 列出工作目錄下符合關鍵字的檔案（相對路徑），給 `@` 提及用。 */
  searchFiles(cwd: string, query: string): Promise<string[]>
  /** 將完整對話匯出為檔案，回傳實際儲存路徑。 */
  exportChat(content: string, filename: string, cwd?: string): Promise<{ path: string }>
  /** 以系統預設應用程式開啟檔案或資料夾；失敗時回傳錯誤訊息。 */
  openPath(targetPath: string, cwd?: string): Promise<string>
  /** 讀取 Claude Code 的 output-style 清單與目前設定值。 */
  listClaudeOutputStyles(cwd?: string): Promise<{ current?: string; styles: OutputStyleOption[] }>
  /** 從既有對話建立分支，回傳新 session/thread ID。 */
  forkSession(provider: ProviderId, sessionId: string, cwd?: string, extraDirs?: string[]): Promise<{ sessionId: string }>
  /** 旁支單次提問（不寫入主對話紀錄）。 */
  askSideQuestion(opts: SideQuestionOptions): Promise<{ text: string }>
  /** OpenCode 復原至指定訊息之前（/undo）。 */
  opencodeRevert(key: string, sessionId: string, messageId: string, cwd?: string): Promise<void>
  /** OpenCode 恢復剛才復原的內容（/redo）。 */
  opencodeUnrevert(key: string, sessionId: string, cwd?: string): Promise<void>
  /** 驗證並解析目錄為絕對路徑。 */
  resolveDir(targetPath: string, cwd?: string): Promise<string>
  /** 權限規則清單、新增與移除（Claude / Antigravity）。 */
  listPermissions(provider: 'claude' | 'agy', cwd?: string): Promise<PermissionRuleEntry[]>
  addPermissionRule(
    provider: 'claude' | 'agy',
    scope: 'user' | 'project' | 'local',
    bucket: 'allow' | 'ask' | 'deny',
    rule: string,
    cwd?: string
  ): Promise<void>
  removePermissionRule(
    provider: 'claude' | 'agy',
    scope: 'user' | 'project' | 'local',
    bucket: 'allow' | 'ask' | 'deny',
    rule: string,
    cwd?: string
  ): Promise<void>
  /** 列出 Hooks（Claude / Antigravity / Codex）。 */
  listHooks(provider: ProviderId, cwd?: string, sessionId?: string): Promise<HookGroupEntry[]>
  /** 列出 Claude 記憶檔與自動記憶資料夾，並安全開啟或建立。 */
  listClaudeMemories(cwd?: string): Promise<MemoryFileEntry[]>
  openMemoryFile(filePath: string, isDir?: boolean): Promise<string>
  /** 讀寫 Claude `/sandbox` 與 `/fast` 設定。 */
  getClaudeToggle(key: 'sandbox' | 'fast'): Promise<boolean>
  setClaudeToggle(key: 'sandbox' | 'fast', enabled: boolean): Promise<void>
  /** 執行 Claude `/import`（dry-run 預覽或 --yes=<digest> 匯入）。 */
  runClaudeImport(
    source?: string,
    yesArg?: string,
    cwd?: string
  ): Promise<{ output: string; code: number; yesDigest?: string }>
  /** 列出 OpenCode 可用代理（內建 + 自訂）。 */
  listOpencodeAgents(cwd?: string): Promise<AgentOption[]>
  /** Codex app-server 進階操作。 */
  codexExperimentalList(threadId?: string): Promise<ExperimentalFeatureItem[]>
  codexExperimentalSet(name: string, enabled: boolean): Promise<void>
  codexAppsList(threadId?: string): Promise<CodexAppItem[]>
  codexImportDetect(cwd?: string): Promise<CodexImportCandidate[]>
  codexImportRun(items: unknown[]): Promise<void>
  codexDebugConfig(cwd?: string): Promise<HookGroupEntry[]>
  codexWarnings(): Promise<Array<{ threadId?: string; message: string; at: number }>>
  codexFeedbackUpload(classification: string, reason: string, threadId?: string): Promise<void>
  codexGoal(
    action: 'get' | 'set' | 'clear',
    threadId: string,
    objective?: string
  ): Promise<{ objective?: string; status?: string }>
  codexArchiveThread(key: string, threadId: string): Promise<void>
  codexListThreads(limit?: number): Promise<Array<{ id: string; title: string; cwd?: string; updatedAt?: number }>>
  listSkills(provider: ProviderId, cwd?: string): Promise<SlashSkill[]>
  deleteSession(provider: ProviderId, id: string): Promise<void>
  deleteSessions(provider: ProviderId, ids: string[]): Promise<{ deleted: number; failed: number }>
  updateMeta(provider: ProviderId, id: string, patch: SessionMeta): Promise<void>
  rememberCwd(provider: ProviderId, id: string, cwd: string): Promise<void>
  pickFolder(defaultPath?: string): Promise<string | null>
  ensureScratchDir(): Promise<string>
  sessionMenu(opts: { pinned: boolean }): Promise<SessionMenuAction>
  copyText(text: string): void
  revealFolder(path: string): void
  openExternal(url: string): void
  openInTerminal(provider: ProviderId, resumeId?: string, cwd?: string): Promise<void>
  getAuthStatus(provider: ProviderId): Promise<AuthStatusInfo>
  cliLogin(provider: ProviderId, mode?: string, cwd?: string): Promise<McpRunResult>
  cancelCliLogin(provider: ProviderId): Promise<void>
  cliLogout(provider: ProviderId, cwd?: string): Promise<McpRunResult>
  openAuthTerminal(provider: ProviderId, action: 'login' | 'logout', extraArgs?: string[], cwd?: string): Promise<void>
  getPathForFile(file: File): string
  notify(title: string, body: string, key: string): void
  onFocusSession(cb: (key: string) => void): void
  sendPrompt(opts: SendPromptOptions): Promise<void>
  stopPrompt(key: string): Promise<void>
  replyPermission(key: string, requestId: string, optionId: string): Promise<void>
  onStreamEvent(cb: (ev: StreamEvent) => void): void
  checkUpdate(): Promise<UpdateInfo | null>
  /** 在終端機執行更新並結束 App；不支援時回傳 false。 */
  runUpdate(): Promise<boolean>
}
