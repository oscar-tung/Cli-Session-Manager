// 必須最先載入：設定介面語言，其他模組載入時才會用到正確的語言
import { saveLang } from './lang'
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, Notification, screen, shell } from 'electron'
import { existsSync, promises as fs, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import type { ProviderId, SendPromptOptions, SessionMeta, SessionMenuAction, SideQuestionOptions } from '../shared/types'
import { cancelAllCliLogins, cancelCliLogin, getAuthStatus, logoutCli, openAuthInTerminal, startCliLogin } from './auth'
import { checkAllClis } from './cliDetect'
import { clearModelCache, getProviderCapabilities } from './models'
import { listMcp, runMcp } from './mcp'
import { getCliUsage, listClaudeOutputStyles, listCliPlugins, readCliConfig, runCliSubcommand } from './cliCommands'
import { SESSION_STORES } from './providers'
import { StreamRunner } from './runner'
import { discoverSkills } from './skills'
import { openInSystemTerminal } from './terminal'
import { searchFiles } from './fileSearch'
import { checkForUpdate, runUpdate } from './update'
import { gitDiff } from './gitDiff'
import { runClaudeLocalCommand } from './claudeLocal'
import { getCliSettings, setCliSetting } from './cliSettings'
import {
  addPermissionRule,
  getClaudeToggle,
  listClaudeMemories,
  listLocalHooks,
  listOpencodeAgents,
  listPermissions,
  openClaudeMemoryFile,
  removePermissionRule,
  runClaudeImport,
  setClaudeToggle
} from './cliFeatures'
import {
  askClaudeSideQuestion,
  askOpencodeSideQuestion,
  normalizeExtraDirs,
  opencodeRevertSession,
  opencodeUnrevertSession,
  resolveExistingDir
} from './sessionOps'
import { getLang, t, type Lang } from '../shared/i18n'

let win: BrowserWindow | null = null
const runner = new StreamRunner((ev) => {
  if (win && !win.isDestroyed()) win.webContents.send('stream:event', ev)
})

// ---- 持久化的 session 中繼資料（自訂標題、釘選、記住的 cwd） ----
const metaFile = () => join(app.getPath('userData'), 'session-meta.json')
const legacyCwdFile = () => join(app.getPath('userData'), 'session-cwd.json')
let metaStore: Record<string, SessionMeta> | null = null
let metaLoadPromise: Promise<Record<string, SessionMeta>> | null = null
let metaSaveChain: Promise<void> = Promise.resolve()

async function loadMetaStore(): Promise<Record<string, SessionMeta>> {
  if (metaStore) return metaStore
  if (metaLoadPromise) return metaLoadPromise
  metaLoadPromise = (async () => {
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
  })().finally(() => {
    metaLoadPromise = null
  })
  return metaLoadPromise
}

function saveMetaStore(): Promise<void> {
  if (!metaStore) return Promise.resolve()
  const snapshot = JSON.stringify(metaStore, null, 2)
  const target = metaFile()
  const tmp = `${target}.tmp`
  metaSaveChain = metaSaveChain
    .catch(() => {})
    .then(async () => {
      await fs.mkdir(app.getPath('userData'), { recursive: true })
      await fs.writeFile(tmp, snapshot)
      await fs.rename(tmp, target)
    })
  return metaSaveChain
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
  if ('extraDirs' in patch) {
    const dirs = normalizeExtraDirs(patch.extraDirs)
    if (dirs.length > 0) cur.extraDirs = dirs
    else delete cur.extraDirs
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
  win.webContents.on('did-start-loading', () => {
    runner.stopAll()
    cancelAllCliLogins()
  })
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
  runner.forget(id)
  await SESSION_STORES[provider].remove(id)
  await removeMeta(provider, id)
}

function expandHome(p: string): string {
  if (p === '~') return homedir()
  if (/^~[\\/]/.test(p)) return join(homedir(), p.slice(2))
  return p
}

function registerIpc() {
  ipcMain.handle('cli:check', (_e, force?: boolean) => checkAllClis(Boolean(force)))
  ipcMain.handle('cli:capabilities', (_e, provider: ProviderId, cwd?: string, force?: boolean) =>
    getProviderCapabilities(provider, cwd, Boolean(force))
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
        cwd: s.cwd || m.cwd,
        ...(m.extraDirs?.length ? { extraDirs: m.extraDirs } : {})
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

  ipcMain.handle('claude:outputStyles', (_e, cwd?: string) =>
    listClaudeOutputStyles(cwd ? String(cwd) : undefined)
  )

  ipcMain.handle(
    'session:fork',
    (_e, provider: ProviderId, sessionId: string, cwd?: string, extraDirs?: string[]) =>
      runner.forkSession(provider, String(sessionId || ''), cwd ? String(cwd) : undefined, extraDirs)
  )

  ipcMain.handle('session:sideQuestion', async (_e, opts: SideQuestionOptions) => {
    if (opts.provider === 'claude') return askClaudeSideQuestion(opts)
    if (opts.provider === 'codex') {
      return runner.askCodexSideQuestion({
        threadId: opts.sessionId,
        cwd: opts.cwd,
        prompt: opts.prompt,
        model: opts.model,
        effort: opts.effort
      })
    }
    if (opts.provider === 'opencode') return askOpencodeSideQuestion(opts)
    throw new Error(t('{0} 不支援旁支提問', opts.provider))
  })

  ipcMain.handle(
    'opencode:revert',
    async (_e, key: string, sessionId: string, messageId: string, cwd?: string) => {
      await runner.stop(String(key || ''))
      runner.forget(String(key || ''))
      await opencodeRevertSession(String(sessionId || ''), String(messageId || ''), cwd ? String(cwd) : undefined)
    }
  )

  ipcMain.handle('opencode:unrevert', async (_e, key: string, sessionId: string, cwd?: string) => {
    await runner.stop(String(key || ''))
    runner.forget(String(key || ''))
    await opencodeUnrevertSession(String(sessionId || ''), cwd ? String(cwd) : undefined)
  })

  ipcMain.handle('fs:resolveDir', (_e, targetPath: string, cwd?: string) =>
    resolveExistingDir(String(targetPath || ''), cwd ? String(cwd) : undefined)
  )

  ipcMain.handle('perm:list', (_e, provider: 'claude' | 'agy', cwd?: string) =>
    listPermissions(provider, cwd ? String(cwd) : undefined)
  )
  ipcMain.handle(
    'perm:add',
    (_e, provider: 'claude' | 'agy', scope: 'user' | 'project' | 'local', bucket: 'allow' | 'ask' | 'deny', rule: string, cwd?: string) =>
      addPermissionRule(provider, scope, bucket, rule, cwd ? String(cwd) : undefined)
  )
  ipcMain.handle(
    'perm:remove',
    (_e, provider: 'claude' | 'agy', scope: 'user' | 'project' | 'local', bucket: 'allow' | 'ask' | 'deny', rule: string, cwd?: string) =>
      removePermissionRule(provider, scope, bucket, rule, cwd ? String(cwd) : undefined)
  )

  ipcMain.handle('hooks:list', (_e, provider: ProviderId, cwd?: string, sessionId?: string) => {
    if (provider === 'codex') {
      return runner.getCodexClient().listHooks(cwd ? String(cwd) : undefined, sessionId ? String(sessionId) : undefined)
    }
    if (provider === 'claude' || provider === 'agy') {
      return listLocalHooks(provider, cwd ? String(cwd) : undefined)
    }
    return []
  })

  ipcMain.handle('claude:memories', (_e, cwd?: string) => listClaudeMemories(cwd ? String(cwd) : undefined))
  ipcMain.handle('claude:openMemory', (_e, filePath: string, isDir?: boolean) =>
    openClaudeMemoryFile(String(filePath || ''), Boolean(isDir))
  )
  ipcMain.handle('claude:getToggle', (_e, key: 'sandbox' | 'fast') => getClaudeToggle(key))
  ipcMain.handle('claude:setToggle', (_e, key: 'sandbox' | 'fast', enabled: boolean) =>
    setClaudeToggle(key, Boolean(enabled))
  )
  ipcMain.handle('claude:import', (_e, source?: string, yesArg?: string, cwd?: string) =>
    runClaudeImport(source ? String(source) : undefined, yesArg ? String(yesArg) : undefined, cwd ? String(cwd) : undefined)
  )
  ipcMain.handle('opencode:agents', (_e, cwd?: string) => listOpencodeAgents(cwd ? String(cwd) : undefined))

  ipcMain.handle('codex:expList', (_e, threadId?: string) =>
    runner.getCodexClient().listExperimentalFeatures(threadId ? String(threadId) : undefined)
  )
  ipcMain.handle('codex:expSet', (_e, name: string, enabled: boolean) =>
    runner.getCodexClient().setExperimentalFeature(String(name || ''), Boolean(enabled))
  )
  ipcMain.handle('codex:appsList', (_e, threadId?: string) =>
    runner.getCodexClient().listApps(threadId ? String(threadId) : undefined)
  )
  ipcMain.handle('codex:importDetect', (_e, cwd?: string) =>
    runner.getCodexClient().detectExternalImports(cwd ? String(cwd) : undefined)
  )
  ipcMain.handle('codex:importRun', (_e, items: unknown[]) =>
    runner.getCodexClient().runExternalImport(Array.isArray(items) ? items : [])
  )
  ipcMain.handle('codex:debugConfig', (_e, cwd?: string) =>
    runner.getCodexClient().readDebugConfig(cwd ? String(cwd) : undefined)
  )
  ipcMain.handle('codex:warnings', () => runner.getCodexClient().getWarnings())
  ipcMain.handle('codex:feedback', (_e, classification: string, reason: string, threadId?: string) =>
    runner.getCodexClient().uploadFeedback(String(classification || ''), String(reason || ''), threadId ? String(threadId) : undefined)
  )
  ipcMain.handle('codex:goal', (_e, action: 'get' | 'set' | 'clear', threadId: string, objective?: string) =>
    runner.getCodexClient().threadGoal(action, String(threadId || ''), objective ? String(objective) : undefined)
  )
  ipcMain.handle('codex:archive', async (_e, key: string, threadId: string) => {
    await runner.stop(String(key || ''))
    runner.forget(String(key || ''))
    await runner.getCodexClient().archiveThread(String(threadId || ''))
    await removeMeta('codex', String(threadId || ''))
  })
  ipcMain.handle('codex:listThreads', (_e, limit?: number) => runner.getCodexClient().listThreads(limit))

  ipcMain.handle('chat:export', async (_e, content: string, filename: string, cwd?: string) => {
    const cleanName = String(filename || '').trim()
    if (!cleanName || /[\r\n\0]/.test(cleanName)) {
      throw new Error(t('無效的檔案名稱'))
    }
    const expanded = expandHome(cleanName)
    const baseDir = cwd && existsSync(cwd) ? cwd : homedir()
    const target = isAbsolute(expanded) ? expanded : resolve(baseDir, expanded)
    await fs.mkdir(dirname(target), { recursive: true })
    await fs.writeFile(target, String(content ?? ''), 'utf8')
    return { path: target }
  })

  ipcMain.handle('shell:openPath', async (_e, targetPath: string, cwd?: string) => {
    const clean = String(targetPath || '').trim()
    if (!clean || /[\r\n\0]/.test(clean)) return t('無效的路徑')
    const expanded = expandHome(clean)
    const baseDir = cwd && existsSync(cwd) ? cwd : homedir()
    const target = isAbsolute(expanded) ? expanded : resolve(baseDir, expanded)
    if (!existsSync(target)) return t('找不到檔案或資料夾：{0}', target)
    return shell.openPath(target)
  })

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
  ipcMain.on('shell:reveal', (_e, p: string) => {
    if (typeof p !== 'string') return
    const expanded = expandHome(p.trim())
    if (!isAbsolute(expanded)) return
    try {
      const st = statSync(expanded)
      if (st.isDirectory()) void shell.openPath(expanded)
      else shell.showItemInFolder(expanded)
    } catch {
      const parent = dirname(expanded)
      try {
        if (statSync(parent).isDirectory()) void shell.openPath(parent)
      } catch {
        /* 忽略不存在的路徑 */
      }
    }
  })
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
      if (!win || win.isDestroyed()) {
        if (process.platform !== 'darwin') return
        createWindow()
        win?.webContents.once('did-finish-load', () => {
          win?.webContents.send('session:focus', key)
        })
        return
      }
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

  const lastAuthState: Partial<Record<ProviderId, boolean>> = {}
  ipcMain.handle('auth:status', async (_e, provider: ProviderId) => {
    const res = await getAuthStatus(provider)
    const prev = lastAuthState[provider]
    lastAuthState[provider] = res.loggedIn
    if (prev !== undefined && prev !== res.loggedIn) {
      runner.resetProvider(provider)
      clearModelCache(provider)
    }
    return res
  })
  ipcMain.handle('auth:login', async (_e, provider: ProviderId, mode?: string, cwd?: string) => {
    const res = await startCliLogin(provider, mode, cwd)
    runner.resetProvider(provider)
    clearModelCache(provider)
    return res
  })
  ipcMain.handle('auth:cancelLogin', (_e, provider: ProviderId) => {
    cancelCliLogin(provider)
  })
  ipcMain.handle('auth:logout', async (_e, provider: ProviderId, cwd?: string) => {
    const res = await logoutCli(provider, cwd)
    runner.resetProvider(provider)
    clearModelCache(provider)
    return res
  })
  ipcMain.handle(
    'auth:openTerminal',
    (_e, provider: ProviderId, action: 'login' | 'logout', extraArgs?: string[], cwd?: string) =>
      openAuthInTerminal(provider, action, extraArgs, cwd)
  )
}

let quitting = false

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
  if (process.platform !== 'darwin') app.quit()
  else {
    void runner.stopAllAsync()
    cancelAllCliLogins()
  }
})
app.on('before-quit', (e) => {
  if (quitting) return
  quitting = true
  cancelAllCliLogins()
  if (runner.hasActive()) {
    e.preventDefault()
    void Promise.race([runner.stopAllAsync(), new Promise<void>((r) => setTimeout(r, 1500))]).finally(() => {
      app.quit()
    })
  } else {
    runner.stopAll()
  }
})
