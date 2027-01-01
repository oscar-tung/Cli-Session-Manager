/** 解析與格式化對話訊息開頭的檔案參考（main 與 renderer 共用）。 */

function looksLikeFilePath(token: string): boolean {
  return /^(?:[A-Za-z]:[\\/]|~\/|\/|\.\.?\/)/.test(token) || /[\\/]/.test(token)
}

/**
 * 從使用者訊息開頭連續擷取檔案參考 token（不影響句中行內 `@` 提及）：
 * 1. `@"..."` 或 `@'...'`
 * 2. `@<路徑>`（需包含路徑分隔符或以磁碟機／`~/`／`/`／`./`／`../` 開頭）
 * 3. 獨立引號包住的絕對路徑（`"C:\..."`、`"/Users/..."`、`'/Users/...'`）
 */
const IS_CASE_INSENSITIVE = typeof process !== 'undefined' && (process.platform === 'win32' || process.platform === 'darwin')

export function filePathKey(p: string): string {
  return IS_CASE_INSENSITIVE ? p.toLowerCase() : p
}

export function extractLeadingFileRefs(rawText: string): { files: string[]; text: string } {
  const files: string[] = []
  const seen = new Set<string>()
  const addFile = (p: string) => {
    const clean = p.trim()
    if (!clean) return
    const key = filePathKey(clean)
    if (seen.has(key)) return
    seen.add(key)
    files.push(clean)
  }

  let rest = rawText.trimStart()
  while (rest) {
    let matchedPath: string | null = null
    let consumed = 0

    const quotedAt = rest.match(/^@(["'])([^\r\n]+?)\1(?=\s|$)/)
    if (quotedAt && quotedAt[2].trim()) {
      matchedPath = quotedAt[2]
      consumed = quotedAt[0].length
    } else {
      const bareAt = rest.match(/^@([^\s"'`]+)(?=\s|$)/)
      if (bareAt && looksLikeFilePath(bareAt[1])) {
        matchedPath = bareAt[1]
        consumed = bareAt[0].length
      } else {
        const quotedAbs = rest.match(/^(["'])((?:[A-Za-z]:[\\/]|\/)[^\r\n]+?)\1(?=\s|$)/)
        if (quotedAbs && quotedAbs[2].trim()) {
          matchedPath = quotedAbs[2]
          consumed = quotedAbs[0].length
        }
      }
    }

    if (!matchedPath) break
    addFile(matchedPath)
    rest = rest.slice(consumed).replace(/^[ \t\r\n]+/, '')
  }

  return { files, text: rest.trim() }
}

/** 格式化為 CLI 可識別的 `@` 檔案路徑（含空白時加雙引號）。 */
export function formatFileRef(filePath: string): string {
  return /\s/.test(filePath) ? `@"${filePath}"` : `@${filePath}`
}

/** 依路徑產生卡片左側副檔名小徽章文字。 */
export function fileExtBadge(filePath: string): string {
  if (/[\\/]$/.test(filePath)) return 'DIR'
  const last = filePath.split(/[\\/]/).pop() ?? ''
  const dot = last.lastIndexOf('.')
  if (dot > 0 && dot < last.length - 1) {
    const ext = last.slice(dot + 1)
    if (/^[A-Za-z0-9]{1,5}$/.test(ext)) return ext.toUpperCase()
  }
  return 'FILE'
}
