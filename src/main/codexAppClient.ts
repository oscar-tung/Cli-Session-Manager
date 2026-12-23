import { ChildProcess, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import type { ModelOption, PermissionOption, SendPromptOptions, StreamEvent } from '../shared/types'
import pkg from '../../package.json'
import { saveImagesToTemp } from './attachments'
import { resolveCliBinary } from './cliDetect'
import { killTree } from './procUtil'
import { getShellEnv } from './shellEnv'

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

const SAFE_ID = /^[0-9A-Za-z_-]+$/
const SAFE_TOKEN = /^[0-9A-Za-z._:-]+$/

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
  private active = new Map<string, ActiveTurn>()
  /** requestId（給 UI 的）-> 待回覆的 server request */
  private pendingPerms = new Map<string, PendingPermission>()
  /** fileChange item 的檔案清單，權限卡片用來顯示要改哪些檔案。 */
  private fileChanges = new Map<string, string[]>()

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
      windowsHide: true
    })
    this.proc = child
    this.buffer = ''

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

    await this.request('initialize', {
      clientInfo: { name: pkg.name || 'cli-session-manager', title: 'CLI Session Manager', version: pkg.version },
      capabilities: null
    })
    this.notify('initialized')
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
      if (!turn.stopped) this.emit({ type: 'error', key, message: err.message })
      turn.finish()
    }
    this.active.clear()
    this.keyThreads.clear()
    this.threadToKey.clear()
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
    const key = this.threadToKey.get(String(params.threadId || ''))
    const isCommand = method === 'item/commandExecution/requestApproval'
    const isFile = method === 'item/fileChange/requestApproval'
    if (!key || (!isCommand && !isFile)) {
      // 其他互動（例如 MCP elicitation、要求使用者輸入）目前不支援
      this.respondError(rpcId, t('CLI Session Manager 不支援此請求'))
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
    if (method === 'serverRequest/resolved') {
      const reqId = `codex-${params.requestId}`
      const entry = this.pendingPerms.get(reqId)
      if (entry) {
        this.pendingPerms.delete(reqId)
        this.emit({ type: 'permission_resolved', key: entry.key, requestId: reqId })
      }
      return
    }

    const key = this.threadToKey.get(String(params.threadId || ''))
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
        if (typeof params.delta === 'string') this.emit({ type: 'thinking_delta', key, delta: params.delta })
        return
      case 'item/reasoning/summaryPartAdded':
        this.emit({ type: 'thinking_delta', key, delta: '\n\n' })
        return
      case 'item/started':
        this.onItem(key, params.item, false)
        return
      case 'item/completed':
        this.onItem(key, params.item, true)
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
        if (t.status === 'failed' && message && !turn.shownErrors.has(message) && !turn.stopped) {
          this.emit({ type: 'error', key, message })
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
    const model = o.model && SAFE_TOKEN.test(o.model) ? o.model : undefined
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
      this.emit({ type: 'session', key, sessionId: threadId, model: res?.model || model, mode: o.mode })
    } else {
      this.emit({ type: 'session', key, sessionId: threadId, model })
    }

    // Codex 的 slash 指令是它的終端機介面實作的，這裡對應到 app-server 的操作
    const slash = o.prompt?.trim().match(/^\/(compact|review|init)(?:\s+([\s\S]*))?$/)
    const prompt = slash?.[1] === 'init' ? INIT_PROMPT : o.prompt
    const input: unknown[] = prompt ? [{ type: 'text', text: prompt, text_elements: [] }] : []
    if (o.images?.length) {
      for (const path of await saveImagesToTemp(o.images)) input.push({ type: 'localImage', path })
    }

    const done = new Promise<void>((resolve) => {
      this.active.set(key, {
        threadId: threadId!,
        wroteText: false,
        streamedItems: new Set(),
        shownErrors: new Set(),
        finish: () => {
          if (this.active.get(key)?.threadId === threadId) this.active.delete(key)
          this.clearKeyPerms(key, false)
          resolve()
        }
      })
    })
    const turnState = this.active.get(key)!

    try {
      let res: any
      if (slash?.[1] === 'compact') {
        // 壓縮會在 thread 上開一個 turn，turnId 由 turn/started 通知補上
        await this.request('thread/compact/start', { threadId })
      } else if (slash?.[1] === 'review') {
        const focus = slash[2]?.trim()
        res = await this.request('review/start', {
          threadId,
          target: focus ? { type: 'custom', instructions: focus } : { type: 'uncommittedChanges' },
          delivery: 'inline'
        })
      } else {
        res = await this.request('turn/start', {
          threadId,
          input,
          model,
          effort,
          ...(policy ? { approvalPolicy: policy.approvalPolicy, sandboxPolicy: sandboxPolicy(policy.sandbox) } : {})
        })
      }
      if (res?.turn?.id) turnState.turnId = res.turn.id
      if (turnState.stopped && turnState.turnId) {
        void this.request('turn/interrupt', { threadId, turnId: turnState.turnId }).catch(() => {})
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (!turnState.stopped) this.emit({ type: 'error', key, message })
      turnState.finish()
    }

    await done
    this.emit({ type: 'done', key, exitCode: turnState.shownErrors.size > 0 ? 1 : 0 })
  }

  async stop(key: string): Promise<void> {
    const turn = this.active.get(key)
    this.clearKeyPerms(key, true)
    if (!turn) return
    turn.stopped = true
    if (turn.turnId) {
      await this.request('turn/interrupt', { threadId: turn.threadId, turnId: turn.turnId }).catch(() => {})
    }
    // 等 turn/completed；app-server 沒回應時不要讓 UI 卡住
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        turn.finish()
        resolve()
      }, 3000)
      const orig = turn.finish
      turn.finish = () => {
        clearTimeout(timer)
        orig()
        resolve()
      }
    })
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

  shutdown(): void {
    if (!this.proc) return
    const child = this.proc
    this.handleProcessExit(child, new Error(t('codex app-server 已關閉')))
    void killTree(child)
  }
}

function oneLine(s: string, max = 90): string {
  const clean = s.replace(/\s+/g, ' ').trim()
  return clean.length > max ? clean.slice(0, max - 1) + '…' : clean
}
