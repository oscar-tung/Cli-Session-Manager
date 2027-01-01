import { spawn } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import type { SideQuestionOptions } from '../shared/types'
import { resolveCliBinary } from './cliDetect'
import { DETACHED_GROUP, execFileWithKillTree, killTree } from './procUtil'
import { deleteOpencodeSession, OPENCODE_ID } from './providers/opencode'
import { getShellEnv } from './shellEnv'
import { hasControlChars, SAFE_ID, SAFE_MODEL_ID, SAFE_TOKEN } from './validate'
import { t } from '../shared/i18n'

/** 檢查是否為存在的絕對目錄路徑且不含控制字元。 */
export function isValidExistingDir(dirPath: string): boolean {
  if (!dirPath || hasControlChars(dirPath) || !isAbsolute(dirPath)) return false
  try {
    return statSync(dirPath).isDirectory()
  } catch {
    return false
  }
}

/** 過濾並去重合法的附加目錄清單。 */
export function normalizeExtraDirs(dirs?: string[]): string[] {
  if (!Array.isArray(dirs) || dirs.length === 0) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of dirs) {
    const trimmed = String(raw || '').trim()
    if (!trimmed || hasControlChars(trimmed)) continue
    const abs = resolve(trimmed)
    if (seen.has(abs) || !isValidExistingDir(abs)) continue
    seen.add(abs)
    out.push(abs)
  }
  return out
}

/** 解析並驗證使用者輸入的目錄路徑為絕對路徑。 */
export function resolveExistingDir(targetPath: string, cwd?: string): string {
  const clean = String(targetPath || '').trim()
  if (!clean || hasControlChars(clean)) {
    throw new Error(t('無效的目錄路徑'))
  }
  const expanded = clean === '~' ? homedir() : /^~[\\/]/.test(clean) ? join(homedir(), clean.slice(2)) : clean
  const baseDir = cwd && existsSync(cwd) ? cwd : homedir()
  const target = isAbsolute(expanded) ? resolve(expanded) : resolve(baseDir, expanded)
  if (!isValidExistingDir(target)) {
    throw new Error(t('找不到目錄：{0}', target))
  }
  return target
}

/** Claude Code `/btw`：以 `--no-session-persistence` 執行單次旁支提問，不寫入對話紀錄。 */
export async function askClaudeSideQuestion(opts: SideQuestionOptions): Promise<{ text: string }> {
  const env = await getShellEnv()
  const resolved = resolveCliBinary('claude', env)
  if (!resolved) throw new Error(t('找不到 {0} CLI，請先安裝。', 'claude'))

  const args = [
    ...resolved.prefixArgs,
    '-p',
    '--verbose',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--no-session-persistence',
    '--permission-mode',
    'plan'
  ]
  if (opts.sessionId && SAFE_ID.test(opts.sessionId)) {
    args.push('--resume', opts.sessionId, '--fork-session')
  }
  if (opts.model && SAFE_MODEL_ID.test(opts.model)) {
    args.push('--model', opts.model)
  }
  if (opts.effort && SAFE_TOKEN.test(opts.effort)) {
    args.push('--effort', opts.effort)
  }
  for (const dir of normalizeExtraDirs(opts.extraDirs)) {
    args.push('--add-dir', dir)
  }

  const cwd = opts.cwd && existsSync(opts.cwd) ? opts.cwd : homedir()
  return new Promise((resolvePromise, reject) => {
    const child = spawn(resolved.file, args, {
      cwd,
      env: env as NodeJS.ProcessEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: DETACHED_GROUP,
      windowsHide: true
    })
    let buf = ''
    let stderrBuf = ''
    let collected = ''
    let done = false

    const finish = (err: Error | null, text = '') => {
      if (done) return
      done = true
      clearTimeout(timer)
      void killTree(child)
      if (err) reject(err)
      else resolvePromise({ text })
    }

    const timer = setTimeout(() => finish(new Error(t('旁支提問逾時（120 秒）'))), 120000)

    const handleLine = (rawLine: string) => {
      const line = rawLine.trim()
      if (!line) return
      try {
        const obj = JSON.parse(line)
        if (obj.type === 'assistant' && Array.isArray(obj.message?.content)) {
          for (const part of obj.message.content) {
            if (part?.type === 'text' && typeof part.text === 'string') {
              collected = collected ? `${collected}\n${part.text}` : part.text
            }
          }
        } else if (obj.type === 'result') {
          if (obj.is_error) {
            finish(new Error(String(obj.result || 'error')))
          } else {
            const finalText = typeof obj.result === 'string' && obj.result ? obj.result : collected
            finish(null, finalText)
          }
        }
      } catch {
        /* 略過非 JSON 行 */
      }
    }

    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (d: string) => {
      buf += d
      let i: number
      while ((i = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, i)
        buf = buf.slice(i + 1)
        handleLine(line)
      }
    })

    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (d: string) => {
      stderrBuf += d
    })

    child.on('error', (e) => finish(e))
    child.on('close', (code) => {
      if (buf.trim()) handleLine(buf)
      if (!done) {
        if (code === 0 && collected) finish(null, collected)
        else finish(new Error(stderrBuf.trim() || t('執行發生錯誤')))
      }
    })

    child.stdin?.on('error', () => {})
    child.stdin?.end(
      JSON.stringify({ type: 'user', message: { role: 'user', content: opts.prompt } }) + '\n'
    )
  })
}

