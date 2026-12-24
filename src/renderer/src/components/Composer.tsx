import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { providerName } from '../../../shared/providers'
import { isImmediateCommand } from '../../../shared/slashCommands'
import { cycleChatMode, replyPermission, restoreQueuedToComposer, setChatOption, stopChat } from '../actions/chat'
import { openModeDrawer, openOrchDrawer } from '../actions/drawer'
import { handleDrawerKeydown } from '../actions/drawerInput'
import { handlePermissionShortcut } from '../actions/keys'
import { addImageFiles, removeAttachment } from '../actions/attachments'
import { applyMention, closeMention, moveMention, updateMention } from '../actions/mention'
import { applySlashCandidate, sendCurrentPrompt, visibleSlashItems } from '../actions/send'
import { registerComposer } from '../lib/composer'
import { findCurrentModelOption, formatOrchSummary, modeKind, resolveOrchSelection } from '../lib/util'
import {
  closeDrawer,
  currentMode,
  getState,
  hideSlashMenu,
  isInstalled,
  isOrchestratorActive,
  mutate,
  selectActiveChat,
  setDraft,
  useStore,
  type ChatViewState
} from '../store'
import { Drawer } from './Drawer'
import { t } from '../../../shared/i18n'

/** 停靠在對話底部的所有元素：toast、面板、slash 選單、權限卡片、排隊列、輸入框。 */
export function ComposerArea() {
  return (
    <div id="composer-wrap">
      <Toast />
      <Drawer />
      <SlashMenu />
      <MentionMenu />
      <PermissionCard />
      <QueueBar />
      <ComposerCard />
    </div>
  )
}

function Toast() {
  const toast = useStore((s) => s.toast)
  useEffect(() => {
    if (!toast) return
    const t = setTimeout(
      () =>
        mutate((s) => {
          if (s.toast?.id === toast.id) s.toast = null
        }),
      2800
    )
    return () => clearTimeout(t)
  }, [toast])
  return (
    <div id="cli-toast" className={`cli-toast${toast?.error ? ' err' : ''}`} hidden={!toast}>
      {toast?.text}
    </div>
  )
}

/** 只在相依的資料改變時才重新計算 slash 候選項。 */
function useSlashItems() {
  const c = useStore(selectActiveChat)
  const hidden = useStore((s) => s.slashHidden)
  const cap = useStore((s) => (c ? s.capabilities[c.provider] : undefined))
  return useMemo(
    () => visibleSlashItems(getState()),
    [c?.draft, c?.skills, c?.model, c?.mode, c?.effort, hidden, cap]
  )
}

function SlashMenu() {
  const items = useSlashItems()
  const index = useStore((s) => s.slashIndex)
  const ref = useRef<HTMLDivElement>(null)
  const active = Math.min(index, Math.max(0, items.length - 1))

  useEffect(() => {
    ref.current?.querySelector('.slash-item.active')?.scrollIntoView({ block: 'nearest' })
  }, [active])

  return (
    <div id="slash-menu" ref={ref} hidden={items.length === 0}>
      {items.map((it, idx) => (
        <div
          key={idx}
          className={`slash-item${idx === active ? ' active' : ''}`}
          data-idx={idx}
          onMouseDown={(ev) => {
            ev.preventDefault()
            applySlashCandidate(it)
          }}
        >
          <span className="slash-name">{it.name}</span>
          {it.argsHint && <span className="slash-args">{it.argsHint}</span>}
          <span className={`slash-tag${it.isCommand ? ' cmd' : ''}`}>{it.tag}</span>
          <span className="slash-desc">{it.description || ''}</span>
        </div>
      ))}
    </div>
  )
}

