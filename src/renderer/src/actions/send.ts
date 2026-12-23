/** 送出 prompt、CLI 風格的排隊，以及在 App 內處理的 slash 指令。 */
import { providerName } from '../../../shared/providers'
import { canonicalCommandName, isImmediateCommand } from '../../../shared/slashCommands'
import type { ChatMessage, ImageAttachment, SlashSkill } from '../../../shared/types'
import { api } from '../lib/api'
import { focusComposer } from '../lib/composer'
import { findCurrentModelOption, formatOrchSpec, resolveOrchSelection } from '../lib/util'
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
  showToast,
  updateChat,
  type AppState,
  type ChatViewState,
  type SlashCandidate
} from '../store'
import { ensureCapabilities } from './capabilities'
import { setChatOption, startNewSession, stopChat } from './chat'
import {
  openAgentsDrawer,
  openChangelogDrawer,
  openConfigDrawer,
  openDoctorDrawer,
  openEffortDrawer,
  openHelpDrawer,
  openLoginDrawer,
  openMcpDrawer,
  openModeDrawer,
  openModelDrawer,
  openOrchDrawer,
  openPluginsDrawer,
  openSkillsDrawer,
  openStatusDrawer,
  openUsageDrawer,
  runLogoutFlow,
  openDiffDrawer,
  openContextDrawer
} from './drawer'
import { openRenameModal } from './sessions'
import { t } from '../../../shared/i18n'

/**
 * 一定由 App 處理的指令：它們改變 App 的狀態（模型、模式、對話）或開啟 App 的管理介面。
 * 其他指令如果 CLI 自己有（例如 Claude 的 /usage、/context），就直接交給 CLI，結果與在終端機輸入相同。
 */
const APP_COMMANDS = new Set([
  'model', 'mode', 'effort', 'plan', 'clear', 'new', 'rename', 'copy', 'export', 'terminal',
  'login', 'connect', 'logout', 'mcp', 'plugins', 'help', 'skills', 'status',
  // 用量類用 App 的面板以圖形顯示（資料仍向 CLI 取得）
  'usage', 'cost', 'context',
  // Claude 的 /config 在背景模式只會印出說明，改用 App 的設定面板
  'config'
])

/** 只開啟面板的指令：`/name` 開啟對應面板，該行其餘文字作為參數。 */
const DRAWER_COMMANDS: Record<string, (c: ChatViewState, arg: string) => unknown> = {
  login: openLoginDrawer,
  connect: openLoginDrawer,
  logout: runLogoutFlow,
  mcp: openMcpDrawer,
  plugins: openPluginsDrawer,
  usage: openUsageDrawer,
  status: openStatusDrawer,
  doctor: openDoctorDrawer,
  agents: openAgentsDrawer,
  skills: openSkillsDrawer,
  changelog: openChangelogDrawer,
  config: openConfigDrawer,
  help: openHelpDrawer,
  diff: openDiffDrawer
}

/**
 * 在本地處理內建的 CLI 控制與檢視類 slash 指令，讓它們在輸入框上方的面板開啟，
 * 而不是送給 CLI。應該交給 CLI 的指令回傳 false。
 */
