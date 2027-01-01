/** 視窗層級的快捷鍵，以及權限確認卡片的 Y / A / N 按鍵。 */
import { api } from '../lib/api'
import { composerElement } from '../lib/composer'
import { DEFAULT_FONT_SIZE, getState, hideSlashMenu, mutate, selectActiveChat, setChatFontSize } from '../store'
import { cycleChatMode, newSession, replyPermission } from './chat'
import { handleDrawerKeydown } from './drawerInput'
import { visibleSlashItems } from './send'
import { closeModal, exitSelectMode } from './sessions'

/** 用鍵盤回覆待處理的權限請求。有處理時回傳 true。 */
export function handlePermissionShortcut(ev: KeyboardEvent): boolean {
  const s = getState()
  if (s.confirm) return false
  const c = selectActiveChat(s)
  const req = c?.pendingPerm
  if (!c || !req) return false
  if (ev.isComposing || ev.keyCode === 229) return false
  if (ev.target === composerElement() && c.draft.trim() !== '') return false

  let kind: 'allow' | 'always' | 'deny' | null = null
  if (ev.key === 'a' || ev.key === 'A' || (ev.key === 'Tab' && ev.shiftKey)) kind = 'always'
  else if (ev.key === 'y' || ev.key === 'Y' || (ev.key === 'Enter' && !ev.shiftKey)) kind = 'allow'
  else if (ev.key === 'n' || ev.key === 'N' || ev.key === 'Escape') kind = 'deny'
  if (!kind) return false

  const find = (...kinds: string[]) => kinds.map((k) => req.options.find((o) => o.kind === k)).find(Boolean)
  const opt =
    kind === 'always'
      ? find('allow_always')
      : kind === 'allow'
        ? find('allow_once', 'allow_always')
        : find('reject_once', 'reject_always')
  if (!opt) return false

  ev.preventDefault()
  replyPermission(c.key, opt.optionId)
  return true
}

function onWindowKeydown(ev: KeyboardEvent): void {
  if (ev.isComposing || ev.keyCode === 229) return
  const s = getState()
  const mod = api.platform === 'darwin' ? ev.metaKey && !ev.ctrlKey : ev.ctrlKey && !ev.altKey
  const slashOpen = visibleSlashItems(s).length > 0

  if (mod && ev.key.toLowerCase() === 'n') {
    ev.preventDefault()
    newSession()
  } else if (mod && (ev.key === '=' || ev.key === '+' || ev.key === '-' || ev.key === '0')) {
    ev.preventDefault()
    setChatFontSize(ev.key === '0' ? DEFAULT_FONT_SIZE : s.chatFontSize + (ev.key === '-' ? -1 : 1))
  } else if (handleDrawerKeydown(ev)) {
    return
  } else if (ev.key === 'Tab' && ev.shiftKey && !s.modal && !s.confirm && !slashOpen) {
    const c = selectActiveChat(s)
    if (c && !c.pendingPerm) {
      ev.preventDefault()
      cycleChatMode(c.key)
    }
  } else if (ev.key === 'Escape') {
    if (slashOpen) hideSlashMenu()
    else if (s.modal) closeModal()
    else if (s.selectMode) exitSelectMode()
  }
}

function onDocumentKeydown(ev: KeyboardEvent): void {
  if (ev.key === 'Escape' && getState().providerMenuOpen) {
    mutate((s) => {
      s.providerMenuOpen = false
    })
  }
  if (ev.defaultPrevented) return
  const target = ev.target as HTMLElement | null
  if (target && target !== composerElement() && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return
  handlePermissionShortcut(ev)
}

export function installGlobalKeys(): () => void {
  window.addEventListener('keydown', onWindowKeydown)
  document.addEventListener('keydown', onDocumentKeydown)
  return () => {
    window.removeEventListener('keydown', onWindowKeydown)
    document.removeEventListener('keydown', onDocumentKeydown)
  }
}
