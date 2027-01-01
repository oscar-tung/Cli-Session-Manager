import { useEffect, useMemo, useRef, useState } from 'react'
import type { CliSettingItem, OrchestratorSelection } from '../../../shared/types'
import { commitOrchestratorSelection, setSettingValue, updateOrchDraftField } from '../actions/drawer'
import { chooseDrawerChoice, handleDrawerAction, moveDrawerSelection } from '../actions/drawerInput'
import { api } from '../lib/api'
import { focusComposer } from '../lib/composer'
import { renderMarkdown } from '../lib/markdown'
import { formatOrchSummary, resolveOrchSelection, shortModelName } from '../lib/util'
import {
  closeDrawer,
  selectActiveChat,
  useStore,
  type ChatViewState,
  type DrawerBody,
  type DrawerState
} from '../store'
import { locale, t } from '../../../shared/i18n'

/** 停靠在輸入框上方的 CLI 風格面板（選擇器與資訊面板）。 */
export function Drawer() {
  const d = useStore((s) => s.drawer)
  const c = useStore(selectActiveChat)
  const hasOrch = useStore((s) => {
    const provider = d ? s.chats[d.chatKey]?.provider : undefined
    return Boolean(provider && s.capabilities[provider]?.orchestrator)
  })
  const ref = useRef<HTMLDivElement>(null)
  const open = Boolean(d && c && d.chatKey === c.key)

  // 用方向鍵移動時，讓反白的列保持在可見範圍內。
  useEffect(() => {
    ref.current?.querySelector('.cli-menu-row.sel')?.scrollIntoView({ block: 'nearest' })
  }, [d?.index, d?.id])

  if (!open || !d || !c) return <div id="cli-drawer" className="cli-drawer" hidden />

  // 點擊面板內部時焦點留在輸入框，讓打字與方向鍵繼續有效。
  // 點的是下拉選單或輸入欄（例如 /config 面板）時不搶焦點，否則選單會立刻關閉。
  const afterClick = (e?: React.MouseEvent) => {
    if (e && (e.target as HTMLElement).closest('select, input, textarea')) return
    focusComposer()
  }

  return (
    <div id="cli-drawer" className="cli-drawer" ref={ref}>
      <div className="drawer-head">
        <div className="drawer-head-text">
          <div className="drawer-title">{d.title}</div>
          {d.sub && <div className="drawer-sub">{d.sub}</div>}
        </div>
        <button
          type="button"
          className="drawer-close"
          title={t('關閉 (Esc)')}
          onClick={() => {
            closeDrawer()
            afterClick()
          }}
        >
          ✕
        </button>
      </div>
      <div
        className="drawer-body"
        onClick={(e) => afterClick(e)}
        onKeyDown={(e) => {
          // 焦點在下拉框或輸入欄時，Esc 一樣關閉面板
          if (e.key === 'Escape' && (e.target as HTMLElement).closest('select, input, textarea')) {
            e.preventDefault()
            e.stopPropagation()
            closeDrawer()
            focusComposer()
          }
        }}
      >
        <DrawerContent d={d} c={c} />
      </div>
      <div className="drawer-foot">
        <span>{footHint(d, hasOrch)}</span>
        {d.actions && d.actions.length > 0 && (
          <div className="drawer-actions">
            {d.actions.map((a) => (
              <button
                key={a.id}
                type="button"
                className={`drawer-btn${a.primary ? ' primary' : ''}`}
                data-drawer-act={a.id}
                onClick={() => {
                  void handleDrawerAction(a.id)
                  afterClick()
                }}
              >
                {a.label}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function footHint(d: DrawerState, hasOrch: boolean): string {
  if (d.loading) return t('Esc 關閉')
  if (d.kind === 'orchestrator' && d.orchDraft) return t('Tab 切換欄位 · ←→ 調整 · Enter 套用 · Esc 關閉')
  if (d.kind === 'picker' && d.choices) {
    if (d.pickerKind === 'model' && d.choices[d.index]?.value === 'orchestrator' && hasOrch) {
      return t('↑↓ 移動 · Tab 欄位 · ←→ 調整 · Enter 確認 · Esc 關閉')
    }
    return t('↑↓ 移動 · Enter 確認 · Esc {0}', d.pickerKind === 'mcp-action' || d.pickerKind === 'plugin-action' ? t('返回') : t('關閉'))
  }
  return t('Esc 關閉')
}

function DrawerContent({ d, c }: { d: DrawerState; c: ChatViewState }) {
  const cap = useStore((s) => s.capabilities[c.provider])
  if (d.loading) return <div className="drawer-note">{t('載入中…')}</div>
  if (d.kind === 'orchestrator' && d.orchDraft) {
    return <OrchPanel c={c} draft={d.orchDraft} activeField={d.orchField ?? 0} showConfirm={false} />
  }
  if (d.kind === 'picker' && d.choices) {
    const oc = cap?.orchestrator
    return (
      <>
        {d.choices.map((ch, i) => {
          const sel = i === d.index
          const isOrch = d.pickerKind === 'model' && ch.value === 'orchestrator' && Boolean(oc)
          const choose = () => {
            // 選取 Orchestrator 列時先展開其設定；再點一次才套用。
            if (isOrch && !sel) moveDrawerSelection(i)
            else void chooseDrawerChoice(c, i)
          }
          if (isOrch && sel) {
            return (
              <div key={i} className="cli-menu-row sel has-orch" data-pick-idx={i}>
                <div className="cli-menu-row-head" onClick={choose}>
                  <span className="m-cursor">❯</span>
                  <span className="m-num">{i + 1}.</span>
                  <span className="m-label">{ch.label}</span>
                  {ch.active && <span className="m-check">✔</span>}
                  {ch.description && <span className="m-desc">{ch.description}</span>}
                </div>
                <OrchPanel
                  c={c}
                  draft={d.orchDraft ?? resolveOrchSelection(cap, c.orchestrator)}
                  activeField={d.orchField ?? 0}
                  showConfirm
                />
              </div>
            )
          }
          const desc = isOrch ? formatOrchSummary(cap, resolveOrchSelection(cap, c.orchestrator), true) : ch.description
          return (
            <div key={i} className={`cli-menu-row${sel ? ' sel' : ''}`} data-pick-idx={i} onClick={choose}>
              <span className="m-cursor">{sel ? '❯' : ''}</span>
              <span className="m-num">{i + 1}.</span>
              <span className="m-label">{ch.label}</span>
              {ch.active && <span className="m-check">✔</span>}
              {desc && <span className="m-desc">{desc}</span>}
            </div>
          )
        })}
      </>
    )
  }
  return d.body ? <InfoBody body={d.body} /> : null
}

function KvGrid({ rows }: { rows: [string, string][] }) {
  return (
    <div className="kv-grid">
      {rows.map(([k, v]) => (
        <KvRow key={k} k={k} v={v} />
      ))}
    </div>
  )
}

function KvRow({ k, v }: { k: string; v: string }) {
  return (
    <>
      <div className="kv-k">{k}</div>
      <div className="kv-v">{v}</div>
    </>
  )
}

function InfoBody({ body }: { body: DrawerBody }) {
  switch (body.type) {
    case 'pre':
      return <pre className="drawer-pre">{body.text}</pre>
    case 'note':
      return <div className="drawer-note">{body.text}</div>
    case 'groups':
      if (body.groups.length === 0) {
        return <div className="drawer-note">{body.emptyText || t('目前沒有項目')}</div>
      }
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {body.groups.map((grp, gi) => (
            <div key={gi}>
              <div className="drawer-title" style={{ fontSize: 12, marginBottom: 4 }}>
                {grp.title}
                {grp.subtitle ? <span className="drawer-sub"> · {grp.subtitle}</span> : null}
              </div>
              <div className="kv-grid">
                {grp.items.map((it, ii) => (
                  <div key={ii} style={{ display: 'contents' }}>
                    <div className="kv-k" style={{ wordBreak: 'break-all' }}>
                      {it.label}
                    </div>
                    <div className="kv-v" style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
                      <span style={{ wordBreak: 'break-word' }}>{it.detail || '—'}</span>
                      {it.filePath && (
                        <button
                          type="button"
                          className="drawer-btn"
                          style={{ flexShrink: 0 }}
                          onClick={(e) => {
                            e.stopPropagation()
                            void api.openPath(it.filePath!)
                          }}
                        >
                          {t('開啟')}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )
    case 'markdown':
      return (
        <>
          {body.prompt && (
            <div className="drawer-sub" style={{ marginBottom: 8 }}>
              {t('問題：{0}', body.prompt)}
            </div>
          )}
          {body.text.trim() ? <MarkdownView md={body.text} /> : <div className="drawer-note">{t('（無文字回覆）')}</div>}
        </>
      )
    case 'kv':
      return (
        <>
          <KvGrid rows={body.rows} />
          {body.raw && (
            <pre className="drawer-pre" style={{ marginTop: 8 }}>
              {body.raw}
            </pre>
          )}
        </>
      )
    case 'context':
      return <ContextView body={body} />
    case 'settings':
      return <SettingsView body={body} />
    case 'usage': {
      const { info } = body
      let main: React.ReactNode
      if (info.quotas && info.quotas.length > 0) {
        main = (
          <div className="usage-grid">
            {info.quotas.map((q, i) => (
              <div key={i} className="usage-row">
                <div className="usage-row-top">
                  <span className="usage-name">{q.group ? `${q.group} · ${q.window}` : q.window}</span>
                  <span className="usage-meta">
                    {q.statusText}
                    {q.resetAt
                      ? t(' · 重置：{0}', new Date(q.resetAt).toLocaleString(locale()))
                      : q.resetText
                        ? t(' · 重置：{0}', q.resetText)
                        : ''}
                  </span>
                </div>
                {q.percent !== undefined && (
                  <div className="usage-bar-track">
                    <div
                      className={`usage-bar-fill${(q.used ? q.percent >= 85 : q.percent <= 15) ? ' low' : ''}`}
                      style={{ width: `${Math.max(0, Math.min(100, q.percent))}%` }}
                    />
                  </div>
                )}
              </div>
            ))}
          </div>
        )
        if (info.account && Object.keys(info.account).length > 0) {
          main = (
            <>
              {main}
              <KvGrid rows={Object.entries(info.account)} />
            </>
          )
        }
      } else if (info.account && Object.keys(info.account).length > 0) {
        main = <KvGrid rows={Object.entries(info.account)} />
      } else {
        main = <pre className="drawer-pre">{info.raw || t('無額度資料')}</pre>
      }
      return (
        <>
          {main}
          <div className="usage-foot">
            {t('目前對話：')}{body.userTurns}{t(' 輪提問 · ')}{body.toolCalls}{t(' 次工具呼叫')}
          </div>
        </>
      )
    }
  }
}

// ---------------------------------------------------------------- /config 設定面板
function SettingsView({ body }: { body: Extract<DrawerBody, { type: 'settings' }> }) {
  // Claude 的 /config 無法移除設定，只能選值；其他 CLI 選「預設」會移除該設定
  const canReset = body.provider !== 'claude'
  return (
    <div className="cfg-grid">
      {body.items.map((it) => {
        const busy = body.saving === it.key
        const save = (v: string) => {
          if (v === (it.value ?? '') || (!v && !canReset)) return
          void setSettingValue(body.provider, it.key, v)
        }
        return (
          <div key={it.key} className="cfg-row">
            <span className="cfg-label">
              {t(it.label)}
              <span className="cfg-key">{it.key}</span>
            </span>
            {it.options ? (
              <select
                className="cfg-input"
                value={it.value ?? ''}
                disabled={Boolean(body.saving)}
                onChange={(e) => {
                  save(e.target.value)
                  focusComposer()
                }}
              >
                {(canReset || it.value === undefined) && <option value="">{t('預設')}</option>}
                {it.value !== undefined && !it.options.includes(it.value) && <option value={it.value}>{it.value}</option>}
                {it.options.map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </select>
            ) : (
              <SettingTextInput provider={body.provider} item={it} disabled={Boolean(body.saving)} canReset={canReset} />
            )}
            {busy && <span className="cfg-busy">…</span>}
          </div>
        )
      })}
    </div>
  )
}

function SettingTextInput({
  provider,
  item,
  disabled,
  canReset
}: {
  provider: Extract<DrawerBody, { type: 'settings' }>['provider']
  item: CliSettingItem
  disabled: boolean
  canReset: boolean
}) {
  const [val, setVal] = useState(item.value ?? '')
  useEffect(() => {
    setVal(item.value ?? '')
  }, [item.key, item.value])

  const commit = async () => {
    const next = val.trim()
    if (next === (item.value ?? '')) return
    if (!next && !canReset) {
      setVal(item.value ?? '')
      return
    }
    const ok = await setSettingValue(provider, item.key, next)
    if (!ok) setVal(item.value ?? '')
  }

  return (
    <input
      className="cfg-input"
      value={val}
      placeholder={t('預設')}
      inputMode={item.kind === 'number' ? 'numeric' : undefined}
      disabled={disabled}
      onChange={(e) => setVal(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
      }}
      onBlur={() => {
        void commit()
      }}
    />
  )
}

// ---------------------------------------------------------------- Markdown 與 Claude /context
const CTX_COLORS = ['#7aa2f7', '#bb9af7', '#7dcfff', '#9ece6a', '#e0af68', '#f7768e', '#73daca', '#ff9e64', '#c0caf5']

function MarkdownView({ md }: { md: string }) {
  const lang = useStore((s) => s.lang)
  const html = useMemo(() => (md ? renderMarkdown(md) : ''), [md, lang])
  const onMdClick = (ev: React.MouseEvent) => {
    const target = ev.target as HTMLElement
    const link = target.closest<HTMLAnchorElement>('a[data-ext]')
    if (link) {
      ev.preventDefault()
      const href = link.getAttribute('href')
      if (href && /^https?:\/\//i.test(href)) api.openExternal(href)
      return
    }
    const copyBtn = target.closest<HTMLButtonElement>('.copy-code-btn')
    if (copyBtn) {
      api.copyText(copyBtn.closest('.code-block')?.querySelector('pre code')?.textContent ?? '')
      copyBtn.textContent = t('已複製 ✓')
      setTimeout(() => (copyBtn.textContent = t('複製')), 1500)
    }
  }
  if (!html) return null
  return <div className="drawer-md md-body" onClick={onMdClick} dangerouslySetInnerHTML={{ __html: html }} />
}

/** 與終端機 /context 相同的資料，用堆疊長條圖顯示各類別佔用。 */
function ContextView({ body }: { body: Extract<DrawerBody, { type: 'context' }> }) {
  const color = (name: string, i: number) =>
    /free/i.test(name) ? 'transparent' : /buffer/i.test(name) ? '#5b5f6b' : CTX_COLORS[i % CTX_COLORS.length]
  return (
    <>
      <div className="ctx-head">
        <span className="ctx-model">{body.model}</span>
        <span className="ctx-total">
          {body.used} / {body.total} tokens{body.percent !== undefined ? ` (${body.percent}%)` : ''}
        </span>
      </div>
      <div className="ctx-bar">
        {body.categories.map((c, i) => (
          <span
            key={c.name}
            className={/buffer/i.test(c.name) ? 'ctx-seg buffer' : 'ctx-seg'}
            title={t('{0}：{1}（{2}%）', c.name, c.tokens, c.percent)}
            style={{ width: `${c.percent}%`, background: color(c.name, i) }}
          />
        ))}
      </div>
      <div className="ctx-legend">
        {body.categories.map((c, i) => (
          <div key={c.name} className="ctx-row">
            <span className={/free/i.test(c.name) ? 'ctx-swatch free' : 'ctx-swatch'} style={{ background: color(c.name, i) }} />
            <span className="ctx-name">{c.name}</span>
            <span className="ctx-tokens">{c.tokens}</span>
            <span className="ctx-pct">{c.percent}%</span>
          </div>
        ))}
      </div>
      <MarkdownView md={body.rest} />
    </>
  )
}

// ---------------------------------------------------------------- orchestrator 設定（agy）
function OrchOptions(props: {
  c: ChatViewState
  field: 0 | 1 | 2 | 3
  options: { value: string; label: string }[]
  selected: string
}) {
  return (
    <>
      {props.options.map((opt) => {
        const sel = opt.value === props.selected
        return (
          <button
            key={opt.value}
            type="button"
            className={`orch-opt${sel ? ' selected' : ''}`}
            onClick={(ev) => {
              ev.stopPropagation()
              updateOrchDraftField(props.c, props.field, opt.value)
              focusComposer()
            }}
          >
            {sel ? `[${opt.label}]` : opt.label}
          </button>
        )
      })}
    </>
  )
}

function OrchPanel(props: { c: ChatViewState; draft: OrchestratorSelection; activeField: number; showConfirm: boolean }) {
  const { c, draft, activeField } = props
  const cap = useStore((s) => s.capabilities[c.provider])
  const oc = cap?.orchestrator
  if (!oc) return null
  const pModel = oc.planners.find((x) => x.id === draft.plannerModel) ?? oc.planners[0]
  const eModel = oc.executors.find((x) => x.id === draft.executorModel) ?? oc.executors[0]
  const efforts = (list?: string[]) => (list ?? []).map((e) => ({ value: e, label: e }))
  const field = (idx: number) => `orch-field${activeField === idx ? ' active' : ''}`

  return (
    <div className="cli-orch-panel" onClick={(ev) => ev.stopPropagation()}>
      <div className="orch-line">
        <div className={field(0)}>
          <span className="orch-role">Planner:</span>
          <OrchOptions
            c={c}
            field={0}
            options={oc.planners.map((m) => ({ value: m.id, label: shortModelName(cap, m.id) }))}
            selected={draft.plannerModel}
          />
        </div>
        {(pModel?.efforts?.length ?? 0) > 0 && (
          <div className={field(1)}>
            <span className="orch-effort-lbl">Effort:</span>
            <OrchOptions c={c} field={1} options={efforts(pModel?.efforts)} selected={draft.plannerEffort} />
          </div>
        )}
      </div>
      <div className="orch-line">
        <div className={field(2)}>
          <span className="orch-role">Executor:</span>
          <OrchOptions
            c={c}
            field={2}
            options={oc.executors.map((m) => ({ value: m.id, label: shortModelName(cap, m.id) }))}
            selected={draft.executorModel}
          />
        </div>
        {(eModel?.efforts?.length ?? 0) > 0 && (
          <div className={field(3)}>
            <span className="orch-effort-lbl">Effort:</span>
            <OrchOptions c={c} field={3} options={efforts(eModel?.efforts)} selected={draft.executorEffort} />
          </div>
        )}
      </div>
      {props.showConfirm && (
        <div className="orch-actions">
          <button
            type="button"
            className="orch-confirm"
            onClick={() => {
              commitOrchestratorSelection(c, draft)
              focusComposer()
            }}
          >
            {t('確認 ↵')}
          </button>
        </div>
      )}
    </div>
  )
}
