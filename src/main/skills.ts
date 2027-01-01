import { promises as fs } from 'node:fs'
import { basename, join } from 'node:path'
import { listProviderCommands } from '../shared/cliCommands'
import type { ProviderId, SlashSkill } from '../shared/types'
import { agyDir, claudeDir, codexHome, opencodeConfigDir, tildePath, userConfigFile } from './cliPaths'
import { getNativeCommands } from './nativeCommands'
import { t } from '../shared/i18n'

/**
 * 各 provider 內建的 CLI slash 指令，讓輸入 `/` 時能顯示 `/mode`、`/model`、`/effort`、`/clear`、
 * `/compact`、`/rename` 等，並與所有找到的使用者與專案 Skills 一起列出。
 */
const MODE_HINT_BY_PROVIDER: Record<ProviderId, string> = {
  claude: '[default|auto|acceptEdits|plan|dontAsk|bypassPermissions]',
  agy: '[default|accept-edits|auto|plan]',
  codex: '[ask|full-auto|bypass|read-only]',
  opencode: '[build|plan]'
}

function buildProviderCommands(provider: ProviderId): SlashSkill[] {
  return listProviderCommands(provider).map(({ cmd, isAppExtra }) => ({
    name: cmd.name,
    argsHint:
      cmd.name === 'mode' || (provider === 'codex' && cmd.name === 'permissions')
        ? MODE_HINT_BY_PROVIDER[provider]
        : cmd.argsHint && t(cmd.argsHint),
    description:
      cmd.name === 'config' ? t('檢視或修改 {0} 設定', tildePath(userConfigFile(provider))) : t(cmd.description),
    source: cmd.kind === 'terminal' ? 'terminal' : isAppExtra ? 'app' : 'command',
    native: cmd.kind === 'cli' && provider !== 'codex'
  }))
}

interface SkillSource {
  kind: 'skills' | 'commands'
  dir: string
  source: SlashSkill['source']
}

/** 各 CLI 讀取 skills（`<name>/SKILL.md`）與自訂指令（`<name>.md`）的資料夾。 */
const SKILL_SOURCES: Record<ProviderId, (cwd?: string) => SkillSource[]> = {
  claude: (cwd) => [
    ...(cwd
      ? [
          { kind: 'skills', dir: join(cwd, '.claude', 'skills'), source: 'project' },
          { kind: 'commands', dir: join(cwd, '.claude', 'commands'), source: 'project' }
        ]
      : []),
    { kind: 'skills', dir: join(claudeDir(), 'skills'), source: 'user' },
    { kind: 'commands', dir: join(claudeDir(), 'commands'), source: 'user' }
  ] as SkillSource[],
  agy: (cwd) => [
    ...(cwd
      ? [
          { kind: 'skills', dir: join(cwd, '.agents', 'skills'), source: 'project' },
          { kind: 'skills', dir: join(cwd, '.gemini', 'skills'), source: 'project' }
        ]
      : []),
    { kind: 'skills', dir: join(agyDir(), 'skills'), source: 'user' },
    { kind: 'skills', dir: join(agyDir(), 'builtin', 'skills'), source: 'builtin' }
  ] as SkillSource[],
  codex: (cwd) => [
    ...(cwd
      ? [
          { kind: 'skills', dir: join(cwd, '.codex', 'skills'), source: 'project' },
          { kind: 'skills', dir: join(cwd, '.agents', 'skills'), source: 'project' }
        ]
      : []),
    { kind: 'skills', dir: join(codexHome(), 'skills'), source: 'user' }
  ] as SkillSource[],
  opencode: (cwd) => [
    ...(cwd
      ? [
          { kind: 'skills', dir: join(cwd, '.opencode', 'skills'), source: 'project' },
          { kind: 'skills', dir: join(cwd, '.agents', 'skills'), source: 'project' },
          { kind: 'commands', dir: join(cwd, '.opencode', 'commands'), source: 'project' }
        ]
      : []),
    { kind: 'skills', dir: join(opencodeConfigDir(), 'skills'), source: 'user' },
    { kind: 'commands', dir: join(opencodeConfigDir(), 'commands'), source: 'user' }
  ] as SkillSource[]
}

