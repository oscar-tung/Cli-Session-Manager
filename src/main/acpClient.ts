import { ChildProcess, spawn } from 'child_process'
import { existsSync } from 'fs'
import { homedir } from 'os'
import type {
  PermissionOption,
  PermissionRequestPayload,
  SendPromptOptions,
  StreamEvent
} from '../shared/types'
import pkg from '../../package.json'
import { resolveCliBinary } from './cliDetect'
import { DETACHED_GROUP, killTree } from './procUtil'
import { getShellEnv } from './shellEnv'
import { summarizeToolArgs } from './toolSummary'
import { acpNativeCommands, setNativeCommands } from './nativeCommands'
import { normalizeExtraDirs } from './sessionOps'
import { SAFE_ID, SAFE_MODEL_ID, SAFE_TOKEN, UUID } from './validate'
import { t } from '../shared/i18n'

interface PendingRpc {
  resolve: (value: any) => void
  reject: (err: Error) => void
}

interface PendingPermission {
  key: string
  sessionId: string
  rpcId: string | number
  options: PermissionOption[]
}

interface ActiveKeyState {
  sessionId: string
  stopped?: boolean
  onDone?: () => void
}

export class AcpClient {
  private proc: ChildProcess | null = null
  private initPromise: Promise<void> | null = null
  private nextId = 1
  private pendingRpc = new Map<number, PendingRpc>()
  private buffer = ''
  /** initialize 回報的 promptCapabilities.image。 */
  private imageSupported = false

  /** key -> ACP sessionId */
  private keySessions = new Map<string, string>()
  /** ACP sessionId -> 目前使用中的 key */
  private sessionToKey = new Map<string, string>()
  /** key -> ACP 預設模式 */
  private keyDefaultModes = new Map<string, string>()
  /** key -> 上次主動設定的模式 */
  private keyAppliedModes = new Map<string, string>()
  /** key -> ACP 預設模型 */
  private keyDefaultModels = new Map<string, string>()
  /** key -> 上次主動設定的模型 */
  private keyAppliedModels = new Map<string, string>()
  /** key -> ACP 預設思考強度 */
  private keyDefaultEfforts = new Map<string, string>()
  /** key -> 上次主動設定的思考強度 */
  private keyAppliedEfforts = new Map<string, string>()
  /** key -> 目前 ACP session 套用的附加目錄 */
  private keyExtraDirs = new Map<string, string[]>()
  /** 正在執行 session/prompt 的 key */
  private activeKeys = new Map<string, ActiveKeyState>()
  /** requestId -> 待回覆的權限 RPC 資訊 */
  private pendingPerms = new Map<string, PendingPermission>()

  constructor(
    private provider: 'agy' | 'opencode',
    private acpArgs: string[],
    private emit: (ev: StreamEvent) => void
  ) {}

  private async ensureReady(): Promise<void> {
    if (this.proc && !this.proc.killed && this.initPromise) {
      return this.initPromise
    }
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
    const resolved = resolveCliBinary(this.provider, env)
    if (!resolved) {
      throw new Error(t('找不到 {0} CLI 執行檔', this.provider))
    }

    const args = [...resolved.prefixArgs, ...this.acpArgs]
    const child = spawn(resolved.file, args, {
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
        if (!line) continue
        this.handleLine(line)
      }
    })

    child.stderr?.on('data', () => {
      // ACP server 可能把診斷訊息寫到 stderr；除非程序崩潰否則忽略
    })

    child.on('error', (err) => {
      this.handleProcessExit(child, err)
    })

    child.on('close', (code) => {
      this.handleProcessExit(child, new Error(`${this.provider} acp ended (code ${code ?? 1})`))
    })

