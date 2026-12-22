import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ChatMessage, ToolCallItem } from '../../../shared/types'
import { api } from '../lib/api'
import { injectStreamCursor, renderMarkdown } from '../lib/markdown'
import { selectActiveChat, useStore } from '../store'
import { t } from '../../../shared/i18n'

/** 距離底部多少 px 以內時，清單會持續跟隨新輸出。 */
const STICK_PX = 90

export function MessageList() {
  const chatKey = useStore((s) => s.activeKey)
  const loaded = useStore((s) => selectActiveChat(s)?.loaded ?? false)
  const messages = useStore((s) => selectActiveChat(s)?.messages)
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const count = messages?.length ?? 0

  const toBottom = () => {
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }

  // 新對話或剛送出的 prompt，一律捲到最底部。
  useLayoutEffect(() => {
    stick.current = true
    toBottom()
  }, [chatKey, loaded, count])

  // 使用者沒有往上捲時，跟隨串流輸出。
  useEffect(() => {
    const content = contentRef.current
    if (!content) return
    const ro = new ResizeObserver(() => {
      if (stick.current) toBottom()
    })
    ro.observe(content)
    return () => ro.disconnect()
  }, [])

  const onScroll = () => {
    const el = scrollRef.current
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_PX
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
  else body = messages.map((m) => <MessageRow key={m.id} m={m} />)

  return (
    <div id="messages" ref={scrollRef} onScroll={onScroll} onClick={onClick}>
      <div className="cli-stream" ref={contentRef}>
        {body}
      </div>
    </div>
  )
}

const MessageRow = memo(function MessageRow({ m }: { m: ChatMessage }) {
  if (m.role === 'user') {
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
          {m.text && <div className="prompt-text">{m.text}</div>}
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
  return <AssistantMessage m={m} />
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
 * 打字機效果：訊息掛載時已存在的文字直接顯示；之後串流進來的文字每個 frame
 * 顯示幾個字元，落後越多顯示越快。
 */
function useRevealedText(m: ChatMessage): { text: string; draining: boolean } {
  const [revealed, setRevealed] = useState(() => m.text.length)
  const target = m.text.length
  useEffect(() => {
    if (revealed >= target) return
    const id = requestAnimationFrame(() => {
      const backlog = target - revealed
      const step = m.streaming ? Math.max(1, Math.min(18, Math.ceil(backlog / 8))) : Math.max(4, Math.ceil(backlog / 4))
      setRevealed(advanceIndex(m.text, revealed, step))
    })
    return () => cancelAnimationFrame(id)
  }, [revealed, target, m.streaming, m.text])
  const shown = Math.min(revealed, target)
  return { text: m.text.slice(0, shown), draining: shown < target }
}

function AssistantMessage({ m }: { m: ChatMessage }) {
  const { text, draining } = useRevealedText(m)
  const showCursor = Boolean((m.streaming || draining) && text.length > 0)
  const html = useMemo(() => {
    if (!text) return ''
    const body = renderMarkdown(text, Boolean(m.streaming || showCursor))
    return showCursor ? injectStreamCursor(body) : body
  }, [text, showCursor, m.streaming])

  return (
    <div className="cli-assistant" data-mid={m.id}>
      <div className="slot-thought">
        {m.thinking && (
          <details className="cli-thought">
            <summary>✻ Thought ({m.thinking.split('\n').length} lines, click to expand)</summary>
            <div className="thought-body">{m.thinking}</div>
          </details>
        )}
      </div>
      <div className="slot-tools">
        <Tools tools={m.tools} streaming={Boolean(m.streaming)} />
      </div>
      <div className="slot-response">
        {html && (
          <div className="cli-response-row">
            <span className="r-bullet">●</span>
            <div className="cli-response-body md-body" dangerouslySetInnerHTML={{ __html: html }} />
          </div>
        )}
      </div>
      <div className="slot-foot">
        {m.streaming ? (
          !text && (
            <div className="streaming-indicator">
              <span className="pulse-dot"></span>
              <span>Thinking…</span>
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
  return { text: parts.join('、') || t('執行 {0} 項操作', tools.length), errCount }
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
