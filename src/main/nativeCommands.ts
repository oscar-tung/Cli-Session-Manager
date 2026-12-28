/**
 * 各 CLI 自己公布的 slash 指令：Claude 在 init 事件的 `slash_commands`，
 * ACP（agy、OpenCode）在 `available_commands_update`。
 * 這些指令直接交給 CLI 執行，行為與在終端機輸入相同。
 * 清單存檔，讓新對話在第一則訊息之前就能顯示完整指令。
 */
import { app } from 'electron'
import { readFileSync, promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ProviderId, SlashSkill } from '../shared/types'

type Cache = Partial<Record<ProviderId, SlashSkill[]>>

const file = (): string => join(app.getPath('userData'), 'native-commands.json')
let cache: Cache | null = null

function load(): Cache {
  if (cache) return cache
  try {
    cache = JSON.parse(readFileSync(file(), 'utf8')) as Cache
  } catch {
    cache = {}
  }
  return cache
}

export function getNativeCommands(provider: ProviderId): SlashSkill[] {
  return load()[provider] ?? []
}

/** 更新某個 CLI 的指令清單；內容沒變就不寫檔。 */
export function setNativeCommands(provider: ProviderId, list: SlashSkill[]): void {
  const c = load()
  if (JSON.stringify(c[provider]) === JSON.stringify(list)) return
  c[provider] = list
  const target = file()
  void fs
    .mkdir(dirname(target), { recursive: true })
    .then(() => fs.writeFile(target, JSON.stringify(c, null, 2)))
    .catch(() => {})
}

/** Claude init：`slash_commands` 扣掉只能在終端機用的指令。 */
export function claudeNativeCommands(init: any): SlashSkill[] | undefined {
  if (!Array.isArray(init?.slash_commands)) return undefined
  const terminalOnly = new Set<string>(Array.isArray(init.terminal_slash_commands) ? init.terminal_slash_commands : [])
  return init.slash_commands
    .filter((n: unknown): n is string => typeof n === 'string' && Boolean(n) && !terminalOnly.has(n) && !n.startsWith('__'))
    .map((name: string) => ({ name, source: 'command', native: true }) as SlashSkill)
}

/** ACP `available_commands_update` 的指令。 */
export function acpNativeCommands(list: any): SlashSkill[] {
  if (!Array.isArray(list)) return []
  return list
    .filter((c) => c && typeof c.name === 'string' && c.name)
    .map((c) => ({
      name: String(c.name).replace(/^\//, ''),
      description: typeof c.description === 'string' ? c.description : undefined,
      argsHint: typeof c.input?.hint === 'string' ? c.input.hint : undefined,
      source: 'command',
      native: true
    }))
}
