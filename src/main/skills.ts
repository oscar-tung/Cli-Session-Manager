import { promises as fs } from 'node:fs'
import { basename, join } from 'node:path'
import { UNIVERSAL_COMMANDS } from '../shared/slashCommands'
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
    argsHint: cmd.name === 'mode' ? MODE_HINT_BY_PROVIDER[provider] : cmd.argsHint && t(cmd.argsHint),
    description:
      cmd.name === 'config' ? t('檢視 {0} 設定內容', tildePath(userConfigFile(provider))) : t(cmd.description),
    source: 'command'
  }))
}

// 函式而非常數：每次呼叫依目前語言產生說明
const extraCommands = (): Record<ProviderId, SlashSkill[]> => ({
  claude: [
    { name: 'usage', description: t('檢視目前帳號方案與使用統計'), source: 'command' },
    { name: 'context', description: t('檢視目前對話的 context 用量'), source: 'command' },
    { name: 'init', description: t('分析專案並建立 CLAUDE.md 指引檔'), source: 'command' },
    { name: 'code-review', description: t('對目前變更執行程式碼審查'), source: 'command' },
    { name: 'security-review', description: t('檢查目前分支變更的安全性風險'), source: 'command' },
    { name: 'simplify', description: t('檢視並精簡剛修改的程式碼品質與效率'), source: 'command' },
    { name: 'goal', argsHint: t('<目標>'), description: t('長時徹底執行直到目標完全達成'), source: 'command' },
    { name: 'ultrareview', description: t('執行深度多代理程式碼審查'), source: 'command' }
  ],
  agy: [
    { name: 'goal', argsHint: t('<目標>'), description: t('長時徹底執行直到目標完全達成'), source: 'command' },
    { name: 'boost', argsHint: t('<任務>'), description: t('深度思考、多角度驗證與嚴謹規劃'), source: 'command' },
    { name: 'grill-me', argsHint: t('[主題]'), description: t('透過互動問答對齊設計決策'), source: 'command' },
    { name: 'teamwork', argsHint: t('<專案>'), description: t('啟動多代理協作完成大型任務'), source: 'command' },
    { name: 'learn', argsHint: t('[說明]'), description: t('將這次修正經驗持久化記住供未來任務使用'), source: 'command' },
    { name: 'schedule', argsHint: t('<排程>'), description: t('建立定時或週期性執行的代理任務'), source: 'command' },
    { name: 'browser', argsHint: t('<任務>'), description: t('啟動瀏覽器操作與網頁互動任務'), source: 'command' }
  ],
  // Codex 不公布指令清單；以下由 codexAppClient 對應到 app-server 的操作
  codex: [
    { name: 'init', description: t('分析專案並建立 AGENTS.md 指引檔'), source: 'command' },
    { name: 'review', argsHint: t('[審查重點]'), description: t('審查目前工作區的程式碼變更'), source: 'command' },
    { name: 'diff', description: t('顯示目前工作區的 git 變更'), source: 'command' }
  ],
  opencode: [
    { name: 'init', description: t('分析專案並建立 AGENTS.md 指引檔'), source: 'command' },
    { name: 'review', description: t('審查目前工作區或指定變更'), source: 'command' },
    { name: 'undo', description: t('復原上一步變更'), source: 'command' },
    { name: 'redo', description: t('重做已復原的變更'), source: 'command' },
    { name: 'share', description: t('分享目前對話連結'), source: 'command' }
  ]
})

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

  // 1. 共用系統指令；CLI 還沒公布過指令清單時，加上內建的預設清單
  const native = getNativeCommands(provider)
  for (const cmd of buildUniversalCommands(provider)) add(cmd)
  // Codex 的清單由 codexAppClient 處理，不是 CLI 直接執行
  const fallback = native.length ? [] : extraCommands()[provider].map((c) => ({ ...c, native: provider !== 'codex' }))
  for (const cmd of fallback) add(cmd)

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

  // 3. CLI 自己公布的指令：送出時交給 CLI 執行。同名的項目（例如 Claude 的 /usage、各 skill）沿用已有的說明
  for (const cmd of [...native, ...fallback]) {
    const hit = map.get(cmd.name)
    if (hit) {
      if (cmd.native) hit.native = true
      hit.description ??= cmd.description
      hit.argsHint ??= cmd.argsHint
    } else add({ ...cmd })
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
