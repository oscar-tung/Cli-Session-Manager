/**
 * 開啟輸入框上方的 CLI 風格面板：選擇器（model / mode / effort / MCP / plugins /
 * skills / help）與資訊面板（status / usage / login / doctor / config …）。面板開啟時的
 * 鍵盤與點擊處理在 drawerInput.ts。
 */
import { PROVIDERS, providerName } from '../../../shared/providers'
import type { McpServerInfo, OrchestratorSelection, PickerChoice, PluginInfo } from '../../../shared/types'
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
  type DrawerState
} from '../store'
import { ensureCapabilities } from './capabilities'
import { ensureSkillsLoaded } from './chat'
import { detectClis } from './sessions'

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
    title: 'Orchestrator 設定',
    sub: '分別指定規劃模型 (Planner) 與執行模型 (Executor) 及其思考強度',
    orchDraft: resolveOrchSelection(cap, c.orchestrator),
    orchField: 0,
    index: 0,
    actions: [
      { id: 'orch-all-models', label: '切換其他模型…' },
      { id: 'orch-save', label: '確認 ↵', primary: true }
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
  showToast(`已切換 Orchestrator：${formatOrchSummary(getState().capabilities[c.provider], sel, true)}`)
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
      description: cap.defaultModel ? `CLI 預設 · ${cap.defaultModel}` : 'CLI 預設模型',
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
    sub: `${providerName(c.provider)} · 適用於目前及後續對話（共 ${cap.models.length} 個可用模型）`,
    choices,
    index: Math.max(0, activeIdx),
    orchDraft: cap.orchestrator ? resolveOrchSelection(cap, c.orchestrator) : undefined,
    orchField: 0,
    actions: [{ id: 'model-refresh', label: '重新整理清單' }]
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
    sub: `目前：${curMode}（僅套用於本對話，新對話自動同步 CLI 預設）`,
    choices,
    index: Math.max(0, choices.findIndex((ch) => ch.active))
  })
}

export async function openEffortDrawer(c: ChatViewState): Promise<void> {
  if (isOrchestratorActive(getState(), c)) {
    openOrchDrawer(c)
    showToast('Orchestrator 的思考強度請在此分別設定 Planner 與 Executor')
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
        text: `此模型為固定思考強度，或 ${providerName(c.provider)} 未針對此模型提供獨立的思考強度選項。`
      },
      index: 0,
      actions: [{ id: 'orch-all-models', label: '切換其他模型…', primary: true }]
    })
    return
  }
  const choices: PickerChoice[] = [
    {
      kind: 'effort',
      value: '',
      label: 'Default',
      description: activeModel?.defaultEffort ? `模型預設 · ${activeModel.defaultEffort}` : '模型預設',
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
    actions: [{ id: 'mcp-refresh', label: '重新檢查' }]
  })
}

export function showMcpActionPicker(c: ChatViewState, server: McpServerInfo, servers: McpServerInfo[]): void {
  const p = c.provider
  const isRemote = server.type === 'http' || server.type === 'sse' || /^https?:/i.test(server.target)
  const actions: { value: string; label: string; description?: string }[] = []
  if (p !== 'agy') actions.push({ value: 'get', label: 'View details', description: '查看設定並重新檢查連線' })
  if (p === 'agy' || p === 'codex') {
    if (server.status === 'disabled') actions.push({ value: 'enable', label: 'Enable', description: '啟用' })
    else if (p === 'agy') actions.push({ value: 'disable', label: 'Disable', description: '停用' })
  }
  if (p !== 'agy' && (isRemote || server.name.startsWith('claude.ai'))) {
    actions.push({ value: 'login', label: 'Authenticate', description: '登入驗證（會開啟瀏覽器）' })
    actions.push({ value: 'logout', label: 'Clear authentication', description: '清除已儲存的驗證' })
  }
  actions.push({ value: 'remove', label: 'Remove', description: '移除此 MCP server' })
  actions.push({ value: 'back', label: 'Back', description: '回到清單' })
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
  showLoading(c, 'mcp-result', `MCP · ${server.name}`, `執行 ${action} 中…`)
  const res = await api.mcpRun(c.provider, [action, server.name], c.cwd)
  showOutput(c, 'mcp-result', `MCP · ${server.name} (${action})`, res.output || (res.code === 0 ? 'Done' : 'Failed'), [
    { id: 'mcp-back', label: '← 返回 MCP 清單', primary: true },
    { id: 'copy', label: '複製輸出' }
  ])
}

