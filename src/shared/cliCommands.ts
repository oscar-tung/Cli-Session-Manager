import type { ProviderId } from './types'

export type CliCommandKind = 'panel' | 'cli' | 'app' | 'terminal'

/**
 * 各 CLI 官方指令與 App 額外指令定義。
 * 文字保留繁體中文原文（模組載入時建立，顯示前再由 `t()` 翻譯）。
 */
export interface CliCommand {
  name: string
  aliases?: string[]
  kind: CliCommandKind
  /** panel / app 的處理函式代號，對應 renderer 的處理表 */
  handler?: string
  argsHint?: string
  /** 繁體中文原文，顯示前 t() */
  description: string
  /** 選取或不帶參數輸入時立即執行 */
  immediate?: boolean
}

const term = (name: string, aliases?: string[]): CliCommand => ({
  name,
  ...(aliases ? { aliases } : {}),
  kind: 'terminal',
  description: '需在系統終端機使用',
  immediate: true
})

const cli = (name: string, description: string, opts?: { aliases?: string[]; argsHint?: string; immediate?: boolean }): CliCommand => ({
  name,
  kind: 'cli',
  description,
  ...opts
})

export const CLI_COMMANDS: Record<ProviderId, CliCommand[]> = {
  claude: [
    // A. 選單與設定（panel）
    { name: 'model', kind: 'panel', argsHint: '[model]', description: '切換或選擇此對話使用的模型', immediate: true },
    { name: 'effort', kind: 'panel', argsHint: '[low|medium|high|xhigh|max]', description: '調整模型的思考推理強度', immediate: true },
    { name: 'config', aliases: ['settings'], kind: 'panel', argsHint: '[key=value]', description: '檢視或修改 CLI 設定', immediate: true },
    { name: 'permissions', aliases: ['allowed-tools'], kind: 'panel', argsHint: '[allow|ask|deny <規則>]', description: '管理使用者、專案與本機權限規則', immediate: true },
    { name: 'mcp', kind: 'panel', argsHint: '[add|remove|get|list|login|logout ...]', description: '管理 MCP Servers（清單、狀態、驗證、移除）', immediate: true },
    { name: 'plugin', aliases: ['plugins'], kind: 'panel', argsHint: '[list|enable|disable|install ...]', description: '管理與啟用/停用 Plugins', immediate: true },
    { name: 'skills', kind: 'panel', description: '瀏覽此專案與本機所有 Skills', immediate: true },
    { name: 'agents', kind: 'panel', description: '列出目前可用或內建的 Agents', immediate: true },
    { name: 'hooks', kind: 'panel', description: '檢視目前設定的生命周期 Hooks', immediate: true },
    { name: 'memory', kind: 'panel', description: '開啟或建立 CLAUDE.md 與自動記憶資料夾', immediate: true },
    { name: 'sandbox', kind: 'panel', argsHint: '[on|off]', description: '開關命令沙盒保護', immediate: true },
    { name: 'fast', kind: 'panel', argsHint: '[on|off]', description: '開關快速模式', immediate: true },
    { name: 'import', kind: 'panel', argsHint: '[codex|gemini|cursor]', description: '從其他 AI CLI 匯入設定', immediate: true },
    { name: 'output-style', kind: 'panel', argsHint: '[風格]', description: '切換回覆風格', immediate: true },
    { name: 'status', kind: 'panel', description: '檢視目前 Session 狀態、目錄、模型與模式', immediate: true },
    { name: 'usage', aliases: ['cost', 'stats'], kind: 'panel', description: '檢視目前帳號方案與使用統計', immediate: true },
    { name: 'context', kind: 'panel', description: '檢視目前對話的 context 用量', immediate: true },
    { name: 'diff', kind: 'panel', description: '顯示目前工作區的 git 變更', immediate: true },
    { name: 'resume', aliases: ['continue'], kind: 'panel', argsHint: '[id|名稱]', description: '切換或接續其他對話', immediate: true },
    { name: 'rewind', aliases: ['checkpoint', 'undo'], kind: 'panel', description: '回到先前某則訊息建立回溯對話', immediate: true },
    { name: 'login', kind: 'panel', description: '登入或重新驗證帳號', immediate: true },
    { name: 'logout', kind: 'panel', description: '登出目前 CLI 帳號', immediate: true },
    { name: 'help', kind: 'panel', description: '顯示所有可用指令與快速鍵說明', immediate: true },
    { name: 'changelog', aliases: ['release-notes'], kind: 'panel', description: '檢視 CLI 版本與更新紀錄', immediate: true },
    { name: 'doctor', aliases: ['checkup'], kind: 'panel', description: '執行 CLI 連線與環境健康檢查', immediate: true },
    // B. App 實作（app）
    { name: 'branch', kind: 'app', argsHint: '[名稱]', description: '從目前對話建立分支並切換過去', immediate: true },
    { name: 'fork', kind: 'app', argsHint: '[第一句]', description: '建立背景分支對話（不切換過去）', immediate: true },
    { name: 'btw', kind: 'app', argsHint: '<問題>', description: '旁支單次提問（不寫入主對話紀錄）' },
    { name: 'add-dir', kind: 'app', argsHint: '[路徑]', description: '為本對話附加或管理額外可存取的目錄', immediate: true },
    { name: 'copy', kind: 'app', argsHint: '[N]', description: '複製倒數第 N 則 AI 回覆到剪貼簿', immediate: true },
    { name: 'export', kind: 'app', argsHint: '[檔名]', description: '將目前完整對話匯出成 Markdown（複製或存檔）', immediate: true },
    { name: 'rename', kind: 'app', argsHint: '<標題>', description: '重新命名目前對話標題' },
    { name: 'clear', aliases: ['reset', 'new'], kind: 'app', description: '清空畫面並在目前目錄開啟新對話', immediate: true },
    { name: 'plan', kind: 'app', argsHint: '[任務]', description: '切換至規劃模式或針對任務先做規劃', immediate: true },
    // B. 交給 CLI（cli）
    cli('reload-plugins', '重新載入已安裝的外掛', { immediate: true }),
    cli('compact', '壓縮並摘要目前對話上下文以釋放空間', { argsHint: '[instructions]' }),
    cli('init', '分析專案並建立 CLAUDE.md 指引檔', { immediate: true }),
    cli('goal', '長時徹底執行直到目標完全達成', { argsHint: '<目標>' }),
    cli('recap', '摘要目前對話重點與進度', { immediate: true }),
    cli('insights', '分析使用紀錄並產生使用洞察', { immediate: true }),
    cli('autocompact', '切換自動壓縮上下文設定', { immediate: true }),
    cli('advisor', '取得高階模型建議', { argsHint: '[問題]' }),
    cli('list-agents', '列出執行中的代理與成員', { aliases: ['peers'], immediate: true }),
    cli('code-review', '對目前變更執行程式碼審查', { aliases: ['review'], immediate: true }),
    cli('security-review', '檢查目前分支變更的安全性風險', { immediate: true }),
    cli('ultrareview', '執行深度多代理程式碼審查', { immediate: true }),
    cli('simplify', '檢視並精簡剛修改的程式碼品質與效率', { immediate: true }),
    cli('loop', '週期性重複執行指定提示', { argsHint: '[間隔] <任務>' }),
    cli('schedule', '建立定時或週期性執行的代理任務', { argsHint: '<排程>' }),
    cli('usage-credits', '檢視或使用額外 AI 點數', { aliases: ['extra-usage'], immediate: true }),
    cli('skill-doctor', '檢查 Skill 設定與診斷問題', { immediate: true }),
    cli('reload-skills', '重新載入專案與本機 Skills', { immediate: true }),
    cli('team-onboarding', '產生團隊新成員專案導覽', { immediate: true }),
    cli('auto-mode-setup', '設定自動模式規則', { immediate: true }),
    cli('heapdump', '傾印記憶體快照供除錯使用', { immediate: true }),
    // C. 終端機專屬（terminal）
    ...[
      ['theme'], ['color'], ['statusline'], ['keybindings'], ['terminal-setup'], ['scroll-speed'],
      ['tui'], ['focus'], ['voice'], ['radio'], ['buddy'], ['stickers'], ['powerup'], ['chrome'],
      ['desktop', ['app']], ['mobile', ['ios', 'android']], ['ide'], ['install-github-app'],
      ['install-slack-app'], ['web-setup'], ['artifacts'], ['remote-control', ['rc']], ['remote-env'],
      ['teleport', ['tp']], ['background', ['bg']], ['stop'], ['workflows'], ['autofix-pr'], ['big-bets'],
      ['upgrade'], ['passes'], ['privacy-settings'], ['access'], ['project'], ['tags'],
      ['rate-limit-options'], ['exit', ['quit']], ['restart', ['update']], ['setup-bedrock'], ['setup-vertex'],
      ['tasks', ['bashes']], ['cd'], ['notifications'], ['bug', ['share']], ['feedback'], ['subtask']
    ].map(([n, a]) => term(n as string, a as string[] | undefined))
  ],

  agy: [
    // A. 選單與設定（panel）
    { name: 'model', kind: 'panel', argsHint: '[模型] [提示]', description: '切換模型，或以指定模型單次提問', immediate: true },
    { name: 'effort', kind: 'panel', argsHint: '[low|medium|high|xhigh|max]', description: '調整模型的思考推理強度', immediate: true },
    { name: 'config', aliases: ['settings'], kind: 'panel', description: '檢視或修改 CLI 設定', immediate: true },
    { name: 'permissions', kind: 'panel', argsHint: '[allow|ask|deny <規則>]', description: '管理權限規則（allow / ask / deny）', immediate: true },
    { name: 'hooks', kind: 'panel', description: '檢視目前設定的生命周期 Hooks', immediate: true },
    { name: 'mcp', kind: 'panel', argsHint: '[add|remove|list ...]', description: '管理 MCP Servers（清單、狀態、啟用/停用）', immediate: true },
    { name: 'plugin', aliases: ['plugins'], kind: 'panel', argsHint: '[install|uninstall|enable|disable|list]', description: '管理與啟用/停用 Plugins', immediate: true },
    { name: 'skills', kind: 'panel', argsHint: '[reload]', description: '瀏覽此專案與本機所有 Skills', immediate: true },
    { name: 'agents', kind: 'panel', description: '列出目前可用或內建的 Agents', immediate: true },
    { name: 'usage', aliases: ['quota'], kind: 'panel', description: '檢視目前帳號方案與使用統計', immediate: true },
    { name: 'diff', kind: 'panel', description: '顯示目前工作區的 git 變更', immediate: true },
    { name: 'help', kind: 'panel', description: '顯示所有可用指令與快速鍵說明', immediate: true },
    { name: 'changelog', kind: 'panel', description: '檢視 CLI 版本與更新紀錄', immediate: true },
    { name: 'resume', aliases: ['switch', 'conversation'], kind: 'panel', argsHint: '[id|名稱]', description: '切換或接續其他對話', immediate: true },
    { name: 'thinking', kind: 'panel', argsHint: '[on|off]', description: '開關顯示模型思考過程', immediate: true },
    { name: 'logout', kind: 'panel', description: '登出目前 CLI 帳號', immediate: true },
    // B. App 實作（app）
    { name: 'fork', aliases: ['branch'], kind: 'app', argsHint: '[project_id]', description: '從目前對話建立分支並切換過去', immediate: true },
    { name: 'add-dir', kind: 'app', argsHint: '[路徑]', description: '為本對話附加或管理額外可存取的目錄', immediate: true },
    { name: 'copy', kind: 'app', argsHint: '[N]', description: '複製倒數第 N 則 AI 回覆到剪貼簿', immediate: true },
    { name: 'clear', aliases: ['new'], kind: 'app', description: '清空畫面並在目前目錄開啟新對話', immediate: true },
    { name: 'rename', kind: 'app', argsHint: '<標題>', description: '重新命名目前對話標題' },
    { name: 'open', kind: 'app', argsHint: '<路徑>', description: '以系統預設程式開啟檔案或資料夾' },
    // B. 交給 CLI（cli）
    cli('plan', '請 Antigravity 先進行調查與規劃', { argsHint: '[任務]' }),
    cli('compact', '壓縮並摘要目前對話上下文以釋放空間', { argsHint: '[instructions]' }),
    cli('goal', '長時徹底執行直到目標完全達成', { argsHint: '<目標>' }),
    cli('schedule', '建立定時或週期性執行的代理任務', { argsHint: '<排程>' }),
    cli('browser', '啟動瀏覽器操作與網頁互動任務', { argsHint: '<任務>' }),
    cli('grill-me', '透過互動問答對齊設計決策', { argsHint: '[主題]' }),
    cli('teamwork', '啟動多代理協作完成大型任務', { argsHint: '<專案>' }),
    cli('learn', '將這次修正經驗持久化記住供未來任務使用', { argsHint: '[說明]' }),
    cli('boost', '深度思考、多角度驗證與嚴謹規劃', { argsHint: '<任務>' }),
    cli('swarm', '啟動多代理 Swarm 協作', { argsHint: '<任務>' }),
    cli('run-workflow', '執行自動化工作流程腳本', { argsHint: '<workflow>' }),
    cli('agy-customizations', '查詢或管理 Antigravity 自訂設定', { immediate: true }),
    cli('antigravity-guide', '查詢 Antigravity 功能與方案說明', { immediate: true }),
    // C. 終端機專屬（terminal）
    ...[
      ['theme'], ['title'], ['statusline'], ['keybindings'], ['voice'], ['record'],
      ['detach'], ['remote-control'], ['credentials', ['creds']], ['exit', ['quit']],
      ['codesearch', ['cs', 'search']], ['rewind', ['undo']], ['btw'],
      ['context'], ['credits'], ['tasks'], ['artifact'], ['projects'], ['feedback'], ['migrate-agent-settings']
    ].map(([n, a]) => term(n as string, a as string[] | undefined))
  ],

  codex: [
    // A. 選單與設定（panel）
    { name: 'model', kind: 'panel', argsHint: '[model]', description: '切換或選擇此對話使用的模型', immediate: true },
    { name: 'permissions', kind: 'panel', handler: 'mode', description: '設定核准策略與沙盒權限模式', immediate: true },
    { name: 'config', kind: 'panel', description: '檢視或修改 CLI 設定', immediate: true },
    { name: 'mcp', kind: 'panel', argsHint: '[list|login ...]', description: '管理 MCP Servers（清單、狀態、登入）', immediate: true },
    { name: 'plugins', aliases: ['plugin'], kind: 'panel', description: '管理與啟用/停用 Plugins', immediate: true },
    { name: 'skills', kind: 'panel', description: '瀏覽此專案與本機所有 Skills', immediate: true },
    { name: 'hooks', kind: 'panel', description: '檢視目前設定的生命周期 Hooks', immediate: true },
    { name: 'memories', kind: 'panel', description: '管理記憶與指令設定', immediate: true },
    { name: 'experimental', kind: 'panel', description: '開關實驗性功能旗標', immediate: true },
    { name: 'apps', kind: 'panel', description: '列出並插入連接器', immediate: true },
    { name: 'review', kind: 'panel', argsHint: '[審查重點]', description: '選擇程式碼審查範圍並開始審查', immediate: true },
    { name: 'fast', kind: 'panel', argsHint: '[on|off]', description: '開關快速服務層級', immediate: true },
    { name: 'import', kind: 'panel', description: '偵測並匯入其他代理設定', immediate: true },
    { name: 'feedback', kind: 'panel', argsHint: '[說明]', description: '送出問題回饋給 Codex', immediate: true },
    { name: 'warnings', kind: 'panel', description: '檢視工作階段警告訊息', immediate: true },
    { name: 'debug-config', kind: 'panel', description: '檢視各層設定來源與合併結果', immediate: true },
    { name: 'subagents', kind: 'panel', description: '列出並切換關聯對話或子代理', immediate: true },
    { name: 'status', kind: 'panel', description: '檢視目前 Session 狀態、目錄、模型與模式', immediate: true },
    { name: 'usage', kind: 'panel', description: '檢視目前帳號方案與使用統計', immediate: true },
    { name: 'diff', kind: 'panel', description: '顯示目前工作區的 git 變更', immediate: true },
    { name: 'resume', kind: 'panel', argsHint: '[id|名稱]', description: '切換或接續其他對話', immediate: true },
    { name: 'mention', kind: 'panel', handler: 'mention', description: '提及工作區檔案（開啟 @ 檔案選擇器）', immediate: true },
    { name: 'delete', kind: 'panel', handler: 'delete', description: '刪除目前對話（開啟確認視窗）', immediate: true },
    { name: 'logout', kind: 'panel', description: '登出目前 CLI 帳號', immediate: true },
    // B. App 實作（app）
    { name: 'fork', kind: 'app', description: '從目前對話建立分支並切換過去', immediate: true },
    { name: 'side', aliases: ['btw'], kind: 'app', argsHint: '<問題>', description: '旁支單次提問（不寫入主對話紀錄）' },
    { name: 'goal', kind: 'app', argsHint: '[目標|clear]', description: '檢視、設定或清除對話目標', immediate: true },
    { name: 'recap', kind: 'app', description: '請模型摘要目前對話重點與進度', immediate: true },
    { name: 'cd', kind: 'app', argsHint: '<路徑>', description: '切換此對話後續執行的工作目錄' },
    { name: 'pwd', aliases: ['cwd'], kind: 'app', description: '顯示目前對話的工作目錄', immediate: true },
    { name: 'archive', kind: 'app', description: '歸檔目前對話並從列表移除', immediate: true },
    { name: 'clear', kind: 'app', description: '清空畫面並在目前目錄開啟新對話', immediate: true },
    { name: 'new', kind: 'app', handler: 'clear', description: '在目前目錄開啟新對話', immediate: true },
    { name: 'rename', kind: 'app', argsHint: '<標題>', description: '重新命名目前對話標題' },
    { name: 'copy', kind: 'app', argsHint: '[N]', description: '複製倒數第 N 則 AI 回覆到剪貼簿', immediate: true },
    { name: 'export', kind: 'app', argsHint: '[檔名]', description: '將目前完整對話匯出成 Markdown（複製或存檔）', immediate: true },
    { name: 'plan', kind: 'app', argsHint: '[任務]', description: '切換至規劃模式或針對任務先做規劃', immediate: true },
    // B. 交給 CLI（cli）
    cli('compact', '壓縮並摘要目前對話上下文以釋放空間', { argsHint: '[instructions]' }),
    cli('init', '分析專案並建立 AGENTS.md 指引檔', { immediate: true }),
    // C. 終端機專屬（terminal）
    ...[
      ['vim'], ['keymap'], ['theme'], ['statusline'], ['title'], ['tui'], ['raw'],
      ['pets', ['pet']], ['voice'], ['ide'], ['app'], ['daemon'], ['worktree'],
      ['daybreak'], ['setup-default-sandbox'], ['quit', ['exit']],
      ['agents'], ['presets'], ['approve'], ['ps'], ['stop', ['clean']]
    ].map(([n, a]) => term(n as string, a as string[] | undefined))
  ],

  opencode: [
    // A. 選單與設定（panel）
    { name: 'models', aliases: ['model'], kind: 'panel', handler: 'model', argsHint: '[model]', description: '切換或選擇此對話使用的模型', immediate: true },
    { name: 'agents', kind: 'panel', description: '列出目前可用或內建的 Agents', immediate: true },
    { name: 'sessions', kind: 'panel', handler: 'resume', argsHint: '[id|名稱]', description: '切換或接續其他對話', immediate: true },
    { name: 'connect', kind: 'panel', handler: 'login', description: '連線或登入 AI Provider / 帳號', immediate: true },
    // B. App 實作（app）
    { name: 'undo', kind: 'app', description: '復原最近一輪對話與檔案變更（或選擇回溯點）', immediate: true },
    { name: 'redo', kind: 'app', description: '恢復剛才 /undo 復原的對話與檔案變更', immediate: true },
    { name: 'btw', kind: 'app', argsHint: '<問題>', description: '旁支單次提問（不寫入主對話紀錄）' },
    { name: 'new', kind: 'app', handler: 'clear', description: '在目前目錄開啟新對話', immediate: true },
    // B. 交給 CLI（cli）
    cli('init', '分析專案並建立 AGENTS.md 指引檔', { immediate: true }),
    cli('review', '審查目前工作區或指定變更', { immediate: true }),
    cli('goal', '長時徹底執行直到目標完全達成', { argsHint: '<目標>' }),
    cli('automation', '執行或管理自動化任務', { argsHint: '[任務]' }),
    cli('compact', '壓縮並摘要目前對話上下文以釋放空間', { argsHint: '[instructions]' }),
    cli('report', '產生問題診斷或摘要報告', { immediate: true }),
    cli('browser', '啟動瀏覽器操作與網頁互動任務', { argsHint: '<任務>' }),
    cli('opencode', '執行 OpenCode 內建指令', { immediate: true }),
    // C. 終端機專屬（terminal）
    term('editor'),
    term('highlights')
  ]
}

