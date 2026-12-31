/** 切換介面語言：即時切換並同步主程序，無需重新載入整個畫面。 */
import { ALL_PROVIDERS } from '../../../shared/providers'
import { getLang, locale, setLang, t, type Lang } from '../../../shared/i18n'
import { api } from '../lib/api'
import { closeDrawer, getState, mutate, selectActiveChat, setStatus } from '../store'
import { ensureCapabilities } from './capabilities'
import { ensureSkillsLoaded } from './chat'

export async function switchLanguage(next: Lang = getLang() === 'en' ? 'zh-TW' : 'en'): Promise<void> {
  if (next === getLang()) return
  const prevDefaultTitle = t('新對話')
  await api.setLang(next)
  setLang(next)
  const nextDefaultTitle = t('新對話')
  closeDrawer()
  mutate((s) => {
    s.lang = next
    for (const c of Object.values(s.chats)) {
      c.skillsLoaded = false
      if (c.title === prevDefaultTitle) c.title = nextDefaultTitle
    }
  })

  const s = getState()
  const count = s.view === 'all' ? ALL_PROVIDERS.reduce((acc, p) => acc + s.sessions[p].length, 0) : s.sessions[s.view].length
  if (s.loaded[s.view === 'all' ? 'claude' : s.view]) {
    setStatus(t('{0} 個 session · 更新於 {1}', count, new Date().toLocaleTimeString(locale())))
  }

  const active = selectActiveChat(getState())
  void Promise.all(
    ALL_PROVIDERS.map((p) => ensureCapabilities(p, true, active?.provider === p ? active.cwd : undefined))
  )
  if (active) void ensureSkillsLoaded(active.key)
}
