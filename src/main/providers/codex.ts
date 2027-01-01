import { existsSync, promises as fs } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { ChatMessage, SessionInfo } from '../../shared/types'
import { extractLeadingFileRefs } from '../../shared/fileRefs'
import { codexHome } from '../cliPaths'
import { summarizeToolArgs } from '../toolSummary'
import { oneLine, UUID } from '../validate'

const UUID_TAIL = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i
const FAST_HEAD_BYTES = 32 * 1024
const HEAD_BYTES = 512 * 1024

function sessionsRoot(): string {
  return join(codexHome(), 'sessions')
}

const cache = new Map<string, { mtimeMs: number; size: number; info: SessionInfo | null }>()
/** id -> 絕對檔案路徑，用於快速刪除 */
const fileIndex = new Map<string, string>()

async function collectJsonl(dir: string, out: string[]): Promise<void> {
  let entries
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) {
    const full = join(dir, e.name)
    if (e.isDirectory()) {
      await collectJsonl(full, out)
    } else if (e.isFile() && e.name.endsWith('.jsonl')) {
      out.push(full)
    }
  }
}

export async function listCodexSessions(): Promise<SessionInfo[]> {
  const root = sessionsRoot()
  const files: string[] = []
  await collectJsonl(root, files)
  const seenFiles = new Set(files)
  for (const k of cache.keys()) {
    if (!seenFiles.has(k)) cache.delete(k)
  }
  for (const [id, f] of fileIndex.entries()) {
    if (!seenFiles.has(f)) fileIndex.delete(id)
  }
  if (files.length === 0) return []

  const results = await Promise.all(files.map((f) => readSession(f).catch(() => null)))
  return results
    .filter((s): s is SessionInfo => s !== null)
    .sort((a, b) => b.updatedAt - a.updatedAt)
}

async function readSession(file: string): Promise<SessionInfo | null> {
  const stat = await fs.stat(file)
  const hit = cache.get(file)
  if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) {
    if (hit.info) fileIndex.set(hit.info.id, file)
    return hit.info
  }
  const info = await parseSession(file, stat)
  cache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, info })
  if (info) fileIndex.set(info.id, file)
  return info
}

async function parseSession(
  file: string,
  stat: { size: number; mtimeMs: number }
): Promise<SessionInfo | null> {
  let id = UUID_TAIL.exec(file)?.[1]
  let cwd: string | undefined
  let firstUser: string | undefined

  const scanHead = (head: string, truncated: boolean) => {
    const lines = head.split('\n')
    const limit = truncated ? lines.length - 1 : lines.length
    for (let i = 0; i < limit; i++) {
      const line = lines[i].trim()
      if (!line) continue
      let o: any
      try {
        o = JSON.parse(line)
      } catch {
        continue
      }
      if (o.type === 'session_meta' && o.payload) {
        if (typeof o.payload.id === 'string' && UUID.test(o.payload.id)) id = o.payload.id
        if (!cwd && typeof o.payload.cwd === 'string') cwd = o.payload.cwd
      } else if (o.type === 'turn_context' && o.payload) {
        if (!cwd && typeof o.payload.cwd === 'string') cwd = o.payload.cwd
      } else if (!firstUser && o.type === 'event_msg' && o.payload?.type === 'user_message') {
        const txt = cleanUserText(o.payload.message ?? o.payload.text)
        if (txt) firstUser = txt
      } else if (
        !firstUser &&
        o.type === 'response_item' &&
        o.payload?.type === 'message' &&
        o.payload?.role === 'user'
      ) {
        const txt = extractContentText(o.payload.content)
        if (txt) firstUser = txt
      }
      if (id && cwd && firstUser) break
    }
  }

  const fh = await fs.open(file, 'r')
  try {
    const fastLen = Math.min(stat.size, FAST_HEAD_BYTES)
    const fastBuf = Buffer.alloc(fastLen)
    await fh.read(fastBuf, 0, fastLen, 0)
    scanHead(fastBuf.toString('utf8'), stat.size > fastLen)

    if (stat.size > FAST_HEAD_BYTES && (!id || !cwd || !firstUser)) {
      id = UUID_TAIL.exec(file)?.[1]
      cwd = undefined
      firstUser = undefined
      const fullLen = Math.min(stat.size, HEAD_BYTES)
      const fullBuf = Buffer.alloc(fullLen)
      await fh.read(fullBuf, 0, fullLen, 0)
      scanHead(fullBuf.toString('utf8'), stat.size > fullLen)
    }
  } finally {
    await fh.close()
  }

  if (!id) return null
  return {
    id,
    provider: 'codex',
    title: oneLine(firstUser || '(untitled)', 120),
    cwd,
    updatedAt: stat.mtimeMs,
    sizeBytes: stat.size
  }
}