/** `@` 檔案提及選單（樣式沿用 slash 選單）。 */
function MentionMenu() {
  const mention = useStore((s) => (s.mention && s.mention.key === s.activeKey ? s.mention : null))
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    ref.current?.querySelector('.slash-item.active')?.scrollIntoView({ block: 'nearest' })
  }, [mention?.index])
  const items = mention?.items ?? []
  return (
    <div id="mention-menu" ref={ref} hidden={items.length === 0}>
      {items.map((path, idx) => {
        const isDir = path.endsWith('/')
        const trimmed = path.replace(/\/$/, '')
        const cut = trimmed.lastIndexOf('/')
        return (
          <div
            key={path}
            className={`slash-item${idx === mention!.index ? ' active' : ''}`}
            onMouseDown={(ev) => {
              ev.preventDefault()
              applyMention(path)
            }}
          >
            <span className="slash-name">{(cut >= 0 ? trimmed.slice(cut + 1) : trimmed) + (isDir ? '/' : '')}</span>
            <span className="slash-tag">{isDir ? t('資料夾') : t('檔案')}</span>
            <span className="slash-desc">{cut >= 0 ? trimmed.slice(0, cut + 1) : ''}</span>
          </div>
        )
      })}
    </div>
  )
}

function PermissionCard() {
  const c = useStore(selectActiveChat)
  const req = c?.pendingPerm
  if (!c || !req) return <div id="perm-card" className="perm-card" hidden />
  const hasAlways = req.options.some((o) => o.kind === 'allow_always')
  return (
    <div id="perm-card" className="perm-card">
      <div className="perm-head">
        <span className="perm-badge">{req.toolName}</span>
        <span className="perm-title">{req.title}</span>
      </div>
      {req.detail && <pre className="perm-detail">{req.detail}</pre>}
      <div className="perm-btns">
        {req.options.map((opt) => (
          <button
            key={opt.optionId}
            type="button"
            className={`perm-btn ${opt.kind === 'allow_once' ? 'allow' : opt.kind === 'allow_always' ? 'always' : 'deny'}`}
            onClick={() => replyPermission(c.key, opt.optionId)}
          >
            {opt.name}
          </button>
        ))}
        <span className="perm-hint">
          {hasAlways ? t('Y / Enter 允許 · A / Shift+Tab 總是允許 · N / Esc 拒絕') : t('Y / Enter 允許 · N / Esc 拒絕')}
        </span>
      </div>
    </div>
  )
}

/**
 * CLI 風格的排隊文字：輸入框上方一行淡色文字。回覆進行中輸入的訊息會合併，
 * 在回覆結束時以一個 prompt 送出；↑ 可拉回編輯，Esc 會中斷。
 */
function QueueBar() {
  const queued = useStore((s) => selectActiveChat(s)?.queued ?? '')
  return (
    <div id="queue-bar" className="queue-bar" hidden={!queued}>
      {queued && (
        <>
          <span className="queue-label">{t('已排隊')}</span>
          <span className="queue-text">{queued}</span>
          <span className="queue-tip">{t('↑ 編輯 · Esc 中斷')}</span>
        </>
      )}
    </div>
  )
}

