import { existsSync, promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parse as parseJsoncTree, type ParseError } from 'jsonc-parser'
import type { ModeOption, ModelOption, OrchestratorConfig, ProviderCapabilities, ProviderId } from '../shared/types'
import { resolveCliBinary } from './cliDetect'
import { withCodexClient, type CodexAppClient } from './codexAppClient'
import { agyDir as agyCliDir, claudeDir, codexHome as codexHomeDir, opencodeConfigDir, opencodeStateDir } from './cliPaths'
import { getShellEnv } from './shellEnv'
import { execFileWithKillTree } from './procUtil'
import { listOpencodeAgents } from './cliFeatures'
import { stripAnsi } from './validate'
import { t } from '../shared/i18n'

const CLAUDE_MODES = (): ModeOption[] => [
  { id: 'default', name: 'default', description: t('一般操作可執行，修改檔案或危險指令前先詢問') },
  { id: 'auto', name: 'auto', description: t('自動判斷安全操作，高風險再詢問') },
  { id: 'acceptEdits', name: 'acceptEdits', description: t('自動允許檔案編輯') },
  { id: 'plan', name: 'plan', description: t('僅分析與規劃，不實際修改檔案或執行指令') },
  { id: 'dontAsk', name: 'dontAsk', description: t('不跳授權提示（需授權的操作自動拒絕）') },
  { id: 'bypassPermissions', name: 'bypassPermissions', description: t('允許所有工具操作不詢問') }
]

const AGY_MODES = (): ModeOption[] => [
  { id: 'default', name: 'default', description: t('依權限設定，修改檔案與執行指令前先詢問') },
  { id: 'accept-edits', name: 'accept-edits', description: t('自動接受檔案編輯') },
  { id: 'auto', name: 'auto', description: t('自動執行安全操作，不可逆操作前先詢問') },
  { id: 'plan', name: 'plan', description: t('先進行調查與規劃，不直接修改') }
]

// 模式清單是函式：說明文字依目前語言產生
// 對應 codexAppClient.ts 的 MODE_POLICY
const CODEX_MODES = (): ModeOption[] => [
  { id: 'ask', name: 'Ask for approval', description: t('沙盒保護，修改檔案或執行指令前先詢問核准') },
  { id: 'full-auto', name: 'Approve for me', description: t('工作目錄內自動核准編輯與執行，不打擾') },
  { id: 'bypass', name: 'Full Access', description: t('跳過所有核准與沙盒限制（完全存取）') },
  { id: 'read-only', name: 'Read Only', description: t('唯讀，修改檔案或執行指令前詢問') }
]

const OPENCODE_MODES = (): ModeOption[] => [
  { id: 'build', name: 'build', description: t('預設代理，依權限設定執行工具與修改程式碼') },
  { id: 'plan', name: 'plan', description: t('唯讀規劃模式，先分析與規劃不直接修改檔案') }
]

export function clearModelCache(provider?: ProviderId): void {
  if (!provider || provider === 'agy') cachedAgyLiveModels = null
  if (!provider || provider === 'codex') codexModelCache = undefined
}

export async function getProviderCapabilities(
  provider: ProviderId,
  cwd?: string,
  force = false
): Promise<ProviderCapabilities> {
  if (provider === 'claude') return loadClaudeCapabilities(cwd)
  if (provider === 'agy') return loadAgyCapabilities(force)
  if (provider === 'opencode') return loadOpencodeCapabilities(cwd)
  return loadCodexCapabilities(force)
}

