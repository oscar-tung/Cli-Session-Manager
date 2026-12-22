import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { ALL_PROVIDERS, PROVIDERS } from '../shared/providers'
import type { CliStatus, ProviderId } from '../shared/types'
import { getShellEnv } from './shellEnv'

export interface ResolvedCli {
  file: string
  prefixArgs: string[]
}

/**
 * 在 Windows / macOS / Linux 上解析 CLI 執行檔；只要能直接找到真正的 `.exe` 或 Node `.js`
 * 進入點，就不透過中介的 `cmd.exe` 啟動。
 */
export function resolveCliBinary(bin: ProviderId, env: NodeJS.ProcessEnv): ResolvedCli | null {
  const pathVal = env.PATH || env.Path || process.env.PATH || ''
  const sep = process.platform === 'win32' ? ';' : ':'
  const dirs = pathVal
    .split(sep)
    .map((d) => d.trim().replace(/^"|"$/g, ''))
    .filter(Boolean)

  if (process.platform === 'win32') {
    for (const dir of dirs) {
      const exe = join(dir, `${bin}.exe`)
      if (existsSync(exe)) return { file: exe, prefixArgs: [] }
    }
    for (const dir of dirs) {
      const cmd = join(dir, `${bin}.cmd`)
      if (!existsSync(cmd)) continue
      try {
        const content = readFileSync(cmd, 'utf8')
        const base = dirname(cmd)
        const exeMatch = content.match(/"%([^%]+)%\\([^"]+\.exe)"/i)
        if (exeMatch) {
          const varName = exeMatch[1]
          const relPath = exeMatch[2]
          let target: string | null = null
          if (/^~?dp0$/i.test(varName)) {
            target = resolve(base, relPath)
          } else {
            const envKey = Object.keys(env).find((k) => k.toLowerCase() === varName.toLowerCase())
            const envVal = envKey ? env[envKey] : undefined
            if (envVal) target = join(envVal, relPath)
          }
          if (target && existsSync(target)) return { file: target, prefixArgs: [] }
        }
        const jsMatch = content.match(/"%(?:dp0|~dp0)%\\([^"]+\.(?:m?js|cjs))"/i)
        if (jsMatch) {
          const script = resolve(base, jsMatch[1])
          if (existsSync(script)) {
            const localNode = join(base, 'node.exe')
            const nodeExe = existsSync(localNode) ? localNode : findOnDirs('node.exe', dirs)
            if (nodeExe) return { file: nodeExe, prefixArgs: [script] }
          }
        }
      } catch {
        /* 忽略並改用備援 */
      }
      return { file: process.env.ComSpec || 'cmd.exe', prefixArgs: ['/d', '/c', cmd] }
    }
    return null
  }

  for (const dir of dirs) {
    const full = join(dir, bin)
    if (existsSync(full)) return { file: full, prefixArgs: [] }
  }
  return null
}

function findOnDirs(name: string, dirs: string[]): string | null {
  for (const dir of dirs) {
    const full = join(dir, name)
    if (existsSync(full)) return full
  }
  return null
}

let cachedStatus: Record<ProviderId, CliStatus> | null = null

export async function checkAllClis(force = false): Promise<Record<ProviderId, CliStatus>> {
  if (cachedStatus && !force) return cachedStatus
  const env = await getShellEnv()
  const entries = await Promise.all(ALL_PROVIDERS.map((p) => probeCli(p, env)))
  cachedStatus = {
    claude: entries[0],
    agy: entries[1],
    codex: entries[2],
    opencode: entries[3]
  }
  return cachedStatus
}

async function probeCli(provider: ProviderId, env: NodeJS.ProcessEnv): Promise<CliStatus> {
  const hint = PROVIDERS[provider].installHint
  const resolved = resolveCliBinary(provider, env)
  if (!resolved) {
    return { provider, installed: false, installHint: hint }
  }
  return new Promise<CliStatus>((res) => {
    execFile(
      resolved.file,
      [...resolved.prefixArgs, '--version'],
      { env, timeout: 8000, windowsHide: true },
      (err, stdout, stderr) => {
        if (err) {
          res({ provider, installed: false, installHint: hint })
          return
        }
        const ver = (stdout || stderr || '').trim().split(/\r?\n/)[0]?.trim()
        res({ provider, installed: true, version: ver || undefined, installHint: hint })
      }
    )
  })
}