    try {
      const init = await this.request('initialize', {
        protocolVersion: 1,
        clientInfo: { name: pkg.name || 'cli-session-manager', version: pkg.version || '0.3.0' }
      })
      this.imageSupported = Boolean(init?.agentCapabilities?.promptCapabilities?.image)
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

    for (const [, pending] of this.pendingRpc) {
      pending.reject(err)
    }
    this.pendingRpc.clear()

    for (const [reqId, perm] of this.pendingPerms) {
      this.emit({ type: 'permission_resolved', key: perm.key, requestId: reqId })
    }
    this.pendingPerms.clear()

    for (const [key] of this.activeKeys) {
      this.emit({ type: 'error', key, message: err.message })
      this.emit({ type: 'done', key, exitCode: 1 })
    }
    this.activeKeys.clear()
    this.keySessions.clear()
    this.sessionToKey.clear()
    this.keyDefaultModes.clear()
    this.keyAppliedModes.clear()
    this.keyDefaultModels.clear()
    this.keyAppliedModels.clear()
    this.keyDefaultEfforts.clear()
    this.keyAppliedEfforts.clear()
    this.keyExtraDirs.clear()
  }

  private sendRaw(payload: unknown): void {
    if (!this.proc?.stdin || this.proc.stdin.destroyed) {
      throw new Error(`${this.provider} acp stdin is not writable`)
    }
    this.proc.stdin.write(JSON.stringify(payload) + '\n')
  }

