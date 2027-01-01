/**
 * 各 CLI 的設定面板（/config）。每個 CLI 只在終端機介面有設定畫面，這裡提供同樣的設定：
 * - Claude：項目來自 Claude 的 /config，寫入也交給 /config。
 * - Codex：讀寫走 app-server 的 config/read、config/value/write，由 Codex 驗證。
 * - Antigravity、OpenCode：直接改設定檔中的單一值，保留註解與格式。
 * 只接受下面列出的項目與選項。標籤是繁體中文原文，renderer 顯示前再 t()。
 */
import { existsSync, promises as fs, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { applyEdits, modify, parse, type ParseError } from 'jsonc-parser'
import type { CliSettingItem, ProviderId } from '../shared/types'
import { t } from '../shared/i18n'
import { getClaudeConfig, setClaudeConfig } from './claudeLocal'
import { userConfigFile } from './cliPaths'
import { withCodexClient } from './codexAppClient'

type Schema = Omit<CliSettingItem, 'value'>
const bool = (key: string, label: string): Schema => ({ key, label, kind: 'bool', options: ['true', 'false'] })
const pick = (key: string, label: string, options: string[]): Schema => ({ key, label, kind: 'enum', options })
const text = (key: string, label: string): Schema => ({ key, label, kind: 'text' })
const num = (key: string, label: string): Schema => ({ key, label, kind: 'number' })

const CLAUDE_LABELS: Record<string, string> = {
  agentPushNotifEnabled: '背景代理完成時推播通知',
  autoCompact: 'context 快滿時自動壓縮',
  autoConnectIde: '自動連線 IDE',
  autoScroll: '自動捲動到最新訊息',
  checkpoints: '保留檔案修改檢查點（可復原）',
  copyFullResponse: '複製時包含完整回覆',
  copyOnSelect: '選取文字即複製',
  defaultToAgentsView: '預設開啟代理清單畫面',
  editor: '輸入框編輯模式',
  externalEditorContext: '外部編輯器附帶上下文',
  gitignore: '搜尋檔案時遵守 .gitignore',
  idleCompaction: '閒置時自動壓縮對話',
  inputNeededNotifEnabled: '需要你回應時通知',
  language: '回覆語言',
  leftArrowOpensAgents: '左方向鍵開啟代理清單',
  model: '預設模型',
  notifChannel: '通知方式',
  outputStyle: '回覆風格',
  permissionMode: '預設權限模式',
  prStatus: '顯示 PR 狀態',
  progressBar: '顯示進度條',
  promptSuggestionEnabled: '提示下一步建議',
  recap: '回到對話時顯示摘要',
  reduceMotion: '減少動畫',
  remoteControl: '允許遠端控制',
  showNotificationPreviews: '通知顯示內容預覽',
  switchModelsOnFlag: '額度用完時切換模型',
  theme: '終端機配色',
  thinking: '啟用延伸思考',
  timeFormat: '時間格式',
  tips: '顯示使用提示',
  turnDuration: '顯示每輪耗時',
  useAutoModeDuringPlan: '規劃模式下使用自動模式',
  verbose: '詳細輸出',
  workflowKeywordTriggerEnabled: '關鍵字觸發 workflow',
  workflowSizeGuideline: 'workflow 規模建議',
  workflows: '啟用 workflow',
  worktreeBaseRef: 'worktree 的起始版本'
}

/** Antigravity settings.json（https://antigravity.google/docs/cli/reference.md） */
const AGY: Schema[] = [
  text('model', '預設模型'),
  pick('agentMode', '啟動時的執行模式', ['accept-edits', 'auto', 'plan']),
  pick('toolPermission', '工具權限預設', ['request-review', 'proceed-in-sandbox', 'always-proceed', 'strict']),
  pick('artifactReviewPolicy', '計畫等產出是否要你審閱', ['asks-for-review', 'agent-decides', 'always-proceed']),
  bool('allowNonWorkspaceAccess', '允許存取工作目錄以外的檔案'),
  bool('enableTerminalSandbox', '指令在沙盒中執行'),
  bool('showThinking', '顯示模型思考過程'),
  pick('verbosity', '工具呼叫的顯示詳細度', ['high', 'medium', 'low']),
  pick('queuedMessages', '回覆中送出的訊息', ['queue', 'send-immediately']),
  bool('notifications', '需要確認或回覆完成時通知'),
  bool('useG1Credits', '額度用完後使用 AI 點數'),
  pick('sharedServer', '共用本機伺服器', ['off', 'attach', 'auto-start']),
  pick('colorScheme', '終端機配色', [
    'terminal', 'adaptive', 'dark', 'light', 'solarized dark', 'solarized light',
    'colorblind-friendly dark', 'colorblind-friendly light', 'tokyo night'
  ]),
  pick('altScreenMode', '使用終端機替代畫面', ['default', 'always', 'never']),
  pick('editorMode', '輸入框編輯模式', ['default', 'vim']),
  bool('vimInsertFirst', 'Vim 模式從插入模式開始'),
  text('editor', '外部編輯器'),
  bool('showTips', '顯示使用提示'),
  bool('showFeedbackSurvey', '顯示意見調查'),
  pick('runningLightSpeed', '進度動畫速度', ['fast', 'medium', 'slow', 'off']),
  bool('copyOnSelect', '選取文字即複製'),
  bool('hideActiveItems', '隱藏進行中的子代理與背景工作'),
  pick('pickerGrouping', '/resume 清單分組', ['none', 'grouped']),
  bool('clearScrollbackOnResize', '調整視窗大小時清除捲動紀錄'),
  bool('useTerminalCursor', '使用終端機自己的游標'),
  bool('agentViewOnStart', '啟動時開啟 Agent View'),
  num('historySize', '保留的輸入紀錄筆數'),
  text('orchestrator.planner', 'Orchestrator Planner 模型'),
  text('orchestrator.executor', 'Orchestrator Executor 模型')
]

/** Codex config.toml（app-server 的 Config 型別） */
const CODEX: Schema[] = [
  text('model', '預設模型'),
  pick('model_reasoning_effort', '思考強度', ['minimal', 'low', 'medium', 'high', 'xhigh']),
  pick('approval_policy', '何時要你核准', ['untrusted', 'on-request', 'never']),
  pick('sandbox_mode', '沙盒權限', ['read-only', 'workspace-write', 'danger-full-access']),
  pick('web_search', '網路搜尋', ['disabled', 'cached', 'indexed', 'live']),
  pick('model_reasoning_summary', '思考摘要', ['auto', 'concise', 'detailed', 'none']),
  pick('model_verbosity', '回覆詳細度', ['low', 'medium', 'high']),
  bool('hide_agent_reasoning', '隱藏思考過程'),
  pick('file_opener', '點檔案連結時用哪個編輯器開啟', ['vscode', 'vscode-insiders', 'windsurf', 'cursor', 'none']),
  pick('service_tier', '服務速度層級', ['fast']),
  text('instructions', '全域系統指引（記憶指令）'),
  text('compact_prompt', '壓縮對話摘要提示詞'),
  text('developer_instructions', '開發者補充指引'),
  text('review_model', '/review 使用的模型')
]

/** OpenCode opencode.json(c)（https://opencode.ai/config.json） */
const OPENCODE: Schema[] = [
  text('model', '預設模型（provider/model）'),
  text('small_model', '小模型（產生標題等）'),
  pick('default_agent', '預設代理', ['build', 'plan']),
  pick('share', '對話分享', ['manual', 'auto', 'disabled']),
  pick('update', '更新方式', ['disable', 'notify', 'auto']),
  bool('snapshots', '保留檔案快照（可復原）'),
  bool('formatter', '啟用內建格式化工具'),
  bool('lsp', '啟用內建語言伺服器'),
  bool('websearch', '網路搜尋'),
  bool('automations', '啟用排程自動化'),
  num('subagent_depth', '子代理最大巢狀層數'),
  text('username', '使用者名稱'),
  text('timezone', '時區（例如 Asia/Taipei）'),
  text('shell', '終端機使用的 shell')
]

const SCHEMAS: Partial<Record<ProviderId, Schema[]>> = { agy: AGY, codex: CODEX, opencode: OPENCODE }

function show(v: unknown): string | undefined {
  return v === undefined || v === null || typeof v === 'object' ? undefined : String(v)
}

function readJsonc(file: string): Record<string, unknown> {
  try {
    const errors: ParseError[] = []
    const o = parse(readFileSync(file, 'utf8'), errors, { allowTrailingComma: true })
    return o && typeof o === 'object' ? o : {}
  } catch {
    return {}
  }
}

function getPathValue(obj: Record<string, unknown>, key: string): unknown {
  let cur: unknown = obj
  for (const seg of key.split('.')) {
    if (!cur || typeof cur !== 'object') return undefined
    cur = (cur as Record<string, unknown>)[seg]
  }
  return cur
}

export async function getCliSettings(provider: ProviderId): Promise<CliSettingItem[]> {
  if (provider === 'claude') {
    return (await getClaudeConfig()).map((c) => ({
      key: c.key,
      label: CLAUDE_LABELS[c.key] ?? c.key,
      kind: c.options ? (c.options.join() === 'true,false' ? 'bool' : 'enum') : 'text',
      options: c.options,
      value: c.value
    }))
  }
  const schema = SCHEMAS[provider] ?? []
  const current =
    provider === 'codex' ? await withCodexClient((c) => c.readConfig()) : readJsonc(userConfigFile(provider))
  return schema.map((s) => ({ ...s, value: show(getPathValue(current, s.key)) }))
}

/** 寫入一個設定，回傳要顯示的訊息。 */
export async function setCliSetting(provider: ProviderId, key: string, raw: string): Promise<string> {
  if (provider === 'claude') return setClaudeConfig(key, raw)
  const s = (SCHEMAS[provider] ?? []).find((x) => x.key === key)
  const v = raw.trim()
  const bad = () => new Error(t('不支援的設定值：{0}={1}', key, raw))
  if (!s || /[\r\n]/.test(v) || v.length > 300) throw bad()
  let value: unknown
  if (v === '') value = undefined // 清空：移除設定，回到預設
  else if (s.kind === 'bool') {
    if (v !== 'true' && v !== 'false') throw bad()
    value = v === 'true'
  } else if (s.kind === 'number') {
    if (!/^-?\d+$/.test(v)) throw bad()
    value = Number(v)
  } else if (s.kind === 'enum') {
    if (!s.options?.includes(v)) throw bad()
    value = v
  } else value = v

  if (provider === 'codex') {
    await withCodexClient((c) => c.writeConfig(key, value ?? null))
  } else {
    const file = userConfigFile(provider)
    const before = existsSync(file) ? await fs.readFile(file, 'utf8') : '{}\n'
    const edits = modify(before, key.split('.'), value, { formattingOptions: { insertSpaces: true, tabSize: 2, eol: '\n' } })
    await fs.mkdir(dirname(file), { recursive: true })
    await fs.writeFile(file, applyEdits(before, edits))
  }
  return t('已更新 {0}', key)
}
