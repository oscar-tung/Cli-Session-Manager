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
  rememberOption,
  showToast,
  updateChat,
  type ChatViewState,
  type DrawerBody,
  type DrawerState
} from '../store'
import { ensureCapabilities } from './capabilities'
import { ensureSkillsLoaded } from './chat'
import { detectClis } from './sessions'
import { t } from '../../../shared/i18n'

export function setDrawer(state: DrawerState): void {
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
  if (!val) return cap?.defaultModel ? `Default (${cap.defaultModel})` : 'Default'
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
    d.orchestrator = sel
  })
  rememberOption('model', c.provider, 'orchestrator')
  localStorage.setItem('opt:orch:agy', JSON.stringify(sel))
  closeDrawer()
  showToast(t('已切換 Orchestrator：{0}', formatOrchSummary(getState().capabilities[c.provider], sel, true)))
}

// ---------------------------------------------------------------- model / mode / effort
export async function openModelDrawer(c: ChatViewState): Promise<void> {
  const cap = await ensureCapabilities(c.provider, true, c.cwd)
  c = getChat(c.key) ?? c
  const choices: PickerChoice[] = [
    {
      kind: 'model',
      value: '',
      label: 'Default (recommended)',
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
    title: 'Select model',
    sub: t('{0} · 適用於目前及後續對話（共 {1} 個可用模型）', providerName(c.provider), cap.models.length),
    choices,
    index: Math.max(0, activeIdx),
    orchDraft: cap.orchestrator ? resolveOrchSelection(cap, c.orchestrator) : undefined,
    orchField: 0,
    actions: [{ id: 'model-refresh', label: t('重新整理清單') }]
  })
}

