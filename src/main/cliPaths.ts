import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { ProviderId } from '../shared/types'

/**
 * 各 CLI 存放使用者層級設定與資料的位置。集中在這裡，讓每個讀取端（models、skills、
 * sessions、/config）都套用相同的覆寫設定（CODEX_HOME、XDG_*）。
 * 這些位置在 Windows、macOS、Linux 上都相同。
 */

let shellEnvSnapshot: NodeJS.ProcessEnv | null = null

/** 由 `shellEnv.ts` 在解析完登入 shell 環境後同步更新，讓 GUI 啟動時也能讀到 `CODEX_HOME` 與 `XDG_*`。 */
export function setShellEnvSnapshot(env: NodeJS.ProcessEnv): void {
  shellEnvSnapshot = env
}

function readEnv(name: string): string | undefined {
  return (shellEnvSnapshot ?? process.env)[name]
}

/** `~/.claude` */
export function claudeDir(): string {
  return join(homedir(), '.claude')
}

/** Claude 桌面端存放本機 Code session 索引（`local_*.json`）的目錄清單（僅回傳實際存在者）。 */
export function claudeDesktopSessionRoots(): string[] {
  const candidates: string[] = []
  const pushIfExists = (dir: string) => {
    try {
      if (existsSync(dir)) candidates.push(dir)
    } catch {
      /* 忽略 */
    }
  }

  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
    const claudeDataDir = join(localAppData, 'Claude-Data')
    try {
      for (const entry of readdirSync(claudeDataDir, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          pushIfExists(join(claudeDataDir, entry.name, 'claude-code-sessions'))
        }
      }
    } catch {
      /* 忽略 */
    }
    const packagesDir = join(localAppData, 'Packages')
    try {
      for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
        if (entry.isDirectory() && /^Claude_/i.test(entry.name)) {
          pushIfExists(join(packagesDir, entry.name, 'LocalCache', 'Roaming', 'Claude', 'claude-code-sessions'))
        }
      }
    } catch {
      /* 忽略 */
    }
    const appData = process.env.APPDATA || join(homedir(), 'AppData', 'Roaming')
    pushIfExists(join(appData, 'Claude', 'claude-code-sessions'))
  } else if (process.platform === 'darwin') {
    pushIfExists(join(homedir(), 'Library', 'Application Support', 'Claude', 'claude-code-sessions'))
  } else {
    const configHome = readEnv('XDG_CONFIG_HOME') || join(homedir(), '.config')
    pushIfExists(join(configHome, 'Claude', 'claude-code-sessions'))
  }

  return [...new Set(candidates)]
}

/** `~/.gemini/antigravity-cli` */
export function agyDir(): string {
  return join(homedir(), '.gemini', 'antigravity-cli')
}

/** `$CODEX_HOME` or `~/.codex` */
export function codexHome(): string {
  return readEnv('CODEX_HOME') || join(homedir(), '.codex')
}

/** OpenCode 在所有平台（包含 Windows）都使用 XDG 基礎目錄。 */
function xdg(envVar: 'XDG_CONFIG_HOME' | 'XDG_STATE_HOME' | 'XDG_DATA_HOME', ...fallback: string[]): string {
  const base = readEnv(envVar)
  return base ? join(base, 'opencode') : join(homedir(), ...fallback, 'opencode')
}

/** `$XDG_CONFIG_HOME/opencode` or `~/.config/opencode` */
export function opencodeConfigDir(): string {
  return xdg('XDG_CONFIG_HOME', '.config')
}

/** `$XDG_STATE_HOME/opencode` or `~/.local/state/opencode` */
export function opencodeStateDir(): string {
  return xdg('XDG_STATE_HOME', '.local', 'state')
}

/** `$XDG_DATA_HOME/opencode` or `~/.local/share/opencode` */
export function opencodeDataDir(): string {
  return xdg('XDG_DATA_HOME', '.local', 'share')
}

/** `/config` 指令為某個 provider 顯示的使用者層級設定檔。 */
export function userConfigFile(provider: ProviderId): string {
  switch (provider) {
    case 'claude':
      return join(claudeDir(), 'settings.json')
    case 'agy':
      return join(agyDir(), 'settings.json')
    case 'codex':
      return join(codexHome(), 'config.toml')
    case 'opencode': {
      const jsonc = join(opencodeConfigDir(), 'opencode.jsonc')
      return existsSync(jsonc) ? jsonc : join(opencodeConfigDir(), 'opencode.json')
    }
  }
}

/** 路徑的顯示形式：家目錄縮寫成 `~`，使用正斜線。 */
export function tildePath(p: string): string {
  const home = homedir().replace(/\\/g, '/').replace(/\/+$/, '')
  const norm = p.replace(/\\/g, '/')
  const matchPrefix =
    process.platform === 'win32'
      ? norm.toLowerCase().startsWith(home.toLowerCase())
      : norm.startsWith(home)
  const atBoundary = norm.length === home.length || norm[home.length] === '/'
  return matchPrefix && atBoundary ? '~' + norm.slice(home.length) : norm
}
