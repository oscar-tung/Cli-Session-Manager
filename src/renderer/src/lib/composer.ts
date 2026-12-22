/**
 * 以命令式方式存取輸入框 <textarea>，處理 React state 無法表達的事：
 * 焦點與游標位置。Composer 元件會在掛載時註冊該元素。
 */
let el: HTMLTextAreaElement | null = null

export function registerComposer(node: HTMLTextAreaElement | null): void {
  el = node
}

export function composerElement(): HTMLTextAreaElement | null {
  return el
}

/** 在下次渲染後讓輸入框取得焦點，可選擇把游標移到最後。 */
export function focusComposer(caretToEnd = false): void {
  requestAnimationFrame(() => {
    if (!el || el.disabled) return
    el.focus()
    if (caretToEnd) el.setSelectionRange(el.value.length, el.value.length)
  })
}
