/** 送出 prompt、CLI 風格的排隊，以及在 App 內處理的 slash 指令。 */
import { filePathKey, formatFileRef } from '../../../shared/fileRefs'
import { isImmediateCliCommand, resolveCliCommand } from '../../../shared/cliCommands'
import { providerName } from '../../../shared/providers'
import type {
  CodexReviewTarget,
  ImageAttachment,
  OrchestratorConfig,
  OrchestratorSelection,
  SlashSkill
} from '../../../shared/types'
import { api } from '../lib/api'
import { composerElement, focusComposer } from '../lib/composer'
import { basename, findCurrentModelOption, resolveOrchSelection } from '../lib/util'
import {
  chatModeOverride,
  closeDrawer,
  currentMode,
  defaultModeFor,
  findSession,
  getChat,
  getState,
  hideSlashMenu,
  isInstalled,
  isOrchestratorActive,
  mutate,
  selectActiveChat,
  setDraft,
  showToast,
  updateChat,
  type AppState,
  type ChatViewState,
  type SlashCandidate
} from '../store'
import { ensureCapabilities } from './capabilities'
import {
  createForkedChat,
  cycleChatMode,
  discardPendingChat,
  openSession,
  persistCodexMode,
  reloadChatTranscript,
  restoreQueuedToComposer,
  setChatOption,
  startNewSession,
  stopChat
} from './chat'
import {
  openAgentsDrawer,
  openAppsDrawer,
  openChangelogDrawer,
  openConfigDrawer,
  openContextDrawer,
  openDebugConfigDrawer,
  openDiffDrawer,
  openDoctorDrawer,
  openEffortDrawer,
  openExperimentalDrawer,
  openExtraDirsDrawer,
  openFastDrawer,
  openFeedbackDrawer,
  openHelpDrawer,
  openHooksDrawer,
  openImportDrawer,
  openLoginDrawer,
  openMcpDrawer,
  openMemoriesDrawer,
  openMemoryDrawer,
  openModeDrawer,
  openModelDrawer,
  openOrchDrawer,
  openOutputStyleDrawer,
  openPermissionsDrawer,
  openPluginsDrawer,
  openResumeDrawer,
  openReviewDrawer,
  openRewindDrawer,
  openSandboxDrawer,
  openSideQuestionDrawer,
  openSkillsDrawer,
  openStatusDrawer,
  openSubagentsDrawer,
  openTerminalOnlyDrawer,
  openThinkingDrawer,
  openUsageDrawer,
  openWarningsDrawer,
  runLogoutFlow
} from './drawer'
import { deleteSession, openRenameModal, refresh, renameSession } from './sessions'
import { handleDrawerKeydown } from './drawerInput'
import { handlePermissionShortcut } from './keys'
import { applyMention, closeMention, moveMention, updateMention } from './mention'
import { t } from '../../../shared/i18n'

/**
 * 第 3 節指令路由：
 * 1. P 的指令表（CLI_COMMANDS[provider]）
 * 2. App 的額外指令（APP_EXTRA_COMMANDS）
 * 3. CLI 回報的 native 指令與 Skills
 * 應該交給 CLI 執行的指令回傳 false。
 */