// ================================================================ Claude Code（讀取 ~/.claude/cache/model-catalog 與 settings.json）
async function loadClaudeCapabilities(cwd?: string): Promise<ProviderCapabilities> {
  const home = homedir()
  let settingsModel: string | undefined
  let defaultMode: string | undefined
  let settingsEffort: string | undefined
  const modelEffortOverrides = new Map<string, string>()

  const claudeSettingsPaths: string[] = []
  if (cwd && existsSync(cwd)) {
    claudeSettingsPaths.push(join(cwd, '.claude', 'settings.local.json'), join(cwd, '.claude', 'settings.json'))
  }
  claudeSettingsPaths.push(join(claudeDir(), 'settings.json'))

  for (const cfgPath of claudeSettingsPaths) {
    try {
      const settings = JSON.parse(await fs.readFile(cfgPath, 'utf8'))
      if (!settingsModel && typeof settings.model === 'string' && settings.model.trim()) {
        settingsModel = settings.model.trim()
      }
      if (!settingsEffort && typeof settings.effortLevel === 'string' && settings.effortLevel.trim()) {
        settingsEffort = settings.effortLevel.trim()
      }
      if (settings.modelSettings && typeof settings.modelSettings === 'object') {
        for (const [mId, mCfg] of Object.entries<any>(settings.modelSettings)) {
          if (!modelEffortOverrides.has(mId) && typeof mCfg?.effortLevel === 'string' && mCfg.effortLevel.trim()) {
            modelEffortOverrides.set(mId, mCfg.effortLevel.trim())
          }
        }
      }
      const permMode =
        typeof settings.permissions?.defaultMode === 'string'
          ? settings.permissions.defaultMode.trim()
          : typeof settings.defaultMode === 'string'
            ? settings.defaultMode.trim()
            : ''
      if (!defaultMode && permMode) {
        defaultMode = permMode
      }
    } catch {
      /* 忽略 */
    }
  }
  if (!defaultMode) {
    try {
      const claudeJson = JSON.parse(await fs.readFile(join(home, '.claude.json'), 'utf8'))
      if (claudeJson?.autoDefaultNoticeOnAccount === true && claudeJson?.autoModeOptOut !== true) {
        defaultMode = 'auto'
      }
    } catch {
      /* 忽略 */
    }
  }
  if (!defaultMode) defaultMode = 'default'

  const models: ModelOption[] = []
  const seen = new Set<string>()
  const aliasTargets = new Map<string, string>()
  let catalogStateModel: string | undefined
  let catalogDefaultEffort: string | undefined
  const catalogDir = join(claudeDir(), 'cache', 'model-catalog')

  try {
    const files = await fs.readdir(catalogDir)
    // 優先使用最新的 `-cc.json`（Claude Code 介面），其次是 `-ccd.json`
    const jsonFiles = files.filter((f) => f.endsWith('-cc.json') || f.endsWith('-ccd.json'))
    const scored: { raw: any; fetchedAt: number; isCc: boolean }[] = []
    for (const f of jsonFiles) {
      try {
        const raw = JSON.parse(await fs.readFile(join(catalogDir, f), 'utf8'))
        scored.push({ raw, fetchedAt: Number(raw.fetchedAt) || 0, isCc: f.endsWith('-cc.json') })
      } catch {
        /* 忽略 */
      }
    }
    scored.sort((a, b) => Number(b.isCc) - Number(a.isCc) || b.fetchedAt - a.fetchedAt)

    for (const item of scored) {
      const raw = item.raw
      const list = raw?.catalog?.config?.models
      const stateModel = raw?.catalog?.state?.model
      if (!catalogStateModel && typeof stateModel === 'string' && stateModel.trim()) {
        catalogStateModel = stateModel.trim()
      }
      if (!catalogDefaultEffort && typeof raw?.catalog?.state?.thinking?.effort === 'string') {
        catalogDefaultEffort = raw.catalog.state.thinking.effort
      }
      const rawAliases = raw?.catalog?.config?.provider_alias_targets
      if (rawAliases && typeof rawAliases === 'object') {
        for (const [alias, entry] of Object.entries<any>(rawAliases)) {
          const key = alias.toLowerCase()
          if (!aliasTargets.has(key) && typeof entry?.default === 'string' && entry.default.trim()) {
            aliasTargets.set(key, entry.default.trim())
          }
        }
      }
      if (!Array.isArray(list)) continue
      for (const m of list) {
        if (!m?.id || seen.has(m.id)) continue
        if (m?.disabled === true || m?.section === 'deprecated') continue
        seen.add(m.id)
        const efforts =
          m.thinking?.type === 'effort' && Array.isArray(m.thinking.effort_options)
            ? m.thinking.effort_options.map((e: any) => String(e.id)).filter(Boolean)
            : undefined
        const defEff =
          (typeof m.runtime?.default_effort === 'string' && m.runtime.default_effort.trim()) ||
          m.thinking?.effort_options?.find(
            (e: any) => e?.admin_default || e?.badge?.message === 'Default' || e?.badge?.message === 'Recommended'
          )?.id ||
          undefined
        models.push({
          id: String(m.id),
          name: String(m.name || m.id),
          description: typeof m.description === 'string' ? m.description : undefined,
          efforts,
          defaultEffort: defEff
        })
      }
    }
  } catch {
    /* 使用下方的備援 */
  }

  if (models.length === 0) {
    models.push(
      { id: 'opus', name: 'Claude Opus', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
      { id: 'sonnet', name: 'Claude Sonnet', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
      { id: 'haiku', name: 'Claude Haiku' }
    )
  }

  for (const m of models) {
    const override = modelEffortOverrides.get(m.id)
    if (override && (!m.efforts || m.efforts.includes(override))) {
      m.defaultEffort = override
    }
  }

  const resolveClaudeModel = (raw: string): { id: string; matched?: ModelOption } => {
    const lower = raw.toLowerCase()
    const aliasId = aliasTargets.get(lower)
    const matched =
      (aliasId ? models.find((m) => m.id === aliasId) : undefined) ??
      models.find((m) => m.id === raw || m.name.toLowerCase() === lower)
    return { id: matched?.id ?? aliasId ?? raw, matched }
  }

  let defaultModel: string | undefined
  let defaultModelId: string | undefined
  if (catalogStateModel) {
    const res = resolveClaudeModel(catalogStateModel)
    defaultModelId = res.id
    defaultModel = res.matched?.name ?? res.id
  }

  let configuredModel: string | undefined
  if (settingsModel && settingsModel.toLowerCase() !== 'default') {
    configuredModel = resolveClaudeModel(settingsModel).id
  }

  let defaultEffort = settingsEffort || catalogDefaultEffort
  if (!settingsEffort && defaultModelId) {
    const matchedDefault = models.find((m) => m.id === defaultModelId)
    if (matchedDefault?.defaultEffort) {
      defaultEffort = matchedDefault.defaultEffort
    } else if (!defaultEffort) {
      const directOverride = modelEffortOverrides.get(defaultModelId)
      if (directOverride) defaultEffort = directOverride
    }
  }

  return {
    provider: 'claude',
    defaultModel,
    defaultModelId,
    configuredModel,
    defaultMode,
    defaultEffort,
    models,
    modes: CLAUDE_MODES()
  }
}

// ================================================================ Antigravity（`agy`）
const EFFORT_ORDER = ['none', 'low', 'medium', 'high', 'xhigh', 'max']
let cachedAgyLiveModels: { at: number; models: ModelOption[] } | null = null

async function fetchAgyLiveModels(force = false): Promise<ModelOption[]> {
  if (!force && cachedAgyLiveModels && Date.now() - cachedAgyLiveModels.at < 5 * 60 * 1000) {
    return cachedAgyLiveModels.models
  }
  const env = await getShellEnv()
  const resolved = resolveCliBinary('agy', env)
  if (!resolved) return []

  let stdout = ''
  try {
    const res = await execFileWithKillTree(resolved.file, [...resolved.prefixArgs, 'models'], {
      env: env as NodeJS.ProcessEnv,
      timeoutMs: 6000
    })
    if (res.code === 0) stdout = res.stdout
  } catch {
    return []
  }
  if (!stdout.trim()) return []

  const grouped = new Map<string, { id: string; name: string; efforts: Set<string> }>()
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || !line.includes('\t')) continue
    const [rawId, rawLabel] = line.split('\t').map((s) => s.trim())
    if (!rawId || !rawLabel) continue

    const idEff = rawId.match(/^(.*)-(none|low|medium|high|xhigh|max)$/i)
    const lblEff = rawLabel.match(/^(.*?)\s*\((None|Low|Medium|High|XHigh|Extra|Max)\)\s*$/i)
    if (idEff && lblEff) {
      const baseId = idEff[1]
      const eff = idEff[2].toLowerCase()
      const baseName = lblEff[1].trim()
      if (!grouped.has(baseId)) {
        grouped.set(baseId, { id: baseId, name: baseName, efforts: new Set() })
      }
      grouped.get(baseId)!.efforts.add(eff)
    } else {
      if (!grouped.has(rawId)) {
        grouped.set(rawId, { id: rawId, name: rawLabel, efforts: new Set() })
      }
    }
  }

  const models: ModelOption[] = []
  for (const g of grouped.values()) {
    const efforts = EFFORT_ORDER.filter((e) => g.efforts.has(e))
    models.push({
      id: g.id,
      name: g.name,
      efforts: efforts.length > 0 ? efforts : undefined,
      defaultEffort: efforts.includes('medium') ? 'medium' : efforts[0]
    })
  }
  if (models.length > 0) {
    cachedAgyLiveModels = { at: Date.now(), models }
  }
  return models
}

