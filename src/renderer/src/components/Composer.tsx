import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { fileExtBadge } from '../../../shared/fileRefs'
import { providerName } from '../../../shared/providers'
import { replyPermission, setChatOption, stopChat } from '../actions/chat'
import { openModeDrawer, openOrchDrawer } from '../actions/drawer'
import { addImageFiles, removeAttachment, removeFileAttachment } from '../actions/attachments'
import { applyMention, closeMention, updateMention } from '../actions/mention'
import { applySlashCandidate, handleComposerKeydown, sendCurrentPrompt, visibleSlashItems } from '../actions/send'
import { registerComposer } from '../lib/composer'
import { basename, findCurrentModelOption, formatOrchSummary, modeKind, resolveOrchSelection, shortPath } from '../lib/util'
import {
  clearToast,
  closeDrawer,
  currentMode,
  getState,
  isInstalled,
  isOrchestratorActive,
  selectActiveChat,
  setDraft,
  useStore
} from '../store'
import { Drawer } from './Drawer'
import { SendIcon } from './icons'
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
    const timer = setTimeout(() => clearToast(toast.id), 2800)
    return () => clearTimeout(timer)
  }, [toast])
  return (
    <div id="cli-toast" className={`cli-toast${toast?.error ? ' err' : ''}`} hidden={!toast}>
      {toast?.text}
    </div>
  )
}

/** 只在相依的資料改變時才重新計算 slash 候選項。 */
function useSlashItems() {
  const draft = useStore((s) => selectActiveChat(s)?.draft)
  const skills = useStore((s) => selectActiveChat(s)?.skills)
  const model = useStore((s) => selectActiveChat(s)?.model)
  const mode = useStore((s) => selectActiveChat(s)?.mode)
  const effort = useStore((s) => selectActiveChat(s)?.effort)
  const provider = useStore((s) => selectActiveChat(s)?.provider)
  const hidden = useStore((s) => s.slashHidden)
  const lang = useStore((s) => s.lang)
  const cap = useStore((s) => (provider ? s.capabilities[provider] : undefined))
  return useMemo(
    () => visibleSlashItems(getState()),
    [draft, skills, model, mode, effort, hidden, cap, lang]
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
  const key = useStore((s) => selectActiveChat(s)?.key)
  const req = useStore((s) => selectActiveChat(s)?.pendingPerm)
  if (!key || !req) return <div id="perm-card" className="perm-card" hidden />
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
            onClick={() => replyPermission(key, opt.optionId)}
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
  const imgCount = useStore((s) => selectActiveChat(s)?.queuedImages.length ?? 0)
  const fileCount = useStore((s) => selectActiveChat(s)?.queuedFiles.length ?? 0)
  const hasQueue = Boolean(queued || imgCount > 0 || fileCount > 0)
  const attachSummary =
    imgCount > 0 && fileCount > 0
      ? t('{0} 張圖片、{1} 個檔案', imgCount, fileCount)
      : imgCount > 0
        ? t('{0} 張圖片', imgCount)
        : fileCount > 0
          ? t('{0} 個檔案', fileCount)
          : ''
  const summary = !queued
    ? attachSummary
    : imgCount > 0 && fileCount > 0
      ? t('{0}（+{1} 張圖片、{2} 個檔案）', queued, imgCount, fileCount)
      : imgCount > 0
        ? t('{0}（+{1} 張圖片）', queued, imgCount)
        : fileCount > 0
          ? t('{0}（+{1} 個檔案）', queued, fileCount)
          : queued
  return (
    <div id="queue-bar" className="queue-bar" hidden={!hasQueue}>
      {hasQueue && (
        <>
          <span className="queue-label">{t('已排隊')}</span>
          <span className="queue-text">{summary}</span>
          <span className="queue-tip">{t('↑ 編輯 · Esc 中斷')}</span>
        </>
      )}
    </div>
  )
}

// ---------------------------------------------------------------- 輸入卡片
function ComposerCard() {
  const key = useStore((s) => selectActiveChat(s)?.key)
  const provider = useStore((s) => selectActiveChat(s)?.provider)
  const draft = useStore((s) => selectActiveChat(s)?.draft ?? '')
  const running = useStore((s) => selectActiveChat(s)?.running ?? false)
  const attachments = useStore((s) => selectActiveChat(s)?.attachments)
  const fileAttachments = useStore((s) => selectActiveChat(s)?.fileAttachments)
  const installed = useStore((s) => (provider ? isInstalled(s, provider) : false))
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
  }, [draft, fontSize])

  if (!key || !provider) return null

  const onKeyDown = (ev: React.KeyboardEvent<HTMLTextAreaElement>) => {
    handleComposerKeydown(ev, key, slashItems)
  }

  const placeholder = installed
    ? running
      ? t('AI 回覆中… 輸入的訊息會排隊，回覆結束後一起送出（↑ 取回編輯 · Esc 中斷）')
      : t('輸入訊息；/ 執行指令與 Skill、@ 提及檔案、可貼上圖片…')
    : t('尚未安裝 {0}，目前僅供瀏覽歷史紀錄', providerName(provider))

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
      <AttachmentStrip chatKey={key} attachments={attachments ?? []} files={fileAttachments ?? []} />
      <textarea
        id="composer-input"
        ref={inputRef}
        rows={2}
        disabled={!installed}
        placeholder={placeholder}
        value={draft}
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
          <ComposerOptions />
        </div>
        <div className="composer-btns">
          <button id="btn-stop" className="btn stop-btn" hidden={!running} title={t('停止生成 (Esc)')} onClick={() => void stopChat(key)}>
            {t('■ 停止')}
          </button>
          <button
            id="btn-send"
            className="btn primary send-btn"
            disabled={!installed}
            title={running ? t('排隊：目前回覆結束後一起送出 (Enter)') : t('送出 (Enter)')}
            aria-label={running ? t('排隊：目前回覆結束後一起送出 (Enter)') : t('送出 (Enter)')}
            onClick={() => void sendCurrentPrompt()}
          >
            <SendIcon />
          </button>
        </div>
      </div>
    </div>
  )
}

