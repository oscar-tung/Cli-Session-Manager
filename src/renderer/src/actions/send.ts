/** 送出 prompt、CLI 風格的排隊，以及在 App 內處理的 slash 指令。 */
import { providerName } from '../../../shared/providers'
import { canonicalCommandName, isImmediateCommand } from '../../../shared/slashCommands'
import type { ChatMessage, SlashSkill } from '../../../shared/types'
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
  runLogoutFlow
} from './drawer'
import { openRenameModal } from './sessions'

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
  help: openHelpDrawer
}

/**
 * 在本地處理內建的 CLI 控制與檢視類 slash 指令，讓它們在輸入框上方的面板開啟，
 * 而不是送給 CLI。應該交給 CLI 的指令回傳 false。
 */
export async function tryHandleLocalSlashCommand(c: ChatViewState, prompt: string): Promise<boolean> {
  const m = prompt.match(/^\/([A-Za-z0-9_:-]+)(?:\s+([\s\S]*))?$/)
  if (!m) return false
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
      showToast(`已在系統原生終端機開啟 ${providerName(c.provider)}`)
      return true
    }
    case 'copy': {
      const lastAssist = [...c.messages].reverse().find((x) => x.role === 'assistant' && x.text.trim())
      if (!lastAssist) {
        showToast('目前沒有可複製的 AI 回覆', true)
      } else {
        api.copyText(lastAssist.text)
        showToast('已複製最後一則 AI 回覆')
      }
      return true
    }
    case 'export': {
      if (c.messages.length === 0) {
        showToast('目前對話沒有內容可匯出', true)
        return true
      }
      const md = c.messages
        .map((x) =>
          x.role === 'user' ? `## User\n\n${x.text}` : x.role === 'assistant' ? `## Assistant\n\n${x.text}` : `> ${x.text}`
        )
        .join('\n\n---\n\n')
      api.copyText(md)
      showToast('已將完整對話 Markdown 複製到剪貼簿')
      return true
    }
    case 'rename': {
      closeDrawer()
      const sess = findSession(getState(), key)
      if (!arg) {
        if (sess) openRenameModal(sess)
        else showToast('用法：/rename <新標題>', true)
        return true
      }
      mutate((s) => {
        const chat = s.chats[key]
        if (chat) chat.title = arg
        const hit = sess && s.sessions[sess.provider].find((x) => x.id === sess.id)
        if (hit) hit.title = arg
      })
      if (sess) await api.updateMeta(sess.provider, sess.id, { title: arg })
      showToast(`已將對話重新命名為「${arg}」`)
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
        showToast(`已重設為預設模式 (${defaultModeFor(getState(), c.provider)})`)
        return true
      }
      const hit = cap.modes.find(
        (x) => x.id.toLowerCase() === arg.toLowerCase() || x.name.toLowerCase() === arg.toLowerCase()
      )
      if (!hit) {
        showToast(`不支援的模式「${arg}」`, true)
        return true
      }
      setChatOption(key, 'mode', hit.id)
      showToast(`已切換模式：${hit.id}`)
      return true
    }
    case 'plan': {
      if (arg) return false
      if (cap.modes.some((x) => x.id === 'plan')) {
        setChatOption(key, 'mode', 'plan')
        showToast('已切換模式：plan（僅分析與規劃）')
        return true
      }
      await openModeDrawer(c)
      showToast(`${providerName(c.provider)} 目前模式不支援單獨 /plan，請從此處選擇模式`)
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
        showToast(`已重設為預設模型${cap.defaultModel ? ` (${cap.defaultModel})` : ''}`)
        return true
      }
      const hit = cap.models.find(
        (x) => x.id.toLowerCase() === arg.toLowerCase() || x.name.toLowerCase() === arg.toLowerCase()
      )
      setChatOption(key, 'model', hit ? hit.id : arg)
      showToast(`已切換模型：${hit ? hit.name : arg}`)
      return true
    }
    case 'effort': {
      if (isOrchestratorActive(getState(), c)) {
        openOrchDrawer(c)
        showToast('Orchestrator 的思考強度請於此分別設定')
        return true
      }
      const activeModel = findCurrentModelOption(cap, c.model)
      const efforts = activeModel?.efforts
      if (!efforts || efforts.length === 0) {
        showToast(`${activeModel?.name || '此模型'}為固定思考強度，不支援調整`, true)
        return true
      }
      if (!arg) {
        await openEffortDrawer(c)
        return true
      }
      if (arg === 'default' || arg === '預設') {
        setChatOption(key, 'effort', '')
        showToast('已重設為模型預設思考強度')
        return true
      }
      const hit = efforts.find((e) => e.toLowerCase() === arg.toLowerCase())
      if (!hit) {
        showToast(`不支援「${arg}」，可用：${efforts.join(', ')}`, true)
        return true
      }
      setChatOption(key, 'effort', hit)
      showToast(`已切換思考強度：${hit}`)
      return true
    }
  }
  return false
}

