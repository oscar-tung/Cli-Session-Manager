/**
 * 開啟輸入框上方的 CLI 風格面板：選擇器（model / mode / effort / MCP / plugins /
 * skills / help）與資訊面板（status / usage / login / doctor / config …）。面板開啟時的
 * 鍵盤與點擊處理在 drawerInput.ts。
 */
import { PROVIDERS, providerName } from '../../../shared/providers'
import type { McpServerInfo, OrchestratorSelection, PickerChoice, PluginInfo, ProviderId } from '../../../shared/types'
import { api } from '../lib/api'
import {
  defaultOrchEffort,
  findCurrentModelOption,
  formatOrchSummary,
  relTime,
  resolveOrchSelection,
  shortPath,
  splitArgs
} from '../lib/util'
import {
  closeDrawer,
  currentMode,
  getChat,
  getState,
  isOrchestratorActive,
  mutate,
  selectActiveChat,
  showToast,
  updateChat,
  type ChatViewState,
  type DrawerBody,
  type DrawerState
} from '../store'
import { ensureCapabilities } from './capabilities'
import { ensureSkillsLoaded, openSession, reloadChatTranscript } from './chat'
import { confirmDialog, detectClis, refresh } from './sessions'
import { t } from '../../../shared/i18n'

function setDrawer(state: DrawerState): void {
  mutate((s) => {
    s.drawer = { ...state, openedAt: Date.now() }
    s.slashHidden = true
    s.slashIndex = 0
  })
}

/** 為對話 `key` 開啟的面板 `id` 是否仍在顯示（非同步載入完成時會檢查）。 */
function stillOpen(key: string, id: string): boolean {
  const d = getState().drawer
  return Boolean(d && d.chatKey === key && d.id === id)
}

/** 顯示 CLI 指令的輸出，取代同一面板的「載入中」狀態。 */
function showOutput(c: ChatViewState, id: string, title: string, text: string, actions: DrawerState['actions']): void {
  setDrawer({ chatKey: c.key, id, kind: 'info', title, body: { type: 'pre', text }, copyText: text, index: 0, actions })
}

function showLoading(c: ChatViewState, id: string, title: string, sub: string): void {
  setDrawer({ chatKey: c.key, id, kind: 'info', title, sub, loading: true, index: 0 })
}

export function modelLabel(c: ChatViewState, val: string): string {
  const cap = getState().capabilities[c.provider]
  if (!val) return cap?.defaultModel ? t('預設 ({0})', cap.defaultModel) : t('預設')
  return cap?.models.find((m) => m.id === val)?.name || val
}

// ---------------------------------------------------------------- orchestrator（agy）
export function openOrchDrawer(c: ChatViewState): void {
  const cap = getState().capabilities[c.provider]
  if (!cap?.orchestrator) {
    void openModelDrawer(c)
    return
  }
  setDrawer({
    chatKey: c.key,
    id: 'orchestrator',
    kind: 'orchestrator',
    title: t('Orchestrator 設定'),
    sub: t('分別指定規劃模型 (Planner) 與執行模型 (Executor) 及其思考強度'),
    orchDraft: resolveOrchSelection(cap, c.orchestrator),
    orchField: 0,
    index: 0,
    actions: [
      { id: 'orch-all-models', label: t('切換其他模型…') },
      { id: 'orch-save', label: t('確認 ↵'), primary: true }
    ]
  })
}

export function updateOrchDraftField(c: ChatViewState, field: 0 | 1 | 2 | 3, val: string): void {
  const oc = getState().capabilities[c.provider]?.orchestrator
  if (!oc) return
  mutate((s) => {
    const draft = s.drawer?.orchDraft
    if (!s.drawer || !draft) return
    if (field === 0) {
      const pm = oc.planners.find((m) => m.id === val)
      if (!pm) return
      draft.plannerModel = pm.id
      if (!pm.efforts?.includes(draft.plannerEffort)) draft.plannerEffort = defaultOrchEffort(pm.efforts)
    } else if (field === 1) {
      draft.plannerEffort = val
    } else if (field === 2) {
      const em = oc.executors.find((m) => m.id === val)
      if (!em) return
      draft.executorModel = em.id
      if (!em.efforts?.includes(draft.executorEffort)) draft.executorEffort = defaultOrchEffort(em.efforts)
    } else {
      draft.executorEffort = val
    }
    s.drawer.orchField = field
  })
}

export function stepOrchField(c: ChatViewState, dir: 1 | -1): void {
  const d = getState().drawer
  const oc = getState().capabilities[c.provider]?.orchestrator
  if (!d?.orchDraft || !oc) return
  const draft = d.orchDraft
  const field = d.orchField ?? 0
  const lists: [string[], string][] = [
    [oc.planners.map((m) => m.id), draft.plannerModel],
    [oc.planners.find((m) => m.id === draft.plannerModel)?.efforts ?? [], draft.plannerEffort],
    [oc.executors.map((m) => m.id), draft.executorModel],
    [oc.executors.find((m) => m.id === draft.executorModel)?.efforts ?? [], draft.executorEffort]
  ]
  const [list, cur] = lists[field]
  if (list.length === 0) return
  const next = list[(Math.max(0, list.indexOf(cur)) + dir + list.length) % list.length]
  updateOrchDraftField(c, field, next)
}

export function cycleOrchField(back: boolean): void {
  mutate((s) => {
    if (s.drawer) s.drawer.orchField = (((s.drawer.orchField ?? 0) + (back ? 3 : 1)) % 4) as 0 | 1 | 2 | 3
  })
}

export function commitOrchestratorSelection(c: ChatViewState, draft: OrchestratorSelection): void {
  const sel = { ...draft }
  updateChat(c.key, (d) => {
    d.model = 'orchestrator'
    d.modelTouched = true
    d.orchestrator = sel
  })
  closeDrawer()
  showToast(t('已切換 Orchestrator：{0}', formatOrchSummary(getState().capabilities[c.provider], sel, true)))
  if (c.provider === 'agy') {
    const fmt = (model: string, effort: string) => (effort ? `${model} (${effort})` : model)
    void Promise.all([
      api.setCliSetting('agy', 'orchestrator.planner', fmt(sel.plannerModel, sel.plannerEffort)),
      api.setCliSetting('agy', 'orchestrator.executor', fmt(sel.executorModel, sel.executorEffort))
    ])
      .then(() => ensureCapabilities('agy', true, c.cwd))
      .catch(() => {})
  }
}

// ---------------------------------------------------------------- model / mode / effort
export async function openModelDrawer(c: ChatViewState): Promise<void> {
  const cap = await ensureCapabilities(c.provider, true, c.cwd)
  if (getState().activeKey !== c.key) return
  c = getChat(c.key) ?? c
  const choices: PickerChoice[] = [
    {
      kind: 'model',
      value: '',
      label: cap.defaultModel ? t('預設 ({0})', cap.defaultModel) : t('CLI 預設模型'),
      description: cap.defaultModel ? t('CLI 預設 · {0}', cap.defaultModel) : t('CLI 預設模型'),
      active: !c.model
    },
    ...cap.models.map((x) => ({
      kind: 'model' as const,
      value: x.id,
      label: x.name,
      description: x.description,
      active: c.model === x.id
    }))
  ]
  const activeIdx = choices.findIndex((ch) => ch.active)
  setDrawer({
    chatKey: c.key,
    id: 'model',
    kind: 'picker',
    pickerKind: 'model',
    title: t('選擇模型'),
    sub: t('{0} · 僅套用於本對話，新對話自動同步 CLI 預設（共 {1} 個可用模型）', providerName(c.provider), cap.models.length),
    choices,
    index: Math.max(0, activeIdx),
    orchDraft: cap.orchestrator ? resolveOrchSelection(cap, c.orchestrator) : undefined,
    orchField: 0,
    actions: [{ id: 'model-refresh', label: t('重新整理清單') }]
  })
}

export async function openModeDrawer(c: ChatViewState): Promise<void> {
  const cap = await ensureCapabilities(c.provider, true, c.cwd)
  if (getState().activeKey !== c.key) return
  c = getChat(c.key) ?? c
  const curMode = currentMode(getState(), c)
  const curLabel = cap.modes.find((x) => x.id === curMode)?.name || curMode
  const choices: PickerChoice[] = cap.modes.map((x) => ({
    kind: 'mode',
    value: x.id,
    label: x.name || x.id,
    description: x.description,
    active: curMode === x.id
  }))
  setDrawer({
    chatKey: c.key,
    id: 'mode',
    kind: 'picker',
    pickerKind: 'mode',
    title: c.provider === 'codex' ? t('權限模式（/permissions）') : t('選擇模式'),
    sub:
      c.provider === 'codex'
        ? t('目前：{0}（切換後會同步寫入 Codex config.toml）', curLabel)
        : t('目前：{0}（僅套用於本對話，新對話自動同步 CLI 預設）', curLabel),
    choices,
    index: Math.max(0, choices.findIndex((ch) => ch.active))
  })
}

