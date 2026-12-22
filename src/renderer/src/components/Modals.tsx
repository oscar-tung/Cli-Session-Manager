import { useEffect, useRef, useState } from 'react'
import { ALL_PROVIDERS, providerName } from '../../../shared/providers'
import { setNewSessionProvider, startNewSession } from '../actions/chat'
import { batchDeleteSessions, cleanPresets, closeModal, enterSelectMode, renameSession, settleConfirm } from '../actions/sessions'
import { hasRunningChats, runUpdate } from '../actions/update'
import { api } from '../lib/api'
import { fmtSize } from '../lib/util'
import { getState, isInstalled, useStore, viewSessions } from '../store'
import { CloseIcon, TrashIcon } from './icons'
import { t } from '../../../shared/i18n'

export function Modals() {
  return (
    <>
      <NewSessionModal />
      <RenameModal />
      <CleanModal />
      <UpdateModal />
      <ConfirmModal />
    </>
  )
}

/** 點擊對話框外部時關閉對話框的背景遮罩。 */
function Backdrop(props: { id: string; open: boolean; onClose: () => void; children: React.ReactNode }) {
  return (
    <div
      id={props.id}
      className="modal-backdrop"
      hidden={!props.open}
      onClick={(ev) => {
        if (ev.target === ev.currentTarget) props.onClose()
      }}
    >
      {props.open && props.children}
    </div>
  )
}

function NewSessionModal() {
  const open = useStore((s) => s.modal?.type === 'new')
  const provider = useStore((s) => s.provider)
  const view = useStore((s) => s.view)
  const statuses = useStore((s) => s.cliStatuses)
  const firstRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (open) requestAnimationFrame(() => firstRef.current?.focus())
  }, [open])

  return (
    <Backdrop id="new-modal" open={open} onClose={closeModal}>
      <div className="modal">
        <h3>{t('開始新 session')}</h3>
        {view === 'all' && (
          <div className="new-cli-row" id="new-cli-row" role="radiogroup" aria-label={t('使用的 CLI')}>
            {ALL_PROVIDERS.map((p) => {
              const installed = statuses[p]?.installed !== false
              return (
                <button
                  key={p}
                  type="button"
                  role="radio"
                  aria-checked={p === provider}
                  className={`new-cli${p === provider ? ' active' : ''}`}
                  data-provider={p}
                  disabled={!installed}
                  title={installed ? providerName(p) : t('尚未安裝 {0}', providerName(p))}
                  onClick={() => setNewSessionProvider(p)}
                >
                  <span className="ps-dot" data-provider={p}></span>
                  {providerName(p)}
                </button>
              )
            })}
          </div>
        )}
        <div className="clean-options">
          <button
            id="new-no-folder"
            className="clean-opt primary-opt"
            ref={firstRef}
            disabled={!isInstalled(getState(), provider)}
            onClick={async () => {
              closeModal()
              startNewSession(await api.ensureScratchDir(), false)
            }}
          >
            <span>{t('不指定資料夾，直接開始')}</span>
            <span className="badge">{t('無資料夾 / 暫存')}</span>
          </button>
          <button
            id="new-pick-folder"
            className="clean-opt"
            disabled={!isInstalled(getState(), provider)}
            onClick={async () => {
              closeModal()
              const p = getState().provider
              const cwd = await api.pickFolder(localStorage.getItem(`lastCwd:${p}`) || api.homeDir)
              if (cwd) startNewSession(cwd, true)
            }}
          >
            <span>{t('📁 選擇專案資料夾…')}</span>
            <span className="badge">{t('瀏覽')}</span>
          </button>
        </div>
        <div className="modal-actions">
          <span className="spacer"></span>
          <button id="new-cancel" className="btn" onClick={closeModal}>
            {t('取消')}
          </button>
        </div>
      </div>
    </Backdrop>
  )
}

function RenameModal() {
  const modal = useStore((s) => s.modal)
  const session = modal?.type === 'rename' ? modal.session : null
  const [value, setValue] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!session) return
    setValue(session.title)
    requestAnimationFrame(() => {
      inputRef.current?.focus()
      inputRef.current?.select()
    })
  }, [session])

  const save = async (reset: boolean) => {
    if (!session) return
    closeModal()
    await renameSession(session, reset ? '' : value)
  }

  return (
    <Backdrop id="rename-modal" open={Boolean(session)} onClose={closeModal}>
      <div className="modal">
        <h3>{t('重新命名 session')}</h3>
        <input
          id="rename-input"
          type="text"
          ref={inputRef}
          placeholder={t('輸入自訂標題（留空還原原標題）')}
          value={value}
          onChange={(ev) => setValue(ev.target.value)}
          onKeyDown={(ev) => {
            if (ev.nativeEvent.isComposing || ev.keyCode === 229) return
            if (ev.key === 'Enter') void save(false)
            else if (ev.key === 'Escape') closeModal()
          }}
        />
        <div className="modal-actions">
          <button id="rename-reset" className="btn" onClick={() => void save(true)}>
            {t('還原原標題')}
          </button>
          <span className="spacer"></span>
          <button id="rename-cancel" className="btn" onClick={closeModal}>
            {t('取消')}
          </button>
          <button id="rename-save" className="btn primary" onClick={() => void save(false)}>
            {t('儲存')}
          </button>
        </div>
      </div>
    </Backdrop>
  )
}

