/**
 * 在背景執行 Claude 本機處理的指令（/usage、/context），取得與終端機相同的資料，交給 App 用圖形顯示。
 * 加 --no-session-persistence，指定 session 時也不會寫入對話紀錄。
 */
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { t } from '../shared/i18n'
import { resolveCliBinary } from './cliDetect'
import { claudeDir } from './cliPaths'
import { DETACHED_GROUP, killTree } from './procUtil'
import { getShellEnv } from './shellEnv'
import { SAFE_ID } from './validate'

const ALLOWED = new Set(['usage', 'context', 'config'])

export async function runClaudeLocalCommand(name: string, sessionId?: string, cwd?: string, extra = ''): Promise<string> {
  if (!ALLOWED.has(name)) throw new Error(t('不支援的子指令：{0}', name))
  if (/[\r\n]/.test(extra)) throw new Error(t('不支援的子指令：{0}', extra))
  const env = await getShellEnv()
  const resolved = resolveCliBinary('claude', env)
  if (!resolved) throw new Error(t('找不到 {0} CLI，請先安裝。', 'claude'))
  const args = [
    ...resolved.prefixArgs,
    '-p',
    '--verbose',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--no-session-persistence',
    ...(sessionId && SAFE_ID.test(sessionId) ? ['--resume', sessionId] : [])
  ]
  return new Promise((resolve, reject) => {
    const child = spawn(resolved.file, args, {
      cwd: cwd && existsSync(cwd) ? cwd : homedir(),
      env: env as NodeJS.ProcessEnv,
      stdio: ['pipe', 'pipe', 'ignore'],
      detached: DETACHED_GROUP,
      windowsHide: true
    })
    let buf = ''
    let done = false
    const finish = (err: Error | null, text = '') => {
      if (done) return
      done = true
      clearTimeout(timer)
      void killTree(child)
      if (err) reject(err)
      else resolve(text)
    }
    const timer = setTimeout(() => finish(new Error('timeout')), 60000)
    const handleLine = (rawLine: string) => {
      const line = rawLine.trim()
      if (!line) return
      try {
        const obj = JSON.parse(line)
        if (obj.type === 'result') {
          if (obj.is_error) finish(new Error(String(obj.result || 'error')))
          else finish(null, String(obj.result ?? ''))
        }
      } catch {
        /* 非 JSON 行略過 */
      }
    }
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (d: string) => {
      buf += d
      let i: number
      while ((i = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, i)
        buf = buf.slice(i + 1)
        handleLine(line)
      }
    })
    child.on('error', (e) => finish(e))
    child.on('close', () => {
      if (buf.trim()) handleLine(buf)
      finish(new Error(t('執行發生錯誤')))
    })
    child.stdin?.on('error', () => {})
    child.stdin?.end(JSON.stringify({ type: 'user', message: { role: 'user', content: extra ? `/${name} ${extra}` : `/${name}` } }) + '\n')
  })
}

interface ClaudeConfigItem {
  key: string
  /** 可選的值；undefined 表示自由輸入（例如 language） */
  options?: string[]
  /** 設定檔裡目前的值；沒設定過時為 undefined（使用預設） */
  value?: string
}

let configKeys: ClaudeConfigItem[] = []

/** Claude /config 的可設定項目（「  key=a|b|c」或「  key=<value>」），加上設定檔裡目前的值。 */
export async function getClaudeConfig(): Promise<ClaudeConfigItem[]> {
  const text = await runClaudeLocalCommand('config')
  const current = { ...readJson(join(homedir(), '.claude.json')), ...readJson(join(claudeDir(), 'settings.json')) }
  const items: ClaudeConfigItem[] = []
  for (const line of text.split('\n')) {
    const m = line.match(/^\s+([A-Za-z][\w]*)=(.+)$/)
    if (!m) continue
    const raw = m[2].trim()
    const v = current[m[1]]
    items.push({
      key: m[1],
      options: /^<.+>$/.test(raw) ? undefined : raw.split('|'),
      value: v === undefined || v === null || typeof v === 'object' ? undefined : String(v)
    })
  }
  configKeys = items
  return items
}

/** 用 /config key=value 交給 Claude 寫入，只接受 /config 列出的項目與選項。 */
export async function setClaudeConfig(key: string, value: string): Promise<string> {
  if (!configKeys.length) await getClaudeConfig()
  const item = configKeys.find((c) => c.key === key)
  const v = value.trim()
  if (!item || !v || /[\r\n]/.test(v) || (item.options && !item.options.includes(v))) {
    throw new Error(t('不支援的設定值：{0}={1}', key, value))
  }
  return runClaudeLocalCommand('config', undefined, undefined, `${key}=${v}`)
}

function readJson(file: string): Record<string, unknown> {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return {}
  }
}

/** 從 Claude /usage 的文字取出額度列（「Current session: 29% used · 2h 3m of 5h · resets …」）。 */
export function parseClaudeUsage(text: string): {
  quotas: { window: string; percent: number; detail: string; reset?: string }[]
} {
  const quotas: { window: string; percent: number; detail: string; reset?: string }[] = []
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*(.+?):\s*(\d+(?:\.\d+)?)% used(.*)$/)
    if (!m) continue
    const parts = m[3].split('·').map((p) => p.trim()).filter(Boolean)
    const reset = parts.find((p) => p.startsWith('resets '))
    quotas.push({
      window: m[1].trim(),
      percent: Number(m[2]),
      detail: parts.filter((p) => p !== reset).join(' · '),
      reset: reset?.replace(/^resets\s+/, '')
    })
  }
  return { quotas }
}
