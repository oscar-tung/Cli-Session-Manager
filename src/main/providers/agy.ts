import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import type { ChatMessage, SessionInfo, ToolCallItem } from '../../shared/types'
import { extractLeadingFileRefs } from '../../shared/fileRefs'
import { resolveCliBinary } from '../cliDetect'
import { agyDir } from '../cliPaths'
import { execFileWithKillTree } from '../procUtil'
import { getShellEnv } from '../shellEnv'
import { summarizeToolArgs } from '../toolSummary'
import { UUID } from '../validate'
import { t } from '../../shared/i18n'

const ROW =
  /^([0-9a-f-]{36})\s+([\d.]+)\s*([KMGT]?B)\s+(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?)\s+(\S+)\s*(.*)$/i
const UNIT: Record<string, number> = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4 }

async function runAgy(args: string[]): Promise<string | null> {
  const env = await getShellEnv()
  const resolved = resolveCliBinary('agy', env)
  if (!resolved) return null
  const { code, stdout, stderr } = await execFileWithKillTree(resolved.file, [...resolved.prefixArgs, ...args], {
    env: env as NodeJS.ProcessEnv,
    timeoutMs: 30000
  })
  if (code !== 0) throw new Error((stderr || `agy exited with ${code}`).trim())
  return stdout
}

export async function listAgySessions(knownCwd: Record<string, string>): Promise<SessionInfo[]> {
  const out = await runAgy(['conversations', 'list', '--limit', '0', '--sort', 'age'])
  if (out === null) return []
  const rows: Array<{ id: string; size: string; unit: string; modified: string; title: string }> = []
  for (const raw of out.split(/\r?\n/)) {
    const m = ROW.exec(raw.trim())
    if (!m) continue
    const [, id, size, unit, modified, , title] = m
    rows.push({ id, size, unit, modified, title })
  }
  const sessions = await Promise.all(
    rows.map(async ({ id, size, unit, modified, title }): Promise<SessionInfo> => {
      const t = title.trim()
      const cwd = knownCwd[id] || (await sniffAgyCwd(id))
      return {
        id,
        provider: 'agy',
        title: !t || t === '(untitled)' ? '(untitled)' : t,
        cwd,
        updatedAt: new Date(modified.replace(' ', 'T')).getTime(),
        sizeBytes: Math.round(parseFloat(size) * (UNIT[unit.toUpperCase()] ?? 1))
      }
    })
  )
  return sessions.sort((a, b) => b.updatedAt - a.updatedAt)
}

