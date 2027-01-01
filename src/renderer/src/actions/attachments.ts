/** 輸入框的圖片附件：貼上或拖放圖片時加入，送出時隨訊息帶走。 */
import { filePathKey } from '../../../shared/fileRefs'
import { api } from '../lib/api'
import { composerElement } from '../lib/composer'
import { quotePath } from '../lib/util'
import { getState, selectActiveChat, setDraft, showToast, updateChat } from '../store'
import { t } from '../../../shared/i18n'

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
/** Claude API 單張圖片上限約 5 MB。 */
const MAX_BYTES = 5 * 1024 * 1024
const MAX_COUNT = 10
const MAX_FILES = 20

export function isImageFile(f: File): boolean {
  return IMAGE_TYPES.has(f.type)
}

function readAsDataUrl(f: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result))
    r.onerror = () => reject(r.error)
    r.readAsDataURL(f)
  })
}

/** 把圖片檔加入對話的附件列；回傳實際加入的張數。 */
export async function addImageFiles(key: string, files: File[]): Promise<number> {
  const images = files.filter(isImageFile)
  const tooBig = images.filter((f) => f.size > MAX_BYTES)
  if (tooBig.length) showToast(t('圖片超過 5 MB，已略過 {0} 張', tooBig.length), true)
  const urls: string[] = []
  for (const f of images) {
    if (f.size > MAX_BYTES) continue
    try {
      urls.push(await readAsDataUrl(f))
    } catch {
      /* 讀不到就略過 */
    }
  }
  if (!urls.length) return 0
  let added = 0
  updateChat(key, (c) => {
    const room = MAX_COUNT - c.attachments.length
    added = Math.max(0, Math.min(room, urls.length))
    c.attachments.push(...urls.slice(0, added))
  })
  if (added < urls.length) showToast(t('一次最多附加 {0} 張圖片', MAX_COUNT), true)
  return added
}

export function removeAttachment(key: string, index: number): void {
  updateChat(key, (c) => {
    c.attachments.splice(index, 1)
  })
}

/** 把拖放的一般檔案路徑加入輸入框的檔案附件列；回傳實際加入的個數。 */
export function addFileAttachments(key: string, files: File[]): number {
  const paths = files.map((f) => api.getPathForFile(f)).filter(Boolean)
  if (!paths.length) return 0
  let added = 0
  updateChat(key, (c) => {
    const seen = new Set(c.fileAttachments.map(filePathKey))
    for (const p of paths) {
      if (c.fileAttachments.length >= MAX_FILES) break
      const pk = filePathKey(p)
      if (seen.has(pk)) continue
      seen.add(pk)
      c.fileAttachments.push(p)
      added++
    }
  })
  return added
}

export function removeFileAttachment(key: string, index: number): void {
  updateChat(key, (c) => {
    c.fileAttachments.splice(index, 1)
  })
}

/** 在輸入框游標處插入拖放檔案的路徑（需要時加上引號）。 */
export function insertDroppedPaths(files: File[]): void {
  const c = selectActiveChat(getState())
  if (!c) return
  const paths = files.map((f) => api.getPathForFile(f)).filter(Boolean).map(quotePath)
  if (!paths.length) return
  const inserted = paths.join(' ') + ' '
  const el = composerElement()
  const start = el?.selectionStart ?? c.draft.length
  const end = el?.selectionEnd ?? c.draft.length
  setDraft(c.key, c.draft.slice(0, start) + inserted + c.draft.slice(end))
  const caret = start + inserted.length
  requestAnimationFrame(() => {
    el?.focus()
    el?.setSelectionRange(caret, caret)
  })
}