  private request(method: string, params: unknown): Promise<any> {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pendingRpc.set(id, { resolve, reject })
      try {
        this.sendRaw({ jsonrpc: '2.0', id, method, params })
      } catch (err) {
        this.pendingRpc.delete(id)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  private notify(method: string, params: unknown): void {
    try {
      this.sendRaw({ jsonrpc: '2.0', method, params })
    } catch {
      // 程序已結束時忽略
    }
  }

  private respond(id: string | number, result: unknown): void {
    try {
      this.sendRaw({ jsonrpc: '2.0', id, result })
    } catch {
      // 程序已結束時忽略
    }
  }

  private handleLine(line: string): void {
    let msg: any
    try {
      msg = JSON.parse(line)
    } catch {
      return
    }

    // 我們送出的 JSON-RPC 請求的回應
    if (msg.id !== undefined && !msg.method) {
      const pending = this.pendingRpc.get(Number(msg.id))
      if (!pending) return
      this.pendingRpc.delete(Number(msg.id))
      if (msg.error) {
        pending.reject(new Error(msg.error.message || JSON.stringify(msg.error)))
      } else {
        pending.resolve(msg.result)
      }
      return
    }

    // server 發起的請求（例如 session/request_permission）
    if (msg.id !== undefined && msg.method) {
      if (msg.method === 'session/request_permission') {
        this.handlePermissionRequest(msg.id, msg.params)
      } else {
        this.respondError(msg.id, `Unsupported ACP method: ${msg.method}`)
      }
      return
    }

    // server 通知
    if (msg.method === 'session/update' && msg.params) {
      this.handleSessionUpdate(msg.params)
    }
  }

  private respondError(id: string | number, message: string): void {
    try {
      this.sendRaw({ id, error: { code: -32601, message } })
    } catch {
      /* 程序已結束 */
    }
  }

  private handlePermissionRequest(rpcId: string | number, params: any): void {
    const sessionId = typeof params?.sessionId === 'string' ? params.sessionId : ''
    const key = this.sessionToKey.get(sessionId)
    const st = key ? this.activeKeys.get(key) : undefined
    if (!key || !st || st.stopped) {
      this.respond(rpcId, { outcome: { outcome: 'cancelled' } })
      return
    }

    const requestId = `${this.provider}-acp-${rpcId}`
    const tc = params?.toolCall || {}
    const rawToolName = String(tc.title || tc.kind || 'tool')
    const rawDetail =
      summarizeToolArgs(tc.rawInput) ||
      (typeof tc.rawInput === 'string'
        ? tc.rawInput
        : tc.rawInput
          ? JSON.stringify(tc.rawInput, null, 2)
          : undefined)

    const options: PermissionOption[] = Array.isArray(params?.options)
      ? params.options.map((opt: any) => {
          const kind = normalizeOptionKind(opt.kind)
          return {
            optionId: String(opt.optionId || ''),
            name: translateAcpOptionName(kind),
            kind
          }
        })
      : [
          { optionId: 'allow', name: t('允許一次'), kind: 'allow_once' },
          { optionId: 'deny', name: t('拒絕'), kind: 'reject_once' }
        ]

    const isEditTool =
      tc.kind === 'edit' || /\b(edit|write|replace|patch|create|modify)\b/i.test(`${tc.kind ?? ''} ${rawToolName}`)
    if (this.provider === 'agy' && isEditTool && !options.some((o) => o.kind === 'allow_always')) {
      const allowIdx = options.findIndex((o) => o.kind === 'allow_once')
      options.splice(allowIdx >= 0 ? allowIdx + 1 : 1, 0, {
        optionId: '__accept_edits__',
        name: t('本對話自動允許編輯'),
        kind: 'allow_always'
      })
    }

    const toolName = translateAcpToolName(tc.kind, rawToolName, isEditTool)
    const rawTitle = typeof tc.title === 'string' ? tc.title.trim() : ''
    const title = !rawTitle || rawTitle.toLowerCase() === String(tc.kind ?? '').toLowerCase() ? toolName : rawTitle

    this.pendingPerms.set(requestId, { key, sessionId, rpcId, options })
    const request: PermissionRequestPayload = {
      requestId,
      toolName,
      title,
      detail: rawDetail,
      options
    }
    this.emit({ type: 'permission_request', key, request })
  }

  private handleSessionUpdate(params: any): void {
    const sessionId = typeof params?.sessionId === 'string' ? params.sessionId : ''
    const upd = params?.update || params
    const kind = upd?.sessionUpdate
    if (kind === 'available_commands_update') {
      // 可能在 session 對應到對話之前就送來，先記下清單
      const commands = acpNativeCommands(upd.availableCommands)
      setNativeCommands(this.provider, commands)
      const k = this.sessionToKey.get(sessionId)
      if (k) this.emit({ type: 'commands', key: k, commands })
      return
    }

    const key = this.sessionToKey.get(sessionId)
    const st = key ? this.activeKeys.get(key) : undefined
    if (!key || !st || st.stopped) return
    if (kind === 'agent_thought_chunk') {
      const text = extractContentText(upd.content)
      if (text) this.emit({ type: 'thinking_delta', key, delta: text })
      return
    }
    if (kind === 'agent_message_chunk') {
      const text = extractContentText(upd.content)
      if (text) this.emit({ type: 'text_delta', key, delta: text })
      return
    }
    if (kind === 'tool_call') {
      const id = String(upd.toolCallId || upd.id || '')
      const name = String(upd.title || upd.kind || 'tool')
      const summary = summarizeToolArgs(upd.rawInput)
      this.emit({ type: 'tool_start', key, id, name, summary })
      return
    }
    if (kind === 'tool_call_update') {
      const id = String(upd.toolCallId || upd.id || '')
      const status = String(upd.status || '')
      if (status === 'completed' || status === 'failed') {
        this.emit({ type: 'tool_done', key, id, isError: status === 'failed' })
      }
    }
  }

  async send(o: SendPromptOptions): Promise<void> {
    const key = o.key
    if (this.activeKeys.has(key)) {
      await this.stop(key)
    }

    await this.ensureReady()
    if (o.images?.length && !this.imageSupported) {
      this.emit({ type: 'error', key, message: t('這個 CLI 不支援圖片輸入，請移除圖片後再送出。') })
      this.emit({ type: 'done', key, exitCode: 1 })
      return
    }

    const cwd = o.cwd && existsSync(o.cwd) ? o.cwd : homedir()
    const extraDirs = normalizeExtraDirs(o.extraDirs)
    const safeResume = o.resumeId && SAFE_ID.test(o.resumeId) ? o.resumeId : undefined
    const safeMode = o.mode && SAFE_TOKEN.test(o.mode) ? o.mode : undefined
    const safeModel = o.model && SAFE_MODEL_ID.test(o.model) ? o.model : undefined
    const safeEffort = o.effort && SAFE_TOKEN.test(o.effort) ? o.effort : undefined

    // 若對話附加目錄有異動，重新 resume session 以套用新的 additionalDirectories
    const existingSid = this.keySessions.get(key)
    const prevDirs = this.keyExtraDirs.get(key) ?? []
    if (existingSid && !sameStringArray(prevDirs, extraDirs)) {
      this.forget(key)
    }

    let sessionId = this.keySessions.get(key) || safeResume || existingSid
    let sessionRes: any

    const requestWithDirs = async (method: string, base: Record<string, unknown>) => {
      if (extraDirs.length === 0) return this.request(method, base)
      try {
        return await this.request(method, { ...base, additionalDirectories: extraDirs })
      } catch {
        return this.request(method, base)
      }
    }

    if (!sessionId) {
      sessionRes = await requestWithDirs('session/new', { cwd, mcpServers: [] })
      sessionId = String(sessionRes?.sessionId || '')
    } else if (!this.keySessions.has(key)) {
      const targetSid = safeResume || existingSid!
      try {
        sessionRes = await requestWithDirs('session/resume', { sessionId: targetSid, cwd, mcpServers: [] })
        sessionId = targetSid
      } catch {
        try {
          sessionRes = await requestWithDirs('session/load', { sessionId: targetSid, cwd, mcpServers: [] })
          sessionId = targetSid
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err)
          this.emit({ type: 'error', key, message: t('無法接續對話 {0}：{1}', targetSid, reason) })
          this.emit({ type: 'done', key, exitCode: 1 })
          return
        }
      }
    }

    if (!sessionId) {
      this.emit({ type: 'error', key, message: t('無法建立 {0} ACP session', this.provider) })
      this.emit({ type: 'done', key, exitCode: 1 })
      return
    }

    this.keySessions.set(key, sessionId)
    this.sessionToKey.set(sessionId, key)
    this.keyExtraDirs.set(key, extraDirs)
    if (sessionRes) {
      const defMode = extractAcpConfigValue(sessionRes, 'mode') ?? (typeof sessionRes?.modes?.currentModeId === 'string' ? sessionRes.modes.currentModeId : undefined)
      const defModel = extractAcpConfigValue(sessionRes, 'model') ?? (typeof sessionRes?.models?.currentModelId === 'string' ? sessionRes.models.currentModelId : undefined)
      const defEffort = extractAcpConfigValue(sessionRes, 'thought_level')
      if (defMode) this.keyDefaultModes.set(key, defMode)
      if (defModel) this.keyDefaultModels.set(key, defModel)
      if (defEffort) this.keyDefaultEfforts.set(key, defEffort)
    }
    const state: ActiveKeyState = { sessionId }
    this.activeKeys.set(key, state)

    const fallbackDefaultMode = this.keyDefaultModes.get(key)
    const targetMode = safeMode ?? (this.keyAppliedModes.has(key) ? fallbackDefaultMode : undefined)
    let switchedMode = false
    if (targetMode && targetMode !== this.keyAppliedModes.get(key)) {
      switchedMode = await this.setSessionMode(sessionId, targetMode)
      if (switchedMode) {
        if (safeMode) this.keyAppliedModes.set(key, safeMode)
        else this.keyAppliedModes.delete(key)
      }
    }
    const appliedMode =
      (targetMode && switchedMode ? targetMode : this.keyAppliedModes.get(key)) ?? fallbackDefaultMode

    const fallbackDefaultModel = this.keyDefaultModels.get(key)
    const targetModel = safeModel ?? (this.keyAppliedModels.has(key) ? fallbackDefaultModel : undefined)
    let switchedModel = false
    if (targetModel && targetModel !== this.keyAppliedModels.get(key)) {
      switchedModel = await this.setSessionModel(sessionId, targetModel)
      if (switchedModel) {
        if (safeModel) this.keyAppliedModels.set(key, safeModel)
        else this.keyAppliedModels.delete(key)
      }
    }
    const appliedModel =
      (targetModel && switchedModel ? targetModel : this.keyAppliedModels.get(key)) ?? fallbackDefaultModel

    const fallbackDefaultEffort = this.keyDefaultEfforts.get(key)
    const targetEffort = safeEffort ?? (this.keyAppliedEfforts.has(key) ? fallbackDefaultEffort : undefined)
    if (targetEffort && targetEffort !== this.keyAppliedEfforts.get(key)) {
      const switchedEffort = await this.setSessionEffort(sessionId, targetEffort)
      if (switchedEffort) {
        if (safeEffort) this.keyAppliedEfforts.set(key, safeEffort)
        else this.keyAppliedEfforts.delete(key)
      }
    }

    this.emit({ type: 'session', key, sessionId, model: appliedModel, mode: appliedMode })

    try {
      await this.request('session/prompt', {
        sessionId,
        prompt: [
          ...(o.images ?? []).map((img) => ({ type: 'image', data: img.data, mimeType: img.mimeType })),
          ...(o.prompt ? [{ type: 'text', text: o.prompt }] : [])
        ]
      })
      if (this.activeKeys.get(key) === state) {
        this.clearKeyPendingPerms(key)
        this.activeKeys.delete(key)
        this.emit({ type: 'done', key, exitCode: 0 })
      }
    } catch (err) {
      if (this.activeKeys.get(key) === state) {
        this.clearKeyPendingPerms(key)
        this.activeKeys.delete(key)
        const msg = err instanceof Error ? err.message : String(err)
        if (!state.stopped) {
          this.emit({ type: 'error', key, message: msg })
        }
        this.emit({ type: 'done', key, exitCode: state.stopped ? 0 : 1 })
      }
    } finally {
      state.onDone?.()
    }
  }

  replyPermission(key: string, requestId: string, optionId: string): boolean {
    const entry = this.pendingPerms.get(requestId)
    if (!entry || entry.key !== key) return false
    this.pendingPerms.delete(requestId)

    if (optionId === '__accept_edits__') {
      const realOpt = entry.options.find((o) => o.kind === 'allow_once')?.optionId || 'allow'
      void this.setSessionMode(entry.sessionId, 'accept-edits')
      this.keyAppliedModes.set(key, 'accept-edits')
      this.respond(entry.rpcId, { outcome: { outcome: 'selected', optionId: realOpt } })
      this.emit({ type: 'mode_changed', key, mode: 'accept-edits' })
      this.emit({ type: 'permission_resolved', key, requestId })
      return true
    }

    this.respond(entry.rpcId, { outcome: { outcome: 'selected', optionId } })
    this.emit({ type: 'permission_resolved', key, requestId })
    return true
  }

  private async setSessionMode(sessionId: string, modeId: string): Promise<boolean> {
    try {
      await this.request('session/set_mode', { sessionId, modeId })
      return true
    } catch {
      try {
        await this.request('session/set_config_option', { sessionId, configId: 'mode', value: modeId })
        return true
      } catch {
        return false
      }
    }
  }

  private async setSessionModel(sessionId: string, modelId: string): Promise<boolean> {
    try {
      await this.request('session/set_model', { sessionId, modelId })
      return true
    } catch {
      try {
        await this.request('session/set_config_option', { sessionId, configId: 'model', value: modelId })
        return true
      } catch {
        return false
      }
    }
  }

  private async setSessionEffort(sessionId: string, effort: string): Promise<boolean> {
    try {
      await this.request('session/set_config_option', {
        sessionId,
        configId: 'thought_level',
        value: effort
      })
      return true
    } catch {
      return false
    }
  }

  hasActive(): boolean {
    return Boolean(this.proc) || this.activeKeys.size > 0
  }

  async stop(keyOrSid: string): Promise<void> {
    const key = this.keySessions.has(keyOrSid) ? keyOrSid : (this.sessionToKey.get(keyOrSid) ?? keyOrSid)
    const state = this.activeKeys.get(key)
    this.clearKeyPendingPerms(key, true)
    if (!state) return
    state.stopped = true
    this.notify('session/cancel', { sessionId: state.sessionId })
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        if (this.activeKeys.get(key) === state) this.activeKeys.delete(key)
        resolve()
      }, 1500)
      const prev = state.onDone
      state.onDone = () => {
        clearTimeout(timer)
        prev?.()
        resolve()
      }
    })
  }

  forget(keyOrSid: string): void {
    const key = this.keySessions.has(keyOrSid) ? keyOrSid : (this.sessionToKey.get(keyOrSid) ?? keyOrSid)
    const sid = this.keySessions.get(key)
    this.keySessions.delete(key)
    if (sid && this.sessionToKey.get(sid) === key) this.sessionToKey.delete(sid)
    if (this.sessionToKey.get(keyOrSid) === key) this.sessionToKey.delete(keyOrSid)
    this.keyDefaultModes.delete(key)
    this.keyAppliedModes.delete(key)
    this.keyDefaultModels.delete(key)
    this.keyAppliedModels.delete(key)
    this.keyDefaultEfforts.delete(key)
    this.keyAppliedEfforts.delete(key)
    this.keyExtraDirs.delete(key)
  }

  /** 使用 ACP `session/fork` 從既有對話建立分支。 */
  async forkSession(
    sessionId: string,
    cwd?: string,
    extraDirs?: string[]
  ): Promise<{ sessionId: string }> {
    if (!UUID.test(sessionId) && !SAFE_ID.test(sessionId)) {
      throw new Error(t('無效的對話 ID'))
    }
    await this.ensureReady()
    const resolvedCwd = cwd && existsSync(cwd) ? cwd : homedir()
    const validDirs = normalizeExtraDirs(extraDirs)
    const baseParams: Record<string, unknown> = {
      sessionId,
      cwd: resolvedCwd,
      mcpServers: []
    }
    let res: any
    if (validDirs.length > 0) {
      try {
        res = await this.request('session/fork', { ...baseParams, additionalDirectories: validDirs })
      } catch {
        res = await this.request('session/fork', baseParams)
      }
    } else {
      res = await this.request('session/fork', baseParams)
    }
    const forkedId = String(res?.sessionId || '')
    if (!forkedId) {
      throw new Error(t('建立分支失敗：CLI 未回傳新對話 ID'))
    }
    return { sessionId: forkedId }
  }

  private clearKeyPendingPerms(key: string, sendCancel = false): void {
    for (const [reqId, entry] of this.pendingPerms) {
      if (entry.key !== key) continue
      this.pendingPerms.delete(reqId)
      if (sendCancel) {
        this.respond(entry.rpcId, { outcome: { outcome: 'cancelled' } })
      }
      this.emit({ type: 'permission_resolved', key, requestId: reqId })
    }
  }

  shutdown(): void {
    if (!this.proc) return
    const child = this.proc
    this.handleProcessExit(child, new Error(`${this.provider} acp closed`))
    void killTree(child)
  }
}