export async function discoverSkills(provider: ProviderId, cwd?: string): Promise<SlashSkill[]> {
  const map = new Map<string, SlashSkill>()
  const add = (sk: SlashSkill) => {
    if (!sk.name || map.has(sk.name)) return
    map.set(sk.name, sk)
  }

  // 1. 各 CLI 指令表 + App 額外指令（含 C 類終端機專屬指令）
  const native = getNativeCommands(provider)
  for (const cmd of buildProviderCommands(provider)) add(cmd)

  // 2. 專案與使用者的自訂 skills / 指令，依優先順序（同名以先出現者為準）
  for (const src of SKILL_SOURCES[provider](cwd)) {
    if (src.kind === 'skills') await scanSkillsFolder(src.dir, src.source, add)
    else await scanCommandsFolder(src.dir, src.source, add)
  }
  if (provider === 'claude') {
    // Anthropic 同步的 skill 分組：~/.claude/skills/synced/<bucket>/<skill>
    const syncedRoot = join(claudeDir(), 'skills', 'synced')
    try {
      const buckets = await fs.readdir(syncedRoot, { withFileTypes: true })
      for (const b of buckets) {
        if (!b.isDirectory() || b.name.startsWith('.')) continue
        await scanSkillsFolder(join(syncedRoot, b.name), 'builtin', add, 'anthropic-skills:')
      }
    } catch {
      /* 沒有同步資料夾 */
    }
  }

  // 3. CLI 自己公布的指令（如外掛指令）：若已在指令表中有定義，僅補充尚未填寫的說明
  for (const cmd of native) {
    const hit = map.get(cmd.name)
    if (hit) {
      hit.description ??= cmd.description
      hit.argsHint ??= cmd.argsHint
    } else add({ ...cmd })
  }

  const order: Record<SlashSkill['source'], number> = {
    command: 0,
    app: 1,
    project: 2,
    user: 3,
    builtin: 4,
    terminal: 5
  }
  return [...map.values()].sort((a, b) => {
    if (order[a.source] !== order[b.source]) return order[a.source] - order[b.source]
    return 0
  })
}

async function scanSkillsFolder(
  dir: string,
  source: SlashSkill['source'],
  add: (sk: SlashSkill) => void,
  prefix = ''
): Promise<void> {
  let entries
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('.') || e.name === 'synced') continue
    const skillMd = join(dir, e.name, 'SKILL.md')
    try {
      const raw = await fs.readFile(skillMd, 'utf8')
      const meta = parseFrontmatter(raw)
      if (meta.disableSlash) continue
      const baseName = meta.name || e.name
      add({
        name: prefix && !baseName.includes(':') ? `${prefix}${baseName}` : baseName,
        description: meta.description,
        source
      })
    } catch {
      /* 不是 skill 資料夾 */
    }
  }
}

async function scanCommandsFolder(
  dir: string,
  source: SlashSkill['source'],
  add: (sk: SlashSkill) => void
): Promise<void> {
  let entries
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) {
    if (!e.isFile() || !e.name.endsWith('.md') || e.name.startsWith('.')) continue
    const name = basename(e.name, '.md')
    try {
      const raw = await fs.readFile(join(dir, e.name), 'utf8')
      const meta = parseFrontmatter(raw)
      if (meta.disableSlash) continue
      add({
        name: meta.name || name,
        description: meta.description || firstParagraph(raw),
        source
      })
    } catch {
      add({ name, source })
    }
  }
}

function parseFrontmatter(raw: string): { name?: string; description?: string; disableSlash?: boolean } {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/)
  if (!m) return {}
  const body = m[1]
  if (/^disable-slash-command:\s*true\b/m.test(body)) return { disableSlash: true }
  const nameMatch = body.match(/^name:\s*(.+)$/m)
  const name = nameMatch?.[1]?.trim().replace(/^['"]|['"]$/g, '')

  let description: string | undefined
  const singleDesc = body.match(/^description:\s*(?![>|])(.+)$/m)
  if (singleDesc) {
    description = singleDesc[1].trim().replace(/^['"]|['"]$/g, '')
  } else {
    const multiDesc = body.match(/^description:\s*[>|-]+\r?\n((?:[ \t]+.+\r?\n?)+)/m)
    if (multiDesc) {
      description = multiDesc[1]
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .join(' ')
    }
  }
  if (description && description.length > 110) description = description.slice(0, 109) + '…'
  return { name, description }
}

function firstParagraph(raw: string): string | undefined {
  const withoutFm = raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '')
  const line = withoutFm
    .split(/\r?\n/)
    .map((l) => l.replace(/^#+\s*/, '').trim())
    .find(Boolean)
  if (!line) return undefined
  return line.length > 110 ? line.slice(0, 109) + '…' : line
}
