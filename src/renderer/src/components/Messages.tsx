import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { extractLeadingFileRefs, fileExtBadge, filePathKey } from '../../../shared/fileRefs'
import type { ChatMessage, ToolCallItem } from '../../../shared/types'
import { api } from '../lib/api'
import { injectStreamCursor, renderMarkdown, splitMarkdownBlocks } from '../lib/markdown'
import { basename, shortPath } from '../lib/util'
import { getState, selectActiveChat, showToast, useStore } from '../store'
import { t } from '../../../shared/i18n'

/** 距離底部多少 px 以內時，清單會持續跟隨新輸出。 */
const STICK_PX = 90

export function MessageList() {
  const chatKey = useStore((s) => s.activeKey)
  const lang = useStore((s) => s.lang)
  const loaded = useStore((s) => selectActiveChat(s)?.loaded ?? false)
  const messages = useStore((s) => selectActiveChat(s)?.messages)
  const running = useStore((s) => selectActiveChat(s)?.running ?? false)
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const [awayFromBottom, setAwayFromBottom] = useState(false)
  const followRaf = useRef<number | null>(null)
  const lastFollowTs = useRef(0)
  const count = messages?.length ?? 0

  const stopSmoothFollow = () => {
    if (followRaf.current !== null) {
      cancelAnimationFrame(followRaf.current)
      followRaf.current = null
    }
  }

  const toBottomImmediate = () => {
    stopSmoothFollow()
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }

  const scheduleSmoothFollow = () => {
    if (followRaf.current !== null) return
    lastFollowTs.current = performance.now()
    const step = (now: number) => {
      const el = scrollRef.current
      if (!el || !stick.current) {
        followRaf.current = null
        return
      }
      const targetTop = Math.max(0, el.scrollHeight - el.clientHeight)
      const diff = targetTop - el.scrollTop
      if (diff <= 1.5) {
        el.scrollTop = targetTop
        followRaf.current = null
        return
      }
      const dt = Math.min(50, Math.max(1, now - lastFollowTs.current))
      lastFollowTs.current = now
      const alpha = 1 - Math.exp(-dt * 0.018)
      el.scrollTop += Math.max(1, diff * alpha)
      followRaf.current = requestAnimationFrame(step)
    }
    followRaf.current = requestAnimationFrame(step)
  }

  // 切換對話或首次載入完成時，一律捲到最底部。
  useLayoutEffect(() => {
    stick.current = true
    setAwayFromBottom(false)
    toBottomImmediate()
  }, [chatKey, loaded])

  // 新增訊息時：若正跟隨底部、剛送出使用者訊息或正在串流則捲到底；若在上方閱讀舊訊息則維持位置並提示回到底部。
  useLayoutEffect(() => {
    if (count === 0) return
    const last = messages?.[count - 1]
    if (stick.current || last?.role === 'user' || last?.streaming) {
      stick.current = true
      setAwayFromBottom(false)
      toBottomImmediate()
    } else {
      setAwayFromBottom(true)
    }
  }, [count])

  // 使用者沒有往上捲時，平滑跟隨串流輸出。
  useEffect(() => {
    const content = contentRef.current
    if (!content) return
    const ro = new ResizeObserver(() => {
      if (stick.current) scheduleSmoothFollow()
    })
    ro.observe(content)
    return () => {
      ro.disconnect()
      stopSmoothFollow()
    }
  }, [])

  const detachStick = () => {
    stick.current = false
    stopSmoothFollow()
    setAwayFromBottom(true)
  }

  const onScroll = () => {
    const el = scrollRef.current
    if (!el) return
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_PX
    if (nearBottom) {
      stick.current = true
      setAwayFromBottom(false)
    } else if (followRaf.current === null) {
      stick.current = false
      setAwayFromBottom(true)
    }
  }

  const jumpToBottom = () => {
    const el = scrollRef.current
    if (!el) return
    stick.current = true
    setAwayFromBottom(false)
    stopSmoothFollow()
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
  }

  // 連結與程式碼複製按鈕位於渲染後的 Markdown HTML 中，因此用事件委派處理。
  const onClick = (ev: React.MouseEvent) => {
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

  let body: React.ReactNode
  if (!loaded) body = <div className="chat-empty-hint">{t('載入對話紀錄中…')}</div>
  else if (!messages || messages.length === 0)
    body = <div className="chat-empty-hint">{t('❯ 輸入訊息開始對話，或輸入 / 查看指令與 Skills（/model · /mode · /effort · /compact）')}</div>
  else body = messages.map((m) => <MessageRow key={m.id} m={m} lang={lang} />)

  return (
    <div className="messages-shell">
      <div
        id="messages"
        ref={scrollRef}
        onScroll={onScroll}
        onWheel={(e) => {
          if (e.deltaY < 0) detachStick()
        }}
        onPointerDown={() => {
          if (followRaf.current !== null) detachStick()
        }}
        onClick={onClick}
      >
        <div className="cli-stream" ref={contentRef}>
          {body}
        </div>
      </div>
      {awayFromBottom && (
        <button
          type="button"
          className={`scroll-bottom-btn${running ? ' is-streaming' : ''}`}
          onClick={jumpToBottom}
          title={t('回到底部')}
        >
          {running && <span className="pulse-dot" />}
          <span>↓ {t('回到底部')}</span>
        </button>
      )}
    </div>
  )
}

const MessageRow = memo(function MessageRow({ m, lang }: { m: ChatMessage; lang: string }) {
  if (m.role === 'user') {
    const parsed = m.text ? extractLeadingFileRefs(m.text) : { files: [], text: '' }
    const files: string[] = []
    const seen = new Set<string>()
    for (const f of [...(m.files ?? []), ...parsed.files]) {
      const k = filePathKey(f)
      if (seen.has(k)) continue
      seen.add(k)
      files.push(f)
    }
    const bodyText = parsed.text
    const openFile = async (fp: string) => {
      const cwd = selectActiveChat(getState())?.cwd
      const err = await api.openPath(fp, cwd)
      if (err) showToast(err, true)
    }

    return (
      <div className="cli-user">
        <span className="prompt-glyph">❯</span>
        <div className="prompt-body">
          {m.images && m.images.length > 0 && (
            <div className="prompt-images">
              {m.images.map((url, i) => (
                <img key={i} src={url} alt={t('圖片 {0}', i + 1)} />
              ))}
            </div>
          )}
          {!m.images?.length && m.imageCount ? <div className="prompt-image-count">🖼 {m.imageCount}{t(' 張圖片')}</div> : null}
          {files.length > 0 && (
            <div className="prompt-files">
              {files.map((fp) => (
                <button
                  key={fp}
                  type="button"
                  className="file-chip"
                  title={t('{0}（點擊開啟）', shortPath(fp))}
                  onClick={() => void openFile(fp)}
                >
                  <span className="file-chip-ext">{fileExtBadge(fp)}</span>
                  <span className="file-chip-name">{basename(fp)}</span>
                </button>
              ))}
            </div>
          )}
          {bodyText && <div className="prompt-text">{bodyText}</div>}
        </div>
      </div>
    )
  }
  if (m.role === 'system') {
    return (
      <div className={`cli-system${m.isError ? ' is-err' : ''}`} data-mid={m.id}>
        <div className="cli-system-line">
          <span className="elbow">⎿</span>
          <span>{m.text}</span>
        </div>
      </div>
    )
  }
  return <AssistantMessage m={m} lang={lang} />
})

// ---------------------------------------------------------------- assistant 回合
/** 把顯示位置前進 `step` 個字元，且不切開 surrogate pair。 */
function advanceIndex(text: string, cur: number, step: number): number {
  let next = Math.min(text.length, cur + step)
  if (next > 0 && next < text.length) {
    const prev = text.charCodeAt(next - 1)
    const following = text.charCodeAt(next)
    if (prev >= 0xd800 && prev <= 0xdbff && following >= 0xdc00 && following <= 0xdfff) next += 1
  }
  return next
}

/**
 * 時間基準平滑打字機：掛載時已存在的歷史文字直接顯示；串流期間以單一連續
 * `requestAnimationFrame` 迴圈依實際經過時間推進，在不同螢幕更新率下表現一致。
 */
function useRevealedText(m: ChatMessage): { text: string; draining: boolean } {
  const [revealed, setRevealed] = useState(() => m.text.length)
  const targetRef = useRef(m.text)
  const streamingRef = useRef(Boolean(m.streaming))
  const floatPosRef = useRef(m.text.length)
  const rafRef = useRef<number | null>(null)

  targetRef.current = m.text
  streamingRef.current = Boolean(m.streaming)

  useEffect(() => {
    const targetLen = m.text.length
    if (floatPosRef.current > targetLen) {
      floatPosRef.current = targetLen
      setRevealed(targetLen)
      return
    }
    if (floatPosRef.current >= targetLen) return
    if (rafRef.current !== null) return

    let lastTs = performance.now()
    const tick = (now: number) => {
      const target = targetRef.current
      const len = target.length
      if (floatPosRef.current >= len) {
        rafRef.current = null
        setRevealed(len)
        return
      }
      const dt = Math.min(50, Math.max(1, now - lastTs))
      lastTs = now
      const backlog = len - floatPosRef.current
      const charsPerSec = streamingRef.current
        ? Math.max(55, backlog * 9.5)
        : Math.max(160, backlog * 16)
      floatPosRef.current = Math.min(len, floatPosRef.current + (charsPerSec * dt) / 1000)
      const nextIdx = advanceIndex(target, Math.floor(floatPosRef.current), 0)
      floatPosRef.current = Math.max(floatPosRef.current, nextIdx)
      setRevealed(nextIdx)

      if (nextIdx < len) {
        rafRef.current = requestAnimationFrame(tick)
      } else {
        rafRef.current = null
      }
    }
    rafRef.current = requestAnimationFrame(tick)
  }, [m.text, m.streaming])

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current)
        rafRef.current = null
      }
    }
  }, [])

  const shown = Math.min(revealed, m.text.length)
  return { text: m.text.slice(0, shown), draining: shown < m.text.length }
}

