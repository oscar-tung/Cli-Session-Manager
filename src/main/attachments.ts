import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ImageAttachment } from '../shared/types'

const DIR = join(
  tmpdir(),
  process.platform === 'win32'
    ? 'cli-session-manager-images'
    : `cli-session-manager-images-${typeof process.getuid === 'function' ? process.getuid() : 'user'}`
)
const EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp'
}
const DAY = 24 * 60 * 60 * 1000

/** 把圖片附件寫成暫存檔（給只吃檔案路徑的 CLI，例如 Codex），並順手清掉一天前的舊檔。 */
export async function saveImagesToTemp(images: ImageAttachment[]): Promise<string[]> {
  await fs.mkdir(DIR, { recursive: true, mode: 0o700 })
  await cleanup()
  const paths: string[] = []
  for (const img of images) {
    const ext = EXT[img.mimeType]
    if (!ext) continue
    const file = join(DIR, `${randomUUID()}.${ext}`)
    await fs.writeFile(file, Buffer.from(img.data, 'base64'))
    paths.push(file)
  }
  return paths
}

async function cleanup(): Promise<void> {
  try {
    const now = Date.now()
    for (const name of await fs.readdir(DIR)) {
      const file = join(DIR, name)
      const st = await fs.stat(file).catch(() => null)
      if (st && now - st.mtimeMs > DAY) await fs.rm(file, { force: true })
    }
  } catch {
    /* 清不掉就算了，下次再試 */
  }
}