/** OpenCode `/btw`：使用 `--archived` 執行單次提問，結束後立即刪除暫存 session。 */
export async function askOpencodeSideQuestion(opts: SideQuestionOptions): Promise<{ text: string }> {
  const env = await getShellEnv()
  const resolved = resolveCliBinary('opencode', env)
  if (!resolved) throw new Error(t('找不到 {0} CLI，請先安裝。', 'opencode'))

  const args = [...resolved.prefixArgs, 'run', '--format', 'json', '--archived']
  if (opts.sessionId && OPENCODE_ID.test(opts.sessionId)) {
    args.push('--session', opts.sessionId, '--fork')
  }
  if (opts.model && SAFE_MODEL_ID.test(opts.model)) {
    args.push('--model', opts.model)
  }
  args.push('--', opts.prompt)

  const cwd = opts.cwd && existsSync(opts.cwd) ? opts.cwd : homedir()
  let tempSessionId: string | undefined
  try {
    const { code, stdout, stderr } = await execFileWithKillTree(resolved.file, args, {
      cwd,
      env: env as NodeJS.ProcessEnv,
      timeoutMs: 120000
    })

    const chunks: string[] = []
    for (const rawLine of stdout.split(/\r?\n/)) {
      const line = rawLine.trim()
      if (!line) continue
      try {
        const obj = JSON.parse(line)
        const sid = obj.sessionID || obj.sessionId || obj.part?.sessionID
        if (typeof sid === 'string' && sid !== opts.sessionId && OPENCODE_ID.test(sid)) {
          tempSessionId = sid
        }
        if (obj.type === 'text' && typeof obj.part?.text === 'string') {
          chunks.push(obj.part.text)
        } else if (typeof obj.delta === 'string') {
          chunks.push(obj.delta)
        } else if (typeof obj.text === 'string' && obj.type !== 'reasoning') {
          chunks.push(obj.text)
        }
      } catch {
        /* 略過非 JSON 行 */
      }
    }

    const text = chunks.join('').trim()
    if (code !== 0 && !text) {
      throw new Error((stderr || stdout || `opencode exited with ${code}`).trim())
    }
    return { text: text || stdout.trim() }
  } finally {
    if (tempSessionId) {
      void deleteOpencodeSession(tempSessionId).catch(() => {})
    }
  }
}

async function runOpencodeApi(args: string[], cwd?: string): Promise<string> {
  const env = await getShellEnv()
  const resolved = resolveCliBinary('opencode', env)
  if (!resolved) throw new Error(t('找不到 {0} CLI，請先安裝。', 'opencode'))
  const runCwd = cwd && existsSync(cwd) ? cwd : homedir()

  const first = await execFileWithKillTree(resolved.file, [...resolved.prefixArgs, 'api', ...args], {
    cwd: runCwd,
    env: env as NodeJS.ProcessEnv,
    timeoutMs: 20000
  })
  if (first.code === 0) return first.stdout

  const errText = `${first.stderr}\n${first.stdout}`
  const connErr = /ECONNREFUSED|Cannot connect|Unable to connect|not running|connect/i.test(errText)
  if (!connErr) {
    throw new Error((first.stderr || first.stdout || `opencode api exited with ${first.code}`).trim())
  }

  const second = await execFileWithKillTree(
    resolved.file,
    [...resolved.prefixArgs, 'api', '--standalone', ...args],
    {
      cwd: runCwd,
      env: env as NodeJS.ProcessEnv,
      timeoutMs: 30000
    }
  )
  if (second.code !== 0) {
    throw new Error((second.stderr || second.stdout || `opencode api exited with ${second.code}`).trim())
  }
  return second.stdout
}

/** OpenCode `/undo`：透過 server API 標記回溯點並還原檔案。 */
export async function opencodeRevertSession(
  sessionId: string,
  messageId: string,
  cwd?: string
): Promise<void> {
  if (!OPENCODE_ID.test(sessionId) || !SAFE_ID.test(messageId)) {
    throw new Error(t('無效的 OpenCode 對話或訊息 ID'))
  }
  await runOpencodeApi(
    ['POST', `/api/session/${sessionId}/revert/stage`, '--data', JSON.stringify({ messageID: messageId })],
    cwd
  )
}

/** OpenCode `/redo`：清除 staged revert，恢復對話與檔案狀態。 */
export async function opencodeUnrevertSession(sessionId: string, cwd?: string): Promise<void> {
  if (!OPENCODE_ID.test(sessionId)) {
    throw new Error(t('無效的 OpenCode 對話 ID'))
  }
  await runOpencodeApi(['DELETE', `/api/session/${sessionId}/revert`], cwd)
}
