import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { PROVIDERS } from '../shared/providers'
import type { ProviderId } from '../shared/types'
import { getShellEnv } from './shellEnv'
import { SAFE_ARG, SAFE_ID } from './validate'

/**
 * 在系統終端機執行一行指令（macOS / Linux 為 shell 指令，Windows 為 cmd 指令）。
 * 預設指令結束後保持 shell 開啟；`closeWhenDone` 時指令結束就關閉視窗（僅 macOS / Linux）。
 */
export async function launchInSystemTerminal(
  cmdLine: string,
  cwd?: string,
  opts: { closeWhenDone?: boolean } = {}
): Promise<void> {
  const dir = cwd && existsSync(cwd) ? cwd : homedir()

  if (process.platform === 'win32') {
    const env = await getShellEnv()
    const pathDirs = (env.PATH || process.env.PATH || '')
      .split(';')
      .map((d) => d.trim().replace(/^"|"$/g, ''))
      .filter(Boolean)
    const hasWt = pathDirs.some((d) => existsSync(join(d, 'wt.exe')))
    if (hasWt) {
      spawn('wt.exe', ['-d', dir, 'cmd.exe', '/k', cmdLine], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      }).unref()
    } else {
      spawn('cmd.exe', ['/c', 'start', '""', '/d', dir, 'cmd.exe', '/k', cmdLine], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      }).unref()
    }
    return
  }

  const cdAndRun = `cd -- ${shQuote(dir)} && ${cmdLine}`
  // Terminal.app 預設在 shell 正常結束時關閉視窗，所以指令後接 exit 即可。
  const macScript = opts.closeWhenDone ? `${cdAndRun}; exit` : cdAndRun

  if (process.platform === 'darwin') {
    // Terminal.app 會在指令執行後保持 shell 開啟。腳本會嵌入 AppleScript 的字串常值中，
    // 因此要跳脫反斜線與雙引號，並移除換行避免跳脫字串。
    const asString = macScript.replace(/[\r\n]/g, ' ').replace(/\\/g, '\\\\').replace(/"/g, '\\"')
    const osa = `tell application "Terminal"
  activate
  do script "${asString}"
end tell`
    spawn('osascript', ['-e', osa], { detached: true, stdio: 'ignore' }).unref()
    return
  }

  // Linux：逐一嘗試桌面終端機模擬器。每個終端機都以獨立的 argv 項目接收指令
  // （絕不使用單一需經 shell 分割的字串），並使用該終端機自己的「執行此指令」語法。
  const env = await getShellEnv()
  // 指令結束後保持互動式 shell 開啟。
  const run = opts.closeWhenDone ? ['bash', '-ilc', cdAndRun] : ['bash', '-ilc', `${cdAndRun}; exec "\${SHELL:-bash}" -l`]
  const terms: Record<string, string[]> = {
    'gnome-terminal': ['--working-directory', dir, '--', ...run],
    ptyxis: ['--new-window', '--working-directory', dir, '--', ...run],
    konsole: ['--workdir', dir, '-e', ...run],
    'xfce4-terminal': ['--working-directory', dir, '-x', ...run],
    kitty: ['--directory', dir, ...run],
    alacritty: ['--working-directory', dir, '-e', ...run],
    wezterm: ['start', '--cwd', dir, '--', ...run],
    // Debian 規範：`-e` 必須放在最後，其後所有內容都是指令與其參數。
    'x-terminal-emulator': ['-e', ...run],
    xterm: ['-e', ...run]
  }
  // 優先使用桌面環境自己的終端機，其餘依序嘗試。
  const desktop = (env.XDG_CURRENT_DESKTOP || '').toLowerCase()
  const preferred = desktop.includes('kde')
    ? ['konsole']
    : desktop.includes('xfce')
      ? ['xfce4-terminal']
      : desktop.includes('gnome') || desktop.includes('unity')
        ? ['ptyxis', 'gnome-terminal']
        : []
  const order = [...preferred, ...Object.keys(terms).filter((t) => !preferred.includes(t))]
  const pathDirs = (env.PATH || '/usr/bin:/bin').split(':').filter(Boolean)
  for (const bin of order) {
    if (pathDirs.some((d) => existsSync(join(d, bin)))) {
      spawn(bin, terms[bin], { cwd: dir, env: env as NodeJS.ProcessEnv, detached: true, stdio: 'ignore' }).unref()
      return
    }
  }
}

/** 把字串加上引號，成為單一 POSIX shell 字詞。 */
export function shQuote(s: string): string {
  return `'${s.replace(/'/g, "'\\''")}'`
}

/**
 * 在使用者的系統原生終端機（Windows Terminal / cmd、macOS Terminal、Linux 終端機）中開啟 session，
 * 作為 `/doctor`、`/mcp` 這類互動式 TUI 指令的替代方案。
 */
export async function openInSystemTerminal(
  provider: ProviderId,
  resumeId?: string,
  cwd?: string
): Promise<void> {
  const safeResume = resumeId && SAFE_ID.test(resumeId) ? resumeId : undefined
  const cmdParts: string[] = [provider]
  if (safeResume) {
    cmdParts.push(...PROVIDERS[provider].resumeArgs(safeResume))
  }
  await launchInSystemTerminal(cmdParts.join(' '), cwd)
}

/** 在使用者的系統原生終端機中執行官方 CLI 子指令。 */
export async function openCommandInSystemTerminal(
  provider: ProviderId,
  args: string[],
  cwd?: string
): Promise<void> {
  const safeArgs = args.filter((a) => SAFE_ARG.test(a))
  await launchInSystemTerminal([provider, ...safeArgs].join(' '), cwd)
}
