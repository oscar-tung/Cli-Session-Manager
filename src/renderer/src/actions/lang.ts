/** 切換介面語言：存到主程序後重新載入畫面（所有文字在載入時決定）。 */
import { getLang, t, type Lang } from '../../../shared/i18n'
import { api } from '../lib/api'
import { showToast } from '../store'
import { hasRunningChats } from './update'

export async function switchLanguage(next: Lang = getLang() === 'en' ? 'zh-TW' : 'en'): Promise<void> {
  if (next === getLang()) return
  // 重新載入會中斷進行中的回覆
  if (hasRunningChats()) {
    showToast(t('有進行中的 AI 回覆，完成後再切換語言'), true)
    return
  }
  await api.setLang(next)
  location.reload()
}
