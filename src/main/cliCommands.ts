import { existsSync, promises as fs } from 'node:fs'
import { basename, join } from 'node:path'
import { PROVIDERS } from '../shared/providers'
import type { CliConfigInfo, McpRunResult, OutputStyleOption, PluginInfo, ProviderId, UsageInfo, UsageQuotaRow } from '../shared/types'
import { execCliCapture } from './cliExec'
import { claudeDir, userConfigFile } from './cliPaths'
import { withCodexClient } from './codexAppClient'
import { parseClaudeUsage, runClaudeLocalCommand } from './claudeLocal'
import { codexQuotaRows } from './rateLimits'
import { hasControlChars } from './validate'
import { locale, t } from '../shared/i18n'

const ALLOWED_SUBCOMMANDS: Record<ProviderId, Set<string>> = {
  claude: new Set(['doctor', 'auth', 'plugin', 'plugins', 'agents', 'mcp', '--version']),
  agy: new Set(['usage', 'agent', 'agents', 'plugin', 'plugins', 'changelog', 'mcp', 'models', '--version']),
  codex: new Set(['mcp', '--version']),
  opencode: new Set(['mcp', 'plugin', 'models', 'stats', 'reload', 'auth', '--version'])
}

export async function runCliSubcommand(
  provider: ProviderId,
  args: string[],
  cwd?: string,
  timeoutMs = 45000
): Promise<McpRunResult> {
  const sub = args[0]
  if (!sub || !ALLOWED_SUBCOMMANDS[provider].has(sub) || args.some(hasControlChars)) {
    return { code: 1, output: t('不支援的子指令：{0}', sub || t('(空)')) }
  }
  return execCliCapture(provider, args, cwd, timeoutMs)
}

export async function listCliPlugins(
  provider: ProviderId,
  cwd?: string
): Promise<{ plugins: PluginInfo[]; raw: string; code: number }> {
  if (!PROVIDERS[provider].supportsPluginsCmd) {
    return { plugins: [], raw: t('{0} CLI 目前不提供獨立 plugin 管理指令。', PROVIDERS[provider].name), code: 0 }
  }
  const r = await runCliSubcommand(provider, ['plugin', 'list'], cwd)
  const plugins: PluginInfo[] = []
  const lines = r.output.split('\n')

  if (provider === 'claude') {
    let currentName: string | null = null
    for (const rawLine of lines) {
      const mName = rawLine.match(/^\s*[❯>]\s+(.+?)\s*$/)
      if (mName) {
        currentName = mName[1].trim()
        continue
      }
      const mStatus = rawLine.match(/^\s*Status:\s*(.+)$/i)
      if (mStatus && currentName) {
        const statusText = mStatus[1].trim()
        const enabled = /[✔✓]|enabled/i.test(statusText) && !/[✘✗]|disabled/i.test(statusText)
        plugins.push({ name: currentName, enabled, statusText })
        currentName = null
      }
    }
  } else {
    for (const rawLine of lines) {
      const line = rawLine.trim()
      if (!line || /^no plugins/i.test(line)) continue
      const cols = line.split(/\t|\s{2,}/).map((c) => c.trim()).filter(Boolean)
      if (cols.length >= 2 && !/^NAME$/i.test(cols[0])) {
        const statusText = cols[1]
        plugins.push({
          name: cols[0],
          enabled: !/disabled|off|✘|✗/i.test(statusText),
          statusText
        })
      }
    }
  }

  return { plugins, raw: r.output, code: r.code }
}