async function tryHandleLocalSlashCommand(c: ChatViewState, prompt: string): Promise<boolean> {
  const m = prompt.match(/^\/([A-Za-z0-9_:-]+)(?:\s+([\s\S]*))?$/)
  if (!m) return false
  const rawName = m[1]
  const arg = (m[2] ?? '').trim()

  const resolved = resolveCliCommand(c.provider, rawName)
  if (!resolved) return false
  const { cmd } = resolved
  if (cmd.kind === 'cli') return false
  if (cmd.kind === 'terminal') {
    openTerminalOnlyDrawer(c, cmd.name, cmd.description)
    return true
  }

  const handler = cmd.handler ?? cmd.name
  const cap = await ensureCapabilities(c.provider)
  const key = c.key

  switch (handler) {
    case 'login':
      await openLoginDrawer(c, arg)
      return true
    case 'logout':
      await runLogoutFlow(c)
      return true
    case 'mcp':
      await openMcpDrawer(c, arg)
      return true
    case 'plugins':
    case 'plugin':
      await openPluginsDrawer(c, arg)
      return true
    case 'usage':
      await openUsageDrawer(c)
      return true
    case 'status':
      openStatusDrawer(c)
      return true
    case 'doctor':
      await openDoctorDrawer(c)
      return true
    case 'agents':
      await openAgentsDrawer(c)
      return true
    case 'skills':
      if (c.provider === 'agy' && arg.toLowerCase() === 'reload') return false
      await openSkillsDrawer(c)
      return true
    case 'changelog':
      await openChangelogDrawer(c)
      return true
    case 'config':
      await openConfigDrawer(c, arg)
      return true
    case 'help':
      await openHelpDrawer(c)
      return true
    case 'diff':
      await openDiffDrawer(c)
      return true
    case 'context':
      await openContextDrawer(c)
      return true
    case 'resume':
      await openResumeDrawer(c, arg)
      return true
    case 'thinking':
      await openThinkingDrawer(c, arg)
      return true
    case 'output-style':
      await openOutputStyleDrawer(c, arg)
      return true
    case 'permissions':
      await openPermissionsDrawer(c, arg)
      return true
    case 'hooks':
      await openHooksDrawer(c)
      return true
    case 'memory':
      await openMemoryDrawer(c)
      return true
    case 'memories':
      await openMemoriesDrawer(c)
      return true
    case 'sandbox':
      await openSandboxDrawer(c, arg)
      return true
    case 'fast':
      await openFastDrawer(c, arg)
      return true
    case 'import':
      await openImportDrawer(c, arg)
      return true
    case 'experimental':
      await openExperimentalDrawer(c)
      return true
    case 'review':
      if (arg) {
        void dispatchCodexReview(key, `/review ${arg}`, { type: 'custom', instructions: arg })
      } else {
        openReviewDrawer(c)
      }
      return true
    case 'apps':
      await openAppsDrawer(c)
      return true
    case 'debug-config':
      await openDebugConfigDrawer(c)
      return true
    case 'warnings':
      await openWarningsDrawer(c)
      return true
    case 'feedback':
      openFeedbackDrawer(c, arg)
      return true
    case 'subagents':
      await openSubagentsDrawer(c)
      return true
    case 'goal': {
      closeDrawer()
      if (!c.sessionId) {
        showToast(t('請先送出一則訊息建立對話後再設定目標'), true)
        return true
      }
      try {
        if (!arg) {
          const g = await api.codexGoal('get', c.sessionId)
          showToast(g.objective ? t('目前目標：{0}', g.objective) : t('目前尚未設定對話目標'))
        } else if (arg.toLowerCase() === 'clear') {
          await api.codexGoal('clear', c.sessionId)
          showToast(t('已清除對話目標'))
        } else {
          await api.codexGoal('set', c.sessionId, arg)
          showToast(t('已設定對話目標：{0}', arg))
        }
      } catch (e) {
        showToast(t('目標操作失敗：{0}', (e as Error).message), true)
      }
      return true
    }
    case 'recap':
      closeDrawer()
      void dispatchPromptToChat(key, t('請摘要我們目前對話的重點、已完成事項與接下來待辦步驟。'))
      return true
    case 'cd': {
      closeDrawer()
      if (!arg) {
        showToast(t('用法：/cd <目錄路徑>'), true)
        return true
      }
      try {
        const nextDir = await api.resolveDir(arg, c.cwd)
        updateChat(key, (d) => {
          d.cwd = nextDir
        })
        if (c.sessionId) void api.updateMeta(c.provider, c.sessionId, { cwd: nextDir })
        showToast(t('已切換工作目錄：{0}', nextDir))
      } catch (e) {
        showToast(t('切換目錄失敗：{0}', (e as Error).message), true)
      }
      return true
    }
    case 'pwd':
      closeDrawer()
      showToast(c.cwd ? t('目前工作目錄：{0}', c.cwd) : t('尚未指定工作目錄'))
      return true
    case 'archive': {
      closeDrawer()
      if (!c.sessionId) {
        showToast(t('尚無可歸檔的對話'), true)
        return true
      }
      try {
        await api.codexArchiveThread(key, c.sessionId)
        await stopChat(key)
        mutate((s) => {
          delete s.chats[key]
          if (c.sessionId) delete s.alias[c.sessionId]
          if (s.activeKey === key) s.activeKey = null
          if (s.activeKeyByProvider.codex === key) s.activeKeyByProvider.codex = null
          if (s.activeKeyByProvider.all === key) s.activeKeyByProvider.all = null
        })
        await refresh('codex', true)
        startNewSession(c.cwd || (await api.ensureScratchDir()), 'codex')
        showToast(t('已歸檔對話並從列表移除'))
      } catch (e) {
        showToast(t('歸檔失敗：{0}', (e as Error).message), true)
      }
      return true
    }
    case 'rewind':
      if (c.running) {
        showToast(t('請先停止目前的回覆再進行回溯'), true)
        return true
      }
      await openRewindDrawer(c, 'claude-rewind')
      return true
    case 'branch': {
      closeDrawer()
      if (!c.sessionId) {
        showToast(t('請先送出一則訊息建立對話後再建立分支'), true)
        return true
      }
      createForkedChat(c, {
        title: arg || t('{0} (分支)', c.title),
        customTitle: true,
        messages: c.messages.map((m) => ({ ...m, streaming: false })),
        switchTo: true
      })
      showToast(t('已建立分支對話並切換過去'))
      return true
    }
    case 'fork': {
      closeDrawer()
      if (!c.sessionId) {
        showToast(t('請先送出一則訊息建立對話後再建立分支'), true)
        return true
      }
      if (c.provider === 'claude') {
        const branchTitle = arg ? arg.replace(/\s+/g, ' ').slice(0, 60) : t('{0} (分支)', c.title)
        const newKey = createForkedChat(c, {
          title: branchTitle,
          customTitle: !arg,
          messages: c.messages.map((m) => ({ ...m, streaming: false })),
          switchTo: false
        })
        if (arg) {
          void dispatchPromptToChat(newKey, arg)
          showToast(t('已在背景建立分支並送出訊息'))
        } else {
          showToast(t('已建立分支對話（可從側欄切換）'))
        }
        return true
      }
      try {
        const { sessionId: forkedId } = await api.forkSession(
          c.provider,
          c.sessionId,
          c.cwd,
          c.extraDirs.length ? c.extraDirs : undefined
        )
        await refresh(c.provider, true)
        const hit = getState().sessions[c.provider].find((s) => s.id === forkedId)
        if (hit) {
          openSession(hit)
        } else {
          openSession({
            id: forkedId,
            provider: c.provider,
            title: t('{0} (分支)', c.title),
            cwd: c.cwd,
            extraDirs: c.extraDirs.length ? [...c.extraDirs] : undefined,
            updatedAt: Date.now()
          })
        }
        showToast(t('已建立分支對話並切換過去'))
      } catch (e) {
        showToast(t('建立分支失敗：{0}', (e as Error).message), true)
      }
      return true
    }
    case 'btw':
    case 'side':
      if (!arg) {
        showToast(t('用法：/{0} <問題>（旁支提問，不寫入對話紀錄）', rawName.toLowerCase()), true)
        return true
      }
      void openSideQuestionDrawer(c, arg)
      return true
    case 'add-dir': {
      if (!arg) {
        openExtraDirsDrawer(c)
        return true
      }
      try {
        const resolvedDir = await api.resolveDir(arg, c.cwd)
        if (!c.extraDirs.includes(resolvedDir)) {
          const nextDirs = [...c.extraDirs, resolvedDir]
          updateChat(key, (d) => {
            d.extraDirs = nextDirs
          })
          if (c.sessionId) void api.updateMeta(c.provider, c.sessionId, { extraDirs: nextDirs })
        }
        showToast(t('已附加目錄：{0}', resolvedDir))
      } catch (e) {
        showToast(t('附加目錄失敗：{0}', (e as Error).message), true)
      }
      return true
    }
    case 'undo': {
      if (!c.sessionId) {
        showToast(t('尚無可復原的對話紀錄'), true)
        return true
      }
      if (c.running) {
        showToast(t('請先停止目前的回覆再復原'), true)
        return true
      }
      if (arg) {
        await openRewindDrawer(c, 'opencode-undo')
        return true
      }
      let msgs = c.messages
      if (msgs.some((m) => m.role === 'user' && /^u-\d+$/.test(m.id))) {
        msgs = await reloadChatTranscript(key)
      }
      const lastUser = [...msgs].reverse().find((m) => m.role === 'user')
      if (!lastUser) {
        showToast(t('目前對話沒有可復原的使用者訊息'), true)
        return true
      }
      try {
        await api.opencodeRevert(key, c.sessionId, lastUser.id, c.cwd)
        await reloadChatTranscript(key)
        if (lastUser.text) {
          updateChat(key, (d) => {
            if (!d.draft.trim()) d.draft = lastUser.text
          })
          focusComposer(true)
        }
        showToast(t('已復原上一輪對話與檔案變更（可用 /redo 恢復）'))
      } catch (e) {
        showToast(t('復原失敗：{0}', (e as Error).message), true)
      }
      return true
    }
    case 'redo': {
      closeDrawer()
      if (!c.sessionId) {
        showToast(t('尚無可恢復的對話紀錄'), true)
        return true
      }
      if (c.running) {
        showToast(t('請先停止目前的回覆再恢復'), true)
        return true
      }
      try {
        await api.opencodeUnrevert(key, c.sessionId, c.cwd)
        await reloadChatTranscript(key)
        showToast(t('已恢復復原前的對話與變更'))
      } catch (e) {
        showToast(t('恢復失敗：{0}', (e as Error).message), true)
      }
      return true
    }
    case 'mention': {
      closeDrawer()
      const el = composerElement()
      const start = el?.selectionStart ?? c.draft.length
      const end = el?.selectionEnd ?? c.draft.length
      const nextDraft = c.draft.slice(0, start) + '@' + c.draft.slice(end)
      setDraft(key, nextDraft)
      updateMention(key, nextDraft, start + 1)
      requestAnimationFrame(() => {
        el?.focus()
        el?.setSelectionRange(start + 1, start + 1)
      })
      return true
    }
    case 'delete': {
      closeDrawer()
      const sess = findSession(getState(), key)
      if (sess) await deleteSession(sess)
      else await discardPendingChat(key)
      return true
    }
    case 'open': {
      closeDrawer()
      if (!arg) {
        showToast(t('用法：/open <路徑>'), true)
        return true
      }
      const err = await api.openPath(arg, c.cwd)
      if (err) showToast(err, true)
      else showToast(t('已開啟：{0}', arg))
      return true
    }
    case 'clear': {
      closeDrawer()
      if (c.running) await stopChat(key)
      startNewSession(c.cwd || (await api.ensureScratchDir()), c.provider)
      return true
    }
    case 'terminal': {
      closeDrawer()
      await api.openInTerminal(c.provider, c.sessionId, c.cwd)
      showToast(t('已在系統原生終端機開啟 {0}', providerName(c.provider)))
      return true
    }
    case 'copy': {
      const assists = c.messages.filter((x) => x.role === 'assistant' && x.text.trim())
      if (assists.length === 0) {
        showToast(t('目前沒有可複製的 AI 回覆'), true)
        return true
      }
      let idx = 1
      if (arg) {
        if (!/^\d+$/.test(arg) || Number(arg) < 1) {
          showToast(t('用法：/copy [N]（N 為正整數）'), true)
          return true
        }
        idx = Number(arg)
      }
      const target = assists[assists.length - idx]
      if (!target) {
        showToast(t('目前只有 {0} 則 AI 回覆', assists.length), true)
        return true
      }
      api.copyText(target.text)
      showToast(idx === 1 ? t('已複製最後一則 AI 回覆') : t('已複製倒數第 {0} 則 AI 回覆', idx))
      return true
    }
    case 'export': {
      if (c.messages.length === 0) {
        showToast(t('目前對話沒有內容可匯出'), true)
        return true
      }
      const md = c.messages
        .map((x) => {
          if (x.role === 'user') {
            const fileLines = x.files?.length ? x.files.map((f) => `- ${f}`).join('\n') : ''
            const body = [fileLines, x.text].filter(Boolean).join('\n\n')
            return `## User\n\n${body}`
          }
          return x.role === 'assistant' ? `## Assistant\n\n${x.text}` : `> ${x.text}`
        })
        .join('\n\n---\n\n')
      if (arg) {
        try {
          const { path } = await api.exportChat(md, arg, c.cwd)
          showToast(t('已匯出對話至：{0}', path))
        } catch (e) {
          showToast(t('匯出失敗：{0}', (e as Error).message), true)
        }
        return true
      }
      api.copyText(md)
      showToast(t('已將完整對話 Markdown 複製到剪貼簿'))
      return true
    }
    case 'rename': {
      closeDrawer()
      const sess = findSession(getState(), key)
      if (!arg) {
        if (sess) openRenameModal(sess)
        else showToast(t('用法：/rename <新標題>'), true)
        return true
      }
      if (sess) {
        await renameSession(sess, arg)
      } else {
        updateChat(key, (d) => {
          d.title = arg
          d.customTitle = true
        })
      }
      showToast(t('已將對話重新命名為「{0}」', arg))
      return true
    }
    case 'mode': {
      if (!arg) {
        await openModeDrawer(c)
        return true
      }
      if (
        (arg === 'default' || arg === 'reset' || arg === '預設') &&
        (arg !== 'default' || !cap.modes.some((x) => x.id === 'default'))
      ) {
        setChatOption(key, 'mode', '')
        showToast(t('已重設為預設模式 ({0})', defaultModeFor(getState(), c.provider)))
        return true
      }
      const hit = cap.modes.find(
        (x) => x.id.toLowerCase() === arg.toLowerCase() || x.name.toLowerCase() === arg.toLowerCase()
      )
      if (!hit) {
        showToast(t('不支援的模式「{0}」', arg), true)
        return true
      }
      setChatOption(key, 'mode', hit.id)
      const label = hit.name || hit.id
      if (c.provider === 'codex') {
        try {
          await persistCodexMode(hit.id, c.cwd)
          showToast(t('已切換權限模式：{0}（已寫入 config.toml）', label))
        } catch (e) {
          showToast(t('寫入設定檔失敗：{0}', (e as Error).message), true)
        }
        return true
      }
      showToast(t('已切換模式：{0}', label))
      return true
    }
    case 'plan': {
      if (arg) {
        if (c.provider === 'codex') {
          setChatOption(key, 'mode', 'read-only')
          void dispatchPromptToChat(key, t('請以唯讀規劃模式分析並擬定實作計畫：{0}', arg))
          return true
        }
        return false
      }
      if (cap.modes.some((x) => x.id === 'plan')) {
        setChatOption(key, 'mode', 'plan')
        showToast(t('已切換模式：plan（僅分析與規劃）'))
        return true
      }
      await openModeDrawer(c)
      showToast(t('{0} 目前模式不支援單獨 /plan，請從此處選擇模式', providerName(c.provider)))
      return true
    }
    case 'model': {
      if (!arg) {
        await openModelDrawer(c)
        return true
      }
      if (c.provider === 'agy') {
        const sp = arg.match(/^(\S+)\s+([\s\S]+)$/)
        if (sp) {
          const hitOneShot = cap.models.find(
            (x) => x.id.toLowerCase() === sp[1].toLowerCase() || x.name.toLowerCase() === sp[1].toLowerCase()
          )
          if (hitOneShot && !hitOneShot.isOrchestrator) {
            void dispatchPromptToChat(key, sp[2].trim(), [], hitOneShot.id)
            return true
          }
        }
      }
      if (arg.toLowerCase() === 'orchestrator' && cap.orchestrator) {
        openOrchDrawer(c)
        return true
      }
      if (arg === 'default' || arg === '預設') {
        setChatOption(key, 'model', '')
        showToast(t('已重設為預設模型{0}', cap.defaultModel ? ` (${cap.defaultModel})` : ''))
        return true
      }
      const hit = cap.models.find(
        (x) => x.id.toLowerCase() === arg.toLowerCase() || x.name.toLowerCase() === arg.toLowerCase()
      )
      setChatOption(key, 'model', hit ? hit.id : arg)
      showToast(t('已切換模型：{0}', hit ? hit.name : arg))
      return true
    }
    case 'effort': {
      if (isOrchestratorActive(getState(), c)) {
        openOrchDrawer(c)
        showToast(t('Orchestrator 的思考強度請於此分別設定'))
        return true
      }
      const activeModel = findCurrentModelOption(cap, c.model)
      const efforts = activeModel?.efforts
      if (!efforts || efforts.length === 0) {
        showToast(t('{0}為固定思考強度，不支援調整', activeModel?.name || t('此模型')), true)
        return true
      }
      if (!arg) {
        await openEffortDrawer(c)
        return true
      }
      if (arg === 'default' || arg === '預設') {
        setChatOption(key, 'effort', '')
        showToast(t('已重設為模型預設思考強度'))
        return true
      }
      const hit = efforts.find((e) => e.toLowerCase() === arg.toLowerCase())
      if (!hit) {
        showToast(t('不支援「{0}」，可用：{1}', arg, efforts.join(', ')), true)
        return true
      }
      setChatOption(key, 'effort', hit)
      showToast(t('已切換思考強度：{0}', hit))
      return true
    }
  }
  return false
}

