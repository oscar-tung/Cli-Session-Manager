/**
 * 介面語言。程式碼裡的介面文字一律寫繁體中文並用 `t()` 包起來，中文本身就是翻譯的 key；
 * 英文對照在 `i18n.en.ts`，查不到時顯示中文。`{0}`、`{1}` 依序代入參數。
 */
import { EN } from './i18n.en'

export type Lang = 'zh-TW' | 'en'

/** 依系統語言決定預設值：中文環境用繁體中文，其他用英文。 */
export function detectLang(locale: string | undefined): Lang {
  return /^zh\b/i.test(locale ?? '') ? 'zh-TW' : 'en'
}

function initialLang(): Lang {
  // renderer：preload 已從主程序取得語言；main 由 lang.ts 啟動時設定
  const fromPreload = typeof window !== 'undefined' ? (window as { api?: { lang?: unknown } }).api?.lang : undefined
  return fromPreload === 'en' ? 'en' : 'zh-TW'
}

let lang: Lang = initialLang()

export function getLang(): Lang {
  return lang
}

export function setLang(next: Lang): void {
  lang = next
}

export function t(zh: string, ...args: unknown[]): string {
  const text = lang === 'en' ? (EN[zh] ?? zh) : zh
  return args.length ? text.replace(/\{(\d+)\}/g, (m, i) => (Number(i) < args.length ? String(args[Number(i)]) : m)) : text
}

/** 日期與數字格式用的 locale。 */
export function locale(): string {
  return lang === 'en' ? 'en-US' : 'zh-TW'
}
