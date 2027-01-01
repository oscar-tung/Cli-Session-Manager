import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import type { McpRunResult, ProviderId } from '../shared/types'
import { resolveCliBinary } from './cliDetect'
import { DETACHED_GROUP, killTree } from './procUtil'
import { getShellEnv } from './shellEnv'
import { stripAnsi } from './validate'
import { t } from '../shared/i18n'

/** 執行官方 CLI 執行檔並擷取 stdout/stderr（不經 shell、不開主控台視窗）。 */
export async function execCliCapture(
  provider: ProviderId,
  args: string[],
  cwd?: string,
  timeoutMs = 45000
): Promise<McpRunResult> {
  const env = await getShellEnv()
  const resolved = resolveCliBinary(provider, env)
  if (!resolved) return { code: 127, output: t('找不到 {0} CLI，請先安裝。', provider) }
  const dir = cwd && existsSync(cwd) ? cwd : homedir()

  return new Promise((resolve) => {
    let out = ''
    let done = false
    const child = spawn(resolved.file, [...resolved.prefixArgs, ...args], {
      cwd: dir,
      env: { ...(env as NodeJS.ProcessEnv), NO_COLOR: '1', FORCE_COLOR: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: DETACHED_GROUP,
      windowsHide: true
    })
    const finish = (code: number) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve({ code, output: stripAnsi(out).replace(/\r/g, '').trim() })
    }
    const timer = setTimeout(() => {
      void killTree(child)
      out += t('\n（逾時）')
      finish(124)
    }, timeoutMs)
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (d: string) => (out += d))
    child.stderr?.on('data', (d: string) => (out += d))
    child.on('error', (e) => {
      out += e.message
      finish(1)
    })
    child.on('close', (code, signal) => finish(code ?? (signal ? 1 : 0)))
  })
}