/** data URL 轉成送給主程序的圖片附件。 */
function toAttachment(dataUrl: string): ImageAttachment | null {
  const m = dataUrl.match(/^data:([^;,]+);base64,(.*)$/)
  return m ? { mimeType: m[1], data: m[2] } : null
}

function resolveOrchestratorModelId(oc: OrchestratorConfig, sel?: OrchestratorSelection): string {
  if (sel?.plannerModel.includes('neon') && oc.variantModelIds?.includes('gemini-pro-orchestrator-neon')) {
    return 'gemini-pro-orchestrator-neon'
  }
  if (sel?.plannerModel.includes('carbon') && oc.variantModelIds?.includes('gemini-pro-orchestrator')) {
    return 'gemini-pro-orchestrator'
  }
  return oc.baseModelId
}

/** 觸發 Codex 指定範圍的 /review。 */
export function dispatchCodexReview(key: string, label: string, target: CodexReviewTarget): void {
  void dispatchPromptToChat(key, label, [], undefined, target)
}

/**
 * 送出（或排隊）一則訊息。回傳 false 表示是在 App 內處理掉的 slash 指令，圖片沒有被用掉。
 */
async function dispatchPromptToChat(
  key: string,
  rawPrompt: string,
  images: string[] = [],
  overrideModel?: string,
  codexReviewTarget?: CodexReviewTarget,
  files: string[] = []
): Promise<boolean> {
  const c = getChat(key)
  if (!c || !isInstalled(getState(), c.provider)) return false
  const prompt = rawPrompt.trim().replace(/^／/, '/')
  if (!prompt && images.length === 0 && files.length === 0) return false

  if (!codexReviewTarget && prompt.startsWith('/') && (await tryHandleLocalSlashCommand(c, prompt))) return false

  if (getChat(key)?.running) {
    // 比照各 CLI：先排隊；回覆結束時把所有排隊內容合併成一個 prompt 送出。
    updateChat(key, (d) => {
      if (prompt) d.queued = d.queued ? `${d.queued}\n${prompt}` : prompt
      d.queuedImages.push(...images)
      const seen = new Set(d.queuedFiles.map(filePathKey))
      for (const f of files) {
        const fk = filePathKey(f)
        if (!seen.has(fk)) {
          seen.add(fk)
          d.queuedFiles.push(f)
        }
      }
    })
    return true
  }

  const now = Date.now()
  const assistantId = `a-${now}`
  updateChat(key, (d) => {
    if (d.title === t('新對話')) {
      d.title = (prompt || (files.length ? basename(files[0]) : t('圖片'))).replace(/\s+/g, ' ').slice(0, 80)
    }
    d.messages.push({
      id: `u-${now}`,
      role: 'user',
      text: prompt,
      files: files.length ? [...files] : undefined,
      images: images.length ? images : undefined,
      timestamp: now
    })
    d.messages.push({ id: assistantId, role: 'assistant', text: '', tools: [], timestamp: now, streaming: true })
    d.running = true
    d.attention = false
  })

  const s = getState()
  const chat = s.chats[key]
  const cap = s.capabilities[chat.provider]
  const activeModel = findCurrentModelOption(cap, overrideModel || chat.model)
  const useOrch = !overrideModel && isOrchestratorActive(s, chat) && Boolean(cap?.orchestrator)
  const orchSel = useOrch ? resolveOrchSelection(cap, chat.orchestrator) : undefined
  const validEffort = !useOrch && activeModel?.efforts?.includes(chat.effort) ? chat.effort : undefined
  // agy acp 啟動 session 時不會自動讀取 settings.json 的 model / effort，未覆寫時主動帶入預設值。
  const agyDefaultModel =
    chat.provider === 'agy' && !overrideModel && !useOrch && !chat.model && cap?.defaultModel && activeModel && !activeModel.isOrchestrator
      ? activeModel.id
      : undefined
  const agyDefaultEffort =
    chat.provider === 'agy' && !useOrch && !chat.effort && cap?.defaultEffort && activeModel?.efforts?.includes(cap.defaultEffort)
      ? cap.defaultEffort
      : undefined
  // Claude / Codex：若設定檔指定了預設以外的模型（configuredModel），但本對話刻意選回「預設 (defaultModel)」，
  // 必須明確傳入 defaultModelId，避免未帶 model 時改用設定檔（settings.json / config.toml）的模型。
  const explicitDefaultModel =
    (chat.provider === 'claude' || chat.provider === 'codex') && !overrideModel && !chat.model && cap?.configuredModel && cap.defaultModelId
      ? cap.defaultModelId
      : undefined
  const resolvedModel = overrideModel
    ? overrideModel
    : useOrch
      ? resolveOrchestratorModelId(cap!.orchestrator!, orchSel)
      : chat.model || agyDefaultModel || explicitDefaultModel || undefined
  const resolvedEffort = validEffort || agyDefaultEffort
  const modeOverride = chatModeOverride(s, chat)
  // claude -p 與 agy acp 在未指定模式時會退回 default；若本機預設模式不是 default（例如 auto / accept-edits），主動套用以與終端機一致。
  const fallbackMode =
    chat.provider === 'claude' || chat.provider === 'agy' ? defaultModeFor(s, chat.provider) : ''
  const mode = modeOverride || (fallbackMode && fallbackMode !== 'default' ? fallbackMode : undefined)

  const cliPrompt = files.length
    ? [...files.map(formatFileRef), ...(prompt ? [prompt] : [])].join('\n')
    : prompt

  try {
    await api.sendPrompt({
      key,
      provider: chat.provider,
      prompt: cliPrompt,
      images: images.length ? images.map(toAttachment).filter((a): a is ImageAttachment => a !== null) : undefined,
      resumeId: chat.sessionId,
      newSessionId: chat.sessionId ? undefined : chat.newSessionId,
      forkFromSessionId: chat.sessionId ? undefined : chat.forkFromSessionId,
      resumeSessionAt: chat.sessionId ? undefined : chat.resumeSessionAt,
      extraDirs: chat.extraDirs.length ? chat.extraDirs : undefined,
      codexReviewTarget,
      cwd: chat.cwd,
      model: resolvedModel,
      mode,
      effort: resolvedEffort
    })
  } catch (e: any) {
    updateChat(key, (d) => {
      const msg = d.messages.find((m) => m.id === assistantId)
      if (msg) {
        msg.streaming = false
        msg.isError = true
        msg.text += `\n\n❌ ${e?.message ?? e}`
      }
      d.running = false
    })
  }
  return true
}