function CleanModal() {
  const open = useStore((s) => s.modal?.type === 'clean')
  useStore((s) => s.sessions) // 清單變動時重新計算
  useStore((s) => s.view)
  const presets = open ? cleanPresets(viewSessions(getState())) : []
  return (
    <Backdrop id="clean-modal" open={open} onClose={closeModal}>
      <div className="modal">
        <h3>{t('清理與批次刪除')}</h3>
        <p className="modal-hint">{t('快速清理會自動保留「已釘選」的 session。')}</p>
        <div id="clean-options" className="clean-options">
          {presets.map((p) => {
            const bytes = p.items.reduce((acc, s) => acc + (s.sizeBytes ?? 0), 0)
            return (
              <button
                key={p.label}
                className="clean-opt"
                disabled={p.items.length === 0}
                onClick={() => {
                  closeModal()
                  void batchDeleteSessions(p.items, p.label)
                }}
              >
                <span>{p.label}</span>
                <span className="badge">
                  {p.items.length}{t(' 個')}{bytes > 0 ? ` · ${fmtSize(bytes)}` : ''}
                </span>
              </button>
            )
          })}
        </div>
        <div className="modal-actions">
          <button id="clean-select-mode" className="btn" onClick={enterSelectMode}>
            {t('進入手動多選模式')}
          </button>
          <span className="spacer"></span>
          <button id="clean-close" className="btn" onClick={closeModal}>
            {t('關閉')}
          </button>
        </div>
      </div>
    </Backdrop>
  )
}

const UPDATE_LABEL = { scoop: 'Scoop', brew: 'Homebrew', script: t('安裝腳本'), manual: '' } as const

function UpdateModal() {
  const open = useStore((s) => s.modal?.type === 'update')
  const info = useStore((s) => s.update)
  const show = open && Boolean(info)
  const running = show && hasRunningChats()

  return (
    <Backdrop id="update-modal" open={show} onClose={closeModal}>
      {info && (
        <div className="modal update-modal" role="dialog" aria-modal="true">
          <button id="update-close" className="modal-x" title={t('關閉')} aria-label={t('關閉')} onClick={closeModal}>
            <CloseIcon />
          </button>
          <h3>{t('有新版本 v')}{info.latest}</h3>
          <p className="modal-hint">{t('目前版本 v')}{info.current}</p>
          <div className="update-how">
            {info.command
              ? t('會透過 {0} 更新，App 會暫時關閉，完成後自動重新開啟。', UPDATE_LABEL[info.method])
              : t('會開啟下載頁面，下載新版本安裝即可。')}
            {running && <div className="update-warn">{t('目前有進行中的 AI 回覆，更新會中斷它們。')}</div>}
          </div>
          <div className="modal-actions">
            <span className="spacer"></span>
            <button id="update-run" className="btn primary" onClick={() => void runUpdate()}>
              {info.command ? t('立即更新') : t('前往下載')}
            </button>
          </div>
        </div>
      )}
    </Backdrop>
  )
}

function ConfirmModal() {
  const opts = useStore((s) => s.confirm)
  const cancelRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!opts) return
    requestAnimationFrame(() => cancelRef.current?.focus())
    // 使用 capture 階段，讓 Esc 在其他快捷鍵處理前先取消對話框。
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return
      ev.preventDefault()
      ev.stopPropagation()
      settleConfirm(false)
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [opts])

  return (
    <Backdrop id="confirm-modal" open={Boolean(opts)} onClose={() => settleConfirm(false)}>
      {opts && (
        <div className="modal confirm-modal" role="dialog" aria-modal="true" aria-labelledby="confirm-title">
          <div className="confirm-head">
            <div className="confirm-icon" aria-hidden="true">
              <TrashIcon size={18} />
            </div>
            <div className="confirm-titles">
              <h3 id="confirm-title">{opts.title}</h3>
              <p id="confirm-warn" className="confirm-warn">
                {opts.warn ?? t('此動作無法復原，刪除後將永久移除紀錄。')}
              </p>
            </div>
          </div>
          {(opts.itemTitle || opts.itemSub) && (
            <div id="confirm-card" className="confirm-card">
              {opts.itemTitle && (
                <div id="confirm-item-title" className="confirm-item-title">
                  {opts.itemTitle}
                </div>
              )}
              {opts.itemSub && (
                <div id="confirm-item-sub" className="confirm-item-sub">
                  {opts.itemSub}
                </div>
              )}
            </div>
          )}
          <div className="modal-actions confirm-actions">
            <span className="spacer"></span>
            <button type="button" id="confirm-cancel" className="btn" ref={cancelRef} onClick={() => settleConfirm(false)}>
              {t('取消')}
            </button>
            <button type="button" id="confirm-ok" className="btn danger-solid" onClick={() => settleConfirm(true)}>
              {opts.okLabel ?? t('確認刪除')}
            </button>
          </div>
        </div>
      )}
    </Backdrop>
  )
}
