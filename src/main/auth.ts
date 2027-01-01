import { ChildProcess, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import type { AuthStatusInfo, McpRunResult, ProviderId } from '../shared/types'
import { resolveCliBinary } from './cliDetect'
import { execCliCapture } from './cliExec'
import { DETACHED_GROUP, killTree } from './procUtil'
import { getShellEnv } from './shellEnv'
import { openCommandInSystemTerminal } from './terminal'
import { SAFE_ARG, stripAnsi } from './validate'
import { locale, t } from '../shared/i18n'

const activeLoginProcs = new Map<ProviderId, ChildProcess>()

type StatusFields = Omit<AuthStatusInfo, 'provider' | 'raw'>

/** 各 CLI 提供帳號狀態、登入與登出的方式。 */
interface AuthSpec {
  /** 驗證子指令的前綴：`claude auth login` 或 `agy login`。 */
  prefix: string[]
  /** 狀態檢查的參數，以及如何解讀其輸出。 */
  statusArgs: string[]
  parseStatus(r: McpRunResult): StatusFields
  /** 由 App 擷取輸出執行登入時的參數；必須互動式登入時省略。 */
  loginArgs?(mode?: string): string[]
  /** 登入 / 登出只能在互動式終端機中進行（provider 選擇、提示問答）。 */
  interactiveOnly?: { loginMessage: string; logoutMessage: string }
}

const AUTH: Record<ProviderId, AuthSpec> = {
  claude: {
    prefix: ['auth'],
    statusArgs: ['auth', 'status'],
    parseStatus(r) {
      try {
        const j = JSON.parse(r.output)
        const details: string[] = []
        if (j.orgName) details.push(t('組織：{0}', j.orgName))
        if (j.planTier || j.subscriptionType) details.push(t('方案：{0}', j.planTier || j.subscriptionType))
        if (j.loginExpiresAt) details.push(t('到期：{0}', new Date(j.loginExpiresAt).toLocaleString(locale())))
        return {
          loggedIn: Boolean(j.loggedIn),
          account: typeof j.email === 'string' ? j.email : undefined,
          method: typeof j.authMethod === 'string' ? j.authMethod : undefined,
          detail: details.join(' · ') || undefined
        }
      } catch {
        return { loggedIn: r.code === 0 && /logged\s*in/i.test(r.output) }
      }
    },
    loginArgs: (mode) => [
      'auth',
      'login',
      mode === 'console' ? '--console' : mode === 'sso' ? '--sso' : '--claudeai'
    ]
  },
  agy: {
    prefix: [],
    statusArgs: ['login', '--status'],
    parseStatus(r) {
      const m = r.output.match(/Signed in as\s+([^\s(]+)(?:\s*\(([^)]+)\))?/i)
      return { loggedIn: r.code === 0, account: m?.[1], method: m?.[2] }
    },
    loginArgs: () => ['login']
  },
  codex: {
    prefix: [],
    statusArgs: ['login', 'status'],
    parseStatus: (r) => ({ loggedIn: r.code === 0 && !/not logged in/i.test(r.output) }),
    loginArgs: () => ['login']
  },
  opencode: {
    prefix: ['auth'],
    statusArgs: ['auth', 'list'],
    parseStatus(r) {
      const out = r.output.trim()
      const hasAuth = r.code === 0 && Boolean(out) && !/no (?:integrations|credentials|accounts)/i.test(out)
      return { loggedIn: hasAuth, detail: hasAuth ? out : undefined }
    },
    interactiveOnly: {
      // 中文原文，回傳前再翻譯
      loginMessage: '已在系統終端機開啟 OpenCode 登入精靈，完成後請點「重新檢查狀態」。',
      logoutMessage: '已在系統終端機開啟 OpenCode 登出選單。'
    }
  }
}

export async function getAuthStatus(provider: ProviderId): Promise<AuthStatusInfo> {
  const spec = AUTH[provider]
  const r = await execCliCapture(provider, spec.statusArgs, undefined, 15000)
  return { provider, ...spec.parseStatus(r), raw: r.output }
}

export async function startCliLogin(
  provider: ProviderId,
  mode?: string,
  cwd?: string
): Promise<McpRunResult> {
  const spec = AUTH[provider]
  if (spec.interactiveOnly || !spec.loginArgs) {
    const extra = mode && SAFE_ARG.test(mode) ? [mode] : []
    await openCommandInSystemTerminal(provider, [...spec.prefix, 'login', ...extra], cwd)
    return { code: 0, output: t(spec.interactiveOnly?.loginMessage ?? '已在系統終端機開啟登入流程。') }
  }

  cancelCliLogin(provider)

  const env = await getShellEnv()
  const resolved = resolveCliBinary(provider, env)
  if (!resolved) {
    return { code: 127, output: t('找不到 {0} CLI，請先安裝。', provider) }
  }

  const args = spec.loginArgs(mode)
  const dir = cwd && existsSync(cwd) ? cwd : homedir()

  return new Promise((resolve) => {
    let out = ''
    let done = false
    const child = spawn(resolved.file, [...resolved.prefixArgs, ...args], {
      cwd: dir,
      env: { ...(env as NodeJS.ProcessEnv), NO_COLOR: '1', FORCE_COLOR: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: DETACHED_GROUP,
      windowsHide: true
    })
    activeLoginProcs.set(provider, child)

    const finish = (code: number) => {
      if (done) return
      done = true
      clearTimeout(timer)
      if (activeLoginProcs.get(provider) === child) {
        activeLoginProcs.delete(provider)
      }
      resolve({ code, output: stripAnsi(out).replace(/\r/g, '').trim() })
    }

    const timer = setTimeout(() => {
      cancelCliLogin(provider)
      out += t('\n（登入逾時）')
      finish(124)
    }, 180_000)

    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (d: string) => (out += d))
    child.stderr?.on('data', (d: string) => (out += d))
    child.on('error', (e) => {
      out += e.message
      finish(1)
    })
    child.on('close', (code, signal) => finish(code ?? (signal ? 1 : 0)))
  })
}

export function cancelCliLogin(provider: ProviderId): void {
  const child = activeLoginProcs.get(provider)
  if (!child) return
  activeLoginProcs.delete(provider)
  void killTree(child)
}

export function cancelAllCliLogins(): void {
  for (const provider of [...activeLoginProcs.keys()]) {
    cancelCliLogin(provider)
  }
}

export async function logoutCli(provider: ProviderId, cwd?: string): Promise<McpRunResult> {
  const spec = AUTH[provider]
  const args = [...spec.prefix, 'logout']
  if (spec.interactiveOnly) {
    await openCommandInSystemTerminal(provider, args, cwd)
    return { code: 0, output: t(spec.interactiveOnly.logoutMessage) }
  }
  return execCliCapture(provider, args, cwd, 20000)
}

export async function openAuthInTerminal(
  provider: ProviderId,
  action: 'login' | 'logout',
  extraArgs: string[] = [],
  cwd?: string
): Promise<void> {
  await openCommandInSystemTerminal(provider, [...AUTH[provider].prefix, action, ...extraArgs], cwd)
}
