/** 開啟中面板的選取、鍵盤導覽與按鈕動作。 */
import { providerName } from '../../../shared/providers'
import { api } from '../lib/api'
import { composerElement, focusComposer } from '../lib/composer'
import { resolveOrchSelection } from '../lib/util'
import { closeDrawer, getState, mutate, selectActiveChat, showToast, updateChat, type ChatViewState } from '../store'
import { ensureCapabilities } from './capabilities'
import { setChatOption } from './chat'
import {
  commitOrchestratorSelection,
  cycleOrchField,
  modelLabel,
  openConfigDrawer,
  openDoctorDrawer,
  openLoginDrawer,
  openMcpDrawer,
  openModeDrawer,
  openModelDrawer,
  openPluginsDrawer,
  openUsageDrawer,
  runLoginFlow,
  runLogoutFlow,
  runMcpAction,
  runPluginAction,
  showMcpActionPicker,
  showMcpServerPicker,
  showPluginActionPicker,
  showPluginPicker,
  stepOrchField
} from './drawer'
import { sendCurrentPrompt, visibleSlashItems } from './send'
import { t } from '../../../shared/i18n'

/** 面板中的 Esc：動作選擇器回到清單，其他情況直接關閉。 */
export function cancelDrawer(c: ChatViewState): void {
  const d = getState().drawer
  if (!d) return
  if (d.pickerKind === 'mcp-action' && d.servers) showMcpServerPicker(c, d.servers)
  else if (d.pickerKind === 'plugin-action' && d.plugins) showPluginPicker(c, d.plugins)
  else closeDrawer()
}

export function moveDrawerSelection(idx: number): void {
  mutate((s) => {
    if (s.drawer) s.drawer.index = idx
  })
}

export async function chooseDrawerChoice(c: ChatViewState, idx: number): Promise<void> {
  const d = getState().drawer
  const ch = d?.choices?.[idx]
  if (!d || !ch) return
  const val = ch.value

  switch (d.pickerKind) {
    case 'model': {
      const cap = getState().capabilities[c.provider]
      if (val === 'orchestrator' && cap?.orchestrator) {
        commitOrchestratorSelection(c, d.orchDraft ?? resolveOrchSelection(cap, c.orchestrator))
        return
      }
      setChatOption(c.key, 'model', val)
      closeDrawer()
      showToast(t('已切換模型：{0}', modelLabel(c, val)))
      return
    }
    case 'mode':
      setChatOption(c.key, 'mode', val)
      closeDrawer()
      showToast(t('已切換模式：{0}', val))
      return
    case 'effort':
      setChatOption(c.key, 'effort', val)
      closeDrawer()
      showToast(t('已切換思考強度：{0}', val || t('預設')))
      return
    case 'mcp-server': {
      const server = d.servers?.find((s) => s.name === val)
      if (server) showMcpActionPicker(c, server, d.servers!)
      return
    }
    case 'mcp-action':
      if (!d.server) return
      if (val === 'back') showMcpServerPicker(c, d.servers ?? [])
      else await runMcpAction(c, d.server, val)
      return
    case 'plugin': {
      const plugin = d.plugins?.find((p) => p.name === val)
      if (plugin) showPluginActionPicker(c, plugin, d.plugins!)
      return
    }
    case 'plugin-action':
      if (!d.plugin) return
      if (val === 'back') showPluginPicker(c, d.plugins ?? [])
      else await runPluginAction(c, d.plugin, val)
      return
    case 'skill':
      closeDrawer()
      updateChat(c.key, (chat) => {
        chat.draft = `/${val} `
      })
      focusComposer(true)
      return
    case 'help':
      closeDrawer()
      void sendCurrentPrompt(`/${val}`)
      return
  }
}

