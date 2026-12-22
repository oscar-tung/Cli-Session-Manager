/**
 * 在背景執行 Claude 本機處理的指令（/usage、/context），取得與終端機相同的資料，交給 App 用圖形顯示。
 * 加 --no-session-persistence，指定 session 時也不會寫入對話紀錄。
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { t } from '../shared/i18n'
import { resolveCliBinary } from './cliDetect'
import { killTree } from './procUtil'
import { getShellEnv } from './shellEnv'

const SAFE_ID = /^[0-9A-Za-z_-]+$/
const ALLOWED = new Set(['usage', 'context'])

export async function runClaudeLocalCommand(name: string, sessionId?: string, cwd?: string): Promise<string> {
  if (!ALLOWED.has(name)) throw new Error(t('不支援的子指令：{0}', name))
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
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (d: string) => {
      buf += d
      let i: number
      while ((i = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, i)
        buf = buf.slice(i + 1)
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
    })
    child.on('error', (e) => finish(e))
    child.on('close', () => finish(new Error(t('執行發生錯誤'))))
    child.stdin?.end(JSON.stringify({ type: 'user', message: { role: 'user', content: `/${name}` } }) + '\n')
  })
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