export async function openEffortDrawer(c: ChatViewState): Promise<void> {
  if (isOrchestratorActive(getState(), c)) {
    openOrchDrawer(c)
    showToast(t('Orchestrator 的思考強度請在此分別設定 Planner 與 Executor'))
    return
  }
  const cap = await ensureCapabilities(c.provider, false, c.cwd)
  if (getState().activeKey !== c.key) return
  const activeModel = findCurrentModelOption(cap, c.model)
  const efforts = activeModel?.efforts
  const sub = `${providerName(c.provider)} · ${activeModel?.name || modelLabel(c, c.model)}`
  if (!efforts || efforts.length === 0) {
    setDrawer({
      chatKey: c.key,
      id: 'effort',
      kind: 'info',
      title: t('思考強度'),
      sub,
      body: {
        type: 'note',
        text: t('此模型為固定思考強度，或 {0} 未針對此模型提供獨立的思考強度選項。', providerName(c.provider))
      },
      index: 0,
      actions: [{ id: 'orch-all-models', label: t('切換其他模型…'), primary: true }]
    })
    return
  }
  const choices: PickerChoice[] = [
    {
      kind: 'effort',
      value: '',
      label: t('預設'),
      description: activeModel?.defaultEffort ? t('模型預設 · {0}', activeModel.defaultEffort) : t('模型預設'),
      active: !c.effort
    },
    ...efforts.map((e) => ({ kind: 'effort' as const, value: e, label: e, active: c.effort === e }))
  ]
  setDrawer({
    chatKey: c.key,
    id: 'effort',
    kind: 'picker',
    pickerKind: 'effort',
    title: t('選擇思考強度'),
    sub: t('模型：{0}', activeModel?.name || modelLabel(c, c.model)),
    choices,
    index: Math.max(0, choices.findIndex((ch) => ch.active))
  })
}

// ---------------------------------------------------------------- MCP 與 plugins
function mcpStatusGlyph(s: McpServerInfo): string {
  if (s.status === 'connected' || s.status === 'enabled') return '✔'
  if (s.status === 'failed') return '✘'
  if (s.status === 'pending') return '⏸'
  if (s.status === 'disabled') return '○'
  return '△'
}

export function showMcpServerPicker(c: ChatViewState, servers: McpServerInfo[]): void {
  setDrawer({
    chatKey: c.key,
    id: 'mcp',
    kind: 'picker',
    pickerKind: 'mcp-server',
    title: t('管理 MCP 伺服器'),
    sub: t('{0} 個伺服器 · {1}', servers.length, providerName(c.provider)),
    choices: servers.map((s) => ({
      kind: 'mcp-server',
      value: s.name,
      label: `${mcpStatusGlyph(s)} ${s.name}`,
      description: [s.statusText.replace(/^[✔✓✘✗⏸△⚠!]\s*/, ''), s.target].filter(Boolean).join(' · ')
    })),
    servers,
    index: 0,
    actions: [{ id: 'mcp-refresh', label: t('重新檢查') }]
  })
}

export function showMcpActionPicker(c: ChatViewState, server: McpServerInfo, servers: McpServerInfo[]): void {
  const p = c.provider
  const isRemote = server.type === 'http' || server.type === 'sse' || /^https?:/i.test(server.target)
  const actions: { value: string; label: string; description?: string }[] = []
  if (p !== 'agy') actions.push({ value: 'get', label: t('檢視詳情'), description: t('查看設定並重新檢查連線') })
  if (p === 'agy' || p === 'codex') {
    if (server.status === 'disabled') actions.push({ value: 'enable', label: t('啟用'), description: t('啟用') })
    else if (p === 'agy') actions.push({ value: 'disable', label: t('停用'), description: t('停用') })
  }
  if (p !== 'agy' && (isRemote || server.name.startsWith('claude.ai'))) {
    actions.push({ value: 'login', label: t('驗證登入'), description: t('登入驗證（會開啟瀏覽器）') })
    actions.push({ value: 'logout', label: t('清除驗證'), description: t('清除已儲存的驗證') })
  }
  actions.push({ value: 'remove', label: t('移除'), description: t('移除此 MCP server') })
  actions.push({ value: 'back', label: t('返回'), description: t('回到清單') })
  setDrawer({
    chatKey: c.key,
    id: 'mcp',
    kind: 'picker',
    pickerKind: 'mcp-action',
    title: server.name,
    sub: [server.statusText || server.status, server.type ? t('類型：{0}', server.type) : '', server.target]
      .filter(Boolean)
      .join(' · '),
    choices: actions.map((a) => ({ kind: 'mcp-action', ...a })),
    servers,
    server,
    index: 0
  })
}

export async function runMcpAction(c: ChatViewState, server: McpServerInfo, action: string): Promise<void> {
  showLoading(c, 'mcp-result', `MCP · ${server.name}`, t('執行 {0} 中…', action))
  const res = await api.mcpRun(c.provider, [action, server.name], c.cwd)
  if (!stillOpen(c.key, 'mcp-result')) return
  showOutput(c, 'mcp-result', `MCP · ${server.name} (${action})`, res.output || (res.code === 0 ? t('完成') : t('失敗')), [
    { id: 'mcp-back', label: t('← 返回 MCP 清單'), primary: true },
    { id: 'copy', label: t('複製輸出') }
  ])
}

export async function openMcpDrawer(c: ChatViewState, arg: string): Promise<void> {
  if (arg) {
    showLoading(c, 'mcp', `MCP · ${arg}`, t('執行中…'))
    const res = await api.mcpRun(c.provider, splitArgs(arg), c.cwd)
    if (!stillOpen(c.key, 'mcp')) return
    showOutput(c, 'mcp', `MCP · ${arg}`, res.output || (res.code === 0 ? t('完成') : t('失敗')), [
      { id: 'mcp-refresh', label: t('查看 MCP 清單'), primary: true },
      { id: 'copy', label: t('複製輸出') }
    ])
    return
  }
  showLoading(c, 'mcp', t('管理 MCP 伺服器'), t('正在檢查 MCP 伺服器狀態…'))
  const res = await api.mcpList(c.provider, c.cwd)
  if (!stillOpen(c.key, 'mcp')) return
  if (res.servers.length === 0) {
    const out = (res.raw || t('尚未設定 MCP 伺服器。')) + t('\n\n新增方式：/mcp add <名稱> <指令或網址> [參數...]')
    showOutput(c, 'mcp', t('管理 MCP 伺服器'), out, [{ id: 'mcp-refresh', label: t('重新檢查') }])
    return
  }
  showMcpServerPicker(c, res.servers)
}

export function showPluginPicker(c: ChatViewState, plugins: PluginInfo[]): void {
  setDrawer({
    chatKey: c.key,
    id: 'plugins',
    kind: 'picker',
    pickerKind: 'plugin',
    title: t('外掛（Plugins）'),
    sub: t('{0} 個 plugin · {1}', plugins.length, providerName(c.provider)),
    choices: plugins.map((p) => ({
      kind: 'plugin',
      value: p.name,
      label: `${p.enabled ? '✔' : '✘'} ${p.name}`,
      description: p.statusText,
      active: p.enabled
    })),
    plugins,
    index: 0,
    actions: [{ id: 'plugins-refresh', label: t('重新整理') }]
  })
}

export function showPluginActionPicker(c: ChatViewState, plugin: PluginInfo, plugins: PluginInfo[]): void {
  const actions: { value: string; label: string; description?: string }[] = [
    plugin.enabled
      ? { value: 'disable', label: t('停用'), description: t('停用此 plugin') }
      : { value: 'enable', label: t('啟用'), description: t('啟用此 plugin') },
    { value: 'uninstall', label: t('解除安裝'), description: t('解除安裝') },
    { value: 'back', label: t('返回'), description: t('回到清單') }
  ]
  setDrawer({
    chatKey: c.key,
    id: 'plugins',
    kind: 'picker',
    pickerKind: 'plugin-action',
    title: plugin.name,
    sub: t('狀態：{0}', plugin.statusText),
    choices: actions.map((a) => ({ kind: 'plugin-action', ...a })),
    plugins,
    plugin,
    index: 0
  })
}

