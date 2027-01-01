import { accessSync, constants, existsSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { ALL_PROVIDERS, PROVIDERS } from '../shared/providers'
import type { CliStatus, ProviderId } from '../shared/types'
import { execFileWithKillTree } from './procUtil'
import { getShellEnv } from './shellEnv'

interface ResolvedCli {
  file: string
  prefixArgs: string[]
}

function isExecutableFile(p: string): boolean {
  try {
    if (!statSync(p).isFile()) return false
    if (process.platform !== 'win32') accessSync(p, constants.X_OK)
    return true
  } catch {
    return false
  }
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
      if (isExecutableFile(exe)) return { file: exe, prefixArgs: [] }
      const cmd = join(dir, `${bin}.cmd`)
      if (!isExecutableFile(cmd)) continue
      try {
        const content = readFileSync(cmd, 'utf8')
        const base = dirname(cmd)
        // 優先解析 JS 進入點，避免誤抓同目錄下的 node.exe 而丟失 CLI 腳本參數
        const jsMatch = content.match(/"%(?:dp0|~dp0)%\\([^"]+\.(?:m?js|cjs))"/i)
        if (jsMatch) {
          const script = resolve(base, jsMatch[1])
          if (existsSync(script)) {
            const localNode = join(base, 'node.exe')
            const nodeExe = isExecutableFile(localNode) ? localNode : findOnDirs('node.exe', dirs)
            if (nodeExe) return { file: nodeExe, prefixArgs: [script] }
          }
        }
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
          if (target && !/^node\.exe$/i.test(basename(target)) && isExecutableFile(target)) {
            return { file: target, prefixArgs: [] }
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
    if (isExecutableFile(full)) return { file: full, prefixArgs: [] }
  }
  return null
}

function findOnDirs(name: string, dirs: string[]): string | null {
  for (const dir of dirs) {
    const full = join(dir, name)
    if (isExecutableFile(full)) return full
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
  try {
    const { code, stdout, stderr } = await execFileWithKillTree(
      resolved.file,
      [...resolved.prefixArgs, '--version'],
      { env, timeoutMs: 8000 }
    )
    if (code !== 0) {
      return { provider, installed: false, installHint: hint }
    }
    const ver = (stdout || stderr || '').trim().split(/\r?\n/)[0]?.trim()
    return { provider, installed: true, version: ver || undefined, installHint: hint }
  } catch {
    return { provider, installed: false, installHint: hint }
  }
}
