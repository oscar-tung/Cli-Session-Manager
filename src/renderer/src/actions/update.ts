/** 啟動時檢查新版本與執行更新。 */
import { api } from '../lib/api'
import { getState, mutate, showToast } from '../store'
import { t } from '../../../shared/i18n'

/** 查詢新版本，有的話在側欄顯示提示（提示會一直保留）。查詢失敗時靜默略過。 */
export async function checkForUpdate(): Promise<void> {
  const info = await api.checkUpdate().catch(() => null)
  if (!info) return
  mutate((s) => {
    s.update = info
  })
}

export function openUpdateModal(): void {
  mutate((s) => {
    s.modal = { type: 'update' }
  })
}

/** 是否有進行中的 AI 回覆（更新會關閉 App，需要提醒）。 */
export function hasRunningChats(): boolean {
  return Object.values(getState().chats).some((c) => c.running)
}

/** 透過套件管理器或安裝腳本更新（會結束 App）；無法自動更新時開啟 Release 頁面。 */
export async function runUpdate(): Promise<void> {
  const info = getState().update
  if (!info) return
  mutate((s) => {
    s.modal = null
  })
  if (info.method === 'manual') {
    api.openExternal(info.url)
    return
  }
  const started = await api.runUpdate().catch(() => false)
  if (!started) {
    showToast(t('無法啟動更新，已改為開啟下載頁面'), true)
    api.openExternal(info.url)
  }
}