/** 輸入框上方的圖片縮圖與檔案卡片，點 × 移除。 */
function AttachmentStrip({ chatKey, attachments, files }: { chatKey: string; attachments: string[]; files: string[] }) {
  if (attachments.length === 0 && files.length === 0) return null
  return (
    <div id="attachments" className="attachments">
      {attachments.map((url, idx) => (
        <div key={`img-${idx}`} className="attach-thumb">
          <img src={url} alt={t('圖片 {0}', idx + 1)} />
          <button type="button" className="attach-x" title={t('移除圖片')} onClick={() => removeAttachment(chatKey, idx)}>
            ×
          </button>
        </div>
      ))}
      {files.map((fp, idx) => (
        <div key={fp} className="attach-file" title={shortPath(fp)}>
          <span className="file-chip-ext">{fileExtBadge(fp)}</span>
          <span className="file-chip-name">{basename(fp)}</span>
          <button type="button" className="attach-file-x" title={t('移除檔案')} onClick={() => removeFileAttachment(chatKey, idx)}>
            ×
          </button>
        </div>
      ))}
    </div>
  )
}

/** Model / effort 下拉選單、Orchestrator 標籤（agy）與模式標籤。 */
function ComposerOptions() {
  const c = useStore(selectActiveChat)
  const cap = useStore((s) => (c ? s.capabilities[c.provider] : undefined))
  const orch = useStore((s) => (c ? isOrchestratorActive(s, c) : false))
  const mode = useStore((s) => (c ? currentMode(s, c) : ''))
  const drawerId = useStore((s) => s.drawer?.id)
  if (!c) return null
  const models = cap?.models ?? []
  const hasCustomModel = Boolean(c.model) && !models.some((m) => m.id === c.model)

  const activeModel = findCurrentModelOption(cap, c.model)
  const efforts = activeModel?.efforts ?? []
  const defEffort = activeModel?.defaultEffort || cap?.defaultEffort
  const orchSel = orch ? resolveOrchSelection(cap, c.orchestrator) : undefined
  const orchOpen = drawerId === 'orchestrator' || drawerId === 'model'
  const modeLabel = cap?.modes.find((m) => m.id === mode)?.name ?? mode

  return (
    <>
      <select
        id="sel-model"
        title={t('模型（也可用 /model 切換）')}
        value={c.model}
        onChange={(ev) => setChatOption(c.key, 'model', ev.target.value)}
      >
        <option value="">{cap?.defaultModel ? t('預設 ({0})', cap.defaultModel) : t('模型：CLI 預設')}</option>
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
        mode: {modeLabel}
      </span>
    </>
  )
}
