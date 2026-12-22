/**
 * App 自己的 slash 指令，所有 provider 都提供。以下用途的唯一來源：
 *  - `/` 選單項目（main/skills.ts），
 *  - 哪些指令在選取或不帶參數輸入時立即執行，
 *  - 輸入時接受的別名（renderer/src/actions/send.ts）。
 */
/** 清單在模組載入時建立，文字保留中文原文；顯示前用 `t()` 翻譯（見 main/skills.ts）。 */
export interface UniversalCommand {
  name: string
  /** 同一指令可輸入的其他名稱，例如 `/cost` 等同 `/usage`。不顯示在選單中。 */
  aliases?: string[]
  argsHint?: string
  description: string
  /** 選取或不帶參數輸入時立即執行（而不是等待輸入）。 */
  immediate?: boolean
}

export const UNIVERSAL_COMMANDS: UniversalCommand[] = [
  { name: 'model', argsHint: '[model]', description: '切換或選擇此對話使用的模型', immediate: true },
  // `mode` 的 argsHint 由 main/skills.ts 依 provider 填入
  { name: 'mode', description: '切換執行與工具授權模式', immediate: true },
  { name: 'effort', argsHint: '[low|medium|high|xhigh|max]', description: '調整模型的思考推理強度', immediate: true },
  {
    name: 'mcp',
    argsHint: '[add|remove|get|list|login|logout ...]',
    description: '管理 MCP Servers（清單、狀態、驗證、移除）',
    immediate: true
  },
  {
    name: 'plugins',
    aliases: ['plugin'],
    argsHint: '[list|enable|disable|install ...]',
    description: '管理與啟用/停用 Plugins',
    immediate: true
  },
  { name: 'usage', aliases: ['cost'], description: '檢視目前帳號方案與使用統計', immediate: true },
  { name: 'status', aliases: ['context'], description: '檢視目前 Session 狀態、目錄、模型與模式', immediate: true },
  { name: 'doctor', description: '執行 CLI 連線與環境健康檢查', immediate: true },
  { name: 'agents', description: '列出目前可用或內建的 Agents', immediate: true },
  { name: 'skills', description: '瀏覽此專案與本機所有 Skills', immediate: true },
  { name: 'changelog', description: '檢視 CLI 版本與更新紀錄', immediate: true },
  // `config` 的 description 會寫出 provider 的設定檔，由 main/skills.ts 填入
  { name: 'config', aliases: ['settings'], description: '檢視 CLI 設定內容', immediate: true },
  { name: 'copy', description: '複製最後一則 AI 回覆到剪貼簿', immediate: true },
  { name: 'export', description: '將目前完整對話匯出成 Markdown 並複製', immediate: true },
  { name: 'help', description: '顯示所有可用指令與快速鍵說明', immediate: true },
  { name: 'compact', argsHint: '[instructions]', description: '壓縮並摘要目前對話上下文以釋放空間' },
  { name: 'clear', description: '清空畫面並在目前目錄開啟新對話', immediate: true },
  { name: 'new', description: '在目前目錄開啟新對話', immediate: true },
  { name: 'rename', argsHint: '<標題>', description: '重新命名目前對話標題' },
  { name: 'plan', argsHint: '[任務]', description: '切換至規劃模式或針對任務先做規劃' },
  { name: 'connect', description: '連線或登入 AI Provider / 帳號（同 /login）', immediate: true },
  {
    name: 'login',
    aliases: ['auth'],
    description: '登入或重新驗證帳號（開啟瀏覽器 OAuth / 登入精靈）',
    immediate: true
  },
  { name: 'logout', description: '登出目前 CLI 帳號', immediate: true },
  { name: 'terminal', description: '在系統原生終端機開啟並接續此對話', immediate: true }
]

const BY_NAME = new Map<string, UniversalCommand>()
for (const cmd of UNIVERSAL_COMMANDS) {
  BY_NAME.set(cmd.name, cmd)
  for (const a of cmd.aliases ?? []) BY_NAME.set(a, cmd)
}

/** 輸入的名稱（或別名）所對應的共用指令，不分大小寫。 */
export function findUniversalCommand(name: string): UniversalCommand | undefined {
  return BY_NAME.get(name.toLowerCase())
}

/** 輸入名稱的正式指令名稱：`cost` → `usage`；未知名稱回傳小寫形式。 */
export function canonicalCommandName(name: string): string {
  const lower = name.toLowerCase()
  return BY_NAME.get(lower)?.name ?? lower
}

/** 輸入的指令名稱（或別名）是否不帶參數即立即執行。 */
export function isImmediateCommand(name: string): boolean {
  return Boolean(findUniversalCommand(name)?.immediate)
}
