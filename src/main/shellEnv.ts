import { execFile } from 'node:child_process'

let cached: NodeJS.ProcessEnv | null = null
let inflight: Promise<NodeJS.ProcessEnv> | null = null

/**
 * macOS/Linux 的 GUI 程式不會繼承使用者登入 shell 的 PATH，因此可能找不到 `claude` / `agy`。
 * 從互動式登入 shell 解析一次環境變數；併發呼叫共用同一個探測，失敗或逾時時不快取。
 */
export async function getShellEnv(): Promise<NodeJS.ProcessEnv> {
  if (cached) return cached
  if (inflight) return inflight
  const base = cleanEnv(process.env)
  if (process.platform === 'win32') {
    cached = base
    return cached
  }
  const shell = process.env.SHELL || '/bin/bash'
  inflight = new Promise<NodeJS.ProcessEnv>((resolve) => {
    const marker = '__CSM_ENV__'
    execFile(
      shell,
      ['-ilc', `echo ${marker}; env; echo ${marker}`],
      { timeout: 8000, env: base, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout) => {
        if (err || !stdout.includes(marker)) {
          resolve(base)
          return
        }
        const body = stdout.split(marker)[1] ?? ''
        const env: NodeJS.ProcessEnv = { ...base }
        for (const line of body.split('\n')) {
          const i = line.indexOf('=')
          if (i > 0) env[line.slice(0, i)] = line.slice(i + 1)
        }
        cached = cleanEnv(env)
        resolve(cached)
      }
    )
  }).finally(() => {
    inflight = null
  })
  return inflight
}

/** 移除從某個 CLI 內部啟動本 App 時，會干擾子 CLI 的環境變數。 */
function cleanEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) continue
    if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_CODE_') || k.startsWith('ANTIGRAVITY_')) continue
    if (k.startsWith('ELECTRON_') || k === 'NODE_OPTIONS') continue
    out[k] = v
  }
  // 在 Windows 上，agy 每次到了 15 分鐘的更新檢查時間，就會啟動一個分離的背景更新程式，
  // 並帶有自己的可見主控台視窗，造成黑色視窗閃現。因此在 App 呼叫 CLI 時停用它；
  // 從一般終端機執行時 agy 仍會自行更新（Windows 終端機啟動器不會傳入這個環境變數）。
  // 值必須是小寫的 "true"。
  if (process.platform === 'win32' && out.AGY_CLI_DISABLE_AUTO_UPDATE === undefined) {
    out.AGY_CLI_DISABLE_AUTO_UPDATE = 'true'
  }
  return out
}