function defaultOrchEffort(efforts?: string[]): string {
  if (!efforts || efforts.length === 0) return ''
  return efforts.includes('high') ? 'high' : efforts[efforts.length - 1]
}

function parseAgyRoleSpec(
  raw: string | undefined,
  candidates: ModelOption[]
): { model: string; effort: string } | null {
  if (!raw || !raw.trim() || candidates.length === 0) return null
  const s = raw.trim()
  let base = s
  let effort = ''

  const lblEff = s.match(/^(.*?)\s*\((None|Low|Medium|High|XHigh|Extra|Max)\)\s*$/i)
  if (lblEff) {
    base = lblEff[1].trim()
    const e = lblEff[2].toLowerCase()
    effort = e === 'extra' ? 'xhigh' : e
  } else {
    const idEff = s.match(/^(.*)-(none|low|medium|high|xhigh|max)$/i)
    if (idEff) {
      base = idEff[1].trim()
      effort = idEff[2].toLowerCase()
    }
  }

  const cand = candidates.find(
    (c) => c.id.toLowerCase() === base.toLowerCase() || c.name.toLowerCase() === base.toLowerCase()
  )
  if (!cand) return null
  const eff =
    effort && cand.efforts?.includes(effort) ? effort : defaultOrchEffort(cand.efforts)
  return { model: cand.id, effort: eff }
}

