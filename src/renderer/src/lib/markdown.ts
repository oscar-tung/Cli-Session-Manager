import { Marked } from 'marked'
import { t } from '../../../shared/i18n'

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

const md = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    html({ text }) {
      return esc(text)
    },
    link({ href, title, text }) {
      const safeHref = href && /^(https?:|mailto:)/i.test(href) ? esc(href) : '#'
      const t = title ? ` title="${esc(title)}"` : ''
      return `<a href="${safeHref}" data-ext="1"${t}>${text}</a>`
    },
    code({ text, lang }) {
      const language = (lang || '').trim().split(/\s+/)[0] || 'text'
      return t('<div class="code-block"><div class="code-head"><span>{0}</span><button class="copy-code-btn" type="button">複製</button></div><pre><code>{1}</code></pre></div>', esc(language), esc(
        text
      ))
    }
  }
})

function balanceCodeFences(src: string): string {
  const fences = src.match(/^```/gm)
  if (fences && fences.length % 2 === 1) {
    return `${src}\n\`\`\``
  }
  return src
}

/**
 * 將 Markdown 依頂層空行切分為「已穩定區塊 (`stable`)」與「仍在串流的尾端區塊 (`tail`)」。
 * 確保不會在 fenced code block（``` 或 ~~~）內部切斷。
 */
export function splitMarkdownBlocks(src: string): { stable: string[]; tail: string } {
  if (!src) return { stable: [], tail: '' }
  const lines = src.split('\n')
  const blocks: string[] = []
  let current: string[] = []
  let fenceChar: string | null = null
  let fenceLen = 0

  for (const line of lines) {
    const trimmed = line.trimStart()
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})(.*)$/)
    if (fenceMatch) {
      const marker = fenceMatch[1]
      const rest = fenceMatch[2]
      if (!fenceChar) {
        fenceChar = marker[0]
        fenceLen = marker.length
      } else if (marker[0] === fenceChar && marker.length >= fenceLen && !rest.trim()) {
        fenceChar = null
        fenceLen = 0
      }
    }

    if (!fenceChar && line.trim() === '' && current.length > 0) {
      blocks.push(current.join('\n'))
      current = []
    } else if (current.length > 0 || line.trim() !== '') {
      current.push(line)
    }
  }

  if (current.length > 0) {
    blocks.push(current.join('\n'))
  }
  if (blocks.length === 0) return { stable: [], tail: '' }
  return {
    stable: blocks.slice(0, -1),
    tail: blocks[blocks.length - 1]
  }
}

export function renderMarkdown(src: string, streaming = false): string {
  if (!src.trim()) return ''
  try {
    const input = streaming ? balanceCodeFences(src) : src
    return md.parse(input) as string
  } catch {
    return `<p>${esc(src)}</p>`
  }
}

const CURSOR_HTML = '<span class="stream-cursor" aria-hidden="true"></span>'

export function injectStreamCursor(html: string): string {
  if (!html) return CURSOR_HTML
  const re = /(<\/(?:p|li|h[1-6]|blockquote)>|<\/code><\/pre><\/div>)/g
  let lastMatch: RegExpExecArray | null = null
  let m: RegExpExecArray | null
  while ((m = re.exec(html)) !== null) {
    lastMatch = m
  }
  if (!lastMatch) return `${html}${CURSOR_HTML}`
  const idx = lastMatch.index
  return `${html.slice(0, idx)}${CURSOR_HTML}${html.slice(idx)}`
}
