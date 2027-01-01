import { execFile, spawn, type ChildProcess } from 'node:child_process'

/**
 * 終止子程序，連同它啟動的所有程序一起結束。
 *
 * 在 Windows 上 `child.kill()` 只會結束直接的子程序，因此透過 `.cmd` shim 啟動、
 * 或自行啟動輔助程序的 CLI 會殘留執行：改用 `taskkill /T /F`。
 * 其他平台則對子程序送出 SIGTERM。
 *
 * 送出終止指令後即 resolve（Windows 上是 taskkill 執行完畢後）。
 */
/** 在非 Windows 平台讓受控子程序成為獨立 process group leader，便於一次終止整棵程序樹。 */
export const DETACHED_GROUP = process.platform !== 'win32'

export function killTree(child: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve()
    if (process.platform === 'win32' && child.pid) {
      execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => resolve())
      return
    }
    const sendSig = (sig: NodeJS.Signals) => {
      if (child.pid) {
        try {
          process.kill(-child.pid, sig)
          return
        } catch {
          /* 非 process group leader 時退回直接終止 */
        }
      }
      try {
        child.kill(sig)
      } catch {
        /* 已結束 */
      }
    }
    sendSig('SIGTERM')
    setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) sendSig('SIGKILL')
    }, 2000).unref()
    resolve()
  })
}

/** 超過時間就以 timeout 錯誤結束，並清除計時器避免洩漏。 */
export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    p,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), ms)
    })
  ]).finally(() => {
    if (timer !== undefined) clearTimeout(timer)
  })
}

/**
 * 不經 shell 執行外部指令，並在逾時時以 `killTree` 終止整個程序樹。
 */
export function execFileWithKillTree(
  file: string,
  args: string[],
  opts: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number; maxBuffer?: number } = {}
): Promise<{ code: number; stdout: string; stderr: string }> {
  const timeoutMs = opts.timeoutMs ?? 30000
  const maxBuffer = opts.maxBuffer ?? 16 * 1024 * 1024
  return new Promise((resolve, reject) => {
    let settled = false
    let timedOut = false
    let stdout = ''
    let stderr = ''
    const child = spawn(file, args, {
      cwd: opts.cwd,
      env: opts.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: DETACHED_GROUP,
      windowsHide: true
    })

    const done = (err?: Error, code = 0) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (err) reject(err)
      else resolve({ code, stdout, stderr })
    }

    const timer = setTimeout(() => {
      timedOut = true
      void killTree(child)
      done(new Error('timeout'))
    }, timeoutMs)

    const append = (cur: string, chunk: string) =>
      cur.length >= maxBuffer ? cur : cur + chunk.slice(0, maxBuffer - cur.length)

    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (d: string) => {
      stdout = append(stdout, d)
    })
    child.stderr?.on('data', (d: string) => {
      stderr = append(stderr, d)
    })
    child.on('error', (err) => done(err))
    child.on('close', (code, signal) => {
      if (timedOut) return
      done(undefined, code ?? (signal ? 1 : 0))
    })
  })
}