const StableMarkdownBlock = memo(function StableMarkdownBlock({ src, lang }: { src: string; lang: string }) {
  const html = useMemo(() => renderMarkdown(src, false), [src, lang])
  return <div style={{ display: 'contents' }} dangerouslySetInnerHTML={{ __html: html }} />
})

function AssistantMessage({ m, lang }: { m: ChatMessage; lang: string }) {
  const { text, draining } = useRevealedText(m)
  const isLive = Boolean(m.streaming || draining)
  const showCursor = Boolean(isLive && text.length > 0)

  const blocks = useMemo(() => {
    if (!isLive || !text) return null
    return splitMarkdownBlocks(text)
  }, [isLive, text])

  const finalHtml = useMemo(() => {
    if (isLive || !text) return ''
    return renderMarkdown(text, false)
  }, [isLive, text, lang])

  const tailHtml = useMemo(() => {
    if (!blocks || !blocks.tail) return ''
    const body = renderMarkdown(blocks.tail, true)
    return showCursor ? injectStreamCursor(body) : body
  }, [blocks, showCursor, lang])

  const runningTool = m.tools?.find((x) => x.status === 'running')
  const thinkingLines = m.thinking ? m.thinking.split('\n').length : 0

  return (
    <div className={`cli-assistant${m.streaming ? ' is-live' : ''}`} data-mid={m.id}>
      <div className="slot-thought">
        {m.thinking && (
          <details className="cli-thought">
            <summary>{t('思考過程（{0} 行，點擊展開）', thinkingLines)}</summary>
            <div className="thought-body">{m.thinking}</div>
          </details>
        )}
      </div>
      <div className="slot-tools">
        <Tools tools={m.tools} streaming={Boolean(m.streaming)} />
      </div>
      <div className="slot-response">
        {text && (
          <div className="cli-response-row">
            <span className="r-bullet">●</span>
            {isLive && blocks ? (
              <div className="cli-response-body md-body">
                {blocks.stable.map((blk, idx) => (
                  <StableMarkdownBlock key={idx} src={blk} lang={lang} />
                ))}
                {tailHtml && <div style={{ display: 'contents' }} dangerouslySetInnerHTML={{ __html: tailHtml }} />}
              </div>
            ) : (
              <div className="cli-response-body md-body" dangerouslySetInnerHTML={{ __html: finalHtml }} />
            )}
          </div>
        )}
      </div>
      <div className="slot-foot">
        {m.streaming ? (
          !text && (
            <div className="streaming-indicator">
              <span className="pulse-dot"></span>
              <span className="shimmer-text">
                {runningTool
                  ? t('正在執行 {0}…', runningTool.name)
                  : thinkingLines > 0
                    ? t('思考中（{0} 行）…', thinkingLines)
                    : t('思考中…')}
              </span>
            </div>
          )
        ) : (
          !showCursor && m.model && <div className="cli-turn-foot">{m.model}</div>
        )}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------- 工具呼叫
function summarizeTools(tools: ToolCallItem[]): { text: string; errCount: number } {
  const counts = { read: 0, search: 0, edit: 0, cmd: 0, other: 0 }
  let errCount = 0
  for (const t of tools) {
    if (t.status === 'error') errCount++
    if (/^(read_file|view_file|read|list_dir|ls|notebookread)$/i.test(t.name)) counts.read++
    else if (/^(grep_search|grep|glob|find_by_name|search_web|websearch|webfetch|read_url_content)$/i.test(t.name)) counts.search++
    else if (/^(edit_file|write_file|replace_file_content|multi_replace_file_content|edit|write|notebookedit|file_change)$/i.test(t.name))
      counts.edit++
    else if (/^(run_command|bash|command_execution|send_command_input|command_status)$/i.test(t.name)) counts.cmd++
    else counts.other++
  }
  const parts: string[] = []
  if (counts.read) parts.push(t('讀取 {0} 個檔案', counts.read))
  if (counts.search) parts.push(t('搜尋 {0} 次', counts.search))
  if (counts.edit) parts.push(t('編輯 {0} 個檔案', counts.edit))
  if (counts.cmd) parts.push(t('執行 {0} 次指令', counts.cmd))
  if (counts.other) parts.push(t('其他操作 {0} 次', counts.other))
  return { text: parts.join(t('、')) || t('執行 {0} 項操作', tools.length), errCount }
}

function ToolLine({ t }: { t: ToolCallItem }) {
  const arg = t.summary ? `(${t.summary})` : ''
  return (
    <div className={`cli-tool-line ${t.status}`} title={t.name + arg}>
      <span className="t-bullet">●</span>
      <span className="t-call">
        <span className="t-fn">{t.name}</span>
        <span className="t-arg">{arg}</span>
      </span>
    </div>
  )
}

function ToolsGroup({ tools }: { tools: ToolCallItem[] }) {
  const { text, errCount } = summarizeTools(tools)
  return (
    <details className="cli-tools-group">
      <summary>
        <span className={`tg-dot${errCount ? ' err' : ''}`}>●</span>
        <span>{text}</span>
        <span className="tg-meta">
          {t('（共 ')}{tools.length}{t(' 步')}{errCount ? t(' · {0} 失敗', errCount) : ''}{t('，點擊展開）')}
        </span>
      </summary>
      <div className="cli-tools-list">
        {tools.map((t, i) => (
          <ToolLine key={i} t={t} />
        ))}
      </div>
    </details>
  )
}

/** 已完成的工具呼叫收合成一行摘要；執行中的列在其下方。 */
function Tools({ tools, streaming }: { tools?: ToolCallItem[]; streaming: boolean }) {
  if (!tools || tools.length === 0) return null
  if (streaming) {
    const done = tools.filter((t) => t.status !== 'running')
    const active = tools.filter((t) => t.status === 'running')
    return (
      <>
        {done.length > 0 && <ToolsGroup tools={done} />}
        {active.length > 0 && (
          <div className="cli-tools-list">
            {active.map((t, i) => (
              <ToolLine key={i} t={t} />
            ))}
          </div>
        )}
      </>
    )
  }
  if (tools.length === 1) {
    return (
      <div className="cli-tools-list">
        <ToolLine t={tools[0]} />
      </div>
    )
  }
  return <ToolsGroup tools={tools} />
}