function extractContentText(content: unknown): string | undefined {
  if (typeof content === 'string') return cleanUserText(content)
  if (!Array.isArray(content)) return
  for (const part of content) {
    if (part && (part.type === 'input_text' || part.type === 'text') && typeof part.text === 'string') {
      const txt = cleanUserText(part.text)
      if (txt) return txt
    }
  }
}

function cleanUserText(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return
  const t = raw.trim()
  if (
    !t ||
    t.startsWith('<environment_context') ||
    t.startsWith('<INSTRUCTIONS') ||
    t.startsWith('<user_instructions') ||
    t.startsWith('# AGENTS.md')
  ) {
    return
  }
  return t
}

export async function deleteCodexSession(id: string): Promise<void> {
  if (!UUID.test(id)) throw new Error('Invalid session id')
  const root = resolve(sessionsRoot())
  let target = fileIndex.get(id)
  if (!target) {
    const files: string[] = []
    await collectJsonl(root, files)
    target = files.find((f) => f.toLowerCase().endsWith(`${id.toLowerCase()}.jsonl`))
  }
  if (!target) throw new Error('Session file not found')
  const resolved = resolve(target)
  if (!resolved.startsWith(root + sep)) throw new Error('Invalid session path')
  await fs.rm(resolved, { force: true })
  cache.delete(resolved)
  fileIndex.delete(id)
  await removeCodexStateThread(id)
}

/**
 * 同步清理 Codex SQLite 索引（`~/.codex/state_*.sqlite` 的 `threads` 等資料表），
 * 避免刪除 `.jsonl` 後 Codex 桌面端／IDE 仍顯示該對話。此步驟為 best-effort，失敗不影響主刪除流程。
 */
async function removeCodexStateThread(id: string): Promise<void> {
  const home = codexHome()
  let entries: string[]
  try {
    entries = await fs.readdir(home)
  } catch {
    return
  }
  for (const name of entries) {
    if (!/^state_\d+\.sqlite$/.test(name)) continue
    const dbPath = join(home, name)
    if (!existsSync(dbPath)) continue
    let db: DatabaseSync | undefined
    try {
      db = new DatabaseSync(dbPath)
      db.exec('PRAGMA busy_timeout = 2000')
      db.exec('PRAGMA foreign_keys = ON')
      db.prepare('DELETE FROM threads WHERE id = ?').run(id)
      try {
        db.prepare('DELETE FROM thread_read_receipts WHERE thread_id = ?').run(id)
      } catch {
        /* 忽略資料表不存在或鎖定 */
      }
      try {
        db.prepare('DELETE FROM thread_spawn_edges WHERE parent_thread_id = ? OR child_thread_id = ?').run(id, id)
      } catch {
        /* 忽略資料表不存在或鎖定 */
      }
    } catch {
      /* 失敗不影響主刪除流程 */
    } finally {
      try {
        db?.close()
      } catch {
        /* 忽略 */
      }
    }
  }
}