export async function openMcpDrawer(c: ChatViewState, arg: string): Promise<void> {
  if (arg) {
    showLoading(c, 'mcp', `MCP · ${arg}`, '執行中…')
    const res = await api.mcpRun(c.provider, splitArgs(arg), c.cwd)
    showOutput(c, 'mcp', `MCP · ${arg}`, res.output || (res.code === 0 ? 'Done' : 'Failed'), [
      { id: 'mcp-refresh', label: '查看 MCP 清單', primary: true },
      { id: 'copy', label: '複製輸出' }
    ])
    return
  }
  showLoading(c, 'mcp', 'Manage MCP servers', 'Checking MCP server health…')
  const res = await api.mcpList(c.provider, c.cwd)
  if (!stillOpen(c.key, 'mcp')) return
  if (res.servers.length === 0) {
    const out = (res.raw || 'No MCP servers configured.') + '\n\n新增方式：/mcp add <名稱> <指令或網址> [參數...]'
    showOutput(c, 'mcp', 'Manage MCP servers', out, [{ id: 'mcp-refresh', label: '重新檢查' }])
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
    sub: `${plugins.length} 個 plugin · ${providerName(c.provider)}`,
    choices: plugins.map((p) => ({
      kind: 'plugin',
      value: p.name,
      label: `${p.enabled ? '✔' : '✘'} ${p.name}`,
      description: p.statusText,
      active: p.enabled
    })),
    plugins,
    index: 0,
    actions: [{ id: 'plugins-refresh', label: '重新整理' }]
  })
}

