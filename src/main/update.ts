import { app, net } from 'electron'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import type { UpdateInfo, UpdateMethod } from '../shared/types'
import { launchInSystemTerminal, shQuote } from './terminal'
import { SAFE_VERSION } from './validate'
import { t } from '../shared/i18n'

const REPO = 'oscar-tung/Cli-Session-Manager'
const LINUX_INSTALL = `curl -fsSL https://raw.githubusercontent.com/${REPO}/main/scripts/install-linux.sh | sh`

/** 把 `v1.2.3` / `1.2.3-beta` 轉成可比較的數字陣列。 */
function parseVersion(v: string): number[] {
  return v
    .replace(/^v/i, '')
    .split(/[.-]/)
    .slice(0, 3)
    .map((n) => Number.parseInt(n, 10) || 0)
}

function isNewer(latest: string, current: string): boolean {
  const a = parseVersion(latest)
  const b = parseVersion(current)
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0)
  }
  return false
}

/** 依目前執行檔的位置判斷 App 是怎麼安裝的，決定要提供哪一種更新方式。 */
function detectInstall(): { method: UpdateMethod; command?: string } {
  if (!app.isPackaged) return { method: 'manual' }
  const exe = process.execPath.toLowerCase()
  if (process.platform === 'win32' && exe.includes('\\scoop\\apps\\cli-session-manager\\')) {
    // 全域安裝（scoop install -g）位於 ProgramData，更新時也要帶 -g
    const global = exe.includes('\\programdata\\')
    return { method: 'scoop', command: `scoop update cli-session-manager${global ? ' -g' : ''}` }
  }
  if (process.platform === 'darwin') {
    const caskrooms = ['/opt/homebrew/Caskroom/cli-session-manager', '/usr/local/Caskroom/cli-session-manager']
    if (caskrooms.some((d) => existsSync(d))) {
      return { method: 'brew', command: 'brew upgrade --cask cli-session-manager' }
    }
  }
  // install-linux.sh 會把 AppImage 存成 ~/.local/bin/cli-session-manager
  if (process.platform === 'linux' && process.env.APPIMAGE && basename(process.env.APPIMAGE) === 'cli-session-manager') {
    return { method: 'script', command: LINUX_INSTALL }
  }
  return { method: 'manual' }
}

/** 最近一次查到的新版本，runUpdate 用來確認更新後的版本。 */
let lastFound: UpdateInfo | null = null

/** 查詢 GitHub 最新的正式 Release；有比目前更新的版本時回傳資訊，否則（或查詢失敗）回傳 null。 */
export async function checkForUpdate(): Promise<UpdateInfo | null> {
  try {
    const res = await net.fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'CLI-Session-Manager' },
      signal: AbortSignal.timeout(10_000)
    })
    if (!res.ok) return null
    const rel = (await res.json()) as { tag_name?: string; html_url?: string }
    const current = app.getVersion()
    const latest = (rel.tag_name ?? '').replace(/^v/i, '').trim()
    if (!latest || !SAFE_VERSION.test(latest) || !isNewer(latest, current)) return null
    lastFound = {
      current,
      latest,
      url: rel.html_url ?? `https://github.com/${REPO}/releases/latest`,
      ...detectInstall()
    }
    return lastFound
  } catch {
    return null
  }
}

const APP_EXE = 'CLI Session Manager.exe'

/**
 * Windows（Scoop）更新腳本：等 App 結束 → scoop update → 確認新版資料夾存在 → 開啟新版並關閉視窗。
 * 訊息用英文：cmd 以位元組位置讀取批次檔，檔案中有多位元組字元時 goto 標籤可能錯位。
 */
function windowsScript(command: string, latest: string): string {
  // execPath：<scoop>\apps\cli-session-manager\<版本>\CLI Session Manager.exe
  const appRoot = process.execPath.replace(/\\[^\\]+\\[^\\]+$/, '')
  return [
    '@echo off',
    // 系統指令用完整路徑：PATH 裡若有 Git 的 Unix 工具，timeout / find 會被 GNU 版本取代
    'set "SYS=%SystemRoot%\\System32"',
    '"%SYS%\\chcp.com" 65001 >nul',
    'title CLI Session Manager update',
    'echo Waiting for CLI Session Manager to close...',
    'set n=0',
    ':wait',
    `"%SYS%\\tasklist.exe" /fi "PID eq ${process.pid}" 2>nul | "%SYS%\\find.exe" "${process.pid}" >nul || goto update`,
    'set /a n+=1',
    'if %n% geq 30 goto update',
    '"%SYS%\\timeout.exe" /t 1 /nobreak >nul',
    'goto wait',
    ':update',
    'call scoop update',
    `call ${command}`,
    `if not exist "${appRoot}\\${latest}\\${APP_EXE}" goto fail`,
    `start "" "${appRoot}\\current\\${APP_EXE}"`,
    'exit /b 0',
    ':fail',
    'echo.',
    `echo Update failed: v${latest} was not installed. See the messages above.`,
    'pause',
    ''
  ].join('\r\n')
}

