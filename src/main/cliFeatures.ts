import { shell } from 'electron'
import { existsSync, promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { applyEdits, modify, parse, type ParseError } from 'jsonc-parser'
import type {
  AgentOption,
  HookGroupEntry,
  MemoryFileEntry,
  PermissionRuleEntry
} from '../shared/types'
import { execCliCapture } from './cliExec'
import { agyDir, claudeDir, opencodeConfigDir } from './cliPaths'
import { hasControlChars } from './validate'
import { t } from '../shared/i18n'

function readJsonc(raw: string): any {
  const errors: ParseError[] = []
  const out = parse(raw, errors, { allowTrailingComma: true })
  return errors.length === 0 && out && typeof out === 'object' ? out : {}
}

async function readJsoncFile(filePath: string): Promise<any> {
  try {
    return readJsonc(await fs.readFile(filePath, 'utf8'))
  } catch {
    return {}
  }
}

async function editJsoncPath(filePath: string, pathSegments: (string | number)[], value: unknown): Promise<void> {
  const before = existsSync(filePath) ? await fs.readFile(filePath, 'utf8') : '{}\n'
  const edits = modify(before, pathSegments, value, {
    formattingOptions: { insertSpaces: true, tabSize: 2, eol: '\n' }
  })
  await fs.mkdir(dirname(filePath), { recursive: true })
  await fs.writeFile(filePath, applyEdits(before, edits), 'utf8')
}

function permissionFileFor(
  provider: 'claude' | 'agy',
  scope: 'user' | 'project' | 'local',
  cwd?: string
): string {
  if (provider === 'agy') {
    return join(agyDir(), 'settings.json')
  }
  if (scope === 'user') return join(claudeDir(), 'settings.json')
  const base = cwd && existsSync(cwd) ? cwd : homedir()
  if (scope === 'project') return join(base, '.claude', 'settings.json')
  return join(base, '.claude', 'settings.local.json')
}

/** 列出 Claude（user/project/local）或 Antigravity（user）權限規則。 */
export async function listPermissions(
  provider: 'claude' | 'agy',
  cwd?: string
): Promise<PermissionRuleEntry[]> {
  const files: Array<{ scope: 'user' | 'project' | 'local'; filePath: string }> =
    provider === 'agy'
      ? [{ scope: 'user', filePath: permissionFileFor('agy', 'user') }]
      : [
          { scope: 'user', filePath: permissionFileFor('claude', 'user') },
          ...(cwd && existsSync(cwd)
            ? [
                { scope: 'project' as const, filePath: permissionFileFor('claude', 'project', cwd) },
                { scope: 'local' as const, filePath: permissionFileFor('claude', 'local', cwd) }
              ]
            : [])
        ]

  const out: PermissionRuleEntry[] = []
  for (const { scope, filePath } of files) {
    const obj = await readJsoncFile(filePath)
    const perms = obj?.permissions
    if (!perms || typeof perms !== 'object') continue
    for (const bucket of ['allow', 'ask', 'deny'] as const) {
      const list = perms[bucket]
      if (!Array.isArray(list)) continue
      for (const item of list) {
        if (typeof item === 'string' && item.trim()) {
          out.push({ scope, bucket, rule: item.trim(), filePath })
        }
      }
    }
  }
  return out
}

export async function addPermissionRule(
  provider: 'claude' | 'agy',
  scope: 'user' | 'project' | 'local',
  bucket: 'allow' | 'ask' | 'deny',
  rule: string,
  cwd?: string
): Promise<void> {
  const clean = String(rule || '').trim()
  if (!clean || hasControlChars(clean) || clean.length > 300) {
    throw new Error(t('無效的權限規則'))
  }
  const filePath = permissionFileFor(provider, scope, cwd)
  const obj = await readJsoncFile(filePath)
  const cur: string[] = Array.isArray(obj?.permissions?.[bucket])
    ? obj.permissions[bucket].filter((x: unknown): x is string => typeof x === 'string')
    : []
  if (cur.includes(clean)) return
  await editJsoncPath(filePath, ['permissions', bucket], [...cur, clean])
}

export async function removePermissionRule(
  provider: 'claude' | 'agy',
  scope: 'user' | 'project' | 'local',
  bucket: 'allow' | 'ask' | 'deny',
  rule: string,
  cwd?: string
): Promise<void> {
  const filePath = permissionFileFor(provider, scope, cwd)
  if (!existsSync(filePath)) return
  const obj = await readJsoncFile(filePath)
  const cur: string[] = Array.isArray(obj?.permissions?.[bucket])
    ? obj.permissions[bucket].filter((x: unknown): x is string => typeof x === 'string')
    : []
  const next = cur.filter((x) => x !== rule)
  await editJsoncPath(filePath, ['permissions', bucket], next.length > 0 ? next : undefined)
}

/** 解析 Claude settings.json 裡的 hooks 欄位。 */
function collectClaudeHooksFromFile(
  filePath: string,
  source: string,
  obj: any,
  groups: Map<string, HookGroupEntry['items']>
): void {
  const hooks = obj?.hooks
  if (!hooks || typeof hooks !== 'object') return
  for (const [event, matchers] of Object.entries<any>(hooks)) {
    if (!Array.isArray(matchers)) continue
    const list = groups.get(event) ?? []
    for (const grp of matchers) {
      const matcher = typeof grp?.matcher === 'string' ? grp.matcher : undefined
      const handlers = Array.isArray(grp?.hooks) ? grp.hooks : Array.isArray(grp) ? grp : [grp]
      for (const h of handlers) {
        const cmd = typeof h?.command === 'string' ? h.command : typeof h?.url === 'string' ? h.url : ''
        if (!cmd) continue
        list.push({
          name: typeof h?.type === 'string' ? h.type : 'command',
          matcher,
          command: cmd,
          source,
          filePath
        })
      }
    }
    if (list.length > 0) groups.set(event, list)
  }
}

/** 解析 Antigravity hooks.json 格式（top-level hookName -> { enabled, PreToolUse, ... }）。 */
function collectAgyHooksFromFile(
  filePath: string,
  source: string,
  obj: any,
  groups: Map<string, HookGroupEntry['items']>
): void {
  if (!obj || typeof obj !== 'object') return
  for (const [hookName, cfg] of Object.entries<any>(obj)) {
    if (!cfg || typeof cfg !== 'object') continue
    const enabled = cfg.enabled !== false
    for (const [event, entries] of Object.entries<any>(cfg)) {
      if (event === 'enabled' || !Array.isArray(entries)) continue
      const list = groups.get(event) ?? []
      for (const ent of entries) {
        if (Array.isArray(ent?.hooks)) {
          const matcher = typeof ent.matcher === 'string' ? ent.matcher : undefined
          for (const h of ent.hooks) {
            if (typeof h?.command !== 'string' || !h.command) continue
            list.push({ name: hookName, matcher, command: h.command, source, filePath, enabled })
          }
        } else if (typeof ent?.command === 'string' && ent.command) {
          list.push({ name: hookName, command: ent.command, source, filePath, enabled })
        }
      }
      if (list.length > 0) groups.set(event, list)
    }
  }
}

export async function listLocalHooks(provider: 'claude' | 'agy', cwd?: string): Promise<HookGroupEntry[]> {
  const groups = new Map<string, HookGroupEntry['items']>()
  if (provider === 'claude') {
    const files: Array<{ source: string; filePath: string }> = [
      { source: t('使用者設定'), filePath: join(claudeDir(), 'settings.json') }
    ]
    if (cwd && existsSync(cwd)) {
      files.push(
        { source: t('專案設定'), filePath: join(cwd, '.claude', 'settings.json') },
        { source: t('本機設定'), filePath: join(cwd, '.claude', 'settings.local.json') }
      )
    }
    for (const f of files) {
      if (!existsSync(f.filePath)) continue
      collectClaudeHooksFromFile(f.filePath, f.source, await readJsoncFile(f.filePath), groups)
    }
  } else {
    const files: Array<{ source: string; filePath: string }> = [
      { source: t('全域設定'), filePath: join(homedir(), '.gemini', 'config', 'hooks.json') }
    ]
    if (cwd && existsSync(cwd)) {
      for (const dirName of ['.agents', '.agent', '_agents', '_agent']) {
        files.push({ source: `${dirName}/hooks.json`, filePath: join(cwd, dirName, 'hooks.json') })
      }
    }
    for (const f of files) {
      if (!existsSync(f.filePath)) continue
      collectAgyHooksFromFile(f.filePath, f.source, await readJsoncFile(f.filePath), groups)
    }
  }
  return [...groups.entries()].map(([event, items]) => ({ event, items }))
}

/** 列出 Claude 的 CLAUDE.md 與自動記憶資料夾。 */
export async function listClaudeMemories(cwd?: string): Promise<MemoryFileEntry[]> {
  const entries: MemoryFileEntry[] = [
    { label: '~/.claude/CLAUDE.md', scope: t('使用者'), path: join(claudeDir(), 'CLAUDE.md'), exists: false }
  ]
  if (cwd && existsSync(cwd)) {
    const base = resolve(cwd)
    entries.push(
      { label: 'CLAUDE.md', scope: t('專案根目錄'), path: join(base, 'CLAUDE.md'), exists: false },
      { label: '.claude/CLAUDE.md', scope: t('專案 (.claude)'), path: join(base, '.claude', 'CLAUDE.md'), exists: false },
      { label: 'CLAUDE.local.md', scope: t('本機專案'), path: join(base, 'CLAUDE.local.md'), exists: false }
    )
    const slug = base.replace(/[:\\/]/g, '-')
    const memDir = join(claudeDir(), 'projects', slug, 'memory')
    entries.push({ label: 'Auto memory', scope: t('自動記憶資料夾'), path: memDir, exists: false, isDir: true })
  }
  for (const e of entries) e.exists = existsSync(e.path)
  return entries
}

export async function openClaudeMemoryFile(filePath: string, isDir = false): Promise<string> {
  const clean = String(filePath || '').trim()
  if (!clean || hasControlChars(clean) || !isAbsolute(clean)) {
    return t('無效的路徑')
  }
  const normalized = resolve(clean)
  const fileName = basename(normalized).toLowerCase()
  const projectsRoot = resolve(join(claudeDir(), 'projects'))
  const allowed =
    isDir
      ? normalized === projectsRoot || normalized.startsWith(projectsRoot + sep)
      : fileName === 'claude.md' || fileName === 'claude.local.md'
  if (!allowed) {
    return t('僅允許開啟 CLAUDE.md 或自動記憶資料夾')
  }
  if (!existsSync(normalized)) {
    if (isDir) {
      await fs.mkdir(normalized, { recursive: true })
    } else {
      await fs.mkdir(dirname(normalized), { recursive: true })
      await fs.writeFile(normalized, '# Project Memory\n\n', 'utf8')
    }
  }
  return shell.openPath(normalized)
}

export async function getClaudeToggle(key: 'sandbox' | 'fast'): Promise<boolean> {
  const filePath = join(claudeDir(), 'settings.json')
  const obj = await readJsoncFile(filePath)
  if (key === 'sandbox') return Boolean(obj?.sandbox?.enabled)
  return Boolean(obj?.fastMode)
}

export async function setClaudeToggle(key: 'sandbox' | 'fast', enabled: boolean): Promise<void> {
  const filePath = join(claudeDir(), 'settings.json')
  if (key === 'sandbox') {
    await editJsoncPath(filePath, ['sandbox', 'enabled'], enabled)
  } else {
    await editJsoncPath(filePath, ['fastMode'], enabled)
  }
}

export async function runClaudeImport(
  source?: string,
  yesArg?: string,
  cwd?: string
): Promise<{ output: string; code: number; yesDigest?: string }> {
  const args = ['import']
  if (yesArg) {
    if (!/^--yes(?:=[0-9A-Za-z._-]+)?$/.test(yesArg)) {
      throw new Error(t('無效的匯入確認參數'))
    }
    args.push(yesArg)
  } else {
    args.push('--dry-run')
  }
  if (source && source.trim()) {
    const cleanSource = source.trim().toLowerCase()
    if (!/^(codex|gemini|cursor)$/.test(cleanSource)) {
      throw new Error(t('不支援的匯入來源：{0}', source))
    }
    args.push(cleanSource)
  }
  const res = await execCliCapture('claude', args, cwd, 30000)
  const digestMatch = res.output.match(/--yes=([0-9A-Za-z._-]+)/)
  return {
    output: res.output,
    code: res.code,
    yesDigest: digestMatch?.[1]
  }
}

export async function listOpencodeAgents(cwd?: string): Promise<AgentOption[]> {
  const out: AgentOption[] = [
    { id: 'build', name: 'build', description: t('預設代理，依權限設定執行工具與修改程式碼'), source: t('內建') },
    { id: 'plan', name: 'plan', description: t('唯讀規劃模式，先分析與規劃不直接修改檔案'), source: t('內建') }
  ]
  const seen = new Set(out.map((a) => a.id))
  const dirs: Array<{ dir: string; source: string }> = [
    { dir: join(opencodeConfigDir(), 'agents'), source: t('全域') }
  ]
  if (cwd && existsSync(cwd)) {
    dirs.unshift({ dir: join(cwd, '.opencode', 'agents'), source: t('專案') })
  }
  for (const { dir, source } of dirs) {
    let entries
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const e of entries) {
      if (!e.isFile() || !e.name.endsWith('.md')) continue
      const id = basename(e.name, '.md')
      if (seen.has(id)) continue
      seen.add(id)
      let description: string | undefined
      try {
        const text = await fs.readFile(join(dir, e.name), 'utf8')
        const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---/)
        const dm = fm?.[1].match(/^description:\s*(.+)$/m)
        if (dm?.[1]) description = dm[1].trim().replace(/^['"]|['"]$/g, '')
      } catch {
        /* 忽略 */
      }
      out.push({ id, name: id, description, source })
    }
  }
  return out
}
