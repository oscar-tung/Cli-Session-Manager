/** `@` 檔案提及：輸入 `@` 後列出工作目錄的檔案，選取後插入相對路徑。 */
import { api } from '../lib/api'
import { composerElement } from '../lib/composer'
import { isScratch } from '../lib/util'
import { getChat, getState, mutate, setDraft } from '../store'

/** 游標前面的 `@關鍵字`（`@` 前必須是開頭或空白）。 */
const MENTION_RE = /(^|\s)@([^\s@"]*)$/

let timer: ReturnType<typeof setTimeout> | undefined
let seq = 0

export function closeMention(): void {
  if (timer) clearTimeout(timer)
  if (getState().mention) {
    mutate((s) => {
      s.mention = null
    })
  }
}

/** 輸入框內容或游標改變時呼叫：判斷是否正在輸入 `@` 提及並搜尋檔案。 */
export function updateMention(key: string, value: string, caret: number): void {
  const c = getChat(key)
  const m = value.slice(0, caret).match(MENTION_RE)
  if (!c?.cwd || isScratch(c.cwd) || !m || value.startsWith('/')) {
    closeMention()
    return
  }
  const query = m[2]
  const start = caret - query.length - 1
  const prev = getState().mention
  mutate((s) => {
    s.mention = {
      key,
      start,
      query,
      // 搜尋結果回來前先保留上一次的清單，避免選單閃爍
      items: prev?.key === key ? prev.items : [],
      index: 0
    }
  })
  if (timer) clearTimeout(timer)
  const mySeq = ++seq
  const cwd = c.cwd
  timer = setTimeout(async () => {
    let items: string[] = []
    try {
      items = await api.searchFiles(cwd, query)
    } catch {
      /* 搜尋失敗就不顯示 */
    }
    if (mySeq !== seq) return
    mutate((s) => {
      if (s.mention?.key === key && s.mention.query === query) {
        s.mention.items = items
        s.mention.index = 0
      }
    })
  }, 80)
}

export function moveMention(delta: number): void {
  mutate((s) => {
    const m = s.mention
    if (!m || !m.items.length) return
    m.index = (m.index + delta + m.items.length) % m.items.length
  })
}

/** 用選取的路徑取代 `@關鍵字`；資料夾會保持選單開啟，方便繼續往下找。 */
export function applyMention(path: string): void {
  const m = getState().mention
  const c = m && getChat(m.key)
  if (!m || !c) return
  const isDir = path.endsWith('/')
  const token = /\s/.test(path) ? `@"${path}"` : `@${path}`
  const before = c.draft.slice(0, m.start)
  const after = c.draft.slice(m.start + 1 + m.query.length)
  // 檔案後面補一個空白（原本就有空白時不重複）
  const insert = isDir || after.startsWith(' ') ? token : `${token} `
  setDraft(c.key, before + insert + after)
  const caret = before.length + insert.length + (!isDir && after.startsWith(' ') ? 1 : 0)
  requestAnimationFrame(() => {
    const el = composerElement()
    el?.focus()
    el?.setSelectionRange(caret, caret)
  })
  if (isDir && !/\s/.test(path)) updateMention(c.key, before + insert + after, caret)
  else closeMention()
}