export async function runPluginAction(c: ChatViewState, plugin: PluginInfo, action: string): Promise<void> {
  showLoading(c, 'plugin-result', `Plugin · ${plugin.name}`, t('執行 {0} 中…', action))
  const res = await api.runCliCommand(c.provider, ['plugin', action, plugin.name], c.cwd)
  if (!stillOpen(c.key, 'plugin-result')) return
  showOutput(
    c,
    'plugin-result',
    `Plugin · ${plugin.name} (${action})`,
    res.output || (res.code === 0 ? t('完成') : t('失敗')),
    [
      { id: 'plugins-back', label: t('← 返回 Plugin 清單'), primary: true },
      { id: 'copy', label: t('複製輸出') }
    ]
  )
}

export async function openPluginsDrawer(c: ChatViewState, arg: string): Promise<void> {
  if (arg) {
    showLoading(c, 'plugins', `Plugin · ${arg}`, t('執行中…'))
    const res = await api.runCliCommand(c.provider, ['plugin', ...splitArgs(arg)], c.cwd)
    if (!stillOpen(c.key, 'plugins')) return
    showOutput(c, 'plugins', `Plugin · ${arg}`, res.output || (res.code === 0 ? t('完成') : t('失敗')), [
      { id: 'plugins-refresh', label: t('查看 Plugin 清單'), primary: true },
      { id: 'copy', label: t('複製輸出') }
    ])
    return
  }
  showLoading(c, 'plugins', t('外掛（Plugins）'), t('載入清單中…'))
  const res = await api.listPlugins(c.provider, c.cwd)
  if (!stillOpen(c.key, 'plugins')) return
  if (res.plugins.length === 0) {
    showOutput(c, 'plugins', t('外掛（Plugins）'), res.raw || t('尚未安裝任何 plugin。'), [{ id: 'plugins-refresh', label: t('重新整理') }])
    return
  }
  showPluginPicker(c, res.plugins)
}

// ---------------------------------------------------------------- 資訊面板
export async function openUsageDrawer(c: ChatViewState): Promise<void> {
  showLoading(c, 'usage', t('用量與額度'), t('讀取 {0} 額度資訊中…', providerName(c.provider)))
  const info = await api.getUsage(c.provider)
  if (!stillOpen(c.key, 'usage')) return
  c = getChat(c.key) ?? c
  setDrawer({
    chatKey: c.key,
    id: 'usage',
    kind: 'info',
    title: t('用量與額度'),
    sub: providerName(c.provider),
    body: {
      type: 'usage',
      info,
      userTurns: c.messages.filter((m) => m.role === 'user').length,
      toolCalls: c.messages.reduce((n, m) => n + (m.tools?.length ?? 0), 0)
    },
    copyText: info.raw,
    index: 0,
    actions: [
      { id: 'usage-refresh', label: t('重新整理'), primary: true },
      ...(c.provider === 'claude' ? [{ id: 'open-terminal', label: t('在終端機開 /usage') }] : [])
    ]
  })
}

export function openStatusDrawer(c: ChatViewState): void {
  const s = getState()
  const cap = s.capabilities[c.provider]
  const st = s.cliStatuses[c.provider]
  const orch = isOrchestratorActive(s, c)
  const modelText = orch
    ? `Orchestrator (${formatOrchSummary(cap, resolveOrchSelection(cap, c.orchestrator), true)})`
    : modelLabel(c, c.model)
  const activeOpt = findCurrentModelOption(cap, c.model)
  const validEffort = c.effort && activeOpt?.efforts?.includes(c.effort) ? c.effort : ''
  const rows: [string, string][] = [
    ['CLI', `${providerName(c.provider)}${st?.version ? ` (${st.version})` : ''}`],
    ['Session ID', c.sessionId ?? c.newSessionId ?? t('新對話')],
    [t('工作目錄'), c.cwd ? shortPath(c.cwd) : t('未指定')],
    ...(c.extraDirs.length > 0 ? [[t('附加目錄'), c.extraDirs.map(shortPath).join(', ')] as [string, string]] : []),
    [t('模型'), modelText],
    [t('執行模式'), currentMode(s, c)],
    [t('思考強度'), orch ? t('由 Planner / Executor 個別設定') : validEffort || t('預設')],
    [t('狀態'), c.running ? t('執行中…') : t('待命')],
    [t('對話統計'), t('{0} 則訊息', c.messages.length)]
  ]
  setDrawer({
    chatKey: c.key,
    id: 'status',
    kind: 'info',
    title: t('對話狀態'),
    sub: c.title,
    body: { type: 'kv', rows },
    copyText: rows.map(([k, v]) => `${k}: ${v}`).join('\n'),
    index: 0,
    actions: [
      { id: 'copy', label: t('複製狀態') },
      { id: 'open-login', label: t('帳號 / 登入') },
      { id: 'open-terminal', label: t('在終端機開啟') }
    ]
  })
}

export async function openLoginDrawer(c: ChatViewState, arg = ''): Promise<void> {
  const cleanArg = arg.trim().toLowerCase()
  if (cleanArg === 'claudeai' || cleanArg === 'console' || cleanArg === 'sso' || cleanArg === 'start') {
    await runLoginFlow(c, cleanArg === 'start' ? undefined : cleanArg)
    return
  }
  const name = providerName(c.provider)
  showLoading(c, 'login', t('{0} 帳號與登入', name), t('檢查登入狀態中…'))

  const st = await api.getAuthStatus(c.provider)
  if (!stillOpen(c.key, 'login')) return

  const rows: [string, string][] = [[t('狀態'), st.loggedIn ? t('✔ 已登入') : t('✘ 尚未登入')]]
  if (st.account) rows.push([t('帳號'), st.account])
  if (st.method) rows.push([t('驗證方式'), st.method])
  if (st.detail) rows.push([t('詳細資訊'), st.detail])
  const raw = !st.account && !st.detail && st.raw.trim() ? st.raw : undefined

  const logout = st.loggedIn ? [{ id: 'auth-logout', label: t('登出') }] : []
  const actions =
    c.provider === 'claude'
      ? [
          { id: 'login-default', label: t('透過瀏覽器登入 (Claude 訂閱)'), primary: true },
          { id: 'login-console', label: t('Console API 登入') },
          { id: 'login-sso', label: t('SSO 登入') },
          { id: 'login-terminal', label: t('終端機登入') },
          ...logout,
          { id: 'auth-refresh', label: t('重新檢查') }
        ]
      : c.provider === 'opencode'
        ? [
            { id: 'login-terminal', label: t('開啟登入精靈（終端機）'), primary: true },
            { id: 'logout-terminal', label: t('登出帳號（終端機）') },
            { id: 'auth-refresh', label: t('重新檢查狀態') }
          ]
        : [
            {
              id: 'login-default',
              label: c.provider === 'agy' ? t('透過瀏覽器登入 (Google OAuth)') : t('透過瀏覽器登入'),
              primary: true
            },
            { id: 'login-terminal', label: t('終端機登入') },
            ...logout,
            { id: 'auth-refresh', label: t('重新檢查') }
          ]

  const isOpencode = c.provider === 'opencode'
  setDrawer({
    chatKey: c.key,
    id: 'login',
    kind: 'info',
    title: isOpencode ? t('{0} 帳號與 Provider 連線', name) : t('{0} 帳號與登入', name),
    sub: isOpencode
      ? t('透過 /connect 或 /login 管理 OpenCode 驗證與自訂 Provider 連線')
      : st.loggedIn
        ? t('帳號已驗證，可直接對話')
        : t('尚未登入或授權已過期，請選擇登入方式'),
    body: { type: 'kv', rows, raw },
    copyText: st.raw,
    index: 0,
    actions
  })
}