export function showPluginActionPicker(c: ChatViewState, plugin: PluginInfo, plugins: PluginInfo[]): void {
  const actions: { value: string; label: string; description?: string }[] = [
    plugin.enabled
      ? { value: 'disable', label: 'Disable', description: '停用此 plugin' }
      : { value: 'enable', label: 'Enable', description: '啟用此 plugin' },
    { value: 'uninstall', label: 'Uninstall', description: '解除安裝' },
    { value: 'back', label: 'Back', description: '回到清單' }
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
  showLoading(c, 'plugin-result', `Plugin · ${plugin.name}`, `執行 ${action} 中…`)
  const res = await api.runCliCommand(c.provider, ['plugin', action, plugin.name], c.cwd)
  showOutput(
    c,
    'plugin-result',
    `Plugin · ${plugin.name} (${action})`,
    res.output || (res.code === 0 ? 'Done' : 'Failed'),
    [
      { id: 'plugins-back', label: '← 返回 Plugin 清單', primary: true },
      { id: 'copy', label: '複製輸出' }
    ]
  )
}

export async function openPluginsDrawer(c: ChatViewState, arg: string): Promise<void> {
  if (arg) {
    showLoading(c, 'plugins', `Plugin · ${arg}`, '執行中…')
    const res = await api.runCliCommand(c.provider, ['plugin', ...splitArgs(arg)], c.cwd)
    showOutput(c, 'plugins', `Plugin · ${arg}`, res.output || (res.code === 0 ? 'Done' : 'Failed'), [
      { id: 'plugins-refresh', label: '查看 Plugin 清單', primary: true },
      { id: 'copy', label: '複製輸出' }
    ])
    return
  }
  showLoading(c, 'plugins', 'Plugins', '載入清單中…')
  const res = await api.listPlugins(c.provider, c.cwd)
  if (!stillOpen(c.key, 'plugins')) return
  if (res.plugins.length === 0) {
    showOutput(c, 'plugins', 'Plugins', res.raw || 'No plugins installed.', [{ id: 'plugins-refresh', label: '重新整理' }])
    return
  }
  showPluginPicker(c, res.plugins)
}

// ---------------------------------------------------------------- 資訊面板
export async function openUsageDrawer(c: ChatViewState): Promise<void> {
  showLoading(c, 'usage', 'Usage & Quota', `讀取 ${providerName(c.provider)} 額度資訊中…`)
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
      { id: 'usage-refresh', label: '重新整理', primary: true },
      ...(c.provider === 'claude' ? [{ id: 'open-terminal', label: '在終端機開 /usage' }] : [])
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
    ['Session ID', c.sessionId ?? c.newSessionId ?? '新對話'],
    ['工作目錄', c.cwd ? shortPath(c.cwd) : '未指定'],
    ['模型', modelText],
    ['執行模式', currentMode(s, c)],
    ['思考強度', orch ? '由 Planner / Executor 個別設定' : c.effort || '預設'],
    ['狀態', c.running ? '執行中…' : '待命'],
    ['對話統計', `${c.messages.length} 則訊息`]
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
      { id: 'copy', label: '複製狀態' },
      { id: 'open-login', label: '帳號 / 登入' },
      { id: 'open-terminal', label: '在終端機開啟' }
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
  showLoading(c, 'login', `${name} 帳號與登入`, '檢查登入狀態中…')

  const st = await api.getAuthStatus(c.provider)
  if (!stillOpen(c.key, 'login')) return

  const rows: [string, string][] = [['狀態', st.loggedIn ? '✔ 已登入' : '✘ 尚未登入']]
  if (st.account) rows.push(['帳號', st.account])
  if (st.method) rows.push(['驗證方式', st.method])
  if (st.detail) rows.push(['詳細資訊', st.detail])
  const raw = !st.account && !st.detail && st.raw.trim() ? st.raw : undefined

  const logout = st.loggedIn ? [{ id: 'auth-logout', label: '登出' }] : []
  const actions =
    c.provider === 'claude'
      ? [
          { id: 'login-default', label: '透過瀏覽器登入 (Claude 訂閱)', primary: true },
          { id: 'login-console', label: 'Console API 登入' },
          { id: 'login-sso', label: 'SSO 登入' },
          { id: 'login-terminal', label: '終端機登入' },
          ...logout,
          { id: 'auth-refresh', label: '重新檢查' }
        ]
      : c.provider === 'opencode'
        ? [
            { id: 'login-terminal', label: '開啟登入精靈（終端機）', primary: true },
            { id: 'logout-terminal', label: '登出帳號（終端機）' },
            { id: 'auth-refresh', label: '重新檢查狀態' }
          ]
        : [
            {
              id: 'login-default',
              label: c.provider === 'agy' ? '透過瀏覽器登入 (Google OAuth)' : '透過瀏覽器登入',
              primary: true
            },
            { id: 'login-terminal', label: '終端機登入' },
            ...logout,
            { id: 'auth-refresh', label: '重新檢查' }
          ]

  const isOpencode = c.provider === 'opencode'
  setDrawer({
    chatKey: c.key,
    id: 'login',
    kind: 'info',
    title: isOpencode ? `${name} 帳號與 Provider 連線` : `${name} 帳號與登入`,
    sub: isOpencode
      ? '透過 /connect 或 /login 管理 OpenCode 驗證與自訂 Provider 連線'
      : st.loggedIn
        ? '帳號已驗證，可直接對話'
        : '尚未登入或授權已過期，請選擇登入方式',
    body: { type: 'kv', rows, raw },
    copyText: st.raw,
    index: 0,
    actions
  })
}

export async function runLoginFlow(c: ChatViewState, mode?: string): Promise<void> {
  if (c.provider === 'opencode') {
    await api.openAuthTerminal('opencode', 'login', [], c.cwd)
    showToast('已在系統終端機開啟 OpenCode 登入精靈')
    await openLoginDrawer(c)
    return
  }
  const name = providerName(c.provider)
  setDrawer({
    chatKey: c.key,
    id: 'login-running',
    kind: 'info',
    title: `${name} 登入中…`,
    sub: '正在啟動瀏覽器登入流程，請在自動開啟的瀏覽器中完成驗證',
    body: {
      type: 'note',
      text: '瀏覽器驗證完成後，此視窗會自動更新登入狀態。\n若瀏覽器沒有自動開啟，可點擊下方「改用終端機登入」。'
    },
    index: 0,
    actions: [
      { id: 'login-terminal', label: '改用終端機登入' },
      { id: 'cancel-login', label: '取消登入' }
    ]
  })

  const res = await api.cliLogin(c.provider, mode, c.cwd)
  if (!stillOpen(c.key, 'login-running')) return

  if (res.code === 0) {
    void ensureCapabilities(c.provider, true)
    void detectClis(true)
    showToast(`已成功登入 ${name}`)
    await openLoginDrawer(c)
    return
  }
  showOutput(c, 'login-result', `${name} 登入結果`, res.output || `登入未完成（code ${res.code}）`, [
    { id: 'auth-refresh', label: '重新檢查狀態', primary: true },
    { id: 'login-terminal', label: '改用終端機登入' }
  ])
}

export async function runLogoutFlow(c: ChatViewState): Promise<void> {
  if (c.provider === 'opencode') {
    await api.openAuthTerminal('opencode', 'logout', [], c.cwd)
    showToast('已在系統終端機開啟 OpenCode 登出選單')
    return
  }
  setDrawer({ chatKey: c.key, id: 'logout', kind: 'info', title: `${providerName(c.provider)} 登出中…`, loading: true, index: 0 })
  const res = await api.cliLogout(c.provider, c.cwd)
  if (!stillOpen(c.key, 'logout')) return
  showToast(res.code === 0 ? `已登出 ${providerName(c.provider)}` : `登出失敗：${res.output}`, res.code !== 0)
  await openLoginDrawer(c)
}

export async function openDoctorDrawer(c: ChatViewState): Promise<void> {
  showLoading(c, 'doctor', 'CLI Doctor', `檢查 ${providerName(c.provider)} 環境健康狀態中…`)
  const res = await api.runCliCommand(c.provider, c.provider === 'claude' ? ['doctor'] : ['--version'], c.cwd)
  if (!stillOpen(c.key, 'doctor')) return
  let extra = ''
  if (c.provider === 'agy') {
    const u = await api.runCliCommand('agy', ['usage'], c.cwd)
    extra = `\n\n--- Quota ---\n${u.output}`
  }
  showOutput(c, 'doctor', `${providerName(c.provider)} Doctor`, (res.output || 'OK') + extra, [
    { id: 'doctor-refresh', label: '重新檢查', primary: true },
    { id: 'copy', label: '複製報告' }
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
            ? 'OpenCode CLI 內建 build（預設編輯與執行）與 plan（唯讀規劃）兩種代理，可使用 /mode 或 Shift+Tab 切換。'
            : `${name} CLI 目前不提供獨立的 agents 清單指令。`
      },
      index: 0,
      actions: c.provider === 'opencode' ? [{ id: 'open-mode', label: '切換 Mode…', primary: true }] : undefined
    })
    return
  }
  showLoading(c, 'agents', 'Agents', '讀取中…')
  const res = await api.runCliCommand(c.provider, ['agents'], c.cwd)
  if (!stillOpen(c.key, 'agents')) return
  showOutput(c, 'agents', `${name} Agents`, res.output || '目前沒有自訂或執行中的 Agents。', [
    { id: 'copy', label: '複製內容' }
  ])
}

