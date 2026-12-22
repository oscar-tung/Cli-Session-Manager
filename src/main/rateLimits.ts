/** Codex 額度：app-server `account/rateLimits/read` 的結果轉成「剩餘百分比」列（與 agy 的 /usage 一致）。 */
import type { UsageQuotaRow } from '../shared/types'
import { t } from '../shared/i18n'

/** Codex `account/rateLimits/read` 的視窗轉成剩餘百分比列。 */
export function codexQuotaRows(res: any): UsageQuotaRow[] {
  const rows: UsageQuotaRow[] = []
  const snaps: any[] = res?.rateLimitsByLimitId ? Object.values(res.rateLimitsByLimitId) : [res?.rateLimits]
  for (const snap of snaps) {
    if (!snap) continue
    for (const w of [snap.primary, snap.secondary]) {
      if (!w || typeof w.usedPercent !== 'number') continue
      const left = Math.max(0, Math.round(100 - w.usedPercent))
      rows.push({
        group: snap.limitName || 'Codex',
        window: windowLabel(w.windowDurationMins),
        percent: left,
        statusText: t('剩餘 {0}%', left),
        resetAt: w.resetsAt ? new Date(w.resetsAt * 1000).toISOString() : undefined
      })
    }
  }
  return rows
}

function windowLabel(mins?: number | null): string {
  if (!mins) return ''
  if (mins % 1440 === 0) return t('{0} 天', mins / 1440)
  if (mins % 60 === 0) return t('{0} 小時', mins / 60)
  return t('{0} 分鐘', mins)
}
