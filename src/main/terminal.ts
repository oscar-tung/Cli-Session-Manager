import { spawn } from 'node:child_process'
import { accessSync, constants, existsSync, statSync } from 'node:fs'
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
): Promise<boolean> {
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
      const safeDir = dir.replace(/"/g, '')
      spawn('cmd.exe', ['/d', '/c', `start "" /d "${safeDir}" cmd.exe /k ${cmdLine}`], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        windowsVerbatimArguments: true
      }).unref()
    }
    return true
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
    return true
  }

  // Linux：保留 getShellEnv() 解析出的 PATH（不以 `-l` 重跑 /etc/profile 覆寫 zsh/fish 的 PATH），
  // 並逐一嘗試桌面終端機模擬器。
  const env = await getShellEnv()
  const execShell = env.SHELL && !/(?:^|\/)(?:t?csh|nu)(?:\.exe)?$/i.test(env.SHELL) ? env.SHELL : '/bin/sh'
  const runBody = opts.closeWhenDone
    ? 'export PATH="$1"; cd -- "$2" && eval "$3"'
    : `export PATH="$1"; cd -- "$2" && eval "$3"; exec ${shQuote(execShell)} -i`
  const run = ['sh', '-c', runBody, '_', env.PATH || '', dir, cmdLine]
  const terms: Record<string, string[]> = {
    kgx: ['--working-directory', dir, '--', ...run],
    'gnome-terminal': ['--working-directory', dir, '--', ...run],
    ptyxis: ['--new-window', '--working-directory', dir, '--', ...run],
    konsole: ['--workdir', dir, '-e', ...run],
    'xfce4-terminal': ['--working-directory', dir, '-x', ...run],
    ghostty: [`--working-directory=${dir}`, '-e', ...run],
    foot: ['--working-directory', dir, ...run],
    kitty: ['--directory', dir, ...run],
    alacritty: ['--working-directory', dir, '-e', ...run],
    wezterm: ['start', '--cwd', dir, '--', ...run],
    tilix: ['--working-directory', dir, '-e', ...run],
    terminator: ['--working-directory', dir, '-x', ...run],
    'mate-terminal': ['--working-directory', dir, '--', ...run],
    lxterminal: [`--working-directory=${dir}`, '-e', ...run],
    qterminal: ['-w', dir, '-e', ...run],
    // Debian 規範：`-e` 必須放在最後，其後所有內容都是指令與其參數。
    'x-terminal-emulator': ['-e', ...run],
    xterm: ['-e', ...run]
  }
  const isExec = (p: string) => {
    try {
      if (!statSync(p).isFile()) return false
      accessSync(p, constants.X_OK)
      return true
    } catch {
      return false
    }
  }
  // 優先使用桌面環境自己的終端機，其餘依序嘗試。
  const desktop = (env.XDG_CURRENT_DESKTOP || '').toLowerCase()
  const preferred = desktop.includes('kde')
    ? ['konsole', 'qterminal']
    : desktop.includes('xfce')
      ? ['xfce4-terminal']
      : desktop.includes('gnome') || desktop.includes('unity')
        ? ['ptyxis', 'kgx', 'gnome-terminal']
        : []
  const order = [...preferred, ...Object.keys(terms).filter((t) => !preferred.includes(t))]
  const pathDirs = (env.PATH || '/usr/bin:/bin').split(':').filter(Boolean)
  for (const bin of order) {
    if (pathDirs.some((d) => isExec(join(d, bin)))) {
      spawn(bin, terms[bin], { cwd: dir, env: env as NodeJS.ProcessEnv, detached: true, stdio: 'ignore' }).unref()
      return true
    }
  }
  return false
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