/** 送出目前對話輸入框的文字（或 `overrideText`）。 */
export async function sendCurrentPrompt(overrideText?: string): Promise<void> {
  const s = getState()
  const c = selectActiveChat(s)
  if (!c || !isInstalled(s, c.provider)) return
  const raw = (overrideText ?? c.draft).trim()
  const images = overrideText === undefined ? c.attachments : []
  const files = overrideText === undefined ? c.fileAttachments : []
  if (!raw && images.length === 0 && files.length === 0) return
  const prompt = raw.replace(/^／/, '/')

  hideSlashMenu()
  if (!prompt.startsWith('/')) closeDrawer()
  updateChat(c.key, (d, s) => {
    d.draft = ''
    d.attachments = []
    d.fileAttachments = []
    s.mention = null
  })
  const used = await dispatchPromptToChat(c.key, prompt, images, undefined, undefined, files)
  // 在 App 內處理的指令不會用到圖片或檔案，放回輸入框
  if (!used && (images.length || files.length)) {
    updateChat(c.key, (d) => {
      d.attachments = [...images, ...d.attachments]
      const seen = new Set<string>()
      d.fileAttachments = [...files, ...d.fileAttachments].filter((f) => {
        const fk = filePathKey(f)
        if (seen.has(fk)) return false
        seen.add(fk)
        return true
      })
    })
  }
}

