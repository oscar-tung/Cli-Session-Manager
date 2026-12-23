// 必須最先載入：設定介面語言，其他模組載入時才會用到正確的語言
import { saveLang } from './lang'
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, Notification, screen, shell } from 'electron'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import type { ProviderId, SendPromptOptions, SessionMeta, SessionMenuAction } from '../shared/types'
import { cancelCliLogin, getAuthStatus, logoutCli, openAuthInTerminal, startCliLogin } from './auth'
import { checkAllClis } from './cliDetect'
import { getProviderCapabilities } from './models'
import { listMcp, runMcp } from './mcp'
import { getCliUsage, listCliPlugins, readCliConfig, runCliSubcommand } from './cliCommands'
import { SESSION_STORES } from './providers'
import { StreamRunner } from './runner'
import { discoverSkills } from './skills'
import { openInSystemTerminal } from './terminal'
import { searchFiles } from './fileSearch'
import { checkForUpdate, runUpdate } from './update'
import { gitDiff } from './gitDiff'
import { runClaudeLocalCommand } from './claudeLocal'
import { getCliSettings, setCliSetting } from './cliSettings'
import { getLang, t, type Lang } from '../shared/i18n'

let win: BrowserWindow | null = null
const runner = new StreamRunner((ev) => {
  if (win && !win.isDestroyed()) win.webContents.send('stream:event', ev)
})

// ---- 持久化的 session 中繼資料（自訂標題、釘選、記住的 cwd） ----
const metaFile = () => join(app.getPath('userData'), 'session-meta.json')
const legacyCwdFile = () => join(app.getPath('userData'), 'session-cwd.json')
let metaStore: Record<string, SessionMeta> | null = null

async function loadMetaStore(): Promise<Record<string, SessionMeta>> {
  if (metaStore) return metaStore
  try {
    metaStore = JSON.parse(await fs.readFile(metaFile(), 'utf8'))
  } catch {
    metaStore = {}
    try {
      const legacy: Record<string, string> = JSON.parse(await fs.readFile(legacyCwdFile(), 'utf8'))
      for (const [k, cwd] of Object.entries(legacy)) metaStore[k] = { cwd }
    } catch {
      /* 沒有舊版檔案 */
    }
  }
  return metaStore!
}

async function saveMetaStore() {
  if (!metaStore) return
  await fs.mkdir(app.getPath('userData'), { recursive: true })
  await fs.writeFile(metaFile(), JSON.stringify(metaStore, null, 2))
}

async function updateMeta(provider: ProviderId, id: string, patch: SessionMeta) {
  const store = await loadMetaStore()
  const key = `${provider}:${id}`
  const cur: SessionMeta = { ...(store[key] ?? {}) }
  if ('title' in patch) {
    const t = patch.title?.trim()
    if (t) cur.title = t
    else delete cur.title
  }
  if ('pinned' in patch) {
    if (patch.pinned) cur.pinned = true
    else delete cur.pinned
  }
  if ('cwd' in patch) {
    if (patch.cwd) cur.cwd = patch.cwd
    else delete cur.cwd
  }
  if (Object.keys(cur).length === 0) delete store[key]
  else store[key] = cur
  await saveMetaStore()
}

async function removeMeta(provider: ProviderId, id: string) {
  const store = await loadMetaStore()
  const key = `${provider}:${id}`
  if (key in store) {
    delete store[key]
    await saveMetaStore()
  }
}

