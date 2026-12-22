/** Codex `/diff`：目前工作區相對於 HEAD 的變更，加上尚未追蹤的檔案。 */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { t } from '../shared/i18n'
import { getShellEnv } from './shellEnv'

const MAX = 400 * 1024

async function git(cwd: string, args: string[]): Promise<string> {
  const env = await getShellEnv()
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      ['-c', 'core.quotepath=false', ...args],
      { cwd, env: env as NodeJS.ProcessEnv, windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout: 20000 },
      (err, stdout, stderr) => (err ? reject(new Error(String(stderr || err.message).trim())) : resolve(stdout))
    )
  })
}

export async function gitDiff(cwd: string): Promise<string> {
  if (!cwd || !existsSync(cwd)) return t('這個對話沒有工作目錄')
  try {
    const [diff, untracked] = await Promise.all([
      git(cwd, ['diff', 'HEAD', '--no-color']).catch(() => git(cwd, ['diff', '--no-color'])),
      git(cwd, ['ls-files', '--others', '--exclude-standard'])
    ])
    const extra = untracked.trim() ? `\n${t('尚未追蹤的檔案：')}\n${untracked.trim()}\n` : ''
    const out = (diff + extra).trim()
    if (!out) return t('沒有變更')
    return out.length > MAX ? out.slice(0, MAX) + '\n' + t('…（內容過長，已截斷）') : out
  } catch (e) {
    return t('無法取得 git 變更：{0}', (e as Error).message)
  }
}