/** macOS（Homebrew）/ Linux（安裝腳本）更新腳本，成功時開啟新版，失敗時停住讓使用者看錯誤。 */
function posixScript(method: UpdateMethod, latest: string): string {
  const wait = `while kill -0 ${process.pid} 2>/dev/null; do sleep 0.5; done`
  const fail = t('echo; echo "更新失敗：請查看上方訊息。"; printf "按 Enter 關閉..."; read _; exit 1')
  if (method === 'brew') {
    // execPath：<App>.app/Contents/MacOS/<執行檔>
    const appPath = process.execPath.replace(/\/Contents\/MacOS\/[^/]+$/, '')
    return [
      t('echo "等待 CLI Session Manager 關閉..."'),
      wait,
      `brew update && brew upgrade --cask cli-session-manager || { ${fail}; }`,
      `v=$(/usr/libexec/PlistBuddy -c "Print CFBundleShortVersionString" ${shQuote(appPath)}/Contents/Info.plist 2>/dev/null)`,
      `[ "$v" = "${latest}" ] || { ${fail}; }`,
      `open ${shQuote(appPath)}`,
      ''
    ].join('\n')
  }
  const bin = process.env.APPIMAGE ?? ''
  const binDir = dirname(bin)
  const url = `https://raw.githubusercontent.com/${REPO}/main/scripts/install-linux.sh`
  return [
    t('echo "等待 CLI Session Manager 關閉..."'),
    wait,
    // 先下載再執行，避免 curl 失敗時 `curl | sh` 仍回傳成功；並強制寫回目前 AppImage 所在目錄
    `tmp=$(mktemp) && curl -fsSL ${url} -o "$tmp" && XDG_BIN_HOME=${shQuote(binDir)} sh "$tmp" --version v${latest} || { ${fail}; }`,
    // 安裝腳本使用 set -eu，下載或驗證失敗都會回傳非 0；這裡再確認檔案確實在位
    `[ -x ${shQuote(bin)} ] || { ${fail}; }`,
    // 脫離終端機的 session，關閉終端機時 App 不會跟著被結束
    `if command -v setsid >/dev/null 2>&1; then setsid ${shQuote(bin)} >/dev/null 2>&1 & else nohup ${shQuote(bin)} >/dev/null 2>&1 & fi`,
    'sleep 1',
    ''
  ].join('\n')
}

/**
 * 在系統終端機執行更新，接著結束 App。指令一律由主程序決定，不接受 renderer 傳入。
 * 更新成功會自動開啟新版並關閉終端機；失敗時終端機停住，讓使用者看到錯誤訊息。
 * 不支援自動更新的安裝方式回傳 false，由 renderer 改為開啟 Release 頁面。
 */
export async function runUpdate(): Promise<boolean> {
  const { method, command } = detectInstall()
  const latest = lastFound?.latest
  if (!command || !latest || !SAFE_VERSION.test(latest)) return false
  const dir = await mkdtemp(join(tmpdir(), 'csm-update-'))

  if (process.platform === 'win32') {
    const file = join(dir, 'update.cmd')
    await writeFile(file, windowsScript(command, latest), 'utf8')
    if (command.includes(' -g')) {
      // 全域安裝（ProgramData）需要管理員權限
      const psFile = file.replace(/'/g, "''")
      spawn(
        'powershell.exe',
        ['-NoProfile', '-Command', `Start-Process cmd.exe -Verb RunAs -ArgumentList '/d','/c','"${psFile}"'`],
        { detached: true, stdio: 'ignore', windowsHide: true }
      ).unref()
    } else {
      // 自行組好命令列（不讓 Node 跳脫引號），開一個新的主控台視窗執行腳本
      spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/c', `start "CLI Session Manager" cmd.exe /d /c "${file}"`], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        windowsVerbatimArguments: true
      }).unref()
    }
  } else {
    const file = join(dir, 'update.sh')
    await writeFile(file, posixScript(method, latest), { mode: 0o755 })
    const launched = await launchInSystemTerminal(`bash ${shQuote(file)}`, undefined, { closeWhenDone: true })
    if (!launched) return false
  }
  setTimeout(() => app.quit(), 300)
  return true
}