async function loadAgyCapabilities(force = false): Promise<ProviderCapabilities> {
  const agyDir = agyCliDir()
  let defaultModel: string | undefined
  let defaultMode = 'auto'
  let defaultEffort: string | undefined
  let rawSettingsModel = ''
  let rawOrchPlanner: string | undefined
  let rawOrchExecutor: string | undefined

  try {
    const settings = JSON.parse(await fs.readFile(join(agyDir, 'settings.json'), 'utf8'))
    if (typeof settings.model === 'string' && settings.model.trim()) {
      rawSettingsModel = settings.model.trim()
      const parsed = parseAgyModelLabel(rawSettingsModel)
      defaultModel = parsed.modelLabel
      if (parsed.effort) defaultEffort = parsed.effort
    }
    const rawMode =
      typeof settings.agentMode === 'string' && settings.agentMode.trim()
        ? settings.agentMode.trim()
        : typeof settings.mode === 'string' && settings.mode.trim()
          ? settings.mode.trim()
          : typeof settings.defaultMode === 'string' && settings.defaultMode.trim()
            ? settings.defaultMode.trim()
            : ''
    if (rawMode && AGY_MODES().some((m) => m.id === rawMode)) {
      defaultMode = rawMode
    }
    if (typeof settings.orchestrator?.planner === 'string') {
      rawOrchPlanner = settings.orchestrator.planner
    }
    if (typeof settings.orchestrator?.executor === 'string') {
      rawOrchExecutor = settings.orchestrator.executor
    }
  } catch {
    /* 忽略 */
  }

  const map = new Map<string, ModelOption>()
  const addModel = (m: ModelOption) => {
    if (!map.has(m.id)) map.set(m.id, m)
  }

  // 1) 優先使用 `agy models` 即時輸出的使用者帳號模型
  const liveModels = await fetchAgyLiveModels(force)
  for (const m of liveModels) addModel(m)

  // 2) `agy` 離線或未登入時，改用已知的 Antigravity 模型清單
  if (map.size === 0) {
    const fallback: ModelOption[] = [
      {
        id: 'gemini-4-neon',
        name: 'Gemini 4 Neon',
        efforts: ['low', 'medium', 'high', 'xhigh'],
        defaultEffort: 'medium'
      },
      {
        id: 'gemini-4-carbon',
        name: 'Gemini 4 Carbon',
        efforts: ['low', 'medium', 'high'],
        defaultEffort: 'medium'
      },
      {
        id: 'gemini-4-hydrogen',
        name: 'Gemini 4 Hydrogen',
        efforts: ['low', 'medium', 'high', 'xhigh'],
        defaultEffort: 'medium'
      },
      { id: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
      { id: 'gemini-pro-orchestrator', name: 'Orchestrator (Carbon)' },
      {
        id: 'claude-opus-5-5',
        name: 'Claude Opus 5.5',
        efforts: ['low', 'medium', 'high'],
        defaultEffort: 'medium'
      },
      {
        id: 'claude-sonnet-5-5',
        name: 'Claude Sonnet 5.5',
        efforts: ['low', 'medium', 'high'],
        defaultEffort: 'medium'
      }
    ]
    for (const k of fallback) addModel(k)
  }

  // 3) 另外從本機 agy 對話紀錄收集用過的自訂模型 ID（略過 orchestrator 變體）
  try {
    const brainDir = join(agyDir, 'brain')
    const convs = await fs.readdir(brainDir)
    for (const cid of convs.slice(0, 15)) {
      try {
        const tf = join(brainDir, cid, '.system_generated', 'logs', 'transcript.jsonl')
        const fh = await fs.open(tf, 'r')
        try {
          const buf = Buffer.alloc(64 * 1024)
          const { bytesRead } = await fh.read(buf, 0, buf.length, 0)
          const text = buf.toString('utf8', 0, bytesRead)
          for (const m of text.matchAll(/"model":"([^"]+)"/g)) {
            const rawId = m[1]
            if (rawId.startsWith('gemini-pro-orchestrator')) continue
            const baseId = rawId.replace(/-(none|low|medium|high|xhigh|max)$/i, '')
            if (baseId.startsWith('gemini-pro-orchestrator')) continue
            if (!map.has(baseId) && !map.has(rawId)) {
              addModel({
                id: baseId,
                name: baseId,
                efforts: ['low', 'medium', 'high', 'xhigh']
              })
            }
          }
        } finally {
          await fh.close()
        }
      } catch {
        /* 忽略 */
      }
    }
  } catch {
    /* 忽略 */
  }

  // 4) 把 `gemini-pro-orchestrator*` 合併成單一 Orchestrator 選項，含 Planner + Executor 兩個角色
  const allEntries = [...map.values()]
  const orchIds = allEntries.filter((m) => m.id.startsWith('gemini-pro-orchestrator')).map((m) => m.id)
  const regularModels = allEntries.filter((m) => !m.id.startsWith('gemini-pro-orchestrator'))

  let orchestrator: OrchestratorConfig | undefined
  const finalModels: ModelOption[] = []

  if (orchIds.length > 0 && regularModels.length > 0) {
    const pickOrdered = (preferredIds: string[]) => {
      const picked = preferredIds
        .map((id) => regularModels.find((m) => m.id === id))
        .filter((m): m is ModelOption => Boolean(m))
      return picked.length > 0 ? picked : regularModels
    }
    const planners = pickOrdered(['gemini-4-neon', 'gemini-4-carbon', 'claude-opus-5-5'])
    const executors = pickOrdered(['gemini-4-hydrogen', 'gemini-4-neon', 'claude-sonnet-5-5'])

    let defPlanner = parseAgyRoleSpec(rawOrchPlanner, planners)
    if (!defPlanner) {
      if (/\(Carbon\)/i.test(rawSettingsModel)) {
        const carb = planners.find((m) => m.id === 'gemini-4-carbon')
        if (carb) defPlanner = { model: carb.id, effort: defaultOrchEffort(carb.efforts) }
      }
      if (!defPlanner) {
        defPlanner = { model: planners[0].id, effort: defaultOrchEffort(planners[0].efforts) }
      }
    }

    const defExecutor = parseAgyRoleSpec(rawOrchExecutor, executors) ?? {
      model: executors[0].id,
      effort: defaultOrchEffort(executors[0].efforts)
    }

    const baseModelId =
      defPlanner.model.includes('neon') && orchIds.includes('gemini-pro-orchestrator-neon')
        ? 'gemini-pro-orchestrator-neon'
        : orchIds.includes('gemini-pro-orchestrator')
          ? 'gemini-pro-orchestrator'
          : orchIds[0]

    orchestrator = {
      baseModelId,
      variantModelIds: orchIds,
      planners,
      executors,
      defaults: {
        plannerModel: defPlanner.model,
        plannerEffort: defPlanner.effort,
        executorModel: defExecutor.model,
        executorEffort: defExecutor.effort
      }
    }

    finalModels.push({
      id: 'orchestrator',
      name: 'Orchestrator',
      description: t('規劃 (Planner) + 執行 (Executor) 雙模型協作'),
      isOrchestrator: true
    })

    if (/^(?:orchestrator|gemini-pro-orchestrator)/i.test(rawSettingsModel)) {
      defaultModel = 'Orchestrator'
      defaultEffort = undefined
    }
  }

  finalModels.push(...regularModels)

  return {
    provider: 'agy',
    defaultModel,
    defaultMode,
    defaultEffort,
    models: finalModels,
    modes: AGY_MODES(),
    orchestrator
  }
}

