import { execFile, type ChildProcess } from 'node:child_process'

/**
 * 終止子程序，連同它啟動的所有程序一起結束。
 *
 * 在 Windows 上 `child.kill()` 只會結束直接的子程序，因此透過 `.cmd` shim 啟動、
 * 或自行啟動輔助程序的 CLI 會殘留執行：改用 `taskkill /T /F`。
 * 其他平台則對子程序送出 SIGTERM。
 *
 * 送出終止指令後即 resolve（Windows 上是 taskkill 執行完畢後）。
 */
export function killTree(child: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve()
    if (process.platform === 'win32' && child.pid) {
      execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => resolve())
      return
    }
    try {
      child.kill('SIGTERM')
    } catch {
      /* 已結束 */
    }
    resolve()
  })
}

/** 超過時間就以 timeout 錯誤結束。 */
export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))])
}