/** 把上次回覆期間排隊的所有內容合併成一個 prompt 送出（回覆結束時呼叫）。 */
export function sendQueuedPrompt(key: string): void {
  const c = getChat(key)
  if (!c || c.running || (!c.queued && !c.queuedImages.length && !c.queuedFiles.length)) return
  const text = c.queued
  const images = c.queuedImages
  const files = c.queuedFiles
  updateChat(key, (d) => {
    d.queued = ''
    d.queuedImages = []
    d.queuedFiles = []
  })
  void dispatchPromptToChat(key, text, images, undefined, undefined, files)
}

// ---------------------------------------------------------------- slash 選單
const TAGS: Record<SlashSkill['source'], string> = {
  command: '指令',
  app: 'App',
  terminal: '終端機',
  project: '專案',
  user: 'Skill',
  builtin: '內建'
}

function buildSlashCandidates(s: AppState, c: ChatViewState, rawVal: string): SlashCandidate[] {
  const val = rawVal.replace(/^／/, '/')
  const cap = s.capabilities[c.provider]

  const argMatch = val.match(/^\/(mode|models?|effort|permissions)\s+([^\r\n]*)$/i)
  if (argMatch && cap) {
    const sub = argMatch[1].toLowerCase()
    const q = argMatch[2].trim().toLowerCase()
    if (sub === 'mode' || (c.provider === 'codex' && sub === 'permissions')) {
      const cmdPrefix = sub === 'permissions' ? '/permissions' : '/mode'
      const cur = currentMode(s, c)
      return cap.modes
        .filter((m) => !q || m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q))
        .map((m) => ({
          insert: `${cmdPrefix} ${m.id}`,
          submitDirectly: true,
          name: `${cmdPrefix} ${m.name || m.id}`,
          tag: cur === m.id ? t('目前') : t('模式'),
          isCommand: true,
          description: m.description
        }))
    }
    if (sub === 'model' || sub === 'models') {
      const cmdPrefix = sub === 'models' ? '/models' : '/model'
      const items: SlashCandidate[] = [
        {
          insert: `${cmdPrefix} default`,
          submitDirectly: true,
          name: `${cmdPrefix} default`,
          tag: !c.model ? t('目前') : t('預設'),
          isCommand: true,
          description: cap.defaultModel ? t('使用 CLI 預設 ({0})', cap.defaultModel) : t('使用 CLI 預設模型')
        },
        ...cap.models.map((m) => ({
          insert: `${cmdPrefix} ${m.id}`,
          submitDirectly: true,
          name: `${cmdPrefix} ${m.id}`,
          argsHint: m.name !== m.id ? m.name : undefined,
          tag: c.model === m.id ? t('目前') : t('模型'),
          isCommand: true,
          description: m.description
        }))
      ]
      return items.filter((it) => !q || it.name.toLowerCase().includes(q) || (it.argsHint ?? '').toLowerCase().includes(q))
    }
    if (sub === 'effort') {
      const activeModel = findCurrentModelOption(cap, c.model)
      return (activeModel?.efforts ?? [])
        .filter((e) => !q || e.toLowerCase().includes(q))
        .map((e) => ({
          insert: `/effort ${e}`,
          submitDirectly: true,
          name: `/effort ${e}`,
          tag: c.effort === e ? t('目前') : t('強度'),
          isCommand: true,
          description: t('將 {0} 思考強度設為 {1}', activeModel?.name || t('模型'), e)
        }))
    }
  }

  const cmdMatch = val.match(/^\/([^\s]*)$/)
  if (!cmdMatch) return []
  const q = cmdMatch[1].toLowerCase()
  return c.skills
    .filter((sk) => sk.name.toLowerCase().includes(q) || (sk.description ?? '').toLowerCase().includes(q))
    .slice(0, 30)
    .map((sk) => ({
      insert: isImmediateCliCommand(c.provider, sk.name) ? `/${sk.name}` : `/${sk.name} `,
      submitDirectly: isImmediateCliCommand(c.provider, sk.name),
      name: `/${sk.name}`,
      argsHint: sk.argsHint,
      tag: t(TAGS[sk.source]),
      isCommand: sk.source === 'command',
      description: sk.description
    }))
}