function parseAgyModelLabel(label: string): { modelLabel: string; effort?: string } {
  const effMatch = label.match(/\((None|Low|Medium|High|Extra|XHigh|Max)\)\s*$/i)
  const effortMap: Record<string, string> = {
    none: 'none',
    low: 'low',
    medium: 'medium',
    high: 'high',
    extra: 'xhigh',
    xhigh: 'xhigh',
    max: 'max'
  }
  const effort = effMatch ? effortMap[effMatch[1].toLowerCase()] : undefined
  const clean = label.replace(/\s*\([^)]+\)\s*$/, '').trim()
  return { modelLabel: clean, effort }
}

// ================================================================ Codex CLI

type CodexModelList = Awaited<ReturnType<CodexAppClient['listModels']>>
let codexModelCache: { at: number; value: CodexModelList } | undefined

/** 向 app-server 查詢帳號實際可用的模型（快取 10 分鐘，每次查詢要啟動一個 app-server）。 */
async function listCodexModels(force = false): Promise<CodexModelList | undefined> {
  if (!force && codexModelCache && Date.now() - codexModelCache.at < 10 * 60 * 1000) return codexModelCache.value
  try {
    const value = await withCodexClient((c) => c.listModels(), 15000)
    if (value.models.length) codexModelCache = { at: Date.now(), value }
    return value
  } catch {
    return undefined // 未安裝或查詢失敗時只列設定檔的模型
  }
}