export async function openModeDrawer(c: ChatViewState): Promise<void> {
  const cap = await ensureCapabilities(c.provider, true, c.cwd)
  c = getChat(c.key) ?? c
  const curMode = currentMode(getState(), c)
  const choices: PickerChoice[] = cap.modes.map((x) => ({
    kind: 'mode',
    value: x.id,
    label: x.id,
    description: x.description,
    active: curMode === x.id
  }))
  setDrawer({
    chatKey: c.key,
    id: 'mode',
    kind: 'picker',
    pickerKind: 'mode',
    title: 'Select mode',
    sub: t('目前：{0}（僅套用於本對話，新對話自動同步 CLI 預設）', curMode),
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
  const activeModel = findCurrentModelOption(cap, c.model)
  const efforts = activeModel?.efforts
  const sub = `${providerName(c.provider)} · ${activeModel?.name || modelLabel(c, c.model)}`
  if (!efforts || efforts.length === 0) {
    setDrawer({
      chatKey: c.key,
      id: 'effort',
      kind: 'info',
      title: 'Effort level',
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
      label: 'Default',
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
    title: 'Select effort level',
    sub: `Model: ${activeModel?.name || modelLabel(c, c.model)}`,
    choices,
    index: Math.max(0, choices.findIndex((ch) => ch.active))
  })
}

// ---------------------------------------------------------------- MCP 與 plugins
export function mcpStatusGlyph(s: McpServerInfo): string {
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
    title: 'Manage MCP servers',
    sub: `${servers.length} server${servers.length === 1 ? '' : 's'} · ${providerName(c.provider)}`,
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
  if (p !== 'agy') actions.push({ value: 'get', label: 'View details', description: t('查看設定並重新檢查連線') })
  if (p === 'agy' || p === 'codex') {
    if (server.status === 'disabled') actions.push({ value: 'enable', label: 'Enable', description: t('啟用') })
    else if (p === 'agy') actions.push({ value: 'disable', label: 'Disable', description: t('停用') })
  }
  if (p !== 'agy' && (isRemote || server.name.startsWith('claude.ai'))) {
    actions.push({ value: 'login', label: 'Authenticate', description: t('登入驗證（會開啟瀏覽器）') })
    actions.push({ value: 'logout', label: 'Clear authentication', description: t('清除已儲存的驗證') })
  }
  actions.push({ value: 'remove', label: 'Remove', description: t('移除此 MCP server') })
  actions.push({ value: 'back', label: 'Back', description: t('回到清單') })
  setDrawer({
    chatKey: c.key,
    id: 'mcp',
    kind: 'picker',
    pickerKind: 'mcp-action',
    title: server.name,
    sub: [server.statusText || server.status, server.type ? `Type: ${server.type}` : '', server.target]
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
  showOutput(c, 'mcp-result', `MCP · ${server.name} (${action})`, res.output || (res.code === 0 ? 'Done' : 'Failed'), [
    { id: 'mcp-back', label: t('← 返回 MCP 清單'), primary: true },
    { id: 'copy', label: t('複製輸出') }
  ])
}

export async function openMcpDrawer(c: ChatViewState, arg: string): Promise<void> {
  if (arg) {
    showLoading(c, 'mcp', `MCP · ${arg}`, t('執行中…'))
    const res = await api.mcpRun(c.provider, splitArgs(arg), c.cwd)
    showOutput(c, 'mcp', `MCP · ${arg}`, res.output || (res.code === 0 ? 'Done' : 'Failed'), [
      { id: 'mcp-refresh', label: t('查看 MCP 清單'), primary: true },
      { id: 'copy', label: t('複製輸出') }
    ])
    return
  }
  showLoading(c, 'mcp', 'Manage MCP servers', 'Checking MCP server health…')
  const res = await api.mcpList(c.provider, c.cwd)
  if (!stillOpen(c.key, 'mcp')) return
  if (res.servers.length === 0) {
    const out = (res.raw || 'No MCP servers configured.') + t('\n\n新增方式：/mcp add <名稱> <指令或網址> [參數...]')
    showOutput(c, 'mcp', 'Manage MCP servers', out, [{ id: 'mcp-refresh', label: t('重新檢查') }])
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
    title: 'Plugins',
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
      ? { value: 'disable', label: 'Disable', description: t('停用此 plugin') }
      : { value: 'enable', label: 'Enable', description: t('啟用此 plugin') },
    { value: 'uninstall', label: 'Uninstall', description: t('解除安裝') },
    { value: 'back', label: 'Back', description: t('回到清單') }
  ]
  setDrawer({
    chatKey: c.key,
    id: 'plugins',
    kind: 'picker',
    pickerKind: 'plugin-action',
    title: plugin.name,
    sub: `Status: ${plugin.statusText}`,
    choices: actions.map((a) => ({ kind: 'plugin-action', ...a })),
    plugins,
    plugin,
    index: 0
  })
}

export async function runPluginAction(c: ChatViewState, plugin: PluginInfo, action: string): Promise<void> {
  showLoading(c, 'plugin-result', `Plugin · ${plugin.name}`, t('執行 {0} 中…', action))
  const res = await api.runCliCommand(c.provider, ['plugin', action, plugin.name], c.cwd)
  showOutput(
    c,
    'plugin-result',
    `Plugin · ${plugin.name} (${action})`,
    res.output || (res.code === 0 ? 'Done' : 'Failed'),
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
    showOutput(c, 'plugins', `Plugin · ${arg}`, res.output || (res.code === 0 ? 'Done' : 'Failed'), [
      { id: 'plugins-refresh', label: t('查看 Plugin 清單'), primary: true },
      { id: 'copy', label: t('複製輸出') }
    ])
    return
  }
  showLoading(c, 'plugins', 'Plugins', t('載入清單中…'))
  const res = await api.listPlugins(c.provider, c.cwd)
  if (!stillOpen(c.key, 'plugins')) return
  if (res.plugins.length === 0) {
    showOutput(c, 'plugins', 'Plugins', res.raw || 'No plugins installed.', [{ id: 'plugins-refresh', label: t('重新整理') }])
    return
  }
  showPluginPicker(c, res.plugins)
}

// ---------------------------------------------------------------- 資訊面板
export async function openUsageDrawer(c: ChatViewState): Promise<void> {
  showLoading(c, 'usage', 'Usage & Quota', t('讀取 {0} 額度資訊中…', providerName(c.provider)))
  const info = await api.getUsage(c.provider)
  if (!stillOpen(c.key, 'usage')) return
  c = getChat(c.key) ?? c
  setDrawer({
    chatKey: c.key,
    id: 'usage',
    kind: 'info',
    title: 'Usage & Quota',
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
  const rows: [string, string][] = [
    ['CLI', `${providerName(c.provider)}${st?.version ? ` (${st.version})` : ''}`],
    ['Session ID', c.sessionId ?? c.newSessionId ?? t('新對話')],
    [t('工作目錄'), c.cwd ? shortPath(c.cwd) : t('未指定')],
    [t('模型'), modelText],
    [t('執行模式'), currentMode(s, c)],
    [t('思考強度'), orch ? t('由 Planner / Executor 個別設定') : c.effort || t('預設')],
    [t('狀態'), c.running ? t('執行中…') : t('待命')],
    [t('對話統計'), t('{0} 則訊息', c.messages.length)]
  ]
  setDrawer({
    chatKey: c.key,
    id: 'status',
    kind: 'info',
    title: 'Session Status',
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
    extra = `\n\n--- Quota ---\n${u.output}`
  }
  showOutput(c, 'doctor', `${providerName(c.provider)} Doctor`, (res.output || 'OK') + extra, [
    { id: 'doctor-refresh', label: t('重新檢查'), primary: true },
    { id: 'copy', label: t('複製報告') }
  ])
}

export async function openAgentsDrawer(c: ChatViewState): Promise<void> {
  const name = providerName(c.provider)
  if (!PROVIDERS[c.provider].supportsAgentsCmd) {
    setDrawer({
      chatKey: c.key,
      id: 'agents',
      kind: 'info',
      title: `${name} Agents`,
      sub: name,
      body: {
        type: 'note',
        text:
          c.provider === 'opencode'
            ? t('OpenCode CLI 內建 build（預設編輯與執行）與 plan（唯讀規劃）兩種代理，可使用 /mode 或 Shift+Tab 切換。')
            : t('{0} CLI 目前不提供獨立的 agents 清單指令。', name)
      },
      index: 0,
      actions: c.provider === 'opencode' ? [{ id: 'open-mode', label: t('切換 Mode…'), primary: true }] : undefined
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
  const skills = (getChat(c.key)?.skills ?? []).filter((s) => s.source !== 'command')
  if (skills.length === 0) {
    showToast(t('此專案與本機尚未發現任何自訂 Skills'))
    return
  }
  setDrawer({
    chatKey: c.key,
    id: 'skills',
    kind: 'picker',
    pickerKind: 'skill',
    title: 'Skills',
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
  const title = 'Context Usage'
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
export async function setSettingValue(provider: ProviderId, key: string, value: string): Promise<void> {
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
    showToast(msg || t('已更新設定'))
  } catch (e) {
    showToast(t('設定失敗：{0}', (e as Error).message), true)
  } finally {
    setSaving(undefined)
  }
}

export async function openConfigDrawer(c: ChatViewState, arg = ''): Promise<void> {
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
      { id: 'reveal-config', label: t('開啟檔案所在資料夾'), primary: true },
      { id: 'copy', label: t('複製內容') }
    ]
  })
}

export async function openHelpDrawer(c: ChatViewState): Promise<void> {
  await ensureSkillsLoaded(c.key)
  const cmds = (getChat(c.key)?.skills ?? []).filter((s) => s.source === 'command')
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