function createWindow() {
  // UI 只有深色主題：讓原生標題列（及原生控制項）也呈深色以保持一致。
  nativeTheme.themeSource = 'dark'
  const wa = screen.getPrimaryDisplay().workAreaSize
  const width = Math.max(760, Math.min(1020, Math.round(wa.width * 0.8)))
  const height = Math.max(480, Math.min(640, Math.round(wa.height * 0.84)))
  win = new BrowserWindow({
    width,
    height,
    minWidth: 720,
    minHeight: 460,
    center: true,
    backgroundColor: '#232529',
    title: 'CLI Session Manager',
    icon: join(__dirname, '../renderer/icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('did-start-loading', () => runner.stopAll())
  win.webContents.on('before-input-event', (e, input) => {
    if (input.type === 'keyDown' && input.key === 'F12') {
      win?.webContents.toggleDevTools()
      e.preventDefault()
    }
  })
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else win.loadFile(join(__dirname, '../renderer/index.html'))
}

async function deleteSession(provider: ProviderId, id: string): Promise<void> {
  await runner.stop(id)
  await SESSION_STORES[provider].remove(id)
  await removeMeta(provider, id)
}

function registerIpc() {
  ipcMain.handle('cli:check', (_e, force?: boolean) => checkAllClis(Boolean(force)))
  ipcMain.handle('cli:capabilities', (_e, provider: ProviderId, cwd?: string) =>
    getProviderCapabilities(provider, cwd)
  )
  ipcMain.handle('cli:mcpList', (_e, provider: ProviderId, cwd?: string) => listMcp(provider, cwd))
  ipcMain.handle('cli:mcpRun', (_e, provider: ProviderId, args: string[], cwd?: string) =>
    runMcp(provider, Array.isArray(args) ? args.map(String) : [], cwd)
  )
  ipcMain.handle('cli:runCommand', (_e, provider: ProviderId, args: string[], cwd?: string) =>
    runCliSubcommand(provider, Array.isArray(args) ? args.map(String) : [], cwd)
  )
  ipcMain.handle('cli:listPlugins', (_e, provider: ProviderId, cwd?: string) => listCliPlugins(provider, cwd))
  ipcMain.handle('cli:getUsage', (_e, provider: ProviderId) => getCliUsage(provider))
  ipcMain.handle('cli:readConfig', (_e, provider: ProviderId) => readCliConfig(provider))

  ipcMain.handle('sessions:list', async (_e, provider: ProviderId) => {
    const store = await loadMetaStore()
    const knownCwd: Record<string, string> = {}
    const prefix = `${provider}:`
    for (const [k, v] of Object.entries(store)) {
      if (k.startsWith(prefix) && v.cwd) knownCwd[k.slice(prefix.length)] = v.cwd
    }
    const list = await SESSION_STORES[provider].list({ knownCwd })
    return list.map((s) => {
      const m = store[`${provider}:${s.id}`]
      if (!m) return s
      return {
        ...s,
        originalTitle: s.title,
        title: m.title || s.title,
        pinned: Boolean(m.pinned),
        cwd: s.cwd || m.cwd
      }
    })
  })

  ipcMain.handle('sessions:transcript', async (_e, provider: ProviderId, id: string) => {
    const s = SESSION_STORES[provider]
    return s.isValidId(id) ? s.transcript(id) : { messages: [] }
  })

  ipcMain.on('lang:get', (e) => {
    e.returnValue = getLang()
  })
  ipcMain.handle('lang:set', (_e, lang: Lang) => {
    if (lang === 'zh-TW' || lang === 'en') saveLang(lang)
  })

  ipcMain.handle('claude:context', (_e, sessionId?: string, cwd?: string) =>
    runClaudeLocalCommand('context', sessionId ? String(sessionId) : undefined, cwd ? String(cwd) : undefined)
  )
  ipcMain.handle('settings:get', (_e, p: ProviderId) => getCliSettings(p))
  ipcMain.handle('settings:set', (_e, p: ProviderId, key: string, value: string) => setCliSetting(p, String(key), String(value)))
  ipcMain.handle('git:diff', (_e, cwd: string) => gitDiff(String(cwd || '')))

  ipcMain.handle('files:search', (_e, cwd: string, query: string) => searchFiles(String(cwd || ''), String(query || '')))

  ipcMain.handle('skills:list', (_e, provider: ProviderId, cwd?: string) =>
    discoverSkills(provider, cwd)
  )

  ipcMain.handle('sessions:delete', async (_e, provider: ProviderId, id: string) => {
    await deleteSession(provider, id)
  })

  ipcMain.handle('sessions:deleteMany', async (_e, provider: ProviderId, ids: string[]) => {
    let deleted = 0
    let failed = 0
    for (const id of ids) {
      try {
        await deleteSession(provider, id)
        deleted++
      } catch {
        failed++
      }
    }
    return { deleted, failed }
  })

  ipcMain.handle('sessions:updateMeta', (_e, provider: ProviderId, id: string, patch: SessionMeta) =>
    updateMeta(provider, id, patch)
  )

  ipcMain.handle('sessions:rememberCwd', (_e, provider: ProviderId, id: string, cwd: string) =>
    updateMeta(provider, id, { cwd })
  )

  ipcMain.handle('dialog:pickFolder', async (_e, defaultPath?: string) => {
    const r = await dialog.showOpenDialog(win!, {
      title: t('選擇工作目錄'),
      defaultPath,
      properties: ['openDirectory', 'createDirectory']
    })
    return r.canceled ? null : r.filePaths[0]
  })

  ipcMain.handle('session:ensureScratchDir', async () => {
    const dir = join(app.getPath('userData'), 'scratch-workspaces', 'scratch-default')
    await fs.mkdir(dir, { recursive: true })
    return dir
  })

  ipcMain.handle(
    'menu:session',
    (_e, opts?: { pinned?: boolean }) =>
      new Promise<SessionMenuAction>((resolve) => {
        let chosen: SessionMenuAction = null
        const pick = (a: SessionMenuAction) => () => (chosen = a)
        const menu = Menu.buildFromTemplate([
          { label: t('開啟對話'), click: pick('open') },
          { label: t('在系統終端機開啟'), click: pick('open-terminal') },
          { type: 'separator' },
          { label: opts?.pinned ? t('取消釘選') : t('釘選到最上方'), click: pick('pin') },
          { label: t('重新命名…'), click: pick('rename') },
          { type: 'separator' },
          { label: t('複製 resume 指令'), click: pick('copy-command') },
          { label: t('開啟工作目錄'), click: pick('reveal') },
          { type: 'separator' },
          { label: t('刪除…'), click: pick('delete') }
        ])
        menu.popup({ window: win!, callback: () => setImmediate(() => resolve(chosen)) })
      })
  )

  ipcMain.on('clipboard:write', (_e, text: string) => clipboard.writeText(text))
  ipcMain.on('shell:reveal', (_e, p: string) => shell.openPath(p))
  ipcMain.on('shell:openExternal', (_e, url: string) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url)
  })
  ipcMain.handle('shell:openInTerminal', (_e, provider: ProviderId, resumeId?: string, cwd?: string) =>
    openInSystemTerminal(provider, resumeId, cwd)
  )
  ipcMain.handle('update:check', () => checkForUpdate())
  ipcMain.handle('update:run', () => runUpdate())
  ipcMain.on('notify:show', (_e, title: string, body: string, key: string) => {
    if (!Notification.isSupported()) return
    const n = new Notification({ title, body })
    n.on('click', () => {
      if (!win || win.isDestroyed()) return
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
      win.webContents.send('session:focus', key)
    })
    n.show()
  })

  ipcMain.handle('prompt:send', (_e, o: SendPromptOptions) => runner.send(o))
  ipcMain.handle('prompt:stop', (_e, key: string) => runner.stop(key))
  ipcMain.handle('stream:replyPermission', (_e, key: string, requestId: string, optionId: string) => {
    runner.replyPermission(key, requestId, optionId)
  })

  ipcMain.handle('auth:status', (_e, provider: ProviderId) => getAuthStatus(provider))
  ipcMain.handle('auth:login', async (_e, provider: ProviderId, mode?: string, cwd?: string) => {
    const res = await startCliLogin(provider, mode, cwd)
    runner.resetProvider(provider)
    return res
  })
  ipcMain.handle('auth:cancelLogin', (_e, provider: ProviderId) => {
    cancelCliLogin(provider)
  })
  ipcMain.handle('auth:logout', async (_e, provider: ProviderId, cwd?: string) => {
    const res = await logoutCli(provider, cwd)
    runner.resetProvider(provider)
    return res
  })
  ipcMain.handle(
    'auth:openTerminal',
    (_e, provider: ProviderId, action: 'login' | 'logout', extraArgs?: string[], cwd?: string) =>
      openAuthInTerminal(provider, action, extraArgs, cwd)
  )
}

app.whenReady().then(() => {
  if (process.platform === 'darwin') {
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }])
    )
  } else {
    Menu.setApplicationMenu(null)
  }
  registerIpc()
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  runner.stopAll()
  if (process.platform !== 'darwin') app.quit()
})
app.on('before-quit', () => runner.stopAll())