async function loadCodexCapabilities(force = false): Promise<ProviderCapabilities> {
  const codexHome = codexHomeDir()
  let configuredModel: string | undefined
  let defaultEffort: string | undefined
  let defaultMode = 'ask'

  try {
    const rawToml = await fs.readFile(join(codexHome, 'config.toml'), 'utf8')
    // 只取第一個 [section] 之前的頂層設定，避免誤讀 [profiles.*] 或 [projects.*]
    const topEnd = rawToml.search(/^\s*\[/m)
    const toml = topEnd >= 0 ? rawToml.slice(0, topEnd) : rawToml
    const mm = toml.match(/^\s*model\s*=\s*["']([^"']+)["']/m)
    if (mm?.[1]) configuredModel = mm[1].trim()
    const em = toml.match(/^\s*model_reasoning_effort\s*=\s*["']([^"']+)["']/m)
    if (em?.[1]) defaultEffort = em[1].trim()
    const am = toml.match(/^\s*approval_policy\s*=\s*["']([^"']+)["']/m)
    const sm = toml.match(/^\s*sandbox_mode\s*=\s*["']([^"']+)["']/m)
    const approvalPolicy = am?.[1]?.trim()
    const sandboxMode = sm?.[1]?.trim()
    if (approvalPolicy === 'never' && sandboxMode === 'danger-full-access') {
      defaultMode = 'bypass'
    } else if (approvalPolicy === 'never' && sandboxMode === 'workspace-write') {
      defaultMode = 'full-auto'
    } else if (sandboxMode === 'read-only') {
      defaultMode = 'read-only'
    }
  } catch {
    /* 忽略 */
  }

  const map = new Map<string, ModelOption>()
  const add = (m: ModelOption) => {
    if (!map.has(m.id)) map.set(m.id, m)
  }

  const listed = await listCodexModels(force)
  if (configuredModel) {
    const hit = listed?.models.find((m) => m.id === configuredModel)
    add(hit ?? { id: configuredModel, name: configuredModel, efforts: ['low', 'medium', 'high'] })
  }
  for (const m of listed?.models ?? []) add(m)
  const defaultModelId = listed?.defaultModel
  const defaultModel = defaultModelId ? (map.get(defaultModelId)?.name ?? defaultModelId) : undefined

  return {
    provider: 'codex',
    defaultModel,
    defaultModelId,
    configuredModel,
    defaultMode,
    defaultEffort,
    models: [...map.values()],
    modes: CODEX_MODES()
  }
}

// ================================================================ OpenCode CLI
function parseJsonc(raw: string): any {
  const errors: ParseError[] = []
  const out = parseJsoncTree(raw, errors, { allowTrailingComma: true })
  return errors.length === 0 ? out : {}
}

async function loadOpencodeCapabilities(cwd?: string): Promise<ProviderCapabilities> {
  const home = homedir()
  const configDir = opencodeConfigDir()
  const stateDir = opencodeStateDir()

  let defaultModel: string | undefined
  let defaultMode: string | undefined
  const fallbackIds: string[] = []

  const configCandidates: string[] = []
  if (cwd && existsSync(cwd)) {
    configCandidates.push(join(cwd, 'opencode.jsonc'), join(cwd, 'opencode.json'))
  }
  configCandidates.push(join(configDir, 'opencode.jsonc'), join(configDir, 'opencode.json'))

  for (const cfgPath of configCandidates) {
    try {
      const raw = await fs.readFile(cfgPath, 'utf8')
      const cfg = parseJsonc(raw)
      if (!defaultModel && typeof cfg?.model === 'string' && cfg.model.trim()) {
        defaultModel = cfg.model.trim()
      }
      if (!defaultMode && typeof cfg?.default_agent === 'string') {
        const agent = cfg.default_agent.trim()
        if (agent) defaultMode = agent
      }
      const provObj = cfg?.providers ?? cfg?.provider
      if (provObj && typeof provObj === 'object') {
        for (const [provId, provCfg] of Object.entries<any>(provObj)) {
          const modelsObj = provCfg?.models
          if (!modelsObj || typeof modelsObj !== 'object') continue
          for (const [modelKey, modelCfg] of Object.entries<any>(modelsObj)) {
            const id = typeof modelCfg?.modelID === 'string' && modelCfg.modelID.trim()
              ? modelCfg.modelID.trim()
              : modelKey
            if (provId && id) fallbackIds.push(`${provId}/${id}`)
          }
        }
      }
    } catch {
      /* 忽略不存在或無效的設定 */
    }
  }

  // 讀取 OpenCode 持久化的最近使用 / 最愛模型狀態（`~/.local/state/opencode/model.json`）
  try {
    const stateRaw = await fs.readFile(join(stateDir, 'model.json'), 'utf8')
    const state = JSON.parse(stateRaw)
    if (Array.isArray(state?.recent)) {
      for (const item of state.recent) {
        if (item?.providerID && item?.modelID) {
          const full = `${String(item.providerID)}/${String(item.modelID)}`
          if (!defaultModel) defaultModel = full
          fallbackIds.push(full)
        }
      }
    }
    if (Array.isArray(state?.favorite)) {
      for (const item of state.favorite) {
        if (item?.providerID && item?.modelID) {
          fallbackIds.push(`${String(item.providerID)}/${String(item.modelID)}`)
        }
      }
    }
  } catch {
    /* 忽略 */
  }

  const map = new Map<string, ModelOption>()
  const add = (m: ModelOption) => {
    if (!map.has(m.id)) map.set(m.id, m)
  }

  try {
    const env = await getShellEnv()
    const resolved = resolveCliBinary('opencode', env)
    if (resolved) {
      const execCwd = cwd && existsSync(cwd) ? cwd : home
      const { stdout } = await execFileWithKillTree(resolved.file, [...resolved.prefixArgs, 'models'], {
        cwd: execCwd,
        env: { ...(env as NodeJS.ProcessEnv), NO_COLOR: '1', FORCE_COLOR: '0' },
        timeoutMs: 20000,
        maxBuffer: 4 * 1024 * 1024
      })
      for (const rawLine of stdout.split(/\r?\n/)) {
        const line = stripAnsi(rawLine).trim()
        if (/^[^\s/]+\/[^\s]+$/.test(line)) {
          add({ id: line, name: line })
        }
      }
    }
  } catch {
    /* 忽略 */
  }

  for (const id of fallbackIds) {
    add({ id, name: id })
  }

  if (defaultModel && !map.has(defaultModel)) {
    add({ id: defaultModel, name: defaultModel })
  }
  if (!defaultModel && map.size > 0) {
    const nonEmbed = [...map.keys()].find((id) => !/\/(?:bge-|.*embed)/i.test(id))
    defaultModel = nonEmbed ?? map.keys().next().value
  }

  const agents = await listOpencodeAgents(cwd).catch(() => [])
  const modes: ModeOption[] =
    agents.length > 0
      ? agents.map((a) => ({ id: a.id, name: a.name, description: a.description || '' }))
      : OPENCODE_MODES()
  if (defaultMode && !modes.some((m) => m.id === defaultMode)) {
    defaultMode = undefined
  }

  return {
    provider: 'opencode',
    defaultModel,
    defaultMode: defaultMode || 'build',
    models: [...map.values()],
    modes
  }
}