export async function openSkillsDrawer(c: ChatViewState): Promise<void> {
  await ensureSkillsLoaded(c.key)
  const skills = (getChat(c.key)?.skills ?? []).filter((s) => s.source !== 'command')
  if (skills.length === 0) {
    showToast('此專案與本機尚未發現任何自訂 Skills')
    return
  }
  setDrawer({
    chatKey: c.key,
    id: 'skills',
    kind: 'picker',
    pickerKind: 'skill',
    title: 'Skills',
    sub: `${skills.length} 個可用 Skill（點選或按 Enter 帶入輸入框）`,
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
      title: `${providerName(c.provider)} 版本資訊`,
      body: { type: 'pre', text: `版本：${st?.version || '未知'}` },
      index: 0,
      actions: [{ id: 'open-terminal', label: '在終端機開啟' }]
    })
    return
  }
  showLoading(c, 'changelog', 'Antigravity Changelog', '讀取更新紀錄中…')
  const res = await api.runCliCommand('agy', ['changelog'], c.cwd)
  if (!stillOpen(c.key, 'changelog')) return
  const preview = res.output.split('\n').slice(0, 180).join('\n')
  showOutput(c, 'changelog', 'Antigravity Changelog', preview || '無資料', [{ id: 'copy', label: '複製紀錄' }])
}

export async function openConfigDrawer(c: ChatViewState): Promise<void> {
  const title = `${providerName(c.provider)} 設定檔`
  showLoading(c, 'config', title, '讀取中…')
  const cfg = await api.readCliConfig(c.provider)
  if (!stillOpen(c.key, 'config')) return
  setDrawer({
    chatKey: c.key,
    id: 'config',
    kind: 'info',
    title,
    sub: cfg.path,
    body: { type: 'pre', text: cfg.exists ? cfg.content : '尚未建立設定檔' },
    copyText: cfg.content,
    configPath: cfg.path,
    index: 0,
    actions: [
      { id: 'reveal-config', label: '開啟檔案所在資料夾', primary: true },
      { id: 'copy', label: '複製內容' }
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
    title: `${providerName(c.provider)} 指令一覽`,
    sub: '點選或按 Enter 執行 · 拖曳檔案可自動貼上路徑 · 點擊網址直接開啟',
    choices: cmds.map((s) => ({
      kind: 'help',
      value: s.name,
      label: `/${s.name}${s.argsHint ? ` ${s.argsHint}` : ''}`,
      description: s.description
    })),
    index: 0
  })
}
