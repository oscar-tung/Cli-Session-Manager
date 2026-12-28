import type { McpRunResult, McpServerInfo, ProviderId } from '../shared/types'
import { execCliCapture } from './cliExec'
import { hasControlChars } from './validate'
import { t } from '../shared/i18n'

/** 透過官方 CLI 執行檔執行 `<cli> mcp <args...>`（不經 shell、不開主控台視窗）。 */
export async function runMcp(provider: ProviderId, args: string[], cwd?: string, timeoutMs = 60000): Promise<McpRunResult> {
  if (args.length === 0 || args.some((a) => !a || hasControlChars(a))) {
    return { code: 1, output: t('不支援的子指令：{0}', args[0] || t('(空)')) }
  }
  return execCliCapture(provider, ['mcp', ...args], cwd, timeoutMs)
}

export async function listMcp(
  provider: ProviderId,
  cwd?: string
): Promise<{ servers: McpServerInfo[]; raw: string; code: number }> {
  if (provider === 'codex') {
    const j = await runMcp(provider, ['list', '--json'], cwd)
    if (j.code === 0) {
      try {
        const start = j.output.indexOf('[')
        const arr = JSON.parse(start >= 0 ? j.output.slice(start) : j.output)
        if (Array.isArray(arr)) {
          const servers = arr.map((s: any): McpServerInfo => {
            const t = s.transport || {}
            const target = t.url || [t.command, ...(t.args || [])].filter(Boolean).join(' ') || ''
            const enabled = s.enabled !== false
            return {
              name: String(s.name),
              target,
              type: t.type,
              status: enabled ? 'enabled' : 'disabled',
              statusText: enabled ? 'enabled' : 'disabled'
            }
          })
          return { servers, raw: j.output, code: 0 }
        }
      } catch {
        /* 改用文字解析 */
      }
    }
  }

  const r = await runMcp(provider, ['list'], cwd)
  const servers: McpServerInfo[] = []
  const lines = r.output.split('\n').map((l) => l.trimEnd())

  if (provider === 'claude') {
    // e.g. `golf: https://x/mcp (HTTP) - ✘ Failed to connect — ...`
    for (const line of lines) {
      const m = line.match(/^(.+?):\s(.+?)\s-\s([✔✓✘✗⏸△⚠!])\s*(.*)$/)
      if (!m) continue
      const glyph = m[3]
      const status =
        glyph === '✔' || glyph === '✓'
          ? 'connected'
          : glyph === '✘' || glyph === '✗'
            ? 'failed'
            : glyph === '⏸'
              ? 'pending'
              : 'warning'
      const typeM = m[2].match(/\((HTTP|SSE|stdio|WS)\)\s*$/i)
      servers.push({
        name: m[1].trim(),
        target: m[2].replace(/\s*\((HTTP|SSE|stdio|WS)\)\s*$/i, '').trim(),
        type: typeM ? typeM[1].toLowerCase() : m[2].startsWith('http') ? 'http' : 'stdio',
        status,
        statusText: `${glyph} ${m[4].trim()}`.trim()
      })
    }
  } else {
    // 表格：NAME  TYPE  STATUS  COMMAND/URL（agy、codex 的文字備援）
    const header = lines.findIndex((l) => /^\s*NAME\s+/i.test(l))
    if (header >= 0) {
      for (const line of lines.slice(header + 1)) {
        if (!line.trim() || /^-+/.test(line.trim())) continue
        const cols = line.trim().split(/\s{2,}/)
        if (cols.length < 2) continue
        const [name, type, status, ...rest] = cols
        const st = (status || 'unknown').toLowerCase()
        servers.push({
          name,
          type,
          target: rest.join(' '),
          status: st.includes('disab') ? 'disabled' : st.includes('enab') ? 'enabled' : st,
          statusText: status || ''
        })
      }
    }
  }
  return { servers, raw: r.output, code: r.code }
}
