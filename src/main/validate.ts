/** 主程序共用的參數驗證正規表示式與文字清理工具。 */
export const SAFE_ID = /^[0-9A-Za-z_-]+$/
export const SAFE_TOKEN = /^[0-9A-Za-z._:-]+$/
export const SAFE_MODEL_ID = /^[0-9A-Za-z._:/-]+$/
export const SAFE_ARG = /^[0-9A-Za-z._:@/-]+$/
export const SAFE_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const ANSI_RE = /\x1b\[[0-9;?]*[A-Za-z]/g

export function stripAnsi(s: string): string {
  return s.replace(ANSI_RE, '')
}

export function hasControlChars(s: string): boolean {
  return /[\r\n\0]/.test(s)
}

export function oneLine(s: string, max = 90): string {
  const clean = s.replace(/\s+/g, ' ').trim()
  return clean.length > max ? clean.slice(0, max - 1) + '…' : clean
}