/** 目前對話的 slash 選單項目（選單隱藏時為空）。 */
export function visibleSlashItems(s: AppState): SlashCandidate[] {
  const c = selectActiveChat(s)
  if (!c || s.slashHidden || !/^[/／]/.test(c.draft)) return []
  return buildSlashCandidates(s, c, c.draft)
}

export function applySlashCandidate(cand: SlashCandidate): void {
  hideSlashMenu()
  if (cand.submitDirectly) {
    void sendCurrentPrompt(cand.insert)
    return
  }
  const key = getState().activeKey
  if (!key) return
  updateChat(key, (d, s) => {
    d.draft = cand.insert
    s.slashHidden = false
  })
  focusComposer(true)
}

export function moveSlashIndex(delta: number, count: number): void {
  if (count <= 0) return
  mutate((s) => {
    s.slashIndex = (s.slashIndex + delta + count) % count
  })
}

export function handleComposerKeydown(
  ev: { key: string; shiftKey: boolean; preventDefault(): void; stopPropagation(): void; nativeEvent: KeyboardEvent },
  key: string,
  slashItems: SlashCandidate[]
): void {
  const native = ev.nativeEvent
  if (native.isComposing || native.keyCode === 229) return
  const c = getChat(key)
  if (!c) return
  const consume = () => {
    ev.preventDefault()
    ev.stopPropagation()
  }

  if (handlePermissionShortcut(native) || handleDrawerKeydown(native)) {
    ev.stopPropagation()
    return
  }

  const mention = getState().mention
  if (mention?.key === key && mention.items.length > 0) {
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      consume()
      moveMention(ev.key === 'ArrowDown' ? 1 : -1)
      return
    }
    if ((ev.key === 'Enter' && !ev.shiftKey) || (ev.key === 'Tab' && !ev.shiftKey)) {
      consume()
      applyMention(mention.items[mention.index])
      return
    }
    if (ev.key === 'Escape') {
      consume()
      closeMention()
      return
    }
  }

  if (slashItems.length > 0) {
    const { slashIndex } = getState()
    const n = slashItems.length
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault()
      moveSlashIndex(ev.key === 'ArrowDown' ? 1 : -1, n)
      return
    }
    if (ev.key === 'Tab' && ev.shiftKey) {
      consume()
      cycleChatMode(key)
      return
    }
    const cand = slashItems[Math.min(slashIndex, n - 1)]
    if (ev.key === 'Tab') {
      ev.preventDefault()
      // 需要參數的指令：補完名稱並保持選單開啟以輸入參數。
      if (/^\/(models?|mode|effort|permissions|mcp|plugins|plugin|rename|plan|btw|side|branch|fork|add-dir)$/i.test(cand.insert)) {
        setDraft(key, `${cand.insert} `)
      } else {
        applySlashCandidate(cand)
      }
      return
    }
    if (ev.key === 'Enter' && !ev.shiftKey) {
      consume()
      const raw = c.draft.trim().replace(/^／/, '/')
      if (/^\/[A-Za-z0-9_:-]+$/.test(raw)) {
        const exact = slashItems.find((it) => it.name.toLowerCase() === raw.toLowerCase())
        if (exact?.submitDirectly || isImmediateCliCommand(c.provider, raw.slice(1))) {
          void sendCurrentPrompt(raw)
          return
        }
      }
      applySlashCandidate(cand)
      return
    }
    if (ev.key === 'Escape') {
      ev.preventDefault()
      ev.stopPropagation()
      hideSlashMenu()
      return
    }
  }

  // CLI 風格排隊：輸入框為空時按 ↑ 把排隊文字、圖片或檔案拉回來編輯。
  if (ev.key === 'ArrowUp' && (c.queued || c.queuedImages.length > 0 || c.queuedFiles.length > 0) && !c.draft) {
    ev.preventDefault()
    restoreQueuedToComposer(key)
    return
  }
  // Esc 中斷進行中的回覆；排隊內容退回輸入框。
  if (ev.key === 'Escape' && c.running && !getState().drawer) {
    consume()
    void stopChat(key)
    return
  }
  if (ev.key === 'Tab' && ev.shiftKey) {
    consume()
    cycleChatMode(key)
    return
  }
  if (ev.key === 'Enter' && !ev.shiftKey) {
    consume()
    void sendCurrentPrompt()
  }
}
