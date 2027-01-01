import { ChildProcess, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import type {
  CodexAppItem,
  CodexImportCandidate,
  ExperimentalFeatureItem,
  HookGroupEntry,
  ModelOption,
  PermissionOption,
  SendPromptOptions,
  StreamEvent
} from '../shared/types'
import pkg from '../../package.json'
import { saveImagesToTemp } from './attachments'
import { resolveCliBinary } from './cliDetect'
import { DETACHED_GROUP, killTree, withTimeout } from './procUtil'
import { getShellEnv } from './shellEnv'
import { oneLine, SAFE_ID, SAFE_MODEL_ID, SAFE_TOKEN } from './validate'

/** Codex 的 /init：請 Codex 為專案建立 AGENTS.md。 */
const INIT_PROMPT =
  'Create a file named AGENTS.md at the repository root that serves as a contributor guide for AI coding agents. ' +
  'Inspect the project structure, build, test and lint commands, coding style, naming conventions and any project-specific rules, ' +
  'then write concise, specific guidance under clear headings. If AGENTS.md already exists, improve it and keep the useful content.'
import { t } from '../shared/i18n'

/**
 * `codex app-server` 客戶端（JSON-RPC over stdio，一個程序服務多個 thread）。
 * 比 `codex exec --json` 多了雙向通道：可以收到權限請求並回覆、中斷單一 turn、取得 token 用量與模型清單。
 */

interface PendingRpc {
  resolve: (value: any) => void
  reject: (err: Error) => void
}

interface PendingPermission {
  key: string
  rpcId: string | number
}

interface ActiveTurn {
  threadId: string
  turnId?: string
  stopped?: boolean
  finished?: boolean
  hadError?: boolean
  /** 本輪是否已送出過文字，用來在多段 agentMessage 之間補空行。 */
  wroteText: boolean
  lastTextItem?: string
  /** 已透過 delta 收到文字的 item，完成時不再補全文。 */
  streamedItems: Set<string>
  /** 已顯示的錯誤訊息，避免 error 通知與 turn/completed 重複顯示。 */
  shownErrors: Set<string>
  finish: () => void
}

/** 各模式對應的核准策略與沙盒；default 表示不覆寫，沿用 config.toml。 */
const MODE_POLICY: Record<string, { approvalPolicy: string; sandbox: string } | undefined> = {
  ask: { approvalPolicy: 'untrusted', sandbox: 'workspace-write' },
  'read-only': { approvalPolicy: 'on-request', sandbox: 'read-only' },
  auto: { approvalPolicy: 'on-request', sandbox: 'workspace-write' },
  'full-auto': { approvalPolicy: 'never', sandbox: 'workspace-write' },
  bypass: { approvalPolicy: 'never', sandbox: 'danger-full-access' }
}

function sandboxPolicy(sandbox: string): Record<string, unknown> {
  if (sandbox === 'read-only') return { type: 'readOnly', networkAccess: false }
  if (sandbox === 'danger-full-access') return { type: 'dangerFullAccess' }
  return { type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false }
}

export class CodexAppClient {
  private proc: ChildProcess | null = null
  private initPromise: Promise<void> | null = null
  private nextId = 1
  private pendingRpc = new Map<number, PendingRpc>()
  private buffer = ''

  /** key -> threadId */
  private keyThreads = new Map<string, string>()
  /** threadId -> key */
  private threadToKey = new Map<string, string>()
  /** key -> 目前 thread 已知的工作目錄 */
  private keyCwds = new Map<string, string>()
  /** key -> 該 thread 初始預設值 */
  private keyDefaults = new Map<string, { model?: string; effort?: string; approvalPolicy?: string; sandbox?: string }>()
  /** key -> 該 thread 是否曾經覆寫過選項 */
  private keyOverridden = new Map<string, { mode?: boolean; model?: boolean; effort?: boolean }>()
  private active = new Map<string, ActiveTurn>()
  /** requestId（給 UI 的）-> 待回覆的 server request */
  private pendingPerms = new Map<string, PendingPermission>()
  /** fileChange item 的檔案清單，權限卡片用來顯示要改哪些檔案。 */
  private fileChanges = new Map<string, string[]>()
  /** app-server 發出的工作階段警告訊息。 */
  private warnings: Array<{ threadId?: string; message: string; at: number }> = []
  /** 旁支提問（/side、/btw）的暫存收集器，不觸發主對話 StreamEvent。 */
  private sideCollectors = new Map<
    string,
    {
      text: string
      lastItem?: string
      streamedItems: Set<string>
      resolve: (text: string) => void
      reject: (err: Error) => void
    }
  >()

  private appsCache?: { at: number; items: CodexAppItem[] }
  private appsInflight?: Promise<CodexAppItem[]>

  constructor(private emit: (ev: StreamEvent) => void = () => {}) {}

  // ---------------------------------------------------------------- 程序與 JSON-RPC
  private async ensureReady(): Promise<void> {
    if (this.proc && !this.proc.killed && this.initPromise) return this.initPromise
    this.initPromise = this.startAndInit()
    try {
      await this.initPromise
    } catch (err) {
      this.initPromise = null
      throw err
    }
  }

  private async startAndInit(): Promise<void> {
    const env = await getShellEnv()
    const resolved = resolveCliBinary('codex', env)
    if (!resolved) throw new Error(t('找不到 codex CLI 執行檔'))

    const child = spawn(resolved.file, [...resolved.prefixArgs, 'app-server'], {
      cwd: homedir(),
      env: env as NodeJS.ProcessEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: DETACHED_GROUP,
      windowsHide: true
    })
    this.proc = child
    this.buffer = ''
    child.stdin?.on('error', () => {})

    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      this.buffer += chunk
      let idx: number
      while ((idx = this.buffer.indexOf('\n')) !== -1) {
        const line = this.buffer.slice(0, idx).trim()
        this.buffer = this.buffer.slice(idx + 1)
        if (line) this.handleLine(line)
      }
    })
    // app-server 把連線重試等診斷訊息寫到 stderr；錯誤會另外以 error 通知送出
    child.stderr?.on('data', () => {})
    child.on('error', (err) => this.handleProcessExit(child, err))
    child.on('close', (code) => this.handleProcessExit(child, new Error(t('codex app-server 已結束（code {0}）', code ?? 1))))

    try {
      await this.request('initialize', {
        clientInfo: { name: pkg.name || 'cli-session-manager', title: 'CLI Session Manager', version: pkg.version },
        capabilities: null
      })
      this.notify('initialized')
    } catch (err) {
      if (this.proc === child) {
        this.proc = null
        void killTree(child)
      }
      throw err
    }
  }

  private handleProcessExit(child: ChildProcess, err: Error): void {
    if (this.proc !== child) return
    this.proc = null
    this.initPromise = null
    for (const [, p] of this.pendingRpc) p.reject(err)
    this.pendingRpc.clear()
    for (const [reqId, perm] of this.pendingPerms) {
      this.emit({ type: 'permission_resolved', key: perm.key, requestId: reqId })
    }
    this.pendingPerms.clear()
    for (const [key, turn] of this.active) {
      if (!turn.stopped) {
        turn.hadError = true
        this.emit({ type: 'error', key, message: err.message })
      }
      turn.finish()
    }
    this.active.clear()
    this.keyThreads.clear()
    this.threadToKey.clear()
    this.keyCwds.clear()
    this.keyDefaults.clear()
    this.keyOverridden.clear()
    this.fileChanges.clear()
    for (const [, sc] of this.sideCollectors) sc.reject(err)
    this.sideCollectors.clear()
  }

  private sendRaw(payload: unknown): void {
    if (!this.proc?.stdin || this.proc.stdin.destroyed) throw new Error(t('codex app-server 無法寫入'))
    this.proc.stdin.write(JSON.stringify(payload) + '\n')
  }

  private request(method: string, params: unknown): Promise<any> {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pendingRpc.set(id, { resolve, reject })
      try {
        this.sendRaw({ id, method, params })
      } catch (err) {
        this.pendingRpc.delete(id)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  private notify(method: string, params?: unknown): void {
    try {
      this.sendRaw(params === undefined ? { method } : { method, params })
    } catch {
      /* 程序已結束 */
    }
  }

  private respond(id: string | number, result: unknown): void {
    try {
      this.sendRaw({ id, result })
    } catch {
      /* 程序已結束 */
    }
  }

  private respondError(id: string | number, message: string): void {
    try {
      this.sendRaw({ id, error: { code: -32601, message } })
    } catch {
      /* 程序已結束 */
    }
  }

  private handleLine(line: string): void {
    let msg: any
    try {
      msg = JSON.parse(line)
    } catch {
      return
    }
    if (msg.id !== undefined && !msg.method) {
      const p = this.pendingRpc.get(Number(msg.id))
      if (!p) return
      this.pendingRpc.delete(Number(msg.id))
      if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)))
      else p.resolve(msg.result)
      return
    }
    if (msg.id !== undefined && msg.method) {
      this.handleServerRequest(msg.id, msg.method, msg.params ?? {})
      return
    }
    if (msg.method) this.handleNotification(msg.method, msg.params ?? {})
  }

  // ---------------------------------------------------------------- server 發起的請求（權限）
  private handleServerRequest(rpcId: string | number, method: string, params: any): void {
    const threadId = String(params.threadId || '')
    if (this.sideCollectors.has(threadId)) {
      this.respondError(rpcId, t('旁支提問不支援互動式確認請求'))
      return
    }

    const key = this.threadToKey.get(threadId)
    const turn = key ? this.active.get(key) : undefined
    const isCommand = method === 'item/commandExecution/requestApproval'
    const isFile = method === 'item/fileChange/requestApproval'
    if (!key || !turn || turn.stopped || (!isCommand && !isFile)) {
      if (isCommand || isFile) {
        this.respond(rpcId, { decision: 'cancel' })
      } else {
        // 其他互動（例如 MCP elicitation、要求使用者輸入）目前不支援
        this.respondError(rpcId, t('CLI Session Manager 不支援此請求'))
      }
      return
    }

    const requestId = `codex-${rpcId}`
    const reason = typeof params.reason === 'string' && params.reason ? params.reason : undefined
    let toolName: string
    let detail: string | undefined
    if (isCommand) {
      toolName = t('執行指令')
      const cmd = typeof params.command === 'string' ? params.command : ''
      detail = [cmd, params.cwd ? t('（於 {0}）', params.cwd) : ''].filter(Boolean).join('\n') || undefined
    } else {
      toolName = t('修改檔案')
      const files = this.fileChanges.get(String(params.itemId || ''))
      detail = files?.length ? files.join('\n') : params.grantRoot ? t('允許寫入：{0}', params.grantRoot) : undefined
    }
    const options: PermissionOption[] = [
      { optionId: 'accept', name: t('允許一次'), kind: 'allow_once' },
      { optionId: 'acceptForSession', name: t('本對話總是允許'), kind: 'allow_always' },
      { optionId: 'decline', name: t('拒絕'), kind: 'reject_once' }
    ]
    this.pendingPerms.set(requestId, { key, rpcId })
    this.emit({
      type: 'permission_request',
      key,
      request: { requestId, toolName, title: reason || toolName, detail, options }
    })
  }

  replyPermission(key: string, requestId: string, optionId: string): boolean {
    const entry = this.pendingPerms.get(requestId)
    if (!entry || entry.key !== key) return false
    this.pendingPerms.delete(requestId)
    const decision = optionId === 'accept' || optionId === 'acceptForSession' ? optionId : 'decline'
    this.respond(entry.rpcId, { decision })
    this.emit({ type: 'permission_resolved', key, requestId })
    return true
  }

  private clearKeyPerms(key: string, cancel: boolean): void {
    for (const [reqId, entry] of this.pendingPerms) {
      if (entry.key !== key) continue
      this.pendingPerms.delete(reqId)
      if (cancel) this.respond(entry.rpcId, { decision: 'cancel' })
      this.emit({ type: 'permission_resolved', key, requestId: reqId })
    }
  }

  // ---------------------------------------------------------------- 通知
  private handleNotification(method: string, params: any): void {
    if (method === 'configWarning' || method === 'windows/worldWritableWarning') {
      const msg = String(params.summary || params.message || params.details || method).trim()
      if (msg) {
        this.warnings.unshift({ message: msg, at: Date.now() })
        if (this.warnings.length > 50) this.warnings.pop()
      }
      return
    }
    if (method === 'serverRequest/resolved') {
      const reqId = `codex-${params.requestId}`
      const entry = this.pendingPerms.get(reqId)
      if (entry) {
        this.pendingPerms.delete(reqId)
        this.emit({ type: 'permission_resolved', key: entry.key, requestId: reqId })
      }
      return
    }

    const threadId = String(params.threadId || '')
    const side = this.sideCollectors.get(threadId)
    if (side) {
      if (method === 'item/agentMessage/delta' && typeof params.delta === 'string') {
        const itemId = String(params.itemId || '')
        if (side.lastItem && side.lastItem !== itemId && side.text) side.text += '\n\n'
        side.lastItem = itemId
        side.text += params.delta
        side.streamedItems.add(itemId)
      } else if (method === 'item/completed' && params.item?.type === 'agentMessage') {
        const itemId = String(params.item.id || '')
        if (!side.streamedItems.has(itemId) && typeof params.item.text === 'string' && params.item.text) {
          if (side.lastItem && side.lastItem !== itemId && side.text) side.text += '\n\n'
          side.lastItem = itemId
          side.text += params.item.text
        }
      } else if (method === 'error' && !params.willRetry) {
        this.sideCollectors.delete(threadId)
        side.reject(new Error(String(params.error?.message || t('執行發生錯誤'))))
      } else if (method === 'turn/completed') {
        this.sideCollectors.delete(threadId)
        const tInfo = params.turn ?? {}
        if (tInfo.status === 'failed' && tInfo.error?.message && !side.text) {
          side.reject(new Error(String(tInfo.error.message)))
        } else {
          side.resolve(side.text)
        }
      }
      return
    }

    const key = this.threadToKey.get(threadId)
    if (!key) return
    const turn = this.active.get(key)

    switch (method) {
      case 'item/agentMessage/delta': {
        if (!turn || typeof params.delta !== 'string') return
        this.writeText(key, turn, String(params.itemId || ''), params.delta)
        turn.streamedItems.add(String(params.itemId || ''))
        return
      }
      case 'item/reasoning/summaryTextDelta':
      case 'item/reasoning/textDelta':
        if (turn && !turn.stopped && typeof params.delta === 'string') {
          this.emit({ type: 'thinking_delta', key, delta: params.delta })
        }
        return
      case 'item/reasoning/summaryPartAdded':
        if (turn && !turn.stopped) this.emit({ type: 'thinking_delta', key, delta: '\n\n' })
        return
      case 'item/started':
        if (turn && !turn.stopped) this.onItem(key, params.item, false)
        return
      case 'item/completed':
        if (turn && !turn.stopped) this.onItem(key, params.item, true)
        return
      case 'error': {
        // willRetry 的錯誤是自動重連中，不打斷使用者
        if (params.willRetry || !turn) return
        const message = String(params.error?.message || '').trim()
        if (message && !turn.shownErrors.has(message)) {
          turn.shownErrors.add(message)
          this.emit({ type: 'error', key, message })
        }
        return
      }
      case 'turn/started': {
        const id = params.turn?.id
        if (turn && !turn.turnId && id) {
          turn.turnId = String(id)
          if (turn.stopped) void this.request('turn/interrupt', { threadId: turn.threadId, turnId: turn.turnId }).catch(() => {})
        }
        return
      }
      case 'turn/completed': {
        if (!turn) return
        const t = params.turn ?? {}
        const message = String(t.error?.message || '').trim()
        if (t.status === 'failed') {
          turn.hadError = true
          if (message && !turn.shownErrors.has(message) && !turn.stopped) {
            this.emit({ type: 'error', key, message })
          }
        }
        turn.finish()
        return
      }
    }
  }

  private writeText(key: string, turn: ActiveTurn, itemId: string, text: string): void {
    if (turn.lastTextItem !== itemId) {
      if (turn.wroteText) this.emit({ type: 'text_delta', key, delta: '\n\n' })
      turn.lastTextItem = itemId
    }
    turn.wroteText = true
    this.emit({ type: 'text_delta', key, delta: text })
  }

  private onItem(key: string, item: any, completed: boolean): void {
    if (!item || typeof item !== 'object') return
    const id = String(item.id || '')
    const turn = this.active.get(key)
    switch (item.type) {
      case 'agentMessage':
        // 沒有逐字串流的訊息（例如較舊的 Codex）在完成時一次補上
        if (completed && turn && !turn.streamedItems.has(id) && typeof item.text === 'string' && item.text) {
          this.writeText(key, turn, id, item.text)
        }
        return
      case 'commandExecution': {
        this.emit({ type: 'tool_start', key, id, name: 'Shell', summary: oneLine(String(item.command || '')) })
        if (completed) {
          const failed = item.status === 'failed' || item.status === 'declined' || (item.exitCode ?? 0) !== 0
          this.emit({ type: 'tool_done', key, id, isError: failed })
        }
        return
      }
      case 'fileChange': {
        const files: string[] = Array.isArray(item.changes) ? item.changes.map((c: any) => String(c?.path || '')).filter(Boolean) : []
        this.fileChanges.set(id, files)
        this.emit({ type: 'tool_start', key, id, name: 'Edit', summary: oneLine(files.join(', ')) || undefined })
        if (completed) {
          this.fileChanges.delete(id)
          this.emit({ type: 'tool_done', key, id, isError: item.status === 'failed' || item.status === 'declined' })
        }
        return
      }
      case 'mcpToolCall':
      case 'dynamicToolCall': {
        const name = [item.server || item.namespace, item.tool].filter(Boolean).join('.') || 'tool'
        this.emit({ type: 'tool_start', key, id, name })
        if (completed) this.emit({ type: 'tool_done', key, id, isError: item.status === 'failed' || item.success === false })
        return
      }
      case 'exitedReviewMode':
        if (completed && turn && typeof item.review === 'string' && item.review) this.writeText(key, turn, id, item.review)
        return
      case 'contextCompaction':
        if (completed && turn) this.writeText(key, turn, id, t('已壓縮對話內容。'))
        return
      case 'webSearch': {
        this.emit({ type: 'tool_start', key, id, name: 'WebSearch', summary: oneLine(String(item.query || '')) || undefined })
        if (completed) this.emit({ type: 'tool_done', key, id })
        return
      }
    }
  }

  // ---------------------------------------------------------------- 對外 API
  async send(o: SendPromptOptions): Promise<void> {
    const key = o.key
    if (this.active.has(key)) await this.stop(key)
    await this.ensureReady()

    const cwd = o.cwd && existsSync(o.cwd) ? o.cwd : homedir()
    const policy = o.mode ? MODE_POLICY[o.mode] : undefined
    const model = o.model && SAFE_MODEL_ID.test(o.model) ? o.model : undefined
    const effort = o.effort && SAFE_TOKEN.test(o.effort) ? o.effort : undefined

    let threadId = this.keyThreads.get(key)
    if (!threadId) {
      const base = { cwd, model, ...(policy ? { approvalPolicy: policy.approvalPolicy, sandbox: policy.sandbox } : {}) }
      const res =
        o.resumeId && SAFE_ID.test(o.resumeId)
          ? await this.request('thread/resume', { ...base, threadId: o.resumeId, excludeTurns: true })
          : await this.request('thread/start', base)
      threadId = String(res?.thread?.id || '')
      if (!threadId) throw new Error(t('無法建立 Codex thread'))
      this.keyThreads.set(key, threadId)
      this.threadToKey.set(threadId, key)
      this.keyCwds.set(key, cwd)
      this.keyDefaults.set(key, {
        ...(typeof res?.model === 'string' && !model ? { model: res.model } : {}),
        ...(typeof res?.reasoningEffort === 'string' && !effort ? { effort: res.reasoningEffort } : {}),
        ...(typeof res?.approvalPolicy === 'string' && !policy ? { approvalPolicy: res.approvalPolicy } : {}),
        ...(normalizeSandboxName(res?.sandbox) && !policy ? { sandbox: normalizeSandboxName(res?.sandbox) } : {})
      })
      this.emit({ type: 'session', key, sessionId: threadId, model: res?.model || model, mode: o.mode })
    } else {
      this.emit({ type: 'session', key, sessionId: threadId, model })
    }

    const prev = this.keyOverridden.get(key) ?? {}
    const needModeRestore = !policy && Boolean(prev.mode)
    const needModelRestore = !model && Boolean(prev.model)
    const needEffortRestore = !effort && Boolean(prev.effort)
    let def = this.keyDefaults.get(key) ?? {}
    if (
      (needModeRestore && (!def.approvalPolicy || !def.sandbox)) ||
      (needModelRestore && !def.model) ||
      (needEffortRestore && !def.effort)
    ) {
      const cfg = await this.readConfig().catch(() => ({} as Record<string, unknown>))
      def = {
        model: def.model ?? (typeof cfg.model === 'string' ? cfg.model : undefined),
        effort: def.effort ?? (typeof cfg.model_reasoning_effort === 'string' ? cfg.model_reasoning_effort : undefined),
        approvalPolicy: def.approvalPolicy ?? (typeof cfg.approval_policy === 'string' ? cfg.approval_policy : 'on-request'),
        sandbox: def.sandbox ?? (typeof cfg.sandbox_mode === 'string' ? cfg.sandbox_mode : 'workspace-write')
      }
      this.keyDefaults.set(key, def)
    }
    const turnApproval = policy?.approvalPolicy ?? (needModeRestore ? def.approvalPolicy : undefined)
    const turnSandbox = policy?.sandbox ?? (needModeRestore ? def.sandbox : undefined)
    const turnModel = model ?? (needModelRestore ? def.model : undefined)
    const turnEffort = effort ?? (needEffortRestore ? def.effort : undefined)

    // Codex 的 slash 指令是它的終端機介面實作的，這裡對應到 app-server 的操作
    const slash = o.prompt?.trim().match(/^\/(compact|review|init)(?:\s+([\s\S]*))?$/)
    const prompt = slash?.[1] === 'init' ? INIT_PROMPT : o.prompt
    const input: unknown[] = prompt ? [{ type: 'text', text: prompt, text_elements: [] }] : []
    if (o.images?.length) {
      for (const path of await saveImagesToTemp(o.images)) input.push({ type: 'localImage', path })
    }

    const done = new Promise<void>((resolve) => {
      const turn: ActiveTurn = {
        threadId: threadId!,
        wroteText: false,
        streamedItems: new Set(),
        shownErrors: new Set(),
        finish: () => {
          if (turn.finished) return
          turn.finished = true
          if (this.active.get(key) === turn) this.active.delete(key)
          this.clearKeyPerms(key, false)
          resolve()
        }
      }
      this.active.set(key, turn)
    })
    const turnState = this.active.get(key)!

    try {
      let res: any
      if (slash?.[1] === 'compact') {
        // 壓縮會在 thread 上開一個 turn，turnId 由 turn/started 通知補上
        await this.request('thread/compact/start', { threadId })
      } else if (o.codexReviewTarget) {
        res = await this.request('review/start', {
          threadId,
          target: o.codexReviewTarget,
          delivery: 'inline'
        })
      } else if (slash?.[1] === 'review') {
        const focus = slash[2]?.trim()
        res = await this.request('review/start', {
          threadId,
          target: focus ? { type: 'custom', instructions: focus } : { type: 'uncommittedChanges' },
          delivery: 'inline'
        })
      } else {
        const prevCwd = this.keyCwds.get(key)
        const cwdChanged = prevCwd !== cwd
        if (cwdChanged) this.keyCwds.set(key, cwd)
        this.keyOverridden.set(key, {
          mode: Boolean(policy),
          model: Boolean(model),
          effort: Boolean(effort)
        })
        res = await this.request('turn/start', {
          threadId,
          input,
          ...(cwdChanged ? { cwd } : {}),
          model: turnModel,
          effort: turnEffort,
          ...(turnApproval ? { approvalPolicy: turnApproval } : {}),
          ...(turnSandbox ? { sandboxPolicy: sandboxPolicy(turnSandbox) } : {})
        })
      }
      if (res?.turn?.id) turnState.turnId = res.turn.id
      if (turnState.stopped && turnState.turnId) {
        void this.request('turn/interrupt', { threadId, turnId: turnState.turnId }).catch(() => {})
      }
    } catch (err) {
      turnState.hadError = true
      const message = err instanceof Error ? err.message : String(err)
      if (!turnState.stopped) this.emit({ type: 'error', key, message })
      turnState.finish()
    }

    await done
    this.emit({ type: 'done', key, exitCode: turnState.hadError || turnState.shownErrors.size > 0 ? 1 : 0 })
  }

  hasActive(): boolean {
    return Boolean(this.proc) || this.active.size > 0
  }

  async stop(keyOrTid: string): Promise<void> {
    const key = this.keyThreads.has(keyOrTid) ? keyOrTid : (this.threadToKey.get(keyOrTid) ?? keyOrTid)
    const turn = this.active.get(key)
    this.clearKeyPerms(key, true)
    if (!turn || turn.finished) return
    turn.stopped = true
    let resolveWait!: () => void
    const wait = new Promise<void>((resolve) => {
      resolveWait = resolve
    })
    const timer = setTimeout(() => {
      turn.finish()
      resolveWait()
    }, 3000)
    const orig = turn.finish
    turn.finish = () => {
      clearTimeout(timer)
      orig()
      resolveWait()
    }
    if (turn.turnId) {
      await this.request('turn/interrupt', { threadId: turn.threadId, turnId: turn.turnId }).catch(() => {})
    }
    if (!turn.finished) await wait
  }

  forget(keyOrTid: string): void {
    const key = this.keyThreads.has(keyOrTid) ? keyOrTid : (this.threadToKey.get(keyOrTid) ?? keyOrTid)
    const tid = this.keyThreads.get(key)
    this.keyThreads.delete(key)
    if (tid && this.threadToKey.get(tid) === key) this.threadToKey.delete(tid)
    if (this.threadToKey.get(keyOrTid) === key) this.threadToKey.delete(keyOrTid)
    this.keyCwds.delete(key)
    this.keyDefaults.delete(key)
    this.keyOverridden.delete(key)
  }

  /** 使用 `thread/fork` 從既有 Codex thread 建立新分支。 */
  async forkThread(threadId: string, cwd?: string): Promise<{ sessionId: string }> {
    if (!SAFE_ID.test(threadId)) throw new Error(t('無效的對話 ID'))
    await this.ensureReady()
    const resolvedCwd = cwd && existsSync(cwd) ? cwd : homedir()
    const res = await this.request('thread/fork', {
      threadId,
      cwd: resolvedCwd,
      excludeTurns: true
    })
    const forkedId = String(res?.thread?.id || '')
    if (!forkedId) throw new Error(t('建立分支失敗：CLI 未回傳新對話 ID'))
    return { sessionId: forkedId }
  }

  /** 使用 ephemeral thread 執行旁支提問（/side、/btw），不寫入歷史與側欄。 */
  async askSideQuestion(opts: {
    threadId?: string
    cwd?: string
    prompt: string
    model?: string
    effort?: string
  }): Promise<{ text: string }> {
    await this.ensureReady()
    const resolvedCwd = cwdExists(opts.cwd) ? opts.cwd! : homedir()
    const safeModel = opts.model && SAFE_TOKEN.test(opts.model) ? opts.model : undefined
    const safeEffort = opts.effort && SAFE_TOKEN.test(opts.effort) ? opts.effort : undefined

    const threadRes =
      opts.threadId && SAFE_ID.test(opts.threadId)
        ? await this.request('thread/fork', {
            threadId: opts.threadId,
            cwd: resolvedCwd,
            ephemeral: true,
            excludeTurns: true
          })
        : await this.request('thread/start', {
            cwd: resolvedCwd,
            ephemeral: true
          })
    const ephemeralThreadId = String(threadRes?.thread?.id || '')
    if (!ephemeralThreadId) throw new Error(t('無法建立 Codex 旁支對話'))

    const resultPromise = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.sideCollectors.delete(ephemeralThreadId)) {
          reject(new Error(t('旁支提問逾時（120 秒）')))
        }
      }, 120000)
      this.sideCollectors.set(ephemeralThreadId, {
        text: '',
        streamedItems: new Set(),
        resolve: (text) => {
          clearTimeout(timer)
          resolve(text)
        },
        reject: (err) => {
          clearTimeout(timer)
          reject(err)
        }
      })
    })

    try {
      await this.request('turn/start', {
        threadId: ephemeralThreadId,
        input: [{ type: 'text', text: opts.prompt, text_elements: [] }],
        ...(safeModel ? { model: safeModel } : {}),
        ...(safeEffort ? { effort: safeEffort } : {}),
        approvalPolicy: 'never',
        sandboxPolicy: { type: 'readOnly', networkAccess: false }
      })
    } catch (err) {
      const sc = this.sideCollectors.get(ephemeralThreadId)
      if (sc) {
        this.sideCollectors.delete(ephemeralThreadId)
        sc.reject(err instanceof Error ? err : new Error(String(err)))
      }
    }

    const text = await resultPromise
    return { text }
  }

  /** 讀取帳號可用的模型；失敗時回傳空陣列。 */
  async listModels(): Promise<{ models: ModelOption[]; defaultModel?: string }> {
    await this.ensureReady()
    const res = await this.request('model/list', {})
    const data: any[] = Array.isArray(res?.data) ? res.data : []
    const models: ModelOption[] = data
      .filter((m) => m && !m.hidden && typeof m.model === 'string')
      .map((m) => ({
        id: String(m.model),
        name: String(m.displayName || m.model),
        description: typeof m.description === 'string' ? m.description : undefined,
        efforts: Array.isArray(m.supportedReasoningEfforts)
          ? m.supportedReasoningEfforts.map((e: any) => String(e?.reasoningEffort || '')).filter(Boolean)
          : undefined,
        defaultEffort: typeof m.defaultReasoningEffort === 'string' ? m.defaultReasoningEffort : undefined
      }))
    const def = data.find((m) => m?.isDefault)
    return { models, defaultModel: def ? String(def.model) : undefined }
  }

  /** 目前生效的設定（不需要登入）。 */
  async readConfig(): Promise<Record<string, unknown>> {
    await this.ensureReady()
    const res = await this.request('config/read', {})
    return (res?.config ?? {}) as Record<string, unknown>
  }

  /** 寫入一個設定到使用者的 config.toml，由 Codex 驗證並保留檔案其他內容。 */
  async writeConfig(keyPath: string, value: unknown): Promise<void> {
    await this.ensureReady()
    await this.request('config/value/write', { keyPath, value, mergeStrategy: 'replace' })
  }

  /** 帳號的額度（需要已登入）。 */
  async readRateLimits(): Promise<any> {
    await this.ensureReady()
    return this.request('account/rateLimits/read', {})
  }

  async listHooks(cwd?: string, threadId?: string): Promise<HookGroupEntry[]> {
    await this.ensureReady()
    const res = await this.request(
      'hooks/list',
      threadId && SAFE_ID.test(threadId) ? { threadId } : { cwds: cwd && existsSync(cwd) ? [cwd] : [] }
    )
    const entries: any[] = Array.isArray(res?.data) ? res.data : []
    const groups = new Map<string, HookGroupEntry['items']>()
    for (const entry of entries) {
      const hooks: any[] = Array.isArray(entry?.hooks) ? entry.hooks : []
      for (const h of hooks) {
        const event = String(h?.event || h?.hookEvent || 'Hook')
        const list = groups.get(event) ?? []
        list.push({
          name: String(h?.name || h?.id || 'hook'),
          matcher: typeof h?.matcher === 'string' ? h.matcher : undefined,
          command: String(h?.command || h?.script || JSON.stringify(h)),
          source: String(h?.source || entry?.cwd || 'config.toml'),
          filePath: typeof h?.filePath === 'string' ? h.filePath : undefined
        })
        groups.set(event, list)
      }
    }
    return [...groups.entries()].map(([event, items]) => ({ event, items }))
  }

  async listExperimentalFeatures(threadId?: string): Promise<ExperimentalFeatureItem[]> {
    await this.ensureReady()
    const res = await this.request('experimentalFeature/list', threadId && SAFE_ID.test(threadId) ? { threadId } : {})
    const data: any[] = Array.isArray(res?.data) ? res.data : []
    return data.map((f) => ({
      name: String(f.name || ''),
      displayName: typeof f.displayName === 'string' ? f.displayName : undefined,
      description: typeof f.description === 'string' ? f.description : undefined,
      stage: String(f.stage || 'experimental'),
      enabled: Boolean(f.enabled),
      defaultEnabled: Boolean(f.defaultEnabled)
    }))
  }

  async setExperimentalFeature(name: string, enabled: boolean): Promise<void> {
    if (!SAFE_TOKEN.test(name)) throw new Error(t('無效的功能名稱'))
    await this.ensureReady()
    await this.request('experimentalFeature/enablement/set', { enablement: { [name]: enabled } })
    await this.writeConfig(`features.${name}`, enabled).catch(() => {})
  }

  async listApps(threadId?: string): Promise<CodexAppItem[]> {
    const now = Date.now()
    if (this.appsCache && now - this.appsCache.at < 5 * 60 * 1000) return this.appsCache.items
    if (this.appsInflight) return this.appsInflight
    this.appsInflight = (async () => {
      await this.ensureReady()
      const res = await this.request('app/list', threadId && SAFE_ID.test(threadId) ? { threadId } : {})
      const data: any[] = Array.isArray(res?.data) ? res.data : []
      const items: CodexAppItem[] = data
        .map((a) => ({
          id: String(a.id || ''),
          name: String(a.name || a.id || ''),
          description: typeof a.description === 'string' ? a.description : undefined,
          isEnabled: a.isEnabled !== false,
          isAccessible: Boolean(a.isAccessible)
        }))
        .sort(
          (a, b) =>
            Number(b.isAccessible) - Number(a.isAccessible) ||
            Number(b.isEnabled) - Number(a.isEnabled) ||
            a.name.localeCompare(b.name)
        )
      this.appsCache = { at: Date.now(), items }
      return items
    })().finally(() => {
      this.appsInflight = undefined
    })
    return this.appsInflight
  }

  async detectExternalImports(cwd?: string): Promise<CodexImportCandidate[]> {
    await this.ensureReady()
    const res = await this.request('externalAgentConfig/detect', {
      includeHome: true,
      ...(cwd && existsSync(cwd) ? { cwds: [cwd] } : {})
    })
    const items: any[] = Array.isArray(res?.items) ? res.items : []
    return items.map((it) => ({
      itemType: String(it.itemType || 'config'),
      description: String(it.description || it.itemType || ''),
      cwd: typeof it.cwd === 'string' ? it.cwd : null,
      raw: it
    }))
  }

  async runExternalImport(items: unknown[]): Promise<void> {
    await this.ensureReady()
    await this.request('externalAgentConfig/import', { migrationItems: items })
  }

  async readDebugConfig(cwd?: string): Promise<HookGroupEntry[]> {
    await this.ensureReady()
    const res = await this.request('config/read', {
      ...(cwd && existsSync(cwd) ? { cwd } : {}),
      includeLayers: true
    })
    const groups: HookGroupEntry[] = []
    if (res?.config && typeof res.config === 'object') {
      groups.push({
        event: t('合併後生效設定'),
        items: Object.entries<unknown>(res.config).map(([k, v]) => ({
          name: k,
          command: typeof v === 'string' ? v : JSON.stringify(v),
          source: 'effective'
        }))
      })
    }
    const layers: any[] = Array.isArray(res?.layers) ? res.layers : []
    for (const layer of layers) {
      const src = layer?.name
      const title =
        typeof src === 'string'
          ? src
          : src?.file
            ? `${src.type || 'file'}: ${src.file}`
            : JSON.stringify(src || 'layer')
      const cfg = layer?.config && typeof layer.config === 'object' ? Object.entries<unknown>(layer.config) : []
      groups.push({
        event: title,
        items: cfg.map(([k, v]) => ({
          name: k,
          command: typeof v === 'string' ? v : JSON.stringify(v),
          source: layer?.disabledReason ? `disabled: ${layer.disabledReason}` : `v${layer?.version || '?'}`,
          filePath: typeof src?.file === 'string' ? src.file : undefined
        }))
      })
    }
    return groups
  }

  getWarnings(): Array<{ threadId?: string; message: string; at: number }> {
    return [...this.warnings]
  }

  async uploadFeedback(classification: string, reason: string, threadId?: string): Promise<void> {
    await this.ensureReady()
    await this.request('feedback/upload', {
      classification: classification.trim() || 'other',
      reason: reason.trim() || null,
      includeLogs: false,
      ...(threadId && SAFE_ID.test(threadId) ? { threadId } : {})
    })
  }

  async threadGoal(
    action: 'get' | 'set' | 'clear',
    threadId: string,
    objective?: string
  ): Promise<{ objective?: string; status?: string }> {
    if (!SAFE_ID.test(threadId)) throw new Error(t('無效的對話 ID'))
    await this.ensureReady()
    if (action === 'get') {
      const res = await this.request('thread/goal/get', { threadId })
      const g = res?.goal ?? res
      return {
        objective: typeof g?.objective === 'string' ? g.objective : undefined,
        status: typeof g?.status === 'string' ? g.status : undefined
      }
    }
    if (action === 'clear') {
      await this.request('thread/goal/clear', { threadId, origin: 'user' })
      return {}
    }
    const res = await this.request('thread/goal/set', {
      threadId,
      objective: objective?.trim() || '',
      origin: 'user'
    })
    const g = res?.goal ?? res
    return {
      objective: typeof g?.objective === 'string' ? g.objective : objective?.trim(),
      status: typeof g?.status === 'string' ? g.status : 'active'
    }
  }

  async archiveThread(threadId: string): Promise<void> {
    if (!SAFE_ID.test(threadId)) throw new Error(t('無效的對話 ID'))
    await this.ensureReady()
    await this.request('thread/archive', { threadId })
  }

  async listThreads(limit = 20): Promise<Array<{ id: string; title: string; cwd?: string; updatedAt?: number }>> {
    await this.ensureReady()
    const res = await this.request('thread/list', { limit, archived: false })
    const data: any[] = Array.isArray(res?.data) ? res.data : []
    return data
      .filter((th) => th && typeof th.id === 'string')
      .map((th) => ({
        id: String(th.id),
        title: String(th.name || th.preview || th.id),
        cwd: typeof th.cwd === 'string' ? th.cwd : undefined,
        updatedAt: typeof th.updatedAt === 'number' ? th.updatedAt * 1000 : undefined
      }))
  }

  shutdown(): void {
    this.appsCache = undefined
    this.appsInflight = undefined
    if (!this.proc) return
    const child = this.proc
    this.handleProcessExit(child, new Error(t('codex app-server 已關閉')))
    void killTree(child)
  }
}

export async function withCodexClient<T>(
  fn: (client: CodexAppClient) => Promise<T>,
  timeoutMs = 20000
): Promise<T> {
  const client = new CodexAppClient()
  try {
    return await withTimeout(fn(client), timeoutMs)
  } finally {
    client.shutdown()
  }
}

function cwdExists(p?: string): boolean {
  return Boolean(p && existsSync(p))
}

function normalizeSandboxName(sb: unknown): string | undefined {
  if (typeof sb === 'string' && sb.trim()) return sb.trim()
  if (sb && typeof sb === 'object' && typeof (sb as any).type === 'string') {
    const tp = (sb as any).type
    if (tp === 'readOnly') return 'read-only'
    if (tp === 'dangerFullAccess') return 'danger-full-access'
    if (tp === 'workspaceWrite') return 'workspace-write'
  }
  return undefined
}