// ---------------------------------------------------------------- 輸入卡片
function ComposerCard() {
  const c = useStore(selectActiveChat)
  const installed = useStore((s) => (c ? isInstalled(s, c.provider) : false))
  const slashItems = useSlashItems()
  const inputRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    registerComposer(inputRef.current)
    return () => registerComposer(null)
  }, [])

  // 隨內容長高，介於 44px 與 220px 之間。
  const fontSize = useStore((s) => s.chatFontSize)
  useLayoutEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.max(44, Math.min(220, el.scrollHeight))}px`
  }, [c?.draft, fontSize])

  if (!c) return null
  const key = c.key

  const onKeyDown = (ev: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const native = ev.nativeEvent
    if (native.isComposing || native.keyCode === 229) return
    const consume = () => {
      ev.preventDefault()
      ev.stopPropagation()
    }

    if (handlePermissionShortcut(native) || handleDrawerKeydown(native)) {
      ev.stopPropagation()
      return
    }

    const mention = getState().mention
    if (mention?.key === key && mention.items.length > 0) {
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        consume()
        moveMention(ev.key === 'ArrowDown' ? 1 : -1)
        return
      }
      if ((ev.key === 'Enter' && !ev.shiftKey) || (ev.key === 'Tab' && !ev.shiftKey)) {
        consume()
        applyMention(mention.items[mention.index])
        return
      }
      if (ev.key === 'Escape') {
        consume()
        closeMention()
        return
      }
    }

    if (slashItems.length > 0) {
      const { slashIndex } = getState()
      const n = slashItems.length
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        ev.preventDefault()
        const next = (slashIndex + (ev.key === 'ArrowDown' ? 1 : -1) + n) % n
        mutate((s) => {
          s.slashIndex = next
        })
        return
      }
      if (ev.key === 'Tab' && ev.shiftKey) {
        consume()
        cycleChatMode(key)
        return
      }
      const cand = slashItems[Math.min(slashIndex, n - 1)]
      if (ev.key === 'Tab') {
        ev.preventDefault()
        // 需要參數的指令：補完名稱並保持選單開啟以輸入參數。
        if (/^\/(model|mode|effort|mcp|plugins|plugin|rename|plan)$/i.test(cand.insert)) {
          setDraft(key, `${cand.insert} `)
        } else {
          applySlashCandidate(cand)
        }
        return
      }
      if (ev.key === 'Enter' && !ev.shiftKey) {
        consume()
        const raw = c.draft.trim().replace(/^／/, '/')
        if (/^\/[A-Za-z0-9_:-]+$/.test(raw)) {
          const exact = slashItems.find((it) => it.name.toLowerCase() === raw.toLowerCase())
          if (exact?.submitDirectly || isImmediateCommand(raw.slice(1))) {
            void sendCurrentPrompt(raw)
            return
          }
        }
        applySlashCandidate(cand)
        return
      }
      if (ev.key === 'Escape') {
        ev.preventDefault()
        hideSlashMenu()
        return
      }
    }

    // CLI 風格排隊：輸入框為空時按 ↑ 把排隊文字拉回來編輯。
    if (ev.key === 'ArrowUp' && c.queued && !c.draft) {
      ev.preventDefault()
      restoreQueuedToComposer(key)
      return
    }
    // Esc 中斷進行中的回覆；排隊內容退回輸入框。
    if (ev.key === 'Escape' && c.running && !getState().drawer) {
      consume()
      void stopChat(key)
      return
    }
    if (ev.key === 'Tab' && ev.shiftKey) {
      consume()
      cycleChatMode(key)
      return
    }
    if (ev.key === 'Enter' && !ev.shiftKey) {
      consume()
      void sendCurrentPrompt()
    }
  }

  const placeholder = installed
    ? c.running
      ? t('AI 回覆中… 輸入的訊息會排隊，回覆結束後一起送出（↑ 取回編輯 · Esc 中斷）')
      : t('輸入訊息；/ 執行指令與 Skill、@ 提及檔案、可貼上圖片…')
    : t('尚未安裝 {0}，目前僅供瀏覽歷史紀錄', providerName(c.provider))

  return (
    <div
      className="composer-card"
      id="composer-card"
      onMouseDown={(ev) => {
        const target = ev.target as HTMLElement
        if (target.closest('button, select, .mode-pill') || target === inputRef.current) return
        ev.preventDefault()
        inputRef.current?.focus()
      }}
    >
      <AttachmentStrip c={c} />
      <textarea
        id="composer-input"
        ref={inputRef}
        rows={2}
        disabled={!installed}
        placeholder={placeholder}
        value={c.draft}
        onChange={(ev) => {
          setDraft(key, ev.target.value)
          updateMention(key, ev.target.value, ev.target.selectionStart ?? ev.target.value.length)
          if (getState().drawer && ev.target.value.trim() !== '') closeDrawer()
        }}
        onKeyDown={onKeyDown}
        onBlur={closeMention}
        onPaste={(ev) => {
          const files = Array.from(ev.clipboardData.files)
          if (!files.some((f) => f.type.startsWith('image/'))) return
          // 只有圖片時不要把檔名貼成文字
          if (!ev.clipboardData.getData('text/plain')) ev.preventDefault()
          void addImageFiles(key, files)
        }}
      />
      <div className="composer-footer">
        <div className="composer-selects">
          <ComposerOptions c={c} />
        </div>
        <div className="composer-btns">
          <button id="btn-stop" className="btn stop-btn" hidden={!c.running} title={t('停止生成 (Esc)')} onClick={() => void stopChat(key)}>
            {t('■ 停止')}
          </button>
          <button
            id="btn-send"
            className="btn primary send-btn"
            disabled={!installed}
            title={c.running ? t('排隊：目前回覆結束後一起送出 (Enter)') : t('送出 (Enter)')}
            onClick={() => void sendCurrentPrompt()}
          >
            {c.running ? t('排隊 ↵') : t('送出 ↵')}
          </button>
        </div>
      </div>
    </div>
  )
}

/** 輸入框上方的圖片縮圖，點 × 移除。 */
function AttachmentStrip({ c }: { c: ChatViewState }) {
  if (c.attachments.length === 0) return null
  return (
    <div id="attachments" className="attachments">
      {c.attachments.map((url, idx) => (
        <div key={idx} className="attach-thumb">
          <img src={url} alt={t('圖片 {0}', idx + 1)} />
          <button type="button" className="attach-x" title={t('移除圖片')} onClick={() => removeAttachment(c.key, idx)}>
            ×
          </button>
        </div>
      ))}
    </div>
  )
}

/** Model / effort 下拉選單、Orchestrator 標籤（agy）與模式標籤。 */
function ComposerOptions({ c }: { c: ChatViewState }) {
  const cap = useStore((s) => s.capabilities[c.provider])
  const orch = useStore((s) => isOrchestratorActive(s, c))
  const mode = useStore((s) => currentMode(s, c))
  const drawerId = useStore((s) => s.drawer?.id)
  const models = cap?.models ?? []
  const hasCustomModel = Boolean(c.model) && !models.some((m) => m.id === c.model)

  const defaultModelOpt = cap?.defaultModel ? findCurrentModelOption(cap, '') : undefined
  const modelValue = c.model || defaultModelOpt?.id || ''
  const activeModel = findCurrentModelOption(cap, c.model)
  const efforts = activeModel?.efforts ?? []
  const defEffort = activeModel?.defaultEffort || cap?.defaultEffort
  const orchSel = orch ? resolveOrchSelection(cap, c.orchestrator) : undefined
  const orchOpen = drawerId === 'orchestrator' || drawerId === 'model'

  return (
    <>
      <select
        id="sel-model"
        title={t('模型（也可用 /model 切換）')}
        value={modelValue}
        onChange={(ev) => setChatOption(c.key, 'model', ev.target.value === defaultModelOpt?.id ? '' : ev.target.value)}
      >
        {!defaultModelOpt && <option value="">{cap?.defaultModel || t('模型：CLI 預設')}</option>}
        {hasCustomModel && <option value={c.model}>{c.model}</option>}
        {models.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
          </option>
        ))}
      </select>
      <select
        id="sel-effort"
        title={t('思考強度（也可用 /effort 切換）')}
        hidden={orch || efforts.length === 0}
        value={efforts.includes(c.effort) ? c.effort : ''}
        onChange={(ev) => setChatOption(c.key, 'effort', ev.target.value)}
      >
        <option value="">{defEffort ? t('思考：預設 ({0})', defEffort) : t('思考：預設')}</option>
        {efforts.map((e) => (
          <option key={e} value={e}>
            {t('思考：')}{e}
          </option>
        ))}
      </select>
      <button
        id="orch-pill"
        type="button"
        className={`orch-pill${orchOpen ? ' open' : ''}`}
        hidden={!orchSel}
        title={orchSel ? t('{0}（點擊調整）', formatOrchSummary(cap, orchSel, false)) : undefined}
        onClick={() => (orchOpen ? closeDrawer() : openOrchDrawer(c))}
      >
        {orchSel ? formatOrchSummary(cap, orchSel, true) : ''}
      </button>
      <span
        id="mode-pill"
        className={`mode-pill${drawerId === 'mode' ? ' open' : ''}`}
        title={t('點擊切換模式，或按 Shift+Tab 循環切換')}
        data-mode-kind={modeKind(mode)}
        onClick={() => (drawerId === 'mode' ? closeDrawer() : void openModeDrawer(c))}
      >
        mode: {mode}
      </span>
    </>
  )
}
