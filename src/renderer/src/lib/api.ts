import type { Api } from '../../../shared/types'

declare global {
  interface Window {
    api: Api
  }
}

/** preload 腳本（src/preload/index.ts）提供的 IPC bridge。 */
export const api = window.api
