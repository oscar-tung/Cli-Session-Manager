import type { ChatMessage, ProviderId, SessionInfo } from '../../shared/types'
import { deleteAgySession, listAgySessions, loadAgyTranscript } from './agy'
import { deleteClaudeSession, listClaudeSessions, loadClaudeTranscript } from './claude'
import { deleteCodexSession, listCodexSessions, loadCodexTranscript } from './codex'
import { deleteOpencodeSession, listOpencodeSessions, loadOpencodeTranscript, OPENCODE_ID } from './opencode'

export interface SessionListContext {
  /** App 依 session id 記住的工作資料夾（agy 本身的清單不包含這項資訊）。 */
  knownCwd: Record<string, string>
}

/** App 讀取與刪除某個 CLI 已儲存對話的方式。 */
export interface SessionStore {
  /** `id` 是否為此 CLI 格式正確的 session id（存取磁碟前先檢查）。 */
  isValidId(id: string): boolean
  list(ctx: SessionListContext): Promise<SessionInfo[]>
  remove(id: string): Promise<void>
  transcript(id: string): Promise<{ messages: ChatMessage[]; cwd?: string }>
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const isUuid = (id: string) => UUID.test(id)

export const SESSION_STORES: Record<ProviderId, SessionStore> = {
  claude: {
    isValidId: isUuid,
    list: () => listClaudeSessions(),
    remove: deleteClaudeSession,
    transcript: loadClaudeTranscript
  },
  agy: {
    isValidId: isUuid,
    list: (ctx) => listAgySessions(ctx.knownCwd),
    remove: deleteAgySession,
    transcript: loadAgyTranscript
  },
  codex: {
    isValidId: isUuid,
    list: () => listCodexSessions(),
    remove: deleteCodexSession,
    transcript: loadCodexTranscript
  },
  opencode: {
    // OpenCode 使用非 UUID 格式的 id（`ses_...`）
    isValidId: (id) => OPENCODE_ID.test(id),
    list: () => listOpencodeSessions(),
    remove: deleteOpencodeSession,
    transcript: loadOpencodeTranscript
  }
}