const agyCwdCache = new Map<string, string>()
async function sniffAgyCwd(id: string): Promise<string | undefined> {
  if (agyCwdCache.has(id)) return agyCwdCache.get(id)
  const logsDir = join(agyDir(), 'brain', id, '.system_generated', 'logs')
  for (const name of ['transcript.jsonl', 'transcript_full.jsonl']) {
    try {
      const fh = await fs.open(join(logsDir, name), 'r')
      try {
        const buf = Buffer.alloc(64 * 1024)
        const { bytesRead } = await fh.read(buf, 0, buf.length, 0)
        const head = buf.toString('utf8', 0, bytesRead)
        const m = head.match(/Command Working Directory:\s*([^\r\n<"]+?)(?:\\n|\r|\n|<|")/)
        if (m?.[1]?.trim()) {
          const found = m[1].trim().replace(/\\\\/g, '\\')
          agyCwdCache.set(id, found)
          return found
        }
      } finally {
        await fh.close()
      }
      break
    } catch {
      /* 忽略並嘗試下一個 */
    }
  }
  return undefined
}

export async function deleteAgySession(id: string): Promise<void> {
  if (!UUID.test(id)) throw new Error('Invalid conversation id')
  const res = await runAgy(['conversations', 'clean', '--yes', id])
  if (res === null) throw new Error(t('Antigravity CLI (agy) 未安裝'))
  agyCwdCache.delete(id)
}

export async function loadAgyTranscript(id: string): Promise<{ messages: ChatMessage[]; cwd?: string }> {
  const logsDir = join(agyDir(), 'brain', id, '.system_generated', 'logs')
  let raw = ''
  for (const name of ['transcript_full.jsonl', 'transcript.jsonl']) {
    try {
      raw = await fs.readFile(join(logsDir, name), 'utf8')
      if (raw) break
    } catch {
      /* 改試下一個檔名 */
    }
  }
  if (!raw) return { messages: [] }

  const messages: ChatMessage[] = []
  let cwd: string | undefined
  let currentAssistant: ChatMessage | null = null
  let pendingTools: Array<{ tool: ToolCallItem; name: string; args?: any; assistant: ChatMessage }> = []

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let o: any
    try {
      o = JSON.parse(trimmed)
    } catch {
      continue
    }

    if (!cwd && typeof o.content === 'string') {
      const cwdMatch = o.content.match(/Command Working Directory:\s*([^\r\n<"]+)/)
      if (cwdMatch?.[1]) cwd = cwdMatch[1].trim()
    }

    const ts = o.created_at ? new Date(o.created_at).getTime() : undefined

    if (o.type === 'CHECKPOINT') {
      currentAssistant = null
      pendingTools = []
      messages.push({
        id: `agy-sys-${o.step_index ?? messages.length}`,
        role: 'system',
        text: t('對話已壓縮'),
        timestamp: ts
      })
    } else if (o.type === 'USER_INPUT' && o.source === 'USER_EXPLICIT' && typeof o.content === 'string') {
      pendingTools = []
      const userReq = extractAgyUserRequest(o.content)
      const imageCount = Array.isArray(o.images) ? o.images.length : Array.isArray(o.attachments) ? o.attachments.length : 0
      if (!userReq && !imageCount) continue
      const parsed = userReq ? extractLeadingFileRefs(userReq) : { files: [], text: '' }
      currentAssistant = null
      messages.push({
        id: `agy-u-${o.step_index ?? messages.length}`,
        role: 'user',
        text: parsed.text,
        files: parsed.files.length > 0 ? parsed.files : undefined,
        imageCount: imageCount || undefined,
        timestamp: ts
      })
    } else if (o.type === 'PLANNER_RESPONSE') {
      pendingTools = []
      if (currentAssistant?.text.trim()) currentAssistant = null
      if (!currentAssistant) {
        currentAssistant = {
          id: `agy-a-${o.step_index ?? messages.length}`,
          role: 'assistant',
          text: '',
          model: o.model,
          timestamp: ts,
          tools: []
        }
        messages.push(currentAssistant)
      }
      if (typeof o.thinking === 'string' && o.thinking.trim()) {
        currentAssistant.thinking =
          (currentAssistant.thinking ? currentAssistant.thinking + '\n' : '') + o.thinking.trim()
      }
      if (Array.isArray(o.tool_calls)) {
        for (const tc of o.tool_calls) {
          if (!tc?.name) continue
          const toolItem: ToolCallItem = {
            id: `${o.step_index}-${tc.name}-${currentAssistant.tools!.length}`,
            name: tc.name,
            summary: summarizeToolArgs(tc.args),
            status: 'done'
          }
          currentAssistant.tools!.push(toolItem)
          pendingTools.push({ tool: toolItem, name: tc.name, args: tc.args, assistant: currentAssistant })
        }
      }
      if (typeof o.content === 'string' && o.content.trim()) {
        currentAssistant.text += (currentAssistant.text ? '\n\n' : '') + o.content.trim()
      }
    } else if (o.type === 'GENERIC') {
      const pending = pendingTools.shift()
      if (!pending) continue
      if (o.status === 'ERROR') {
        pending.tool.status = 'error'
      }
      if (pending.name === 'ask_question') {
        const qText = formatAgyQuestions(pending.args?.questions)
        if (qText) {
          pending.assistant.text = pending.assistant.text ? `${pending.assistant.text}\n\n${qText}` : qText
        }
        if (typeof o.content === 'string') {
          const answer = stripAgyGenericMeta(o.content)
          if (answer) {
            currentAssistant = null
            messages.push({
              id: `agy-ans-${o.step_index ?? messages.length}`,
              role: 'user',
              text: answer,
              timestamp: ts
            })
          }
        }
      }
    }
  }

  return {
    messages: messages.filter(
      (m) => m.role === 'user' || m.role === 'system' || m.text.trim() || (m.tools && m.tools.length > 0)
    ),
    cwd
  }
}

function formatAgyQuestions(questions: unknown): string {
  if (!Array.isArray(questions) || questions.length === 0) return ''
  const blocks: string[] = []
  questions.forEach((q: any, idx: number) => {
    const title = typeof q?.question === 'string' ? q.question.trim() : ''
    if (!title) return
    const lines = [`Q${idx + 1}: ${title}`]
    if (Array.isArray(q.options)) {
      for (const opt of q.options) {
        if (typeof opt === 'string' && opt.trim()) lines.push(`- ${opt.trim()}`)
      }
    }
    blocks.push(lines.join('\n'))
  })
  return blocks.join('\n\n')
}

function stripAgyGenericMeta(raw: string): string {
  const lines = raw.split(/\r?\n/)
  let i = 0
  while (i < lines.length && /^(Created At|Completed At|Duration):/i.test(lines[i].trim())) {
    i++
  }
  return lines.slice(i).join('\n').trim()
}

function extractAgyUserRequest(raw: string): string | undefined {
  const matches = [...raw.matchAll(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/g)]
  if (matches.length > 0) {
    const last = matches[matches.length - 1][1]?.trim()
    return last || undefined
  }
  if (raw.includes('<SYSTEM_MESSAGE>')) return undefined
  const plain = raw.trim()
  return plain || undefined
}
