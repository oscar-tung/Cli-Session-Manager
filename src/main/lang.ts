/**
 * 主程序的介面語言：啟動時從 userData/preferences.json 讀取，沒有設定時依系統語言。
 * 必須是 index.ts 第一個 import，讓其他模組載入時就是正確的語言。
 */
import { app } from 'electron'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { detectLang, setLang, type Lang } from '../shared/i18n'

const file = () => join(app.getPath('userData'), 'preferences.json')

function readPrefs(): Record<string, unknown> {
  try {
    return JSON.parse(readFileSync(file(), 'utf8'))
  } catch {
    return {}
  }
}

const saved = readPrefs().lang
setLang(saved === 'zh-TW' || saved === 'en' ? saved : detectLang(Intl.DateTimeFormat().resolvedOptions().locale))

export function saveLang(lang: Lang): void {
  setLang(lang)
  try {
    const target = file()
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, JSON.stringify({ ...readPrefs(), lang }, null, 2))
  } catch {
    /* 寫不進去就只在這次執行有效 */
  }
}
