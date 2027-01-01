import { spawn } from 'node:child_process'
import { setShellEnvSnapshot } from './cliPaths'
import { killTree } from './procUtil'

let cached: NodeJS.ProcessEnv | null = null
let inflight: Promise<NodeJS.ProcessEnv> | null = null
let failedAt = 0

const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/

/**
 * macOS/Linux 的 GUI 程式不會繼承使用者登入 shell 的 PATH，因此可能找不到 `claude` / `agy`。
 * 從互動式登入 shell 解析一次環境變數；併發呼叫共用同一個探測，失敗或逾時時短暫快取 60 秒。
 */
export async function getShellEnv(): Promise<NodeJS.ProcessEnv> {
  if (cached) return cached
  const base = cleanEnv(process.env)
  if (process.platform === 'win32') {
    cached = base
    setShellEnvSnapshot(cached)
    return cached
  }
  if (failedAt && Date.now() - failedAt < 60_000) return base
  if (inflight) return inflight

  const rawShell = process.env.SHELL || '/bin/bash'
  const shell = /(?:^|\/)(?:t?csh|nu)(?:\.exe)?$/i.test(rawShell) ? '/bin/sh' : rawShell
  const marker = '__CSM_ENV__'
  const cmd = `printf '${marker}'; (env -0 2>/dev/null || env); printf '${marker}'`

  inflight = new Promise<NodeJS.ProcessEnv>((resolve) => {
    let settled = false
    let stdout = ''
    const child = spawn(shell, ['-ilc', cmd], {
      env: base,
      stdio: ['ignore', 'pipe', 'ignore']
    })
    const done = (out: NodeJS.ProcessEnv, ok: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (ok) {
        cached = out
        setShellEnvSnapshot(out)
      } else {
        failedAt = Date.now()
      }
      resolve(out)
    }
    const timer = setTimeout(() => {
      void killTree(child)
      done(base, false)
    }, 8000)

    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      if (stdout.length < 4 * 1024 * 1024) stdout += chunk
    })
    child.on('error', () => done(base, false))
    child.on('close', () => {
      if (!stdout.includes(marker)) {
        done(base, false)
        return
      }
      const body = stdout.split(marker)[1] ?? ''
      const env: NodeJS.ProcessEnv = { ...base }
      const entries = body.includes('\0') ? body.split('\0') : body.split('\n')
      for (const line of entries) {
        const i = line.indexOf('=')
        if (i <= 0) continue
        const key = line.slice(0, i)
        if (!ENV_NAME_RE.test(key)) continue
        env[key] = line.slice(i + 1)
      }
      done(cleanEnv(env), true)
    })
  }).finally(() => {
    inflight = null
  })
  return inflight
}

/** 移除從某個 CLI 內部啟動本 App 時，會干擾子 CLI 的環境變數。 */
function cleanEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {}
  const isWin = process.platform === 'win32'
  let hasAgyAutoUpdate = false
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) continue
    const norm = isWin ? k.toUpperCase() : k
    if (norm === 'CLAUDECODE' || norm.startsWith('CLAUDE_CODE_') || norm.startsWith('ANTIGRAVITY_')) continue
    if (norm.startsWith('ELECTRON_') || norm === 'NODE_OPTIONS') continue
    if (norm === 'AGY_CLI_DISABLE_AUTO_UPDATE') hasAgyAutoUpdate = true
    out[k] = v
  }
  // 在 Windows 上，agy 每次到了 15 分鐘的更新檢查時間，就會啟動一個分離的背景更新程式，
  // 並帶有自己的可見主控台視窗，造成黑色視窗閃現。因此在 App 呼叫 CLI 時停用它；
  // 從一般終端機執行時 agy 仍會自行更新（Windows 終端機啟動器不會傳入這個環境變數）。
  // 值必須是小寫的 "true"。
  if (isWin && !hasAgyAutoUpdate) {
    out.AGY_CLI_DISABLE_AUTO_UPDATE = 'true'
  }
  return out
}