export async function getCliUsage(provider: ProviderId): Promise<UsageInfo> {
  if (provider === 'agy') {
    const r = await runCliSubcommand('agy', ['usage'])
    const quotas: UsageQuotaRow[] = []
    for (const rawLine of r.output.split('\n')) {
      const line = rawLine.trim()
      if (!line) continue
      const cols = line.split('\t').map((c) => c.trim())
      if (cols.length >= 3) {
        const pctMatch = cols[2].match(/^(\d+(?:\.\d+)?)%$/)
        quotas.push({
          group: cols[0],
          window: cols[1],
          percent: pctMatch ? Number(pctMatch[1]) : undefined,
          statusText: cols[2],
          resetAt: cols[3] || undefined
        })
      }
    }
    return { provider, quotas: quotas.length > 0 ? quotas : undefined, raw: r.output }
  }

  if (provider === 'claude') {
    // 與終端機 /usage 相同的資料
    try {
      const text = await runClaudeLocalCommand('usage')
      const { quotas } = parseClaudeUsage(text)
      if (quotas.length) {
        return {
          provider,
          quotas: quotas.map((q) => ({
            group: '',
            window: claudeWindowName(q.window),
            percent: q.percent,
            used: true,
            statusText: [t('已使用 {0}%', q.percent), claudeWindowDetail(q.detail)].filter(Boolean).join(' · '),
            ...claudeResetTime(q.reset)
          })),
          raw: text
        }
      }
    } catch {
      /* 取不到時改顯示帳號資訊 */
    }
    const r = await runCliSubcommand('claude', ['auth', 'status'])
    try {
      const j = JSON.parse(r.output)
      const account: Record<string, string> = {}
      if (j.email) account[t('帳號')] = String(j.email)
      if (j.orgName) account[t('組織')] = String(j.orgName)
      if (j.subscriptionType || j.planTier) account[t('方案')] = String(j.planTier || j.subscriptionType)
      if (j.authMethod) account[t('登入方式')] = String(j.authMethod)
      if (j.loginExpiresAt) account[t('授權到期')] = new Date(j.loginExpiresAt).toLocaleString(locale())
      return { provider, account, raw: r.output }
    } catch {
      return { provider, raw: r.output }
    }
  }

  if (provider === 'opencode') {
    const r = await runCliSubcommand('opencode', ['stats', '--days', '7'])
    return { provider, raw: r.output }
  }

  // Codex：向 app-server 查詢帳號額度
  try {
    const res = await withCodexClient((c) => c.readRateLimits(), 20000)
    const quotas = codexQuotaRows(res)
    return { provider, quotas: quotas.length ? quotas : undefined, raw: quotas.length ? '' : t('無額度資料') }
  } catch (e) {
    return { provider, raw: t('無法取得額度：{0}', (e as Error).message) }
  }
}

/** Claude /usage 的額度名稱翻成介面語言，認不得的保留原文。 */
function claudeWindowName(name: string): string {
  if (/^current session$/i.test(name)) return t('目前時段（5 小時）')
  const week = name.match(/^current week \((.+)\)$/i)
  if (week) return t('本週（{0}）', /^all models$/i.test(week[1]) ? t('所有模型') : week[1])
  return name
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

/** 「Dec 22, 8:10pm (Asia/Taipei)」轉成日期，讓介面依語言顯示；認不得時保留原文。 */
function claudeResetTime(text?: string): { resetAt?: string; resetText?: string } {
  if (!text) return {}
  const m = text.match(/^([A-Za-z]{3})\w*\s+(\d{1,2})(?:,\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm))?/i)
  const month = m ? MONTHS.indexOf(m[1].toLowerCase()) : -1
  if (!m || month < 0) return { resetText: text }
  let hour = m[3] ? Number(m[3]) % 12 : 0
  if (m[5]?.toLowerCase() === 'pm') hour += 12
  const now = new Date()
  // 時間是使用者所在時區（括號內），年份取最近的未來
  const d = new Date(now.getFullYear(), month, Number(m[2]), hour, m[4] ? Number(m[4]) : 0)
  if (d.getTime() < now.getTime() - 86400000) d.setFullYear(d.getFullYear() + 1)
  return { resetAt: d.toISOString() }
}

