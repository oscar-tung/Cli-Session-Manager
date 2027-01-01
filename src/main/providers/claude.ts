import { promises as fs } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { extractLeadingFileRefs } from '../../shared/fileRefs'
import { t } from '../../shared/i18n'
import type { ChatMessage, SessionInfo } from '../../shared/types'
import { claudeDesktopSessionRoots, claudeDir } from '../cliPaths'
import { summarizeToolArgs } from '../toolSummary'
import { oneLine, UUID } from '../validate'

const ROOT = join(claudeDir(), 'projects')
const FAST_HEAD_BYTES = 32 * 1024
const HEAD_BYTES = 512 * 1024
const TAIL_BYTES = 64 * 1024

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
  let cwd: string | undefined
  let firstUser: string | undefined
  let explicitTitle: string | undefined

  const scan = (text: string, isTail: boolean, truncated: boolean) => {
    const lines = text.split('\n')
    // 開頭：最後一行可能被截斷；結尾：第一行可能被截斷
    const from = isTail ? 1 : 0
    const to = isTail ? lines.length : lines.length - (truncated ? 1 : 0)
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
      if (!firstUser && o.type === 'user' && !o.isMeta && !o.isSidechain && !o.isCompactSummary && !o.isVisibleInTranscriptOnly) {
        const txt = userText(o.message?.content)
        if (txt) firstUser = txt
      }
    }
  }

  const fh = await fs.open(file, 'r')
  try {
    // 先讀前 32 KB，找不到資料夾或首則訊息時才擴大讀到 512 KB
    let scannedHeadBytes = Math.min(stat.size, FAST_HEAD_BYTES)
    const fastBuf = Buffer.alloc(scannedHeadBytes)
    await fh.read(fastBuf, 0, scannedHeadBytes, 0)
    scan(fastBuf.toString('utf8'), false, stat.size > scannedHeadBytes)

    if (stat.size > FAST_HEAD_BYTES && (!cwd || !firstUser)) {
      cwd = undefined
      firstUser = undefined
      explicitTitle = undefined
      scannedHeadBytes = Math.min(stat.size, HEAD_BYTES)
      const fullBuf = Buffer.alloc(scannedHeadBytes)
      await fh.read(fullBuf, 0, scannedHeadBytes, 0)
      scan(fullBuf.toString('utf8'), false, stat.size > scannedHeadBytes)
    }

    if (stat.size > scannedHeadBytes) {
      const tailStart = Math.max(scannedHeadBytes - 256, stat.size - TAIL_BYTES)
      const tailLen = stat.size - tailStart
      const tb = Buffer.alloc(tailLen)
      await fh.read(tb, 0, tailLen, tailStart)
      scan(tb.toString('utf8'), tailStart > 0, false)
    }
  } finally {
    await fh.close()
  }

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

function stripPastedContentTags(text: string): string {
  return text.replace(/<pasted_content(?:\s+[^>]*)?>\r?\n?([\s\S]*?)\r?\n?<\/pasted_content(?:\s+[^>]*)?>/g, '$1')
}

function stripSystemReminders(text: string): string {
  return text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>\s*/g, '')
}

function userText(content: unknown): string | undefined {
  const text = stripPastedContentTags(stripSystemReminders(rawClaudeUserText(content))).trim()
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
    // 附屬資料夾（subagent 對話紀錄 / 工具結果）與桌面端釋放標記，若存在
    await fs.rm(resolve(ROOT, d, id), { recursive: true, force: true })
    await fs.rm(resolve(ROOT, d, `${id}.desktop-released.json`), { force: true })
    await removeClaudeDesktopSession(id)
    return
  }
  throw new Error('Session file not found')
}

/**
 * 同步清理 Claude 桌面端的本機 session 索引（`local_*.json`、`waiting-input` 與寫入 `deleted_<id>`），
 * 避免刪除 `.jsonl` 後桌面端側欄仍殘留項目。此步驟為 best-effort，失敗不影響主刪除流程。
 */