/** 第 6 節：App 的額外指令（只在該 CLI 沒有同名指令時生效） */
export const APP_EXTRA_COMMANDS: CliCommand[] = [
  { name: 'mode', kind: 'panel', description: '切換執行與工具授權模式', immediate: true },
  { name: 'terminal', kind: 'app', description: '在系統原生終端機開啟並接續此對話', immediate: true },
  { name: 'login', aliases: ['auth'], kind: 'panel', description: '登入或重新驗證帳號（開啟瀏覽器 OAuth / 登入精靈）', immediate: true },
  { name: 'connect', kind: 'panel', handler: 'login', description: '連線或登入 AI Provider / 帳號（同 /login）', immediate: true },
  { name: 'doctor', kind: 'panel', description: '執行 CLI 連線與環境健康檢查', immediate: true },
  { name: 'effort', kind: 'panel', argsHint: '[low|medium|high|xhigh|max]', description: '調整模型的思考推理強度', immediate: true },
  { name: 'usage', kind: 'panel', description: '檢視目前帳號方案與使用統計', immediate: true },
  { name: 'status', kind: 'panel', description: '檢視目前 Session 狀態、目錄、模型與模式', immediate: true },
  { name: 'config', kind: 'panel', description: '檢視 CLI 設定內容', immediate: true },
  { name: 'diff', kind: 'panel', description: '顯示目前工作區的 git 變更', immediate: true },
  { name: 'changelog', kind: 'panel', description: '檢視 CLI 版本與更新紀錄', immediate: true },
  { name: 'help', kind: 'panel', description: '顯示所有可用指令與快速鍵說明', immediate: true },
  { name: 'copy', kind: 'app', argsHint: '[N]', description: '複製倒數第 N 則 AI 回覆到剪貼簿', immediate: true },
  { name: 'export', kind: 'app', argsHint: '[檔名]', description: '將目前完整對話匯出成 Markdown（複製或存檔）', immediate: true },
  { name: 'rename', kind: 'app', argsHint: '<標題>', description: '重新命名目前對話標題' },
  { name: 'clear', kind: 'app', description: '清空畫面並在目前目錄開啟新對話', immediate: true }
]

