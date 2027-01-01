/** 開啟中面板的選取、鍵盤導覽與按鈕動作。 */
import { isImmediateCliCommand } from '../../../shared/cliCommands'
import { providerName } from '../../../shared/providers'
import { api } from '../lib/api'
import { composerElement, focusComposer } from '../lib/composer'
import { resolveOrchSelection } from '../lib/util'
import { closeDrawer, getChat, getState, mutate, selectActiveChat, showToast, updateChat, type ChatViewState } from '../store'
import { ensureCapabilities } from './capabilities'
import { createForkedChat, openSession, persistCodexMode, reloadChatTranscript, setChatOption, startNewSession } from './chat'
import {
  commitOrchestratorSelection,
  cycleOrchField,
  modelLabel,
  openConfigDrawer,
  openDoctorDrawer,
  openExperimentalDrawer,
  openExtraDirsDrawer,
  openHooksDrawer,
  openLoginDrawer,
  openMcpDrawer,
  openModeDrawer,
  openModelDrawer,
  openPermissionsDrawer,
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
import { dispatchCodexReview, sendCurrentPrompt, visibleSlashItems } from './send'
import { t } from '../../../shared/i18n'

/** 面板中的 Esc：動作選擇器回到清單，其他情況直接關閉。 */
function cancelDrawer(c: ChatViewState): void {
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
    case 'mode': {
      setChatOption(c.key, 'mode', val)
      closeDrawer()
      const modeLabel = getState().capabilities[c.provider]?.modes.find((m) => m.id === val)?.name || val
      if (c.provider === 'codex') {
        try {
          await persistCodexMode(val, c.cwd)
          showToast(t('已切換權限模式：{0}（已寫入 config.toml）', modeLabel))
        } catch (e) {
          showToast(t('寫入設定檔失敗：{0}', (e as Error).message), true)
        }
        return
      }
      showToast(t('已切換模式：{0}', modeLabel))
      return
    }
    case 'effort':
      setChatOption(c.key, 'effort', val)
      closeDrawer()
      showToast(t('已切換思考強度：{0}', val || t('預設')))
      return
    case 'session': {
      const fromList = getState().sessions[c.provider].find((s) => s.id === val)
      const fromSub = d.subagentThreads?.find((th) => th.id === val)
      const hit =
        fromList ??
        (fromSub
          ? {
              id: fromSub.id,
              provider: c.provider,
              title: fromSub.title,
              cwd: fromSub.cwd,
              updatedAt: fromSub.updatedAt ?? Date.now()
            }
          : undefined)
      closeDrawer()
      if (hit) {
        openSession(hit)
        showToast(t('已切換至：{0}', hit.title))
      }
      return
    }
    case 'message': {
      const msgIdx = Number(val)
      const targetMsg = Number.isInteger(msgIdx) ? c.messages[msgIdx] : undefined
      closeDrawer()
      if (!targetMsg) return
      if (d.messageAction === 'opencode-undo') {
        if (!c.sessionId) return
        try {
          await api.opencodeRevert(c.key, c.sessionId, targetMsg.id, c.cwd)
          await reloadChatTranscript(c.key)
          if (targetMsg.text) {
            updateChat(c.key, (chat) => {
              chat.draft = targetMsg.text
            })
            focusComposer(true)
          }
          showToast(t('已復原至該訊息之前（可用 /redo 恢復）'))
        } catch (e) {
          showToast(t('復原失敗：{0}', (e as Error).message), true)
        }
        return
      }
      // Claude /rewind：找出該訊息之前最後一個有效的 checkpointId
      const prefix = c.messages.slice(0, msgIdx)
      let resumeAt: string | undefined
      for (let i = prefix.length - 1; i >= 0; i--) {
        if (prefix[i].checkpointId) {
          resumeAt = prefix[i].checkpointId
          break
        }
      }
      if (!resumeAt || !c.sessionId) {
        startNewSession(c.cwd || (await api.ensureScratchDir()), c.provider, c.extraDirs)
        const nextKey = getState().activeKey
        if (nextKey && targetMsg.text) {
          updateChat(nextKey, (chat) => {
            chat.draft = targetMsg.text
          })
          focusComposer(true)
        }
        showToast(t('已建立回溯新對話（未修改磁碟檔案）'))
        return
      }
      createForkedChat(c, {
        title: t('{0} (回溯)', c.title),
        customTitle: true,
        messages: prefix.map((m) => ({ ...m, streaming: false })),
        draft: targetMsg.text,
        resumeSessionAt: resumeAt,
        switchTo: true
      })
      showToast(t('已建立回溯分支，送出下一則訊息後生效（未修改磁碟檔案）'))
      return
    }
    case 'extra-dir': {
      if (val === '__add__') {
        const picked = await api.pickFolder(c.cwd)
        if (!picked) return
        if (!c.extraDirs.includes(picked)) {
          const nextDirs = [...c.extraDirs, picked]
          updateChat(c.key, (chat) => {
            chat.extraDirs = nextDirs
          })
          if (c.sessionId) void api.updateMeta(c.provider, c.sessionId, { extraDirs: nextDirs })
          showToast(t('已附加目錄：{0}', picked))
        }
        const latest = getChat(c.key)
        if (latest) openExtraDirsDrawer(latest)
        return
      }
      const nextDirs = c.extraDirs.filter((x) => x !== val)
      updateChat(c.key, (chat) => {
        chat.extraDirs = nextDirs
      })
      if (c.sessionId) void api.updateMeta(c.provider, c.sessionId, { extraDirs: nextDirs })
      showToast(t('已移除附加目錄：{0}', val))
      const latest = getChat(c.key)
      if (latest) openExtraDirsDrawer(latest)
      return
    }
    case 'output-style':
      closeDrawer()
      try {
        await api.setCliSetting('claude', 'outputStyle', val)
        showToast(t('已切換回覆風格：{0}', val))
      } catch (e) {
        showToast(t('設定失敗：{0}', (e as Error).message), true)
      }
      return
    case 'toggle':
      if (!d.toggleKey) return
      closeDrawer()
      try {
        if (d.toggleMode === 'claude-sandbox') {
          await api.setClaudeToggle('sandbox', val === 'true')
        } else if (d.toggleMode === 'claude-fast') {
          await api.setClaudeToggle('fast', val === 'true')
        } else if (d.toggleMode === 'codex-fast') {
          await api.setCliSetting('codex', 'service_tier', val === 'true' ? 'fast' : '')
        } else {
          await api.setCliSetting(c.provider, d.toggleKey, val)
        }
        showToast(t('已更新 {0}', d.toggleKey))
      } catch (e) {
        showToast(t('設定失敗：{0}', (e as Error).message), true)
      }
      return
    case 'permission': {
      const rule = d.permRules?.[Number(val)]
      if (!rule || (c.provider !== 'claude' && c.provider !== 'agy')) return
      try {
        await api.removePermissionRule(c.provider, rule.scope, rule.bucket, rule.rule, c.cwd)
        showToast(t('已移除權限規則：{0}', rule.rule))
        await openPermissionsDrawer(c)
      } catch (e) {
        showToast(t('移除失敗：{0}', (e as Error).message), true)
      }
      return
    }
    case 'memory': {
      const mem = d.memoryFiles?.[Number(val)]
      if (!mem) return
      closeDrawer()
      const err = await api.openMemoryFile(mem.path, mem.isDir)
      if (err) showToast(err, true)
      else showToast(t('已開啟：{0}', mem.label))
      return
    }
    case 'experimental': {
      const feat = d.expFeatures?.find((f) => f.name === val)
      if (!feat) return
      try {
        await api.codexExperimentalSet(feat.name, !feat.enabled)
        showToast(t('已更新 {0}', feat.displayName || feat.name))
        await openExperimentalDrawer(c)
      } catch (e) {
        showToast(t('設定失敗：{0}', (e as Error).message), true)
      }
      return
    }
    case 'review':
      closeDrawer()
      if (val === 'uncommitted') {
        void dispatchCodexReview(c.key, '/review', { type: 'uncommittedChanges' })
      } else if (val.startsWith('base:')) {
        const branch = val.slice(5)
        void dispatchCodexReview(c.key, `/review (${branch})`, { type: 'baseBranch', branch })
      } else if (val === 'custom-prompt') {
        updateChat(c.key, (chat) => {
          chat.draft = '/review '
        })
        focusComposer(true)
      }
      return
    case 'app':
      closeDrawer()
      updateChat(c.key, (chat) => {
        chat.draft = chat.draft.trim() ? `${chat.draft} @${val} ` : `@${val} `
      })
      focusComposer(true)
      return
    case 'agent':
      closeDrawer()
      // 若為專案自訂代理（尚未在預設能力清單中），先補進 capabilities.modes 以免被 chatModeOverride 過濾掉
      mutate((s) => {
        const cap = s.capabilities[c.provider]
        if (cap && !cap.modes.some((m) => m.id === val)) {
          cap.modes = [...cap.modes, { id: val, name: val, description: '' }]
        }
      })
      setChatOption(c.key, 'mode', val)
      showToast(t('已切換代理：{0}', val))
      return
    case 'feedback':
      closeDrawer()
      try {
        await api.codexFeedbackUpload(val, d.feedbackPrompt || '', c.sessionId)
        showToast(t('已送出意見回饋'))
      } catch (e) {
        showToast(t('送出失敗：{0}', (e as Error).message), true)
      }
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
      if (isImmediateCliCommand(c.provider, val)) {
        void sendCurrentPrompt(`/${val}`)
      } else {
        updateChat(c.key, (chat) => {
          chat.draft = `/${val} `
        })
        focusComposer(true)
      }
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
    case 'open-config':
      if (d.configPath) {
        const err = await api.openPath(d.configPath)
        if (err) showToast(err, true)
      }
      return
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
    case 'perm-refresh':
      return openPermissionsDrawer(c)
    case 'hooks-refresh':
      return openHooksDrawer(c)
    case 'claude-import-confirm':
      if (!d.importDigest) return
      closeDrawer()
      try {
        const res = await api.runClaudeImport(d.importSource, `--yes=${d.importDigest}`, c.cwd)
        showToast(res.code === 0 ? t('已完成設定匯入') : res.output || t('匯入未完成'), res.code !== 0)
      } catch (e) {
        showToast(t('匯入失敗：{0}', (e as Error).message), true)
      }
      return
    case 'codex-import-confirm':
      if (!d.codexImportItems?.length) return
      closeDrawer()
      try {
        await api.codexImportRun(d.codexImportItems.map((x) => x.raw))
        showToast(t('已完成 Codex 設定匯入'))
      } catch (e) {
        showToast(t('匯入失敗：{0}', (e as Error).message), true)
      }
      return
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