export async function removeClaudeDesktopSession(
  cliSessionId: string,
  roots: string[] = claudeDesktopSessionRoots()
): Promise<void> {
  for (const root of roots) {
    let accountDirs
    try {
      accountDirs = await fs.readdir(root, { withFileTypes: true })
    } catch {
      continue
    }
    for (const acc of accountDirs) {
      if (!acc.isDirectory()) continue
      const accPath = join(root, acc.name)
      let orgDirs
      try {
        orgDirs = await fs.readdir(accPath, { withFileTypes: true })
      } catch {
        continue
      }
      for (const org of orgDirs) {
        if (!org.isDirectory()) continue
        const orgPath = join(accPath, org.name)
        let files: string[]
        try {
          files = await fs.readdir(orgPath)
        } catch {
          continue
        }
        for (const f of files) {
          if (!/^local_.+\.json$/i.test(f)) continue
          const filePath = join(orgPath, f)
          try {
            const raw = await fs.readFile(filePath, 'utf8')
            if (!raw.includes(cliSessionId)) continue
            const obj = JSON.parse(raw)
            if (obj?.cliSessionId !== cliSessionId) continue
            await fs.rm(filePath, { force: true })
            if (typeof obj.sessionId === 'string' && /^local_[0-9a-f-]{36}$/i.test(obj.sessionId)) {
              const wiDir = join(orgPath, 'waiting-input')
              await fs.rm(join(wiDir, obj.sessionId), { force: true }).catch(() => {})
              await fs.rm(join(wiDir, `${obj.sessionId}.json`), { force: true }).catch(() => {})
            }
            await fs.writeFile(join(orgPath, `deleted_${cliSessionId}`), String(Date.now()), 'utf8')
          } catch {
            /* 單一檔案失敗不中斷其餘清理 */
          }
        }
      }
    }
  }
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
  const userByUuid = new Map<string, ChatMessage>()
  let cwd: string | undefined

  const appendUserFile = (msg: ChatMessage, filePath: string) => {
    const clean = filePath.trim()
    if (!clean) return
    if (!msg.files) msg.files = []
    const lower = clean.toLowerCase()
    if (!msg.files.some((x) => x.toLowerCase() === lower)) {
      msg.files.push(clean)
    }
  }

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
    if (o.isSidechain || o.isMeta || o.isCompactSummary || o.isVisibleInTranscriptOnly) continue

    if (o.type === 'attachment' && o.attachment?.type === 'file' && typeof o.attachment?.filename === 'string') {
      const parentMsg = typeof o.parentUuid === 'string' ? userByUuid.get(o.parentUuid) : undefined
      if (parentMsg) appendUserFile(parentMsg, o.attachment.filename)
      continue
    }

    const ts = o.timestamp ? new Date(o.timestamp).getTime() : undefined

    // CLI 本機執行的指令（/usage、/context…）與對話壓縮／系統通知
    if (o.type === 'system') {
      if (o.subtype === 'local_command' && typeof o.content === 'string') {
        const out = o.content.match(/<local-command-stdout>([\s\S]*?)<\/local-command-stdout>/)?.[1]?.trim()
        if (out) {
          messages.push({
            id: o.uuid || `l-${messages.length}`,
            role: 'assistant',
            text: out,
            timestamp: ts,
            tools: []
          })
        }
      } else if (o.subtype === 'compact_boundary') {
        const content = typeof o.content === 'string' ? o.content.trim() : ''
        messages.push({
          id: o.uuid || `sys-${messages.length}`,
          role: 'system',
          text: content === 'Conversation compacted' || !content ? t('對話已壓縮') : content,
          timestamp: ts
        })
      } else if (o.subtype === 'informational' && typeof o.content === 'string' && o.content.trim()) {
        messages.push({
          id: o.uuid || `sys-${messages.length}`,
          role: 'system',
          text: o.content.trim(),
          timestamp: ts
        })
      }
      continue
    }

    if (o.type === 'user' && o.message?.role === 'user') {
      const content = o.message.content
      if (Array.isArray(content)) {
        for (const p of content) {
          if (p?.type === 'tool_result' && p.tool_use_id) {
            markToolStatus(messages, p.tool_use_id, Boolean(p.is_error))
          }
        }
        // 略過純 tool_result 的使用者回合
        if (content.every((p: any) => p?.type === 'tool_result')) continue
      }
      const rawText = stripSystemReminders(rawClaudeUserText(content)).trim()
      if (rawText.startsWith('<task-notification>')) {
        const summary = rawText.match(/<summary>([\s\S]*?)<\/summary>/)?.[1]?.trim()
        if (summary) {
          messages.push({
            id: o.uuid || `sys-${messages.length}`,
            role: 'system',
            text: summary,
            timestamp: ts
          })
        }
        continue
      }
      if (rawText.startsWith('<local-command-stdout>')) {
        const out = rawText.match(/<local-command-stdout>([\s\S]*?)<\/local-command-stdout>/)?.[1]?.trim()
        if (out) {
          messages.push({
            id: o.uuid || `sys-${messages.length}`,
            role: 'system',
            text: out,
            timestamp: ts
          })
        }
        continue
      }
      const txt = extractClaudeUserText(content)
      const parsed = txt ? extractLeadingFileRefs(txt) : { files: [], text: '' }
      const imageCount = Array.isArray(content) ? content.filter((p: any) => p?.type === 'image').length : 0
      if (!parsed.text && parsed.files.length === 0 && !imageCount) continue
      const userMsg: ChatMessage = {
        id: o.uuid || `u-${messages.length}`,
        checkpointId: typeof o.uuid === 'string' && UUID.test(o.uuid) ? o.uuid : undefined,
        role: 'user',
        text: parsed.text,
        files: parsed.files.length ? parsed.files : undefined,
        imageCount: imageCount || undefined,
        timestamp: ts
      }
      messages.push(userMsg)
      if (typeof o.uuid === 'string') userByUuid.set(o.uuid, userMsg)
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

  const cleaned = messages.filter(
    (m) => m.role === 'user' || m.text.trim() || (m.files && m.files.length > 0) || (m.tools && m.tools.length > 0)
  )
  return { messages: cleaned, cwd }
}

function rawClaudeUserText(content: unknown): string {
  if (typeof content === 'string') return content.trim()
  if (Array.isArray(content)) {
    return content
      .filter((p: any) => p?.type === 'text' && typeof p.text === 'string')
      .map((p: any) => p.text)
      .join('\n')
      .trim()
  }
  return ''
}

function extractClaudeUserText(content: unknown): string | undefined {
  const text = stripSystemReminders(rawClaudeUserText(content)).trim()
  if (
    !text ||
    text.startsWith('<local-command') ||
    text.startsWith('<command-name>') ||
    text.startsWith('<system-reminder>') ||
    text.startsWith('Caveat:')
  ) {
    // 若被包在 `<command-name>/foo</command-name>` 中，取出 slash 指令
    const cmdMatch = text.match(/<command-name>([^<]+)<\/command-name>/)
    const argsMatch = text.match(/<command-args>([\s\S]*?)<\/command-args>/)
    if (cmdMatch) {
      return `${cmdMatch[1].trim()} ${(argsMatch?.[1] ?? '').trim()}`.trim()
    }
    return undefined
  }
  return stripPastedContentTags(text).trim() || undefined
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