export async function handleDrawerAction(actId: string): Promise<void> {
  const s = getState()
  const c = selectActiveChat(s)
  const d = s.drawer
  if (!c || !d) return
  switch (actId) {
    case 'copy':
      if (d.copyText) {
        api.copyText(d.copyText)
        showToast(t('已複製到剪貼簿'))
      }
      return
    case 'orch-save':
      if (d.orchDraft) commitOrchestratorSelection(c, d.orchDraft)
      return
    case 'orch-all-models':
    case 'model-refresh':
      return openModelDrawer(c)
    case 'open-mode':
      return openModeDrawer(c)
    case 'mcp-refresh':
    case 'mcp-back':
      return openMcpDrawer(c, '')
    case 'plugins-refresh':
    case 'plugins-back':
      return openPluginsDrawer(c, '')
    case 'usage-refresh':
      return openUsageDrawer(c)
    case 'doctor-refresh':
      return openDoctorDrawer(c)
    case 'config-file':
      return openConfigDrawer(c, 'file')
    case 'reveal-config':
      if (d.configPath) api.revealFolder(d.configPath)
      return
    case 'open-terminal':
      closeDrawer()
      await api.openInTerminal(c.provider, c.sessionId, c.cwd)
      showToast(t('已在系統終端機開啟 {0}', providerName(c.provider)))
      return
    case 'auth-refresh':
      await ensureCapabilities(c.provider, true, c.cwd)
      return openLoginDrawer(c)
    case 'open-login':
      return openLoginDrawer(c)
    case 'login-default':
      return runLoginFlow(c)
    case 'login-console':
      return runLoginFlow(c, 'console')
    case 'login-sso':
      return runLoginFlow(c, 'sso')
    case 'cancel-login':
      await api.cancelCliLogin(c.provider)
      return openLoginDrawer(c)
    case 'login-terminal':
      if (d.id === 'login-running') await api.cancelCliLogin(c.provider)
      await api.openAuthTerminal(c.provider, 'login', [], c.cwd)
      showToast(t('已在系統終端機開啟 {0} 登入', providerName(c.provider)))
      return
    case 'logout-terminal':
      await api.openAuthTerminal(c.provider, 'logout', [], c.cwd)
      showToast(t('已在系統終端機開啟 {0} 登出', providerName(c.provider)))
      return
    case 'auth-logout':
      return runLogoutFlow(c)
  }
}

/** 面板開啟時的鍵盤處理。按鍵被處理時回傳 true。 */
export function handleDrawerKeydown(ev: KeyboardEvent): boolean {
  if (ev.isComposing || ev.keyCode === 229) return false
  const s = getState()
  if (visibleSlashItems(s).length > 0 || s.modal || s.confirm) return false

  const c = selectActiveChat(s)
  const d = s.drawer
  if (!c || !d || d.chatKey !== c.key) return false

  // 正在其他欄位輸入，或輸入框已有文字時，按鍵交給該欄位處理。
  const ae = document.activeElement
  if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT')) {
    if (ae !== composerElement() || c.draft.trim() !== '') return false
  }

  // 忽略剛開啟時緊接著到達的 Enter（也就是執行 slash 指令的那一下）。
  const justOpened = ev.repeat || (d.openedAt !== undefined && Date.now() - d.openedAt < 300)

  if (ev.key === 'Escape') {
    ev.preventDefault()
    cancelDrawer(c)
    return true
  }

  const inOrch =
    (d.kind === 'orchestrator' && Boolean(d.orchDraft)) ||
    (d.kind === 'picker' && d.pickerKind === 'model' && d.choices?.[d.index]?.value === 'orchestrator' && Boolean(d.orchDraft))
  if (inOrch && ev.key === 'Tab') {
    ev.preventDefault()
    cycleOrchField(ev.shiftKey)
    return true
  }
  if (inOrch && (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight')) {
    ev.preventDefault()
    stepOrchField(c, ev.key === 'ArrowRight' ? 1 : -1)
    return true
  }

  if (d.kind === 'orchestrator' && d.orchDraft) {
    if (ev.key === 'Enter' && !ev.shiftKey) {
      ev.preventDefault()
      if (!justOpened) commitOrchestratorSelection(c, d.orchDraft)
      return true
    }
    return false
  }

  const total = d.choices?.length ?? 0
  if (d.kind !== 'picker' || total === 0) return false
  if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
    ev.preventDefault()
    moveDrawerSelection((d.index + (ev.key === 'ArrowDown' ? 1 : -1) + total) % total)
    return true
  }
  if (ev.key === 'Enter' && !ev.shiftKey) {
    ev.preventDefault()
    if (!justOpened) void chooseDrawerChoice(c, d.index)
    return true
  }
  if (/^[1-9]$/.test(ev.key) && Number(ev.key) <= total) {
    ev.preventDefault()
    void chooseDrawerChoice(c, Number(ev.key) - 1)
    return true
  }
  return false
}
