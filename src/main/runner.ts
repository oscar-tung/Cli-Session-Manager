import { ChildProcess, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import type { PermissionOption, ProviderId, SendPromptOptions, StreamEvent } from '../shared/types'
import { AcpClient } from './acpClient'
import { CodexAppClient } from './codexAppClient'
import { resolveCliBinary } from './cliDetect'
import { DETACHED_GROUP, killTree } from './procUtil'
import { getShellEnv } from './shellEnv'
import { summarizeToolArgs } from './toolSummary'
import { claudeNativeCommands, setNativeCommands } from './nativeCommands'
import { normalizeExtraDirs } from './sessionOps'
import { SAFE_ID, SAFE_MODEL_ID, SAFE_TOKEN, UUID } from './validate'
import { t } from '../shared/i18n'

type Emit = (ev: StreamEvent) => void

export class StreamRunner {
  private procs = new Map<string, ChildProcess>()
  private agyAcp: AcpClient
  private opencodeAcp: AcpClient
  private codexApp: CodexAppClient
  private claudePerms = new Map<
    string,
    { key: string; child: ChildProcess; input: any; suggestions?: any[] }
  >()

  constructor(private emit: Emit) {
    this.agyAcp = new AcpClient('agy', ['acp', '--stdio'], emit)
    this.opencodeAcp = new AcpClient('opencode', ['acp'], emit)
    this.codexApp = new CodexAppClient(emit)
  }

  async send(o: SendPromptOptions): Promise<void> {
    await this.stop(o.key)

    if (o.provider === 'agy' || o.provider === 'opencode') {
      const client = o.provider === 'agy' ? this.agyAcp : this.opencodeAcp
      try {
        await client.send(o)
      } catch (err) {
        this.emit({ type: 'error', key: o.key, message: err instanceof Error ? err.message : String(err) })
        this.emit({ type: 'done', key: o.key, exitCode: 1 })
      }
      return
    }
    if (o.provider === 'codex') {
      try {
        await this.codexApp.send(o)
      } catch (err) {
        this.emit({ type: 'error', key: o.key, message: err instanceof Error ? err.message : String(err) })
        this.emit({ type: 'done', key: o.key, exitCode: 1 })
      }
      return
    }

    const env = await getShellEnv()
    const resolved = resolveCliBinary(o.provider, env)
    if (!resolved) {
      this.emit({
        type: 'error',
        key: o.key,
        message: t('找不到 {0} CLI，請先安裝並確認已加入 PATH。', o.provider)
      })
      this.emit({ type: 'done', key: o.key, exitCode: 127 })
      return
    }

    const cwd = o.cwd && existsSync(o.cwd) ? o.cwd : homedir()
    const args = [...resolved.prefixArgs, ...buildClaudeArgs(o)]

    const child = spawn(resolved.file, args, {
      cwd,
      env: env as NodeJS.ProcessEnv,
      // stdin 保持開啟，用於 stream-json 輸入與雙向 control_response
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: DETACHED_GROUP,
      windowsHide: true
    })
    this.procs.set(o.key, child)
    child.stdin?.on('error', () => {})

    if (child.stdin && !child.stdin.destroyed) {
      const content = o.images?.length
        ? [
            ...o.images.map((img) => ({
              type: 'image',
              source: { type: 'base64', media_type: img.mimeType, data: img.data }
            })),
            ...(o.prompt ? [{ type: 'text', text: o.prompt }] : [])
          ]
        : o.prompt
      child.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n')
    }

    let stdoutBuf = ''
    let stderrBuf = ''
    // 追蹤 Claude stream_event 中尚未完整的 tool_use 輸入 JSON 區塊
    const claudeBlocks = new Map<number, { type: string; id?: string; name?: string; json: string }>()
    const activeToolIds = new Set<string>()

    const handleLine = (line: string) => {
      const trimmed = line.trim()
      if (!trimmed) return
      let obj: any
      try {
        obj = JSON.parse(trimmed)
      } catch {
        return
      }
      this.parseClaudeEvent(o.key, obj, claudeBlocks, child, activeToolIds)
    }

    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      stdoutBuf += chunk
      let nl: number
      while ((nl = stdoutBuf.indexOf('\n')) >= 0) {
        const line = stdoutBuf.slice(0, nl)
        stdoutBuf = stdoutBuf.slice(nl + 1)
        handleLine(line)
      }
    })

    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      stderrBuf += chunk
    })

    let closed = false
    const finish = (code: number) => {
      if (closed) return
      closed = true
      if (stdoutBuf.trim()) handleLine(stdoutBuf)
      const wasActive = this.procs.get(o.key) === child
      if (wasActive) {
        this.procs.delete(o.key)
        this.clearClaudePerms(o.key)
        for (const tid of activeToolIds) {
          this.emit({ type: 'tool_done', key: o.key, id: tid })
        }
        activeToolIds.clear()
        if (code !== 0) {
          const cleanErr = stderrBuf
            .split(/\r?\n/)
            .filter((l) => l.trim() && !l.includes('no stdin data received'))
            .join('\n')
            .trim()
          if (cleanErr) this.emit({ type: 'error', key: o.key, message: cleanErr })
        }
        this.emit({ type: 'done', key: o.key, exitCode: code })
      }
    }

    child.on('error', (err) => {
      if (this.procs.get(o.key) === child) {
        this.emit({ type: 'error', key: o.key, message: err.message })
      }
      if (child.pid === undefined) finish(1)
    })

    child.on('close', (code, signal) => finish(code ?? (signal ? 1 : 0)))
  }

  // ---------------------------------------------------------------- Claude stream-json 解析
  private parseClaudeEvent(
    key: string,
    obj: any,
    blocks: Map<number, { type: string; id?: string; name?: string; json: string }>,
    child: ChildProcess,
    activeToolIds: Set<string>
  ) {
    if (obj.type === 'control_request' && obj.request?.subtype === 'can_use_tool') {
      const requestId = String(obj.request_id || '')
      if (!requestId) return
      const req = obj.request
      const rawTool = String(req.tool_name || '')
      const displayTool = String(req.display_name || rawTool || 'tool')
      const toolName = translateClaudeToolName(rawTool, displayTool)
      const detail =
        summarizeToolArgs(req.input) ||
        (typeof req.input === 'string'
          ? req.input
          : req.input
            ? JSON.stringify(req.input, null, 2)
            : undefined)
      const isEditTool =
        /^(Edit|Write|MultiEdit|NotebookEdit)$/i.test(rawTool) ||
        (Array.isArray(req.permission_suggestions) &&
          req.permission_suggestions.some((s: any) => s?.type === 'setMode' && s?.mode === 'acceptEdits'))

      const options: PermissionOption[] = [
        { optionId: 'allow', name: t('允許一次'), kind: 'allow_once' }
      ]
      if (isEditTool) {
        options.push({ optionId: '__accept_edits__', name: t('本對話自動允許編輯'), kind: 'allow_always' })
      } else if (Array.isArray(req.permission_suggestions) && req.permission_suggestions.length > 0) {
        options.push({ optionId: 'allow_always', name: t('總是允許'), kind: 'allow_always' })
      }
      options.push({ optionId: 'deny', name: t('拒絕'), kind: 'reject_once' })

      this.claudePerms.set(requestId, {
        key,
        child,
        input: req.input ?? {},
        suggestions: Array.isArray(req.permission_suggestions) ? req.permission_suggestions : undefined
      })
      this.emit({
        type: 'permission_request',
        key,
        request: {
          requestId,
          toolName,
          title: String(req.description || toolName),
          detail,
          options
        }
      })
      return
    }
    if (obj.type === 'system' && obj.subtype === 'init') {
      this.emit({
        type: 'session',
        key,
        sessionId: obj.session_id,
        model: obj.model,
        mode: typeof obj.permissionMode === 'string' && obj.permissionMode ? obj.permissionMode : undefined
      })
      const commands = claudeNativeCommands(obj)
      if (commands) {
        setNativeCommands('claude', commands)
        this.emit({ type: 'commands', key, commands })
      }
      return
    }
    if (obj.type === 'stream_event' && obj.event) {
      const ev = obj.event
      if (ev.type === 'content_block_start' && ev.content_block) {
        const cb = ev.content_block
        blocks.set(ev.index, { type: cb.type, id: cb.id, name: cb.name, json: '' })
        if (cb.type === 'tool_use' && cb.name) {
          const tid = cb.id || `t-${ev.index}`
          activeToolIds.add(tid)
          this.emit({ type: 'tool_start', key, id: tid, name: cb.name })
        }
      } else if (ev.type === 'content_block_delta' && ev.delta) {
        if (ev.delta.type === 'text_delta' && typeof ev.delta.text === 'string') {
          this.emit({ type: 'text_delta', key, delta: ev.delta.text })
        } else if (ev.delta.type === 'thinking_delta' && typeof ev.delta.thinking === 'string') {
          this.emit({ type: 'thinking_delta', key, delta: ev.delta.thinking })
        } else if (ev.delta.type === 'input_json_delta' && typeof ev.delta.partial_json === 'string') {
          const b = blocks.get(ev.index)
          if (b) b.json += ev.delta.partial_json
        }
      } else if (ev.type === 'content_block_stop') {
        const b = blocks.get(ev.index)
        if (b && b.type === 'tool_use' && b.name) {
          const summary = summarizeToolArgs(b.json)
          if (summary) {
            this.emit({ type: 'tool_start', key, id: b.id || `t-${ev.index}`, name: b.name, summary })
          }
        }
        blocks.delete(ev.index)
      }
      return
    }
    if (obj.type === 'user' && Array.isArray(obj.message?.content)) {
      for (const p of obj.message.content) {
        if (p?.type === 'tool_result' && p.tool_use_id) {
          activeToolIds.delete(p.tool_use_id)
          this.emit({ type: 'tool_done', key, id: p.tool_use_id, isError: Boolean(p.is_error) })
        }
      }
      return
    }
    if (obj.type === 'result') {
      if (obj.session_id) this.emit({ type: 'session', key, sessionId: obj.session_id })
      if (obj.is_error && typeof obj.result === 'string') {
        this.emit({ type: 'error', key, message: obj.result })
      } else if (typeof obj.result === 'string' && obj.result) {
        // CLI 本機處理的指令（例如 /usage、/context）沒有逐字串流，結果只在這裡；
        // 一般回覆已經串流過，renderer 只在目前文字較短時才取代
        this.emit({ type: 'replace_text', key, text: obj.result })
      }
      if (child.stdin && !child.stdin.destroyed) {
        child.stdin.end()
      }
    }
  }

  replyPermission(key: string, requestId: string, optionId: string): boolean {
    if (this.agyAcp.replyPermission(key, requestId, optionId)) {
      return true
    }
    if (this.opencodeAcp.replyPermission(key, requestId, optionId)) {
      return true
    }
    if (this.codexApp.replyPermission(key, requestId, optionId)) {
      return true
    }
    const entry = this.claudePerms.get(requestId)
    if (!entry || entry.key !== key) return false
    this.claudePerms.delete(requestId)

    let response: Record<string, unknown>
    let switchedMode: string | undefined
    if (optionId === 'allow') {
      response = { behavior: 'allow', updatedInput: entry.input }
    } else if (optionId === '__accept_edits__') {
      switchedMode = 'acceptEdits'
      response = {
        behavior: 'allow',
        updatedInput: entry.input,
        updatedPermissions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }]
      }
    } else if (optionId === 'allow_always') {
      response = {
        behavior: 'allow',
        updatedInput: entry.input,
        ...(entry.suggestions ? { updatedPermissions: entry.suggestions } : {})
      }
    } else {
      response = { behavior: 'deny', message: 'User denied tool permission' }
    }

    if (entry.child.stdin && !entry.child.stdin.destroyed) {
      entry.child.stdin.write(
        JSON.stringify({
          type: 'control_response',
          response: { subtype: 'success', request_id: requestId, response }
        }) + '\n'
      )
    }
    if (switchedMode) {
      this.emit({ type: 'mode_changed', key, mode: switchedMode })
    }
    this.emit({ type: 'permission_resolved', key, requestId })
    return true
  }

  private clearClaudePerms(key: string): void {
    for (const [reqId, entry] of this.claudePerms) {
      if (entry.key !== key) continue
      this.claudePerms.delete(reqId)
      this.emit({ type: 'permission_resolved', key, requestId: reqId })
    }
  }

  async stop(key: string): Promise<void> {
    await this.agyAcp.stop(key)
    await this.opencodeAcp.stop(key)
    await this.codexApp.stop(key)
    this.clearClaudePerms(key)
    const child = this.procs.get(key)
    if (!child) return
    this.procs.delete(key)
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 1500)
      child.once('close', () => {
        clearTimeout(timer)
        resolve()
      })
      void killTree(child).then(() => {
        // taskkill 會等整棵程序樹結束才返回；POSIX 上則繼續等待 'close'。
        if (process.platform === 'win32') {
          clearTimeout(timer)
          resolve()
        }
      })
    })
  }

  forget(key: string): void {
    this.agyAcp.forget(key)
    this.opencodeAcp.forget(key)
    this.codexApp.forget(key)
  }

  resetProvider(provider: ProviderId): void {
    if (provider === 'agy') this.agyAcp.shutdown()
    else if (provider === 'opencode') this.opencodeAcp.shutdown()
    else if (provider === 'codex') this.codexApp.shutdown()
  }

  async forkSession(
    provider: ProviderId,
    sessionId: string,
    cwd?: string,
    extraDirs?: string[]
  ): Promise<{ sessionId: string }> {
    if (provider === 'agy') return this.agyAcp.forkSession(sessionId, cwd, extraDirs)
    if (provider === 'opencode') return this.opencodeAcp.forkSession(sessionId, cwd, extraDirs)
    if (provider === 'codex') return this.codexApp.forkThread(sessionId, cwd)
    throw new Error(t('{0} 不支援此分支操作', provider))
  }

  askCodexSideQuestion(opts: {
    threadId?: string
    cwd?: string
    prompt: string
    model?: string
    effort?: string
  }): Promise<{ text: string }> {
    return this.codexApp.askSideQuestion(opts)
  }

  getCodexClient(): CodexAppClient {
    return this.codexApp
  }

  hasActive(): boolean {
    return this.procs.size > 0 || this.agyAcp.hasActive() || this.opencodeAcp.hasActive() || this.codexApp.hasActive()
  }

  stopAll(): void {
    this.agyAcp.shutdown()
    this.opencodeAcp.shutdown()
    this.codexApp.shutdown()
    for (const [k] of this.procs) {
      void this.stop(k)
    }
  }

  async stopAllAsync(): Promise<void> {
    this.agyAcp.shutdown()
    this.opencodeAcp.shutdown()
    this.codexApp.shutdown()
    const pending: Promise<void>[] = []
    for (const [k] of this.procs) {
      pending.push(this.stop(k))
    }
    await Promise.all(pending)
  }
}