export async function runLoginFlow(c: ChatViewState, mode?: string): Promise<void> {
  if (c.provider === 'opencode') {
    await api.openAuthTerminal('opencode', 'login', [], c.cwd)
    showToast(t('已在系統終端機開啟 OpenCode 登入精靈'))
    await openLoginDrawer(c)
    return
  }
  const name = providerName(c.provider)
  setDrawer({
    chatKey: c.key,
    id: 'login-running',
    kind: 'info',
    title: t('{0} 登入中…', name),
    sub: t('正在啟動瀏覽器登入流程，請在自動開啟的瀏覽器中完成驗證'),
    body: {
      type: 'note',
      text: t('瀏覽器驗證完成後，此視窗會自動更新登入狀態。\n若瀏覽器沒有自動開啟，可點擊下方「改用終端機登入」。')
    },
    index: 0,
    actions: [
      { id: 'login-terminal', label: t('改用終端機登入') },
      { id: 'cancel-login', label: t('取消登入') }
    ]
  })

  const res = await api.cliLogin(c.provider, mode, c.cwd)
  if (!stillOpen(c.key, 'login-running')) return

  if (res.code === 0) {
    void ensureCapabilities(c.provider, true)
    void detectClis(true)
    showToast(t('已成功登入 {0}', name))
    await openLoginDrawer(c)
    return
  }
  showOutput(c, 'login-result', t('{0} 登入結果', name), res.output || t('登入未完成（code {0}）', res.code), [
    { id: 'auth-refresh', label: t('重新檢查狀態'), primary: true },
    { id: 'login-terminal', label: t('改用終端機登入') }
  ])
}

export async function runLogoutFlow(c: ChatViewState): Promise<void> {
  const name = providerName(c.provider)
  const ok = await confirmDialog({
    title: t('確定要登出 {0}？', name),
    warn: t('登出後需要重新登入帳號才能繼續使用此 CLI。'),
    okLabel: t('登出')
  })
  if (!ok) return
  if (c.provider === 'opencode') {
    await api.openAuthTerminal('opencode', 'logout', [], c.cwd)
    showToast(t('已在系統終端機開啟 OpenCode 登出選單'))
    return
  }
  setDrawer({ chatKey: c.key, id: 'logout', kind: 'info', title: t('{0} 登出中…', providerName(c.provider)), loading: true, index: 0 })
  const res = await api.cliLogout(c.provider, c.cwd)
  if (!stillOpen(c.key, 'logout')) return
  showToast(res.code === 0 ? t('已登出 {0}', providerName(c.provider)) : t('登出失敗：{0}', res.output), res.code !== 0)
  await openLoginDrawer(c)
}

export async function openDoctorDrawer(c: ChatViewState): Promise<void> {
  showLoading(c, 'doctor', 'CLI Doctor', t('檢查 {0} 環境健康狀態中…', providerName(c.provider)))
  const res = await api.runCliCommand(c.provider, c.provider === 'claude' ? ['doctor'] : ['--version'], c.cwd)
  if (!stillOpen(c.key, 'doctor')) return
  let extra = ''
  if (c.provider === 'agy') {
    const u = await api.runCliCommand('agy', ['usage'], c.cwd)
    if (!stillOpen(c.key, 'doctor')) return
    extra = `\n\n--- Quota ---\n${u.output}`
  }
  showOutput(c, 'doctor', `${providerName(c.provider)} Doctor`, (res.output || 'OK') + extra, [
    { id: 'doctor-refresh', label: t('重新檢查'), primary: true },
    { id: 'copy', label: t('複製報告') }
  ])
}

export async function openAgentsDrawer(c: ChatViewState): Promise<void> {
  const name = providerName(c.provider)
  if (c.provider === 'opencode') {
    showLoading(c, 'agents', t('選擇代理（OpenCode）'), t('載入代理清單中…'))
    const agents = await api.listOpencodeAgents(c.cwd)
    if (!stillOpen(c.key, 'agents')) return
    const curMode = currentMode(getState(), c)
    const choices: PickerChoice[] = agents.map((a) => ({
      kind: 'agent',
      value: a.id,
      label: a.name,
      description: [a.source, a.description].filter(Boolean).join(' · '),
      active: curMode === a.id
    }))
    setDrawer({
      chatKey: c.key,
      id: 'agents',
      kind: 'picker',
      pickerKind: 'agent',
      title: t('選擇代理（OpenCode）'),
      sub: t('點選或按 Enter 切換本對話使用的代理'),
      choices,
      index: Math.max(0, choices.findIndex((x) => x.active))
    })
    return
  }
  if (!PROVIDERS[c.provider].supportsAgentsCmd) {
    setDrawer({
      chatKey: c.key,
      id: 'agents',
      kind: 'info',
      title: `${name} Agents`,
      sub: name,
      body: {
        type: 'note',
        text: t('{0} CLI 目前不提供獨立的 agents 清單指令。', name)
      },
      index: 0
    })
    return
  }
  showLoading(c, 'agents', 'Agents', t('讀取中…'))
  const res = await api.runCliCommand(c.provider, ['agents'], c.cwd)
  if (!stillOpen(c.key, 'agents')) return
  showOutput(c, 'agents', `${name} Agents`, res.output || t('目前沒有自訂或執行中的 Agents。'), [
    { id: 'copy', label: t('複製內容') }
  ])
}

export async function openSkillsDrawer(c: ChatViewState): Promise<void> {
  await ensureSkillsLoaded(c.key)
  if (getState().activeKey !== c.key) return
  const skills = (getChat(c.key)?.skills ?? []).filter(
    (s) => s.source === 'project' || s.source === 'user' || s.source === 'builtin'
  )
  if (skills.length === 0) {
    showToast(t('此專案與本機尚未發現任何自訂 Skills'))
    return
  }
  setDrawer({
    chatKey: c.key,
    id: 'skills',
    kind: 'picker',
    pickerKind: 'skill',
    title: t('技能（Skills）'),
    sub: t('{0} 個可用 Skill（點選或按 Enter 帶入輸入框）', skills.length),
    choices: skills.map((s) => ({
      kind: 'skill',
      value: s.name,
      label: `/${s.name}`,
      description: s.description || s.source
    })),
    index: 0
  })
}

export async function openChangelogDrawer(c: ChatViewState): Promise<void> {
  if (c.provider !== 'agy') {
    const st = getState().cliStatuses[c.provider]
    setDrawer({
      chatKey: c.key,
      id: 'changelog',
      kind: 'info',
      title: t('{0} 版本資訊', providerName(c.provider)),
      body: { type: 'pre', text: t('版本：{0}', st?.version || t('未知')) },
      index: 0,
      actions: [{ id: 'open-terminal', label: t('在終端機開啟') }]
    })
    return
  }
  showLoading(c, 'changelog', 'Antigravity Changelog', t('讀取更新紀錄中…'))
  const res = await api.runCliCommand('agy', ['changelog'], c.cwd)
  if (!stillOpen(c.key, 'changelog')) return
  const preview = res.output.split('\n').slice(0, 180).join('\n')
  showOutput(c, 'changelog', 'Antigravity Changelog', preview || t('無資料'), [{ id: 'copy', label: t('複製紀錄') }])
}

