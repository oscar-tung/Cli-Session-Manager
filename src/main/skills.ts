import { promises as fs } from 'node:fs'
import { basename, join } from 'node:path'
import { UNIVERSAL_COMMANDS } from '../shared/slashCommands'
import type { ProviderId, SlashSkill } from '../shared/types'
import { agyDir, claudeDir, codexHome, opencodeConfigDir, tildePath, userConfigFile } from './cliPaths'

/**
 * 各 provider 內建的 CLI slash 指令，讓輸入 `/` 時能顯示 `/mode`、`/model`、`/effort`、`/clear`、
 * `/compact`、`/rename` 等，並與所有找到的使用者與專案 Skills 一起列出。
 */
const MODE_HINT_BY_PROVIDER: Record<ProviderId, string> = {
  claude: '[default|auto|acceptEdits|plan|dontAsk|bypassPermissions]',
  agy: '[auto|accept-edits|plan]',
  codex: '[full-auto|default|bypass]',
  opencode: '[build|plan]'
}

/**
 * 共用 slash 指令（shared/slashCommands.ts），並填入各 provider 專屬的部分：
 * `/mode` 的模式清單與 `/config` 的設定檔路徑。
 */
function buildUniversalCommands(provider: ProviderId): SlashSkill[] {
  return UNIVERSAL_COMMANDS.map((cmd) => ({
    name: cmd.name,
    argsHint: cmd.name === 'mode' ? MODE_HINT_BY_PROVIDER[provider] : cmd.argsHint,
    description:
      cmd.name === 'config' ? `檢視 ${tildePath(userConfigFile(provider))} 設定內容` : cmd.description,
    source: 'command'
  }))
}

const EXTRA_COMMANDS: Record<ProviderId, SlashSkill[]> = {
  claude: [
    { name: 'init', description: '分析專案並建立 CLAUDE.md 指引檔', source: 'command' },
    { name: 'code-review', description: '對目前變更執行程式碼審查', source: 'command' },
    { name: 'security-review', description: '檢查目前分支變更的安全性風險', source: 'command' },
    { name: 'simplify', description: '檢視並精簡剛修改的程式碼品質與效率', source: 'command' },
    { name: 'goal', argsHint: '<目標>', description: '長時徹底執行直到目標完全達成', source: 'command' },
    { name: 'ultrareview', description: '執行深度多代理程式碼審查', source: 'command' }
  ],
  agy: [
    { name: 'goal', argsHint: '<目標>', description: '長時徹底執行直到目標完全達成', source: 'command' },
    { name: 'boost', argsHint: '<任務>', description: '深度思考、多角度驗證與嚴謹規劃', source: 'command' },
    { name: 'grill-me', argsHint: '[主題]', description: '透過互動問答對齊設計決策', source: 'command' },
    { name: 'teamwork', argsHint: '<專案>', description: '啟動多代理協作完成大型任務', source: 'command' },
    { name: 'learn', argsHint: '[說明]', description: '將這次修正經驗持久化記住供未來任務使用', source: 'command' },
    { name: 'schedule', argsHint: '<排程>', description: '建立定時或週期性執行的代理任務', source: 'command' },
    { name: 'browser', argsHint: '<任務>', description: '啟動瀏覽器操作與網頁互動任務', source: 'command' }
  ],
  codex: [
    { name: 'review', description: '審查目前工作區的程式碼變更', source: 'command' }
  ],
  opencode: [
    { name: 'init', description: '分析專案並建立 AGENTS.md 指引檔', source: 'command' },
    { name: 'review', description: '審查目前工作區或指定變更', source: 'command' },
    { name: 'undo', description: '復原上一步變更', source: 'command' },
    { name: 'redo', description: '重做已復原的變更', source: 'command' },
    { name: 'share', description: '分享目前對話連結', source: 'command' }
  ]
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

  // 1. 共用系統指令 + 各 provider 專屬的 CLI slash 指令
  for (const cmd of buildUniversalCommands(provider)) add(cmd)
  for (const cmd of EXTRA_COMMANDS[provider]) add(cmd)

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

  const order: Record<SlashSkill['source'], number> = { command: 0, project: 1, user: 2, builtin: 3 }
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