function sameStringArray(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i])
}

function extractAcpConfigValue(res: any, configId: string): string | undefined {
  if (!Array.isArray(res?.configOptions)) return undefined
  const hit = res.configOptions.find((opt: any) => opt?.id === configId && typeof opt?.currentValue === 'string')
  return hit ? hit.currentValue : undefined
}

function normalizeOptionKind(kind: unknown): PermissionOption['kind'] {
  if (
    kind === 'allow_once' ||
    kind === 'allow_always' ||
    kind === 'reject_once' ||
    kind === 'reject_always'
  ) {
    return kind
  }
  return 'allow_once'
}

function translateAcpOptionName(kind: PermissionOption['kind']): string {
  switch (kind) {
    case 'allow_once':
      return t('允許一次')
    case 'allow_always':
      return t('總是允許')
    case 'reject_once':
      return t('拒絕')
    case 'reject_always':
      return t('總是拒絕')
  }
}

function translateAcpToolName(kind: unknown, fallback: string, isEditTool: boolean): string {
  const k = typeof kind === 'string' ? kind.toLowerCase() : ''
  if (k === 'edit' || isEditTool) return t('修改檔案')
  if (k === 'execute' || k === 'bash' || k === 'shell') return t('執行指令')
  if (k === 'read') return t('讀取檔案')
  if (k === 'search') return t('搜尋')
  if (k === 'fetch') return t('網路存取')
  return fallback
}

function extractContentText(content: any): string {
  if (!content) return ''
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.map(extractContentText).join('')
  }
  if (content.type === 'text' && typeof content.text === 'string') {
    return content.text
  }
  if (typeof content.text === 'string') return content.text
  return ''
}
