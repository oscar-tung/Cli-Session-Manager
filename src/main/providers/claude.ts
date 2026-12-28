import { promises as fs } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import type { ChatMessage, SessionInfo } from '../../shared/types'
import { claudeDir } from '../cliPaths'
import { summarizeToolArgs } from '../toolSummary'
import { oneLine, UUID } from '../validate'

const ROOT = join(claudeDir(), 'projects')
const HEAD_BYTES = 512 * 1024
const TAIL_BYTES = 128 * 1024

export async function listClaudeSessions(): Promise<SessionInfo[]> {
  let dirs: string[]
  try {
    dirs = await fs.readdir(ROOT)
  } catch {
    return []
  }
  const tasks: Promise<SessionInfo | null>[] = []
  const seenFiles = new Set<string>()
  for (const d of dirs) {
    const dir = join(ROOT, d)
    let files: string[]
    try {
      files = await fs.readdir(dir)
    } catch {
      continue
    }
    for (const f of files) {
      if (!f.endsWith('.jsonl')) continue
      const id = f.slice(0, -6)
      if (!UUID.test(id)) continue
      const file = join(dir, f)
      seenFiles.add(file)
      tasks.push(readSession(file, id).catch(() => null))
    }
  }
  for (const k of cache.keys()) {
    if (!seenFiles.has(k)) cache.delete(k)
  }
  const all = await Promise.all(tasks)
  return all
    .filter((s): s is SessionInfo => s !== null)
    .sort((a, b) => b.updatedAt - a.updatedAt)
}

async function readSession(file: string, id: string): Promise<SessionInfo | null> {
  const stat = await fs.stat(file)
  const hit = cache.get(file)
  if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit.info
  const info = await parseSession(file, id, stat)
  cache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, info })
  return info
}

const cache = new Map<string, { mtimeMs: number; size: number; info: SessionInfo | null }>()

async function parseSession(
  file: string,
  id: string,
  stat: { size: number; mtimeMs: number }
): Promise<SessionInfo | null> {
  const fh = await fs.open(file, 'r')
  let head = ''
  let tail = ''
  try {
    const headLen = Math.min(stat.size, HEAD_BYTES)
    const hb = Buffer.alloc(headLen)
    await fh.read(hb, 0, headLen, 0)
    head = hb.toString('utf8')
    if (stat.size > HEAD_BYTES) {
      const tailLen = Math.min(stat.size - HEAD_BYTES, TAIL_BYTES)
      const tb = Buffer.alloc(tailLen)
      await fh.read(tb, 0, tailLen, stat.size - tailLen)
      tail = tb.toString('utf8')
    }
  } finally {
    await fh.close()
  }

  let cwd: string | undefined
  let firstUser: string | undefined
  let explicitTitle: string | undefined

  const headTruncated = stat.size > HEAD_BYTES
  const scan = (text: string, isTail: boolean) => {
    const lines = text.split('\n')
    // 開頭：最後一行可能被截斷；結尾：第一行可能被截斷
    const from = isTail ? 1 : 0
    const to = isTail ? lines.length : lines.length - (headTruncated ? 1 : 0)
    for (let i = from; i < to; i++) {
      const line = lines[i].trim()
      if (!line) continue
      let o: any
      try {
        o = JSON.parse(line)
      } catch {
        continue
      }
      if (!cwd && typeof o.cwd === 'string') cwd = o.cwd
      const t = extractTitle(o)
      if (t) explicitTitle = t // 保留最新的
      if (!firstUser && o.type === 'user' && !o.isMeta && !o.isSidechain) {
        const txt = userText(o.message?.content)
        if (txt) firstUser = txt
      }
    }
  }
  scan(head, false)
  if (tail) scan(tail, true)

  if (!firstUser && !explicitTitle) return null // 空 session（尚無 prompt）

  return {
    id,
    provider: 'claude',
    title: oneLine(explicitTitle || firstUser || '(untitled)', 120),
    cwd,
    updatedAt: stat.mtimeMs,
    sizeBytes: stat.size
  }
}

function extractTitle(o: any): string | undefined {
  if (!o || typeof o.type !== 'string') return
  if (o.type === 'summary' && typeof o.summary === 'string') return o.summary
  if (!/title/i.test(o.type)) return
  for (const [k, v] of Object.entries(o)) {
    if (k !== 'type' && /title/i.test(k) && typeof v === 'string' && v.trim()) return v
  }
}

function userText(content: unknown): string | undefined {
  let text: string | undefined
  if (typeof content === 'string') text = content
  else if (Array.isArray(content)) {
    const part = content.find((p: any) => p?.type === 'text' && typeof p.text === 'string')
    text = (part as any)?.text
  }
  if (!text) return
  text = text.trim()
  if (!text || text.startsWith('<') || text.startsWith('Caveat:')) return
  return text
}

export async function deleteClaudeSession(id: string): Promise<void> {
  if (!UUID.test(id)) throw new Error('Invalid session id')
  const dirs = await fs.readdir(ROOT)
  for (const d of dirs) {
    const file = resolve(ROOT, d, `${id}.jsonl`)
    if (!file.startsWith(resolve(ROOT) + sep)) continue
    try {
      await fs.access(file)
    } catch {
      continue
    }
    await fs.rm(file, { force: true })
    cache.delete(file)
    // 附屬資料夾（subagent 對話紀錄 / 工具結果），若存在
    await fs.rm(resolve(ROOT, d, id), { recursive: true, force: true })
    return
  }
  throw new Error('Session file not found')
}