export async function dispatchPromptToChat(key: string, rawPrompt: string): Promise<void> {
  const c = getChat(key)
  if (!c || !isInstalled(getState(), c.provider)) return
  const prompt = rawPrompt.trim().replace(/^／/, '/')
  if (!prompt) return

  if (prompt.startsWith('/') && (await tryHandleLocalSlashCommand(c, prompt))) return

  if (getChat(key)?.running) {
    // 比照各 CLI：先排隊；回覆結束時把所有排隊內容合併成一個 prompt 送出。
    updateChat(key, (d) => {
      d.queued = d.queued ? `${d.queued}\n${prompt}` : prompt
    })
    return
  }

  const now = Date.now()
  const assistantId = `a-${now}`
  updateChat(key, (d) => {
    if (d.title === '新對話') d.title = prompt.replace(/\s+/g, ' ').slice(0, 80)
    d.messages.push({ id: `u-${now}`, role: 'user', text: prompt, timestamp: now })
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
  // Codex 沒有自己的「default」模式：一律傳入同步過的 CLI 預設值。
  const mode = modeOverride || (chat.provider === 'codex' && currentMode(s, chat) !== 'default' ? currentMode(s, chat) : undefined)

  try {
    await api.sendPrompt({
      key,
      provider: chat.provider,
      prompt,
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
}

/** 送出目前對話輸入框的文字（或 `overrideText`）。 */
export async function sendCurrentPrompt(overrideText?: string): Promise<void> {
  const s = getState()
  const c = selectActiveChat(s)
  if (!c || !isInstalled(s, c.provider)) return
  const raw = (overrideText ?? c.draft).trim()
  if (!raw) return
  const prompt = raw.replace(/^／/, '/')

  hideSlashMenu()
  if (!prompt.startsWith('/')) closeDrawer()
  updateChat(c.key, (d) => {
    d.draft = ''
  })
  await dispatchPromptToChat(c.key, prompt)
}

/** 把上次回覆期間排隊的所有內容合併成一個 prompt 送出（回覆結束時呼叫）。 */
export function sendQueuedPrompt(key: string): void {
  const c = getChat(key)
  if (!c || c.running || !c.queued) return
  const text = c.queued
  updateChat(key, (d) => {
    d.queued = ''
  })
  void dispatchPromptToChat(key, text)
}

// ---------------------------------------------------------------- slash 選單
const TAGS: Record<SlashSkill['source'], string> = { command: '指令', project: '專案', user: 'Skill', builtin: '內建' }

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
          tag: cur === m.id ? '目前' : '模式',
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
          tag: !c.model ? '目前' : '預設',
          isCommand: true,
          description: cap.defaultModel ? `使用 CLI 預設 (${cap.defaultModel})` : '使用 CLI 預設模型'
        },
        ...cap.models.map((m) => ({
          insert: `/model ${m.id}`,
          submitDirectly: true,
          name: `/model ${m.id}`,
          argsHint: m.name !== m.id ? m.name : undefined,
          tag: c.model === m.id ? '目前' : '模型',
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
        tag: c.effort === e ? '目前' : '強度',
        isCommand: true,
        description: `將 ${activeModel?.name || '模型'} 思考強度設為 ${e}`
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