export async function loadCodexTranscript(
  id: string
): Promise<{ messages: ChatMessage[]; cwd?: string }> {
  const files: string[] = []
  await collectJsonl(sessionsRoot(), files)
  const target = files.find((f) => f.toLowerCase().endsWith(`${id.toLowerCase()}.jsonl`))
  if (!target) return { messages: [] }

  const raw = await fs.readFile(target, 'utf8')
  const entries: any[] = []
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      entries.push(JSON.parse(trimmed))
    } catch {
      /* 忽略無法解析的行 */
    }
  }

  // 逐筆配對去重：舊版會同時寫出 event_msg 與 response_item，跨版本升級的對話則前半是 event_msg、後半只有 response_item
  const pendingEventUser = new Map<string, number>()
  const pendingEventAgent = new Map<string, number>()
  const incCount = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1)
  const consumeCount = (map: Map<string, number>, key: string): boolean => {
    const n = map.get(key) ?? 0
    if (n <= 0) return false
    if (n === 1) map.delete(key)
    else map.set(key, n - 1)
    return true
  }

  const messages: ChatMessage[] = []
  let cwd: string | undefined
  let currentAssistant: ChatMessage | null = null

  const pushUser = (rawText: string, imageCount: number, ts?: number) => {
    const parsed = rawText ? extractLeadingFileRefs(rawText) : { files: [], text: '' }
    if (!parsed.text && parsed.files.length === 0 && !imageCount) return
    currentAssistant = null
    messages.push({
      id: `cx-u-${messages.length}`,
      role: 'user',
      text: parsed.text,
      files: parsed.files.length > 0 ? parsed.files : undefined,
      imageCount: imageCount || undefined,
      timestamp: ts
    })
  }

  for (const o of entries) {
    const ts = o.timestamp ? new Date(o.timestamp).getTime() : undefined
    if ((o.type === 'session_meta' || o.type === 'turn_context') && o.payload?.cwd && !cwd) {
      cwd = o.payload.cwd
    } else if (o.type === 'event_msg' && o.payload?.type === 'user_message') {
      const txt = (o.payload.message ?? o.payload.text ?? '').trim()
      const imageCount =
        (Array.isArray(o.payload.images) ? o.payload.images.length : 0) +
        (Array.isArray(o.payload.local_images) ? o.payload.local_images.length : 0)
      if (!txt && !imageCount) continue
      if (txt) incCount(pendingEventUser, txt)
      pushUser(txt, imageCount, ts)
    } else if (o.type === 'response_item' && o.payload?.type === 'message' && o.payload?.role === 'user') {
      const parts = Array.isArray(o.payload.content) ? o.payload.content : []
      const texts: string[] = []
      let imageCount = 0
      for (const part of parts) {
        if (!part) continue
        if ((part.type === 'input_text' || part.type === 'text') && typeof part.text === 'string') {
          const cleaned = cleanUserText(part.text)
          if (cleaned) texts.push(cleaned)
        } else if (part.type === 'input_image' || part.type === 'image') {
          imageCount++
        }
      }
      const txt = texts.join('\n').trim()
      if (txt && consumeCount(pendingEventUser, txt)) continue
      pushUser(txt, imageCount, ts)
    } else if (o.type === 'event_msg' && o.payload?.type === 'agent_message') {
      const txt = (o.payload.message ?? o.payload.text ?? '').trim()
      if (!txt) continue
      incCount(pendingEventAgent, txt)
      if (!currentAssistant) {
        currentAssistant = { id: `cx-a-${messages.length}`, role: 'assistant', text: txt, timestamp: ts, tools: [] }
        messages.push(currentAssistant)
      } else {
        currentAssistant.text += (currentAssistant.text ? '\n\n' : '') + txt
      }
    } else if (
      o.type === 'response_item' &&
      o.payload?.type === 'message' &&
      o.payload?.role === 'assistant'
    ) {
      const parts = Array.isArray(o.payload.content) ? o.payload.content : []
      const txt = parts
        .filter((part: any) => part && (part.type === 'output_text' || part.type === 'text') && typeof part.text === 'string')
        .map((part: any) => part.text.trim())
        .filter(Boolean)
        .join('\n\n')
      if (!txt || consumeCount(pendingEventAgent, txt)) continue
      if (!currentAssistant) {
        currentAssistant = { id: `cx-a-${messages.length}`, role: 'assistant', text: txt, timestamp: ts, tools: [] }
        messages.push(currentAssistant)
      } else {
        currentAssistant.text += (currentAssistant.text ? '\n\n' : '') + txt
      }
    } else if (o.type === 'response_item' && o.payload?.type === 'function_call') {
      if (currentAssistant?.text.trim()) currentAssistant = null
      if (!currentAssistant) {
        currentAssistant = { id: `cx-a-${messages.length}`, role: 'assistant', text: '', timestamp: ts, tools: [] }
        messages.push(currentAssistant)
      }
      currentAssistant.tools!.push({
        id: o.payload.call_id || `tc-${currentAssistant.tools!.length}`,
        name: o.payload.name || 'tool',
        summary: summarizeToolArgs(o.payload.arguments),
        status: 'done'
      })
    }
  }

  return {
    messages: messages.filter((m) => m.role === 'user' || m.text.trim() || (m.tools && m.tools.length > 0)),
    cwd
  }
}