function buildClaudeArgs(o: SendPromptOptions): string[] {
  const args = [
    '-p',
    '--verbose',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--include-partial-messages',
    '--permission-prompt-tool',
    'stdio'
  ]
  if (o.resumeId && SAFE_ID.test(o.resumeId)) {
    args.push('--resume', o.resumeId)
  } else if (o.forkFromSessionId && SAFE_ID.test(o.forkFromSessionId)) {
    args.push('--resume', o.forkFromSessionId, '--fork-session')
    if (o.resumeSessionAt && UUID.test(o.resumeSessionAt)) {
      args.push('--resume-session-at', o.resumeSessionAt)
    }
  } else if (o.newSessionId && SAFE_ID.test(o.newSessionId)) {
    args.push('--session-id', o.newSessionId)
  }
  if (o.model && SAFE_MODEL_ID.test(o.model)) args.push('--model', o.model)
  if (o.mode && SAFE_TOKEN.test(o.mode)) args.push('--permission-mode', o.mode)
  if (o.effort && SAFE_TOKEN.test(o.effort)) args.push('--effort', o.effort)
  for (const dir of normalizeExtraDirs(o.extraDirs)) {
    args.push('--add-dir', dir)
  }
  return args
}

function translateClaudeToolName(rawTool: string, displayTool: string): string {
  if (/^(Edit|Write|MultiEdit|NotebookEdit)$/i.test(rawTool)) return t('修改檔案')
  if (/^Bash$/i.test(rawTool)) return t('執行指令')
  if (/^Read$/i.test(rawTool)) return t('讀取檔案')
  if (/^(Glob|Grep)$/i.test(rawTool)) return t('搜尋')
  if (/^(WebFetch|WebSearch)$/i.test(rawTool)) return t('網路存取')
  return displayTool
}