/** 把 Claude /context 的 Markdown 拆成總量、類別與其餘內容。 */
function parseClaudeContext(md: string): Extract<DrawerBody, { type: 'context' }> {
  const model = md.match(/\*\*Model:\*\*\s*(.+)/)?.[1]?.trim() ?? ''
  const tk = md.match(/\*\*Tokens:\*\*\s*(\S+)\s*\/\s*(\S+)\s*\((\d+(?:\.\d+)?)%\)/)
  const categories: { name: string; tokens: string; percent: number }[] = []
  const lines = md.split('\n')
  const start = lines.findIndex((l) => /^#+\s*Estimated usage by category/i.test(l))
  let end = start
  if (start >= 0) {
    for (end = start + 1; end < lines.length; end++) {
      const l = lines[end].trim()
      if (/^#+\s/.test(l)) break
      const m = l.match(/^\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*([\d.]+)%\s*\|$/)
      if (m) categories.push({ name: m[1], tokens: m[2], percent: Number(m[3]) })
    }
  }
  return {
    type: 'context',
    model,
    used: tk?.[1] ?? '',
    total: tk?.[2] ?? '',
    percent: tk ? Number(tk[3]) : undefined,
    categories,
    rest: start >= 0 ? lines.slice(end).join('\n').trim() : md
  }
}

/** Claude 的 /context：資料來自 Claude 本身（不寫入對話紀錄），用圖形顯示。 */
export async function openContextDrawer(c: ChatViewState): Promise<void> {
  const title = t('Context 用量')
  showLoading(c, 'context', title, t('讀取中…'))
  let md: string
  try {
    md = await api.claudeContext(c.sessionId || undefined, c.cwd || undefined)
  } catch (e) {
    if (stillOpen(c.key, 'context')) showOutput(c, 'context', title, String((e as Error).message), [])
    return
  }
  if (!stillOpen(c.key, 'context')) return
  setDrawer({
    chatKey: c.key,
    id: 'context',
    kind: 'info',
    title,
    sub: providerName(c.provider),
    body: parseClaudeContext(md),
    copyText: md,
    index: 0,
    actions: [{ id: 'copy', label: t('複製內容') }]
  })
}

/** Codex 的 /diff：工作目錄的 git 變更。 */
export async function openDiffDrawer(c: ChatViewState): Promise<void> {
  const title = 'Git diff'
  showLoading(c, 'diff', title, t('讀取中…'))
  const text = await api.gitDiff(c.cwd || '')
  if (!stillOpen(c.key, 'diff')) return
  showOutput(c, 'diff', title, text, [{ id: 'copy', label: t('複製內容') }])
}

/** /config：各 CLI 的設定面板，改了立即寫入該 CLI 的設定。 */
async function openSettingsDrawer(c: ChatViewState): Promise<void> {
  const title = t('{0} 設定', providerName(c.provider))
  showLoading(c, 'config', title, t('讀取中…'))
  let items: Awaited<ReturnType<typeof api.getCliSettings>>
  try {
    items = await api.getCliSettings(c.provider)
  } catch (e) {
    if (stillOpen(c.key, 'config')) showOutput(c, 'config', title, String((e as Error).message), [])
    return
  }
  if (!stillOpen(c.key, 'config')) return
  setDrawer({
    chatKey: c.key,
    id: 'config',
    kind: 'info',
    title,
    sub: c.provider === 'claude' ? t('改了會直接寫入 Claude 的設定，與在終端機用 /config 相同') : t('改了會直接寫入 {0} 的設定檔', providerName(c.provider)),
    body: { type: 'settings', provider: c.provider, items },
    index: 0,
    actions: [{ id: 'config-file', label: t('檢視設定檔') }]
  })
}

/** 設定面板裡改了一個值（空字串表示移除設定、回到預設）。 */
export async function setSettingValue(provider: ProviderId, key: string, value: string): Promise<boolean> {
  const setSaving = (saving?: string) =>
    mutate((s) => {
      if (s.drawer?.body?.type === 'settings') s.drawer.body.saving = saving
    })
  setSaving(key)
  try {
    const msg = await api.setCliSetting(provider, key, value)
    mutate((s) => {
      const b = s.drawer?.body
      if (b?.type !== 'settings') return
      const item = b.items.find((x) => x.key === key)
      if (item) item.value = value || undefined
    })
    void ensureCapabilities(provider, true, selectActiveChat(getState())?.cwd)
    showToast(msg || t('已更新設定'))
    return true
  } catch (e) {
    showToast(t('設定失敗：{0}', (e as Error).message), true)
    return false
  } finally {
    setSaving(undefined)
  }
}

export async function openConfigDrawer(c: ChatViewState, arg = ''): Promise<void> {
  if (c.provider === 'claude' && /^[A-Za-z][\w]*=.+$/.test(arg)) {
    const eq = arg.indexOf('=')
    const k = arg.slice(0, eq).trim()
    const v = arg.slice(eq + 1).trim()
    try {
      const msg = await api.setCliSetting('claude', k, v)
      void ensureCapabilities('claude', true, c.cwd)
      showToast(msg || t('已更新 {0}', k))
    } catch (e) {
      showToast(t('設定失敗：{0}', (e as Error).message), true)
    }
    return
  }
  if (arg !== 'file') return openSettingsDrawer(c)
  const title = t('{0} 設定檔', providerName(c.provider))
  showLoading(c, 'config', title, t('讀取中…'))
  const cfg = await api.readCliConfig(c.provider)
  if (!stillOpen(c.key, 'config')) return
  setDrawer({
    chatKey: c.key,
    id: 'config',
    kind: 'info',
    title,
    sub: cfg.path,
    body: { type: 'pre', text: cfg.exists ? cfg.content : t('尚未建立設定檔') },
    copyText: cfg.content,
    configPath: cfg.path,
    index: 0,
    actions: [
      ...(cfg.exists ? [{ id: 'open-config', label: t('開啟檔案'), primary: true }] : []),
      { id: 'reveal-config', label: t('開啟檔案所在資料夾'), primary: !cfg.exists },
      { id: 'copy', label: t('複製內容') }
    ]
  })
}

export function openTerminalOnlyDrawer(c: ChatViewState, cmdName: string, desc: string): void {
  setDrawer({
    chatKey: c.key,
    id: 'terminal-only',
    kind: 'info',
    title: `/${cmdName}`,
    sub: providerName(c.provider),
    body: {
      type: 'note',
      text: t('「/{0}」屬於終端機專屬功能（{1}），請在系統原生終端機中使用。', cmdName, t(desc))
    },
    index: 0,
    actions: [{ id: 'open-terminal', label: t('在系統終端機開啟'), primary: true }]
  })
}

export async function openResumeDrawer(c: ChatViewState, arg = ''): Promise<void> {
  if (!getState().loaded[c.provider]) {
    showLoading(c, 'resume', t('切換對話'), t('載入對話清單中…'))
    await refresh(c.provider, true)
    if (!stillOpen(c.key, 'resume')) return
  }
  const list = getState().sessions[c.provider]
  if (arg) {
    const q = arg.toLowerCase()
    const hit =
      list.find((x) => x.id === arg || x.id.toLowerCase().startsWith(q)) ??
      list.find((x) => x.title.toLowerCase().includes(q))
    if (hit) {
      closeDrawer()
      openSession(hit)
      showToast(t('已切換至：{0}', hit.title))
    } else {
      showToast(t('找不到符合「{0}」的對話', arg), true)
    }
    return
  }
  if (list.length === 0) {
    closeDrawer()
    showToast(t('目前沒有可接續的 {0} 對話', providerName(c.provider)), true)
    return
  }
  const choices: PickerChoice[] = list.slice(0, 30).map((s) => ({
    kind: 'session',
    value: s.id,
    label: s.title,
    description: [s.cwd ? shortPath(s.cwd) : '', relTime(s.updatedAt)].filter(Boolean).join(' · '),
    active: c.sessionId === s.id
  }))
  const activeIdx = choices.findIndex((ch) => ch.active)
  setDrawer({
    chatKey: c.key,
    id: 'resume',
    kind: 'picker',
    pickerKind: 'session',
    title: t('切換對話'),
    sub: t('{0} · 最近 {1} 筆對話', providerName(c.provider), choices.length),
    choices,
    index: Math.max(0, activeIdx)
  })
}

export async function openThinkingDrawer(c: ChatViewState, arg = ''): Promise<void> {
  const clean = arg.trim().toLowerCase()
  if (clean === 'on' || clean === 'true' || clean === 'off' || clean === 'false') {
    const val = clean === 'on' || clean === 'true' ? 'true' : 'false'
    try {
      await api.setCliSetting('agy', 'showThinking', val)
      showToast(val === 'true' ? t('已開啟顯示思考過程') : t('已關閉顯示思考過程'))
    } catch (e) {
      showToast(t('設定失敗：{0}', (e as Error).message), true)
    }
    return
  }
  showLoading(c, 'thinking', t('顯示思考過程'), t('讀取中…'))
  let current: string | undefined
  try {
    const items = await api.getCliSettings('agy')
    current = items.find((x) => x.key === 'showThinking')?.value
  } catch {
    /* 使用未設定狀態 */
  }
  if (!stillOpen(c.key, 'thinking')) return
  setDrawer({
    chatKey: c.key,
    id: 'thinking',
    kind: 'picker',
    pickerKind: 'toggle',
    toggleKey: 'showThinking',
    title: t('顯示思考過程'),
    sub: 'Antigravity · showThinking',
    choices: [
      { kind: 'toggle', value: 'true', label: 'on', description: t('顯示模型思考過程'), active: current === 'true' },
      { kind: 'toggle', value: 'false', label: 'off', description: t('隱藏模型思考過程'), active: current === 'false' }
    ],
    index: current === 'false' ? 1 : 0
  })
}

export async function openOutputStyleDrawer(c: ChatViewState, arg = ''): Promise<void> {
  if (arg) {
    try {
      await api.setCliSetting('claude', 'outputStyle', arg)
      showToast(t('已切換回覆風格：{0}', arg))
    } catch (e) {
      showToast(t('設定失敗：{0}', (e as Error).message), true)
    }
    return
  }
  showLoading(c, 'output-style', t('回覆風格'), t('讀取中…'))
  const { current, styles } = await api.listClaudeOutputStyles(c.cwd)
  if (!stillOpen(c.key, 'output-style')) return
  const activeStyle = current || 'default'
  const choices: PickerChoice[] = styles.map((s) => ({
    kind: 'output-style',
    value: s.id,
    label: s.name,
    description: s.description,
    active: activeStyle.toLowerCase() === s.id.toLowerCase()
  }))
  const activeIdx = choices.findIndex((ch) => ch.active)
  setDrawer({
    chatKey: c.key,
    id: 'output-style',
    kind: 'picker',
    pickerKind: 'output-style',
    title: t('回覆風格'),
    sub: 'Claude Code · outputStyle',
    choices,
    index: Math.max(0, activeIdx)
  })
}

export async function openHelpDrawer(c: ChatViewState): Promise<void> {
  await ensureSkillsLoaded(c.key)
  if (getState().activeKey !== c.key) return
  const cmds = (getChat(c.key)?.skills ?? []).filter(
    (s) => s.source === 'command' || s.source === 'app' || s.source === 'terminal'
  )
  setDrawer({
    chatKey: c.key,
    id: 'help',
    kind: 'picker',
    pickerKind: 'help',
    title: t('{0} 指令一覽', providerName(c.provider)),
    sub: t('點選或按 Enter 執行 · 拖曳檔案可自動貼上路徑 · 點擊網址直接開啟'),
    choices: cmds.map((s) => ({
      kind: 'help',
      value: s.name,
      label: `/${s.name}${s.argsHint ? ` ${s.argsHint}` : ''}`,
      description: s.description
    })),
    index: 0
  })
}

export async function openRewindDrawer(
  c: ChatViewState,
  action: 'claude-rewind' | 'opencode-undo' = 'claude-rewind'
): Promise<void> {
  if (c.sessionId) {
    const needsSync =
      action === 'claude-rewind'
        ? c.messages.some((m) => !m.checkpointId)
        : c.messages.some((m) => m.role === 'user' && /^u-\d+$/.test(m.id))
    if (needsSync) {
      showLoading(c, 'rewind', t('回溯對話'), t('讀取訊息檢查點中…'))
      await reloadChatTranscript(c.key)
      if (!stillOpen(c.key, 'rewind')) return
      c = getChat(c.key) ?? c
    }
  }

  const userEntries = c.messages
    .map((m, idx) => ({ m, idx }))
    .filter((x) => x.m.role === 'user')
  if (userEntries.length === 0) {
    closeDrawer()
    showToast(t('目前對話沒有可回溯的使用者訊息'), true)
    return
  }

  const choices: PickerChoice[] = [...userEntries].reverse().map((x, revIdx) => {
    const num = userEntries.length - revIdx
    const preview = (x.m.text || t('（圖片）')).replace(/\s+/g, ' ').trim()
    const short = preview.length > 64 ? preview.slice(0, 63) + '…' : preview
    return {
      kind: 'message',
      value: String(x.idx),
      label: `#${num} ${short}`,
      description: x.m.timestamp ? relTime(x.m.timestamp) : undefined
    }
  })

  setDrawer({
    chatKey: c.key,
    id: 'rewind',
    kind: 'picker',
    pickerKind: 'message',
    messageAction: action,
    title: action === 'opencode-undo' ? t('選擇要復原的訊息') : t('回溯對話（/rewind）'),
    sub:
      action === 'opencode-undo'
        ? t('選一則訊息，將對話與檔案復原至該訊息之前')
        : t('選一則訊息，建立該點之前的回溯對話並帶回輸入框（不修改磁碟檔案）'),
    choices,
    index: 0,
    actions:
      action === 'claude-rewind'
        ? [{ id: 'open-terminal', label: t('在終端機開 /rewind（含檔案還原）') }]
        : undefined
  })
}

export function openExtraDirsDrawer(c: ChatViewState): void {
  const choices: PickerChoice[] = [
    {
      kind: 'extra-dir',
      value: '__add__',
      label: t('＋ 加入資料夾…'),
      description: t('開啟資料夾選擇器，為本對話新增可存取的額外目錄')
    },
    ...c.extraDirs.map((dir) => ({
      kind: 'extra-dir' as const,
      value: dir,
      label: shortPath(dir),
      description: t('點擊或按 Enter 移除此目錄 · {0}', dir)
    }))
  ]
  setDrawer({
    chatKey: c.key,
    id: 'add-dir',
    kind: 'picker',
    pickerKind: 'extra-dir',
    title: t('附加工作目錄（/add-dir）'),
    sub:
      c.extraDirs.length > 0
        ? t('目前已附加 {0} 個目錄，每輪對話都會帶入', c.extraDirs.length)
        : t('尚未附加額外目錄'),
    choices,
    index: 0
  })
}

export async function openSideQuestionDrawer(c: ChatViewState, prompt: string): Promise<void> {
  showLoading(c, 'btw', t('旁支提問（不寫入對話紀錄）'), prompt)
  try {
    const cap = getState().capabilities[c.provider]
    const sideModel =
      c.model ||
      ((c.provider === 'claude' || c.provider === 'codex') && cap?.configuredModel && cap.defaultModelId
        ? cap.defaultModelId
        : undefined)
    const activeOpt = findCurrentModelOption(cap, c.model)
    const sideEffort = c.effort && activeOpt?.efforts?.includes(c.effort) ? c.effort : undefined
    const res = await api.askSideQuestion({
      provider: c.provider,
      prompt,
      sessionId: c.sessionId,
      cwd: c.cwd,
      model: sideModel,
      effort: sideEffort,
      extraDirs: c.extraDirs.length ? c.extraDirs : undefined
    })
    if (!stillOpen(c.key, 'btw')) return
    setDrawer({
      chatKey: c.key,
      id: 'btw',
      kind: 'info',
      title: t('旁支回覆（/btw）'),
      sub: t('{0} · 未寫入主對話紀錄', providerName(c.provider)),
      body: { type: 'markdown', text: res.text, prompt },
      copyText: res.text,
      index: 0,
      actions: [{ id: 'copy', label: t('複製答案'), primary: true }]
    })
  } catch (e) {
    if (!stillOpen(c.key, 'btw')) return
    showOutput(c, 'btw', t('旁支提問失敗'), (e as Error).message, [])
  }
}

// ---------------------------------------------------------------- 階段 3 & 4 面板
export async function openPermissionsDrawer(c: ChatViewState, arg = ''): Promise<void> {
  if (c.provider !== 'claude' && c.provider !== 'agy') return
  const clean = arg.trim()
  if (clean) {
    const m = clean.match(/^(allow|ask|deny)\s+([\s\S]+)$/i)
    if (!m) {
      showToast(t('用法：/permissions [allow|ask|deny <規則>]'), true)
      return
    }
    const bucket = m[1].toLowerCase() as 'allow' | 'ask' | 'deny'
    const rule = m[2].trim()
    try {
      await api.addPermissionRule(c.provider, 'user', bucket, rule, c.cwd)
      showToast(t('已新增權限規則：{0} ({1})', rule, bucket))
    } catch (e) {
      showToast(t('新增失敗：{0}', (e as Error).message), true)
    }
    return
  }

  showLoading(c, 'permissions', t('權限規則（/permissions）'), t('讀取設定中…'))
  const rules = await api.listPermissions(c.provider, c.cwd)
  if (!stillOpen(c.key, 'permissions')) return
  if (rules.length === 0) {
    showOutput(
      c,
      'permissions',
      t('權限規則（/permissions）'),
      t('目前沒有自訂權限規則。\n\n新增方式：/permissions allow|ask|deny <規則>（例如：/permissions allow Bash(git status:*)）'),
      [{ id: 'perm-refresh', label: t('重新整理') }]
    )
    return
  }
  const choices: PickerChoice[] = rules.map((r, idx) => ({
    kind: 'permission',
    value: String(idx),
    label: `[${r.bucket}] ${r.rule}`,
    description: `${r.scope} · ${shortPath(r.filePath)} · ${t('點選或按 Enter 移除')}`
  }))
  setDrawer({
    chatKey: c.key,
    id: 'permissions',
    kind: 'picker',
    pickerKind: 'permission',
    title: t('權限規則（/permissions）'),
    sub: t('{0} · 共 {1} 條規則（可用 /permissions allow|ask|deny <規則> 新增）', providerName(c.provider), rules.length),
    choices,
    permRules: rules,
    index: 0,
    actions: [{ id: 'perm-refresh', label: t('重新整理') }]
  })
}

export async function openHooksDrawer(c: ChatViewState): Promise<void> {
  showLoading(c, 'hooks', 'Hooks', t('讀取 Hooks 設定中…'))
  try {
    const groups = await api.listHooks(c.provider, c.cwd, c.sessionId)
    if (!stillOpen(c.key, 'hooks')) return
    setDrawer({
      chatKey: c.key,
      id: 'hooks',
      kind: 'info',
      title: `${providerName(c.provider)} Hooks`,
      sub: t('唯讀清單 · 依生命週期事件分組'),
      body: {
        type: 'groups',
        emptyText: t('目前沒有設定任何 Hooks。'),
        groups: groups.map((g) => ({
          title: g.event,
          items: g.items.map((it) => ({
            label: [it.name, it.matcher ? `(${it.matcher})` : '', it.enabled === false ? `[${t('停用')}]` : '']
              .filter(Boolean)
              .join(' '),
            detail: `${it.command} · ${it.source}`,
            filePath: it.filePath
          }))
        }))
      },
      index: 0,
      actions: [{ id: 'hooks-refresh', label: t('重新整理') }]
    })
  } catch (e) {
    if (!stillOpen(c.key, 'hooks')) return
    showOutput(c, 'hooks', 'Hooks', (e as Error).message, [])
  }
}

export async function openMemoryDrawer(c: ChatViewState): Promise<void> {
  showLoading(c, 'memory', t('記憶與指引檔（/memory）'), t('掃描中…'))
  const list = await api.listClaudeMemories(c.cwd)
  if (!stillOpen(c.key, 'memory')) return
  setDrawer({
    chatKey: c.key,
    id: 'memory',
    kind: 'picker',
    pickerKind: 'memory',
    title: t('記憶與指引檔（/memory）'),
    sub: t('選擇檔案或資料夾以系統預設程式開啟（不存在時自動建立）'),
    choices: list.map((m, idx) => ({
      kind: 'memory',
      value: String(idx),
      label: m.label,
      description: `${m.scope} · ${m.exists ? t('已存在') : t('尚未建立（點選建立）')} · ${shortPath(m.path)}`,
      active: m.exists
    })),
    memoryFiles: list,
    index: 0
  })
}

export async function openMemoriesDrawer(c: ChatViewState): Promise<void> {
  showLoading(c, 'memories', t('Codex 記憶與指引設定'), t('讀取中…'))
  try {
    const all = await api.getCliSettings('codex')
    if (!stillOpen(c.key, 'memories')) return
    const memKeys = new Set(['instructions', 'compact_prompt', 'developer_instructions', 'model_reasoning_summary'])
    const items = all.filter((x) => memKeys.has(x.key))
    setDrawer({
      chatKey: c.key,
      id: 'memories',
      kind: 'info',
      title: t('Codex 記憶與指引設定'),
      sub: t('改了會直接寫入 Codex config.toml'),
      body: { type: 'settings', provider: 'codex', items },
      index: 0,
      actions: [{ id: 'config-file', label: t('檢視設定檔') }]
    })
  } catch (e) {
    if (!stillOpen(c.key, 'memories')) return
    showOutput(c, 'memories', t('Codex 記憶與指引設定'), (e as Error).message, [])
  }
}

export async function openSandboxDrawer(c: ChatViewState, arg = ''): Promise<void> {
  const clean = arg.trim().toLowerCase()
  if (clean === 'on' || clean === 'true' || clean === 'off' || clean === 'false') {
    const enabled = clean === 'on' || clean === 'true'
    try {
      await api.setClaudeToggle('sandbox', enabled)
      showToast(enabled ? t('已開啟 Claude 命令沙盒') : t('已關閉 Claude 命令沙盒'))
    } catch (e) {
      showToast(t('設定失敗：{0}', (e as Error).message), true)
    }
    return
  }
  showLoading(c, 'sandbox', t('命令沙盒（/sandbox）'), t('讀取中…'))
  const cur = await api.getClaudeToggle('sandbox')
  if (!stillOpen(c.key, 'sandbox')) return
  setDrawer({
    chatKey: c.key,
    id: 'sandbox',
    kind: 'picker',
    pickerKind: 'toggle',
    toggleKey: 'sandbox',
    toggleMode: 'claude-sandbox',
    title: t('命令沙盒（/sandbox）'),
    sub: 'Claude Code · settings.json (sandbox.enabled)',
    choices: [
      { kind: 'toggle', value: 'true', label: 'on', description: t('啟用命令沙盒保護'), active: cur },
      { kind: 'toggle', value: 'false', label: 'off', description: t('停用命令沙盒保護'), active: !cur }
    ],
    index: cur ? 0 : 1
  })
}

export async function openFastDrawer(c: ChatViewState, arg = ''): Promise<void> {
  const clean = arg.trim().toLowerCase()
  if (clean === 'on' || clean === 'true' || clean === 'off' || clean === 'false') {
    const enabled = clean === 'on' || clean === 'true'
    try {
      if (c.provider === 'claude') await api.setClaudeToggle('fast', enabled)
      else await api.setCliSetting('codex', 'service_tier', enabled ? 'fast' : '')
      showToast(enabled ? t('已開啟快速模式') : t('已關閉快速模式'))
    } catch (e) {
      showToast(t('設定失敗：{0}', (e as Error).message), true)
    }
    return
  }
  showLoading(c, 'fast', t('快速模式（/fast）'), t('讀取中…'))
  let cur = false
  if (c.provider === 'claude') {
    cur = await api.getClaudeToggle('fast')
  } else {
    const items = await api.getCliSettings('codex').catch(() => [])
    cur = items.find((x) => x.key === 'service_tier')?.value === 'fast'
  }
  if (!stillOpen(c.key, 'fast')) return
  setDrawer({
    chatKey: c.key,
    id: 'fast',
    kind: 'picker',
    pickerKind: 'toggle',
    toggleKey: 'fast',
    toggleMode: c.provider === 'claude' ? 'claude-fast' : 'codex-fast',
    title: t('快速模式（/fast）'),
    sub: c.provider === 'claude' ? 'Claude Code · fastMode' : 'Codex · service_tier',
    choices: [
      { kind: 'toggle', value: 'true', label: 'on', description: t('啟用快速輸出模式'), active: cur },
      { kind: 'toggle', value: 'false', label: 'off', description: t('使用標準速度'), active: !cur }
    ],
    index: cur ? 0 : 1
  })
}

export async function openImportDrawer(c: ChatViewState, arg = ''): Promise<void> {
  if (c.provider === 'codex') {
    showLoading(c, 'import', t('匯入外部設定（/import）'), t('偵測可匯入項目中…'))
    try {
      const candidates = await api.codexImportDetect(c.cwd)
      if (!stillOpen(c.key, 'import')) return
      if (candidates.length === 0) {
        showOutput(c, 'import', t('匯入外部設定（/import）'), t('未偵測到可匯入的外部代理設定。'), [])
        return
      }
      setDrawer({
        chatKey: c.key,
        id: 'import',
        kind: 'info',
        title: t('匯入外部設定（/import）'),
        sub: t('共偵測到 {0} 項設定，確認後將匯入 Codex', candidates.length),
        body: {
          type: 'groups',
          groups: [
            {
              title: t('可匯入項目'),
              items: candidates.map((it) => ({
                label: it.itemType,
                detail: [it.description, it.cwd ? shortPath(it.cwd) : ''].filter(Boolean).join(' · ')
              }))
            }
          ]
        },
        codexImportItems: candidates,
        index: 0,
        actions: [{ id: 'codex-import-confirm', label: t('確認匯入'), primary: true }]
      })
    } catch (e) {
      if (!stillOpen(c.key, 'import')) return
      showOutput(c, 'import', t('匯入外部設定（/import）'), (e as Error).message, [])
    }
    return
  }

  showLoading(c, 'import', t('匯入外部設定（/import）'), t('執行預覽檢查中…'))
  try {
    const res = await api.runClaudeImport(arg || undefined, undefined, c.cwd)
    if (!stillOpen(c.key, 'import')) return
    setDrawer({
      chatKey: c.key,
      id: 'import',
      kind: 'info',
      title: t('匯入外部設定（/import）'),
      sub: arg ? `claude import --dry-run ${arg}` : 'claude import --dry-run',
      body: { type: 'pre', text: res.output || t('（無輸出）') },
      copyText: res.output,
      importDigest: res.yesDigest,
      importSource: arg || undefined,
      index: 0,
      actions: res.yesDigest
        ? [{ id: 'claude-import-confirm', label: t('確認匯入'), primary: true }, { id: 'copy', label: t('複製輸出') }]
        : [{ id: 'copy', label: t('複製輸出') }]
    })
  } catch (e) {
    if (!stillOpen(c.key, 'import')) return
    showOutput(c, 'import', t('匯入外部設定（/import）'), (e as Error).message, [])
  }
}

export async function openExperimentalDrawer(c: ChatViewState): Promise<void> {
  showLoading(c, 'experimental', t('實驗性功能（/experimental）'), t('載入功能清單中…'))
  try {
    const list = await api.codexExperimentalList(c.sessionId)
    if (!stillOpen(c.key, 'experimental')) return
    if (list.length === 0) {
      showOutput(c, 'experimental', t('實驗性功能（/experimental）'), t('目前沒有可用的實驗性功能旗標。'), [])
      return
    }
    setDrawer({
      chatKey: c.key,
      id: 'experimental',
      kind: 'picker',
      pickerKind: 'experimental',
      title: t('實驗性功能（/experimental）'),
      sub: t('點選或按 Enter 切換開關'),
      choices: list.map((f) => ({
        kind: 'experimental',
        value: f.name,
        label: `${f.enabled ? '✔' : '○'} ${f.displayName || f.name}`,
        description: [f.stage, f.description].filter(Boolean).join(' · '),
        active: f.enabled
      })),
      expFeatures: list,
      index: 0
    })
  } catch (e) {
    if (!stillOpen(c.key, 'experimental')) return
    showOutput(c, 'experimental', t('實驗性功能（/experimental）'), (e as Error).message, [])
  }
}

export function openReviewDrawer(c: ChatViewState): void {
  const choices: PickerChoice[] = [
    {
      kind: 'review',
      value: 'uncommitted',
      label: t('審查未 commit 的變更'),
      description: t('檢查目前工作區已暫存、未暫存與未追蹤檔案')
    },
    {
      kind: 'review',
      value: 'base:main',
      label: t('與 main 分支比較'),
      description: t('審查目前分支相對於 main 的變更')
    },
    {
      kind: 'review',
      value: 'base:master',
      label: t('與 master 分支比較'),
      description: t('審查目前分支相對於 master 的變更')
    },
    {
      kind: 'review',
      value: 'custom-prompt',
      label: t('自訂審查指示…'),
      description: t('在輸入框填入 /review <審查重點> 後送出')
    }
  ]
  setDrawer({
    chatKey: c.key,
    id: 'review',
    kind: 'picker',
    pickerKind: 'review',
    title: t('程式碼審查（/review）'),
    sub: t('選擇 Codex 要審查的範圍'),
    choices,
    index: 0
  })
}

export async function openAppsDrawer(c: ChatViewState): Promise<void> {
  showLoading(c, 'apps', t('連接器（/apps）'), t('載入連接器清單中（首次查詢可能需要數十秒）…'))
  try {
    const apps = await api.codexAppsList(c.sessionId)
    if (!stillOpen(c.key, 'apps')) return
    if (apps.length === 0) {
      showOutput(c, 'apps', t('連接器（/apps）'), t('目前沒有可用的連接器或外掛 App。'), [])
      return
    }
    const MAX_APPS = 200
    const shown = apps.slice(0, MAX_APPS)
    setDrawer({
      chatKey: c.key,
      id: 'apps',
      kind: 'picker',
      pickerKind: 'app',
      title: t('連接器（/apps）'),
      sub:
        apps.length > shown.length
          ? t('顯示前 {0} 項（共 {1} 項）；點選或按 Enter 插入輸入框', shown.length, apps.length)
          : t('點選或按 Enter 將連接器插入輸入框'),
      choices: shown.map((a) => ({
        kind: 'app',
        value: a.id,
        label: `${a.isEnabled ? '✔' : '○'} ${a.name}`,
        description: a.description,
        active: a.isAccessible
      })),
      index: 0
    })
  } catch (e) {
    if (!stillOpen(c.key, 'apps')) return
    showOutput(c, 'apps', t('連接器（/apps）'), (e as Error).message, [])
  }
}

export async function openDebugConfigDrawer(c: ChatViewState): Promise<void> {
  showLoading(c, 'debug-config', t('設定來源除錯（/debug-config）'), t('讀取各層設定中…'))
  try {
    const groups = await api.codexDebugConfig(c.cwd)
    if (!stillOpen(c.key, 'debug-config')) return
    setDrawer({
      chatKey: c.key,
      id: 'debug-config',
      kind: 'info',
      title: t('設定來源除錯（/debug-config）'),
      sub: t('顯示各層級 config.toml 來源與合併後生效結果'),
      body: {
        type: 'groups',
        emptyText: t('無設定資料'),
        groups: groups.map((g) => ({
          title: g.event,
          items: g.items.map((it) => ({
            label: it.name,
            detail: it.command,
            filePath: it.filePath
          }))
        }))
      },
      index: 0
    })
  } catch (e) {
    if (!stillOpen(c.key, 'debug-config')) return
    showOutput(c, 'debug-config', t('設定來源除錯（/debug-config）'), (e as Error).message, [])
  }
}

export async function openWarningsDrawer(c: ChatViewState): Promise<void> {
  showLoading(c, 'warnings', t('Codex 警告訊息（/warnings）'), t('讀取中…'))
  const list = await api.codexWarnings()
  if (!stillOpen(c.key, 'warnings')) return
  setDrawer({
    chatKey: c.key,
    id: 'warnings',
    kind: 'info',
    title: t('Codex 警告訊息（/warnings）'),
    sub: t('目前 app-server 工作階段收集到的系統與設定警告'),
    body: {
      type: 'groups',
      emptyText: t('目前沒有任何警告訊息。'),
      groups:
        list.length > 0
          ? [
              {
                title: t('最近警告（共 {0} 筆）', list.length),
                items: list.map((w) => ({
                  label: relTime(w.at),
                  detail: w.message
                }))
              }
            ]
          : []
    },
    index: 0
  })
}

export function openFeedbackDrawer(c: ChatViewState, arg = ''): void {
  const reason = arg.trim()
  setDrawer({
    chatKey: c.key,
    id: 'feedback',
    kind: 'picker',
    pickerKind: 'feedback',
    title: t('送出意見回饋（/feedback）'),
    sub: reason ? t('附帶說明：{0}', reason) : t('請選擇問題分類後送出（不含本機 logs）'),
    feedbackPrompt: reason,
    choices: [
      { kind: 'feedback', value: 'bug', label: t('功能異常 / Bug'), description: t('回報錯誤行為或異常') },
      { kind: 'feedback', value: 'bad_result', label: t('回覆品質不佳'), description: t('模型輸出不符合預期') },
      { kind: 'feedback', value: 'safety', label: t('安全性疑慮'), description: t('回報潛在風險') },
      { kind: 'feedback', value: 'other', label: t('其他建議'), description: t('一般使用意見') }
    ],
    index: 0
  })
}

export async function openSubagentsDrawer(c: ChatViewState): Promise<void> {
  showLoading(c, 'subagents', t('關聯對話與子代理（/subagents）'), t('載入清單中…'))
  try {
    const threads = await api.codexListThreads(25)
    if (!stillOpen(c.key, 'subagents')) return
    if (threads.length === 0) {
      showOutput(c, 'subagents', t('關聯對話與子代理（/subagents）'), t('目前沒有可切換的 Codex 對話。'), [])
      return
    }
    setDrawer({
      chatKey: c.key,
      id: 'subagents',
      kind: 'picker',
      pickerKind: 'session',
      title: t('關聯對話與子代理（/subagents）'),
      sub: t('點選或按 Enter 切換到該 thread'),
      subagentThreads: threads,
      choices: threads.map((th) => ({
        kind: 'session',
        value: th.id,
        label: th.title,
        description: [th.cwd ? shortPath(th.cwd) : '', th.updatedAt ? relTime(th.updatedAt) : ''].filter(Boolean).join(' · '),
        active: c.sessionId === th.id
      })),
      index: Math.max(0, threads.findIndex((th) => th.id === c.sessionId))
    })
  } catch (e) {
    if (!stillOpen(c.key, 'subagents')) return
    showOutput(c, 'subagents', t('關聯對話與子代理（/subagents）'), (e as Error).message, [])
  }
}