export async function tryHandleLocalSlashCommand(c: ChatViewState, prompt: string): Promise<boolean> {
  const m = prompt.match(/^\/([A-Za-z0-9_:-]+)(?:\s+([\s\S]*))?$/)
  if (!m) return false
  if (!APP_COMMANDS.has(m[1]) && c.skills.some((x) => x.name === m[1] && x.native)) return false
  if (m[1] === 'context' && c.provider === 'claude') {
    await openContextDrawer(c)
    return true
  }
  const cmd = canonicalCommandName(m[1])
  const arg = (m[2] ?? '').trim()
  const cap = await ensureCapabilities(c.provider)
  const key = c.key

  const drawerCmd = DRAWER_COMMANDS[cmd]
  if (drawerCmd) {
    await drawerCmd(c, arg)
    return true
  }

  switch (cmd) {
    case 'clear':
    case 'new': {
      closeDrawer()
      if (c.running) await stopChat(key)
      startNewSession(c.cwd || (await api.ensureScratchDir()), false)
      return true
    }
    case 'terminal': {
      closeDrawer()
      await api.openInTerminal(c.provider, c.sessionId, c.cwd)
      showToast(t('已在系統原生終端機開啟 {0}', providerName(c.provider)))
      return true
    }
    case 'copy': {
      const lastAssist = [...c.messages].reverse().find((x) => x.role === 'assistant' && x.text.trim())
      if (!lastAssist) {
        showToast(t('目前沒有可複製的 AI 回覆'), true)
      } else {
        api.copyText(lastAssist.text)
        showToast(t('已複製最後一則 AI 回覆'))
      }
      return true
    }
    case 'export': {
      if (c.messages.length === 0) {
        showToast(t('目前對話沒有內容可匯出'), true)
        return true
      }
      const md = c.messages
        .map((x) =>
          x.role === 'user' ? `## User\n\n${x.text}` : x.role === 'assistant' ? `## Assistant\n\n${x.text}` : `> ${x.text}`
        )
        .join('\n\n---\n\n')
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
      mutate((s) => {
        const chat = s.chats[key]
        if (chat) chat.title = arg
        const hit = sess && s.sessions[sess.provider].find((x) => x.id === sess.id)
        if (hit) hit.title = arg
      })
      if (sess) await api.updateMeta(sess.provider, sess.id, { title: arg })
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
      showToast(t('已切換模式：{0}', hit.id))
      return true
    }
    case 'plan': {
      if (arg) return false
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

/**
 * 送出（或排隊）一則訊息。回傳 false 表示是在 App 內處理掉的 slash 指令，圖片沒有被用掉。
 */
export async function dispatchPromptToChat(key: string, rawPrompt: string, images: string[] = []): Promise<boolean> {
  const c = getChat(key)
  if (!c || !isInstalled(getState(), c.provider)) return false
  const prompt = rawPrompt.trim().replace(/^／/, '/')
  if (!prompt && images.length === 0) return false

  if (prompt.startsWith('/') && (await tryHandleLocalSlashCommand(c, prompt))) return false

  if (getChat(key)?.running) {
    // 比照各 CLI：先排隊；回覆結束時把所有排隊內容合併成一個 prompt 送出。
    updateChat(key, (d) => {
      if (prompt) d.queued = d.queued ? `${d.queued}\n${prompt}` : prompt
      d.queuedImages.push(...images)
    })
    return true
  }

  const now = Date.now()
  const assistantId = `a-${now}`
  updateChat(key, (d) => {
    if (d.title === t('新對話')) d.title = (prompt || t('圖片')).replace(/\s+/g, ' ').slice(0, 80)
    d.messages.push({
      id: `u-${now}`,
      role: 'user',
      text: prompt,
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
  const activeModel = findCurrentModelOption(cap, chat.model)
  const useOrch = isOrchestratorActive(s, chat) && Boolean(cap?.orchestrator)
  const orchSel = useOrch ? resolveOrchSelection(cap, chat.orchestrator) : undefined
  const validEffort = !useOrch && activeModel?.efforts?.includes(chat.effort) ? chat.effort : undefined
  const modeOverride = chatModeOverride(s, chat)
  // Codex 每輪都要帶入模式（對應核准策略與沙盒）；default 表示沿用 config.toml，不傳。
  const mode = modeOverride || (chat.provider === 'codex' && currentMode(s, chat) !== 'default' ? currentMode(s, chat) : undefined)

  try {
    await api.sendPrompt({
      key,
      provider: chat.provider,
      prompt,
      images: images.length ? images.map(toAttachment).filter((a): a is ImageAttachment => a !== null) : undefined,
      resumeId: chat.sessionId,
      newSessionId: chat.sessionId ? undefined : chat.newSessionId,
      cwd: chat.cwd,
      model: useOrch ? cap!.orchestrator!.baseModelId : chat.model || undefined,
      mode,
      effort: validEffort,
      orchestrator: orchSel
        ? {
            planner: formatOrchSpec(orchSel.plannerModel, orchSel.plannerEffort),
            executor: formatOrchSpec(orchSel.executorModel, orchSel.executorEffort)
          }
        : undefined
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
  if (!raw && images.length === 0) return
  const prompt = raw.replace(/^／/, '/')

  hideSlashMenu()
  if (!prompt.startsWith('/')) closeDrawer()
  updateChat(c.key, (d, s) => {
    d.draft = ''
    d.attachments = []
    s.mention = null
  })
  const used = await dispatchPromptToChat(c.key, prompt, images)
  // 在 App 內處理的指令不會用到圖片，放回輸入框
  if (!used && images.length) {
    updateChat(c.key, (d) => {
      d.attachments = [...images, ...d.attachments]
    })
  }
}

/** 把上次回覆期間排隊的所有內容合併成一個 prompt 送出（回覆結束時呼叫）。 */
export function sendQueuedPrompt(key: string): void {
  const c = getChat(key)
  if (!c || c.running || (!c.queued && !c.queuedImages.length)) return
  const text = c.queued
  const images = c.queuedImages
  updateChat(key, (d) => {
    d.queued = ''
    d.queuedImages = []
  })
  void dispatchPromptToChat(key, text, images)
}

// ---------------------------------------------------------------- slash 選單
const TAGS: Record<SlashSkill['source'], string> = { command: t('指令'), project: t('專案'), user: 'Skill', builtin: t('內建') }

export function buildSlashCandidates(s: AppState, c: ChatViewState, rawVal: string): SlashCandidate[] {
  const val = rawVal.replace(/^／/, '/')
  const cap = s.capabilities[c.provider]

  const argMatch = val.match(/^\/(mode|model|effort)\s+(\S[^\r\n]*)$/i)
  if (argMatch && cap) {
    const sub = argMatch[1].toLowerCase()
    const q = argMatch[2].trim().toLowerCase()
    if (sub === 'mode') {
      const cur = currentMode(s, c)
      return cap.modes
        .filter((m) => !q || m.id.toLowerCase().includes(q))
        .map((m) => ({
          insert: `/mode ${m.id}`,
          submitDirectly: true,
          name: `/mode ${m.id}`,
          tag: cur === m.id ? t('目前') : t('模式'),
          isCommand: true,
          description: m.description
        }))
    }
    if (sub === 'model') {
      const items: SlashCandidate[] = [
        {
          insert: '/model default',
          submitDirectly: true,
          name: '/model default',
          tag: !c.model ? t('目前') : t('預設'),
          isCommand: true,
          description: cap.defaultModel ? t('使用 CLI 預設 ({0})', cap.defaultModel) : t('使用 CLI 預設模型')
        },
        ...cap.models.map((m) => ({
          insert: `/model ${m.id}`,
          submitDirectly: true,
          name: `/model ${m.id}`,
          argsHint: m.name !== m.id ? m.name : undefined,
          tag: c.model === m.id ? t('目前') : t('模型'),
          isCommand: true,
          description: m.description
        }))
      ]
      return items.filter((it) => !q || it.name.toLowerCase().includes(q) || (it.argsHint ?? '').toLowerCase().includes(q))
    }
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

  const cmdMatch = val.match(/^\/([^\s]*)$/)
  if (!cmdMatch) return []
  const q = cmdMatch[1].toLowerCase()
  return c.skills
    .filter((sk) => sk.name.toLowerCase().includes(q) || (sk.description ?? '').toLowerCase().includes(q))
    .slice(0, 30)
    .map((sk) => ({
      insert: isImmediateCommand(sk.name) ? `/${sk.name}` : `/${sk.name} `,
      submitDirectly: isImmediateCommand(sk.name),
      name: `/${sk.name}`,
      argsHint: sk.argsHint,
      tag: TAGS[sk.source],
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