const providerMaps = new Map<ProviderId, Map<string, { cmd: CliCommand; isAppExtra: boolean }>>()

function getProviderMap(provider: ProviderId): Map<string, { cmd: CliCommand; isAppExtra: boolean }> {
  let map = providerMaps.get(provider)
  if (map) return map
  map = new Map()
  for (const cmd of CLI_COMMANDS[provider]) {
    map.set(cmd.name.toLowerCase(), { cmd, isAppExtra: false })
    for (const a of cmd.aliases ?? []) {
      const k = a.toLowerCase()
      if (!map.has(k)) map.set(k, { cmd, isAppExtra: false })
    }
  }
  for (const cmd of APP_EXTRA_COMMANDS) {
    if (map.has(cmd.name.toLowerCase())) continue
    map.set(cmd.name.toLowerCase(), { cmd, isAppExtra: true })
    for (const a of cmd.aliases ?? []) {
      const k = a.toLowerCase()
      if (!map.has(k)) map.set(k, { cmd, isAppExtra: true })
    }
  }
  providerMaps.set(provider, map)
  return map
}

export function resolveCliCommand(
  provider: ProviderId,
  rawName: string
): { cmd: CliCommand; isAppExtra: boolean } | undefined {
  return getProviderMap(provider).get(rawName.toLowerCase())
}

export function listProviderCommands(provider: ProviderId): Array<{ cmd: CliCommand; isAppExtra: boolean }> {
  const out: Array<{ cmd: CliCommand; isAppExtra: boolean }> = []
  const seen = new Set<string>()
  for (const cmd of CLI_COMMANDS[provider]) {
    seen.add(cmd.name.toLowerCase())
    out.push({ cmd, isAppExtra: false })
  }
  for (const cmd of APP_EXTRA_COMMANDS) {
    if (seen.has(cmd.name.toLowerCase())) continue
    seen.add(cmd.name.toLowerCase())
    out.push({ cmd, isAppExtra: true })
  }
  return out
}

export function isImmediateCliCommand(provider: ProviderId, rawName: string): boolean {
  return Boolean(resolveCliCommand(provider, rawName)?.cmd.immediate)
}