export async function loadClaudeTranscript(
  id: string
): Promise<{ messages: ChatMessage[]; cwd?: string }> {
  let dirs: string[]
  try {
    dirs = await fs.readdir(ROOT)
  } catch {
    return { messages: [] }
  }
  let targetFile: string | null = null
  for (const d of dirs) {
    const f = resolve(ROOT, d, `${id}.jsonl`)
    if (!f.startsWith(resolve(ROOT) + sep)) continue
    try {
      await fs.access(f)
      targetFile = f
      break
    } catch {
      /* 繼續 */
    }
  }
  if (!targetFile) return { messages: [] }

  const raw = await fs.readFile(targetFile, 'utf8')
  const messages: ChatMessage[] = []
  const msgByApiId = new Map<string, ChatMessage>()
  let cwd: string | undefined

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let o: any
    try {
      o = JSON.parse(trimmed)
    } catch {
      continue
    }
    if (!cwd && typeof o.cwd === 'string') cwd = o.cwd
    if (o.isSidechain || o.isMeta) continue

    // CLI 本機執行的指令（/usage、/context…）的輸出
    if (o.type === 'system' && o.subtype === 'local_command' && typeof o.content === 'string') {
      const out = o.content.match(/<local-command-stdout>([\s\S]*?)<\/local-command-stdout>/)?.[1]?.trim()
      if (out) {
        messages.push({
          id: o.uuid || `l-${messages.length}`,
          role: 'assistant',
          text: out,
          timestamp: o.timestamp ? new Date(o.timestamp).getTime() : undefined,
          tools: []
        })
      }
      continue
    }

    if (o.type === 'user' && o.message?.role === 'user') {
      const content = o.message.content
      // 略過純 tool_result 的使用者回合（改為把對應的工具呼叫標記為完成）
      if (Array.isArray(content) && content.every((p: any) => p?.type === 'tool_result')) {
        for (const p of content) {
          markToolStatus(messages, p.tool_use_id, Boolean(p.is_error))
        }
        continue
      }
      const txt = extractClaudeUserText(content)
      const imageCount = Array.isArray(content) ? content.filter((p: any) => p?.type === 'image').length : 0
      if (!txt && !imageCount) continue
      messages.push({
        id: o.uuid || `u-${messages.length}`,
        checkpointId: typeof o.uuid === 'string' && UUID.test(o.uuid) ? o.uuid : undefined,
        role: 'user',
        text: txt ?? '',
        imageCount: imageCount || undefined,
        timestamp: o.timestamp ? new Date(o.timestamp).getTime() : undefined
      })
    } else if (o.type === 'assistant' && o.message?.role === 'assistant') {
      const apiId: string = o.message.id || o.uuid || `a-${messages.length}`
      const lineCheckpoint = typeof o.uuid === 'string' && UUID.test(o.uuid) ? o.uuid : undefined
      let entry = msgByApiId.get(apiId)
      if (!entry) {
        entry = {
          id: apiId,
          checkpointId: lineCheckpoint,
          role: 'assistant',
          text: '',
          model: o.message.model,
          timestamp: o.timestamp ? new Date(o.timestamp).getTime() : undefined,
          tools: []
        }
        msgByApiId.set(apiId, entry)
        messages.push(entry)
      } else if (lineCheckpoint) {
        entry.checkpointId = lineCheckpoint
      }
      const parts = Array.isArray(o.message.content) ? o.message.content : []
      for (const p of parts) {
        if (!p) continue
        if (p.type === 'text' && typeof p.text === 'string' && p.text) {
          // Claude JSONL 會把每個 content block 記錄在各自的 assistant 行，彼此共用 message.id
          if (!entry.text) entry.text = p.text
          else if (!entry.text.endsWith(p.text)) entry.text += (entry.text ? '\n\n' : '') + p.text
        } else if (p.type === 'thinking' && typeof p.thinking === 'string' && p.thinking.trim()) {
          entry.thinking = (entry.thinking ? entry.thinking + '\n' : '') + p.thinking.trim()
        } else if (p.type === 'tool_use' && typeof p.name === 'string') {
          const tid = p.id || `${p.name}-${entry.tools!.length}`
          if (!entry.tools!.some((t) => t.id === tid)) {
            entry.tools!.push({
              id: tid,
              name: p.name,
              summary: summarizeToolArgs(p.input),
              status: 'done'
            })
          }
        }
      }
    }
  }

  const cleaned = messages.filter((m) => m.role === 'user' || m.text.trim() || (m.tools && m.tools.length > 0))
  return { messages: cleaned, cwd }
}

function extractClaudeUserText(content: unknown): string | undefined {
  let text = ''
  if (typeof content === 'string') {
    text = content
  } else if (Array.isArray(content)) {
    const texts = content
      .filter((p: any) => p?.type === 'text' && typeof p.text === 'string')
      .map((p: any) => p.text)
    text = texts.join('\n')
  }
  text = text.trim()
  if (!text || text.startsWith('<local-command') || text.startsWith('<command-name>') || text.startsWith('Caveat:')) {
    // 若被包在 `<command-name>/foo</command-name>` 中，取出 slash 指令
    const cmdMatch = text.match(/<command-name>([^<]+)<\/command-name>/)
    const argsMatch = text.match(/<command-args>([\s\S]*?)<\/command-args>/)
    if (cmdMatch) {
      return `${cmdMatch[1].trim()} ${(argsMatch?.[1] ?? '').trim()}`.trim()
    }
    return undefined
  }
  return text
}

function markToolStatus(messages: ChatMessage[], toolId: string | undefined, isError: boolean) {
  if (!toolId) return
  for (let i = messages.length - 1; i >= 0; i--) {
    const tools = messages[i].tools
    if (!tools) continue
    const hit = tools.find((t) => t.id === toolId)
    if (hit) {
      hit.status = isError ? 'error' : 'done'
      return
    }
  }
}
