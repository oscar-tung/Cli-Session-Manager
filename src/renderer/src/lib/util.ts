import { buildResumeCommandLine } from '../../../shared/providers'
import type { ModelOption, OrchestratorSelection, ProviderCapabilities, SessionInfo } from '../../../shared/types'
import { api } from './api'
import { locale, t } from '../../../shared/i18n'

// ---------------------------------------------------------------- 路徑
export function basename(p: string): string {
  const parts = p.replace(/[\\/]+$/, '').split(/[\\/]/)
  return parts[parts.length - 1] || p
}
export function shortPath(p: string): string {
  const isWin = api.platform === 'win32'
  const normP = isWin ? p.replace(/\\/g, '/') : p
  const normH = (isWin ? api.homeDir.replace(/\\/g, '/') : api.homeDir).replace(/\/+$/, '')
  const matches = isWin ? normP.toLowerCase().startsWith(normH.toLowerCase()) : normP.startsWith(normH)
  const atBoundary = normP.length === normH.length || normP[normH.length] === '/'
  return matches && atBoundary ? '~' + normP.slice(normH.length) : p
}
function normalizePath(p: string): string {
  const unified = api.platform === 'win32' ? p.replace(/\//g, '\\') : p
  return unified.replace(/[\\/]+$/, '')
}
export function isHomeDir(cwd: string): boolean {
  const a = normalizePath(cwd)
  const b = normalizePath(api.homeDir)
  return api.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}
export function isScratch(cwd?: string): boolean {
  if (!cwd) return false
  if (/[\\/]scratch-workspaces[\\/]/i.test(cwd)) return true
  if (/[\\/]AppData[\\/]Local[\\/]Temp(?:[\\/]|$)/i.test(cwd)) return true
  if (/^\/(?:private\/)?(?:tmp|var\/folders)(?:\/|$)/i.test(cwd)) return true
  return /^scratch(?:pad)?(?:[-_]|$)/i.test(basename(cwd))
}
export function projectRoot(cwd: string): string {
  const m = cwd.match(/^(.*?)[\\/]\.claude[\\/]worktrees(?:[\\/].*)?$/i)
  return m && m[1] ? normalizePath(m[1]) : normalizePath(cwd)
}
export function projectLabel(cwd?: string): string {
  if (!cwd || isScratch(cwd)) return t('無資料夾 / 暫存')
  const root = projectRoot(cwd)
  return isHomeDir(root) ? t('~ (家目錄)') : basename(root)
}
export function quotePath(p: string): string {
  if (api.platform === 'win32') {
    return /[\s&()[\]{}^=;!'+,`]/.test(p) ? `"${p.replace(/"/g, '\\"')}"` : p
  }
  return /[\s'"\\$`!*?()[\]{};&|<>]/.test(p) ? `'${p.replace(/'/g, "'\\''")}'` : p
}
export function resumeCommand(s: SessionInfo): string {
  const cmd = buildResumeCommandLine(s.provider, s.id)
  if (!s.cwd) return cmd
  return api.platform === 'win32' ? `cd /d "${s.cwd}" && ${cmd}` : `cd ${quotePath(s.cwd)} && ${cmd}`
}

// ---------------------------------------------------------------- 格式化
export function relTime(ms: number): string {
  const s = (Date.now() - ms) / 1000
  if (s < 60) return t('剛剛')
  if (s < 3600) return t('{0} 分鐘前', Math.floor(s / 60))
  if (s < 86400) return t('{0} 小時前', Math.floor(s / 3600))
  if (s < 86400 * 7) return t('{0} 天前', Math.floor(s / 86400))
  return new Date(ms).toLocaleDateString(locale())
}
export function fmtSize(b?: number): string {
  if (b === undefined) return ''
  if (b < 1024) return `${b} B`
  if (b < 1024 ** 2) return `${(b / 1024).toFixed(0)} KB`
  return `${(b / 1024 ** 2).toFixed(1)} MB`
}
export function dateBucket(ms: number): string {
  const d = new Date(ms)
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const diff = (today.getTime() - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 86400000
  if (diff <= 0) return t('今天')
  if (diff === 1) return t('昨天')
  if (diff < 7) return t('過去 7 天')
  if (diff < 30) return t('過去 30 天')
  return t('更早')
}
/** 分割命令列風格的參數字串，支援單引號與雙引號。 */
export function splitArgs(s: string): string[] {
  const out: string[] = []
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(s))) out.push(m[1] ?? m[2] ?? m[3])
  return out
}
/** 執行模式的視覺分類，用來決定模式標籤的顏色。 */
export function modeKind(mode: string): 'plan' | 'accept' | 'auto' | 'bypass' | 'default' {
  if (mode === 'plan' || mode === 'read-only') return 'plan'
  if (mode === 'acceptEdits' || mode === 'accept-edits') return 'accept'
  if (mode === 'auto' || mode === 'full-auto' || mode === 'build') return 'auto'
  if (mode === 'bypassPermissions' || mode === 'bypass') return 'bypass'
  return 'default'
}

// ---------------------------------------------------------------- 模型與 orchestrator
export function findCurrentModelOption(cap: ProviderCapabilities | undefined, modelValue: string): ModelOption | undefined {
  if (!cap) return undefined
  if (modelValue) {
    return cap.models.find((m) => m.id === modelValue || m.name.toLowerCase() === modelValue.toLowerCase())
  }
  if (cap.defaultModelId) {
    const byId = cap.models.find((m) => m.id === cap.defaultModelId)
    if (byId) return byId
  }
  if (cap.defaultModel) {
    const def = cap.defaultModel.toLowerCase()
    return cap.models.find((m) => m.id === cap.defaultModel || m.name.toLowerCase() === def || m.id.includes(def))
  }
  return cap.models[0]
}

export function defaultOrchEffort(efforts?: string[]): string {
  if (!efforts || efforts.length === 0) return ''
  return efforts.includes('high') ? 'high' : efforts[efforts.length - 1]
}

export function resolveOrchSelection(
  cap: ProviderCapabilities | undefined,
  saved?: OrchestratorSelection
): OrchestratorSelection {
  const oc = cap?.orchestrator
  if (!oc) return { plannerModel: '', plannerEffort: '', executorModel: '', executorEffort: '' }
  const pm =
    oc.planners.find((m) => m.id === saved?.plannerModel) ??
    oc.planners.find((m) => m.id === oc.defaults.plannerModel) ??
    oc.planners[0]
  const em =
    oc.executors.find((m) => m.id === saved?.executorModel) ??
    oc.executors.find((m) => m.id === oc.defaults.executorModel) ??
    oc.executors[0]
  const pickEffort = (savedEff: string | undefined, efforts: string[] | undefined, def: string) =>
    savedEff && efforts?.includes(savedEff) ? savedEff : efforts?.includes(def) ? def : defaultOrchEffort(efforts)
  return {
    plannerModel: pm?.id ?? '',
    plannerEffort: pickEffort(saved?.plannerEffort, pm?.efforts, oc.defaults.plannerEffort),
    executorModel: em?.id ?? '',
    executorEffort: pickEffort(saved?.executorEffort, em?.efforts, oc.defaults.executorEffort)
  }
}

export function shortModelName(cap: ProviderCapabilities | undefined, id: string): string {
  const name = cap?.models.find((m) => m.id === id)?.name || id
  return name.replace(/^(?:Gemini(?:\s+4)?|Claude)\s+/i, '')
}

export function formatOrchSpec(modelId: string, effort: string): string {
  return effort ? `${modelId}-${effort}` : modelId
}

export function formatOrchSummary(
  cap: ProviderCapabilities | undefined,
  sel: OrchestratorSelection,
  compact: boolean
): string {
  if (compact) {
    const p = `${shortModelName(cap, sel.plannerModel)}${sel.plannerEffort ? ` (${sel.plannerEffort})` : ''}`
    const e = `${shortModelName(cap, sel.executorModel)}${sel.executorEffort ? ` (${sel.executorEffort})` : ''}`
    return `Plan: ${p} · Exec: ${e}`
  }
  const pName = cap?.models.find((m) => m.id === sel.plannerModel)?.name || sel.plannerModel
  const eName = cap?.models.find((m) => m.id === sel.executorModel)?.name || sel.executorModel
  return `Planner: ${pName}${sel.plannerEffort ? ` [${sel.plannerEffort}]` : ''} · Executor: ${eName}${
    sel.executorEffort ? ` [${sel.executorEffort}]` : ''
  }`
}
