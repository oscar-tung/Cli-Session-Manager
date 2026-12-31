import { useEffect, useRef, useState } from 'react'
import { addFileAttachments, addImageFiles, isImageFile } from '../actions/attachments'
import { closeDrawer, getState, isInstalled, selectActiveChat, useStore } from '../store'
import { ComposerArea } from './Composer'
import { Header } from './Header'
import { MessageList } from './Messages'
import { t } from '../../../shared/i18n'

export function MainPane() {
  const hasChat = useStore((s) => Boolean(selectActiveChat(s)))
  return (
    <main id="main">
      <Header />
      {hasChat ? <ChatPane /> : <section id="chat-pane" hidden />}
      <div id="empty" hidden={hasChat}>
        <div className="empty-inner">
          <h2>CLI Session Manager</h2>
          <p>{t('從左側點選一個 session 瀏覽並繼續對話，或按「＋ 新 session」開始。')}</p>
          <p className="hint">{t('輸入 / 選用指令與 Skills · @ 提及檔案 · 貼上或拖曳圖片與檔案')}</p>
        </div>
      </div>
    </main>
  )
}

function ChatPane() {
  const [dragging, setDragging] = useState(false)
  const depth = useRef(0)
  useCloseDrawerOnOutsideClick()

  const canDrop = (ev: React.DragEvent) => {
    const s = getState()
    const c = selectActiveChat(s)
    return Boolean(c && isInstalled(s, c.provider) && ev.dataTransfer?.types.includes('Files'))
  }

  return (
    <section
      id="chat-pane"
      onDragEnter={(ev) => {
        if (!canDrop(ev)) return
        ev.preventDefault()
        depth.current++
        setDragging(true)
      }}
      onDragOver={(ev) => {
        if (!canDrop(ev)) return
        ev.preventDefault()
        ev.dataTransfer.dropEffect = 'copy'
      }}
      onDragLeave={() => {
        if (depth.current > 0) depth.current--
        if (depth.current === 0) setDragging(false)
      }}
      onDrop={(ev) => {
        depth.current = 0
        setDragging(false)
        if (!canDrop(ev) || !ev.dataTransfer.files.length) return
        ev.preventDefault()
        const files = Array.from(ev.dataTransfer.files)
        const key = getState().activeKey
        // 圖片與一般檔案皆附加到輸入框的附件列
        if (key) {
          void addImageFiles(key, files.filter(isImageFile))
          addFileAttachments(key, files.filter((f) => !isImageFile(f)))
        }
      }}
    >
      <MessageList />
      <ComposerArea />
      <div id="drop-overlay" hidden={!dragging}>
        <div className="drop-box">{t('放開滑鼠：圖片與檔案會附加到訊息')}</div>
      </div>
    </section>
  )
}

/** 點擊面板（以及切換面板的控制項）以外的任何地方都會關閉面板。 */
function useCloseDrawerOnOutsideClick(): void {
  useEffect(() => {
    const onDown = (ev: MouseEvent) => {
      if (!getState().drawer) return
      const t = ev.target as HTMLElement
      if (t.closest('#cli-drawer, #orch-pill, #mode-pill, #slash-menu, #btn-send')) return
      closeDrawer()
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [])
}