/** 「2h 3m of 5h」「day 3 of 7」改成較好懂的寫法。 */
function claudeWindowDetail(detail: string): string {
  const day = detail.match(/^day (\d+) of (\d+)$/i)
  if (day) return t('第 {0} / {1} 天', day[1], day[2])
  const time = detail.match(/^(.+?) of (\S+)$/)
  if (time) return t('已過 {0} / {1}', time[1], time[2])
  return detail
}

export async function readCliConfig(provider: ProviderId): Promise<CliConfigInfo> {
  const path = userConfigFile(provider)

  try {
    const raw = await fs.readFile(path, 'utf8')
    const redacted = raw
      .split(/\r?\n/)
      .map((line) => {
        if (!/(?:token|secret|api[_-]?key|password)/i.test(line)) return line
        return line
          .replace(
            /("[^"]*(?:token|secret|api[_-]?key|password)[^"]*"\s*:\s*")[^"]*(")/gi,
            '$1***REDACTED***$2'
          )
          .replace(
            /(\b[A-Za-z0-9_.-]*(?:token|secret|api[_-]?key|password)[A-Za-z0-9_.-]*\s*=\s*["']?)[^"'\r\n]+(["']?)/gi,
            '$1***REDACTED***$2'
          )
      })
      .join('\n')
    return { path, exists: true, content: redacted }
  } catch {
    return { path, exists: false, content: '' }
  }
}

export async function listClaudeOutputStyles(
  cwd?: string
): Promise<{ current?: string; styles: OutputStyleOption[] }> {
  const styles: OutputStyleOption[] = [
    { id: 'default', name: 'default', description: t('預設回覆風格'), source: 'builtin' },
    { id: 'Explanatory', name: 'Explanatory', description: t('在實作時額外說明架構與選擇原因'), source: 'builtin' },
    { id: 'Learning', name: 'Learning', description: t('引導式學習模式，邊實作邊解釋關鍵決策'), source: 'builtin' }
  ]
  const seen = new Set(styles.map((s) => s.id.toLowerCase()))

  let current: string | undefined
  const settingsPaths: string[] = []
  if (cwd && existsSync(cwd)) {
    settingsPaths.push(join(cwd, '.claude', 'settings.local.json'), join(cwd, '.claude', 'settings.json'))
  }
  settingsPaths.push(join(claudeDir(), 'settings.json'))
  for (const p of settingsPaths) {
    try {
      const raw = JSON.parse(await fs.readFile(p, 'utf8'))
      if (!current && typeof raw?.outputStyle === 'string' && raw.outputStyle.trim()) {
        current = raw.outputStyle.trim()
      }
    } catch {
      /* 忽略 */
    }
  }

  const dirs: { dir: string; source: 'project' | 'user' }[] = []
  if (cwd && existsSync(cwd)) dirs.push({ dir: join(cwd, '.claude', 'output-styles'), source: 'project' })
  dirs.push({ dir: join(claudeDir(), 'output-styles'), source: 'user' })

  for (const { dir, source } of dirs) {
    let entries
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const e of entries) {
      if (!e.isFile() || !e.name.endsWith('.md') || e.name.startsWith('.')) continue
      const fallbackId = basename(e.name, '.md')
      let id = fallbackId
      let description: string | undefined
      try {
        const text = await fs.readFile(join(dir, e.name), 'utf8')
        const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---/)
        if (fm) {
          const nm = fm[1].match(/^name:\s*(.+)$/m)
          if (nm?.[1]?.trim()) id = nm[1].trim().replace(/^['"]|['"]$/g, '')
          const dm = fm[1].match(/^description:\s*(.+)$/m)
          if (dm?.[1]?.trim()) description = dm[1].trim().replace(/^['"]|['"]$/g, '')
        }
      } catch {
        /* 忽略 */
      }
      if (seen.has(id.toLowerCase())) continue
      seen.add(id.toLowerCase())
      styles.push({ id, name: id, description, source })
    }
  }

  return { current, styles }
}
