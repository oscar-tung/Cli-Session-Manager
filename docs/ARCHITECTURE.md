# 架構

CLI Session Manager 是 Electron 桌面程式，本身不實作任何 AI 功能：讀取各 CLI 留在本機的 session 檔，並以子程序呼叫使用者已安裝的官方 CLI 來對話。

## 分層

```
src/
├─ main/        Electron 主程序（Node）：檔案、子程序、系統整合
├─ preload/     contextBridge，把 IPC 包成 window.api
├─ renderer/    UI（React + Zustand），只透過 window.api 存取系統
└─ shared/      三端共用的型別與常數
```

- renderer 開啟 `contextIsolation`、無 Node 存取，CSP 限制在 `src/renderer/index.html`。
- 所有跨程序呼叫都定義在 `src/shared/types.ts` 的 `Api` 介面，由 `src/preload/index.ts` 實作、`src/main/index.ts` 以 `ipcMain.handle` 回應。新增 IPC 時三處都要改。

## 主程序 `src/main`

| 檔案 | 職責 |
|---|---|
| `index.ts` | 建立視窗、註冊所有 IPC handler、session 中繼資料（釘選、別名、工作目錄）存於 `userData/session-meta.json` |
| `providers/` | 各 CLI 的 session 來源：列出、讀取對話紀錄、刪除。`index.ts` 的 `SESSION_STORES` 是註冊表 |
| `runner.ts` | `StreamRunner`：送出 prompt、解析串流並轉成統一的 `StreamEvent` |
| `acpClient.ts` | Agent Client Protocol（JSON-RPC over stdio）客戶端，給 agy 與 opencode 使用 |
| `codexAppClient.ts` | `codex app-server`（JSON-RPC over stdio）客戶端：對話、權限請求、中斷、模型清單、額度；`/compact`、`/review`、`/init` 對應到 `thread/compact/start`、`review/start` 與內建提示 |
| `attachments.ts` | 圖片附件寫成暫存檔（給只吃檔案路徑的 Codex），一天後清掉 |
| `fileSearch.ts` | `@` 提及的檔案搜尋：走訪工作目錄、略過 `node_modules` 等資料夾，結果快取 30 秒 |
| `models.ts` | 各 CLI 的可用模型、模式、思考強度（`ProviderCapabilities`） |
| `skills.ts` | `/` 選單：App 共用指令加上各 CLI 的 Skills 與自訂指令 |
| `nativeCommands.ts` | 各 CLI 自己公布的 `/` 指令（Claude init 的 `slash_commands`、ACP 的 `available_commands_update`），存在 `userData/native-commands.json`。這些指令送出時直接交給 CLI；與 `shared/cliCommands.ts` 的各 CLI 指令表共同決定路由（`panel`、`app`、`cli`、`terminal`） |
| `gitDiff.ts` | Codex `/diff`：工作目錄的 git 變更 |
| `cliSettings.ts` | `/config` 設定面板：Claude 走它的 `/config`，Codex 走 app-server 的 `config/read` / `config/value/write`，Antigravity 與 OpenCode 用 `jsonc-parser` 只改設定檔中的單一值（保留註解與格式）。只接受檔案內列出的項目與選項 |
| `claudeLocal.ts` | 在背景執行 Claude 的 `/usage`、`/context`、`/config`（`--no-session-persistence`，不寫入對話紀錄），資料交給 App 的面板以圖形顯示；`/config` 的修改只接受它列出的項目與選項 |
| `mcp.ts`、`cliCommands.ts` | `mcp`、`plugins`、用量、設定檔等子指令 |
| `rateLimits.ts` | Codex `/usage`：app-server `account/rateLimits/read` 的額度 |
| `auth.ts` | 登入狀態、登入 / 登出流程 |
| `cliDetect.ts`、`cliPaths.ts`、`shellEnv.ts` | 找 CLI 執行檔、各 CLI 設定目錄、補齊 GUI 程式缺少的登入 shell `PATH` |
| `cliExec.ts`、`procUtil.ts` | 執行子程序（不開主控台視窗）、整棵程序樹終止 |
| `terminal.ts` | 在系統原生終端機開啟接續指令 |
| `toolSummary.ts` | 把工具呼叫參數濃縮成一行說明 |
| `update.ts` | 啟動時查詢 GitHub 最新 Release；依安裝方式（Scoop / Homebrew / Linux 安裝腳本）產生更新腳本在終端機執行：等 App 結束、更新、確認新版已安裝後自動重新開啟；失敗時終端機停住顯示錯誤。其他安裝方式開啟下載頁面 |
| `validate.ts` | 參數驗證正規表示式（`SAFE_ID`、`SAFE_TOKEN`、`SAFE_MODEL_ID` 等）與 ANSI 清理工具 |
| `cliFeatures.ts` | `/permissions`、`/hooks`、`/memory`、`/output-style`、`/sandbox`、`/fast`、`/import` 等面板資料的讀取與寫回 |
| `sessionOps.ts` | 對話操作（`/fork`、`/branch`、`/btw` 旁支提問、`/undo`、`/redo`、`/add-dir`） |
| `lang.ts` | 從 `userData/preferences.json` 讀寫介面語言（`index.ts` 第一個 import） |

### 各 CLI 的對話方式

| CLI | Session 來源 | 對話協定 |
|---|---|---|
| Claude Code | `~/.claude/projects/*/*.jsonl` | `claude -p --input-format stream-json --output-format stream-json --permission-prompt-tool stdio`，stdin 維持開啟以回覆權限請求 |
| Antigravity | `agy conversations list` | `agy acp --stdio`（ACP） |
| Codex | `~/.codex/sessions/**/rollout-*.jsonl` | `codex app-server`：`thread/start` 或 `thread/resume`，每輪 `turn/start`；模式對應 `approvalPolicy` 與 `sandbox`（見 `MODE_POLICY`） |
| OpenCode | `opencode.db`（SQLite，`node:sqlite` 讀取，XDG 目錄） | `opencode acp`（ACP） |

新增一個 CLI 需要：`shared/providers.ts` 的 `ProviderSpec`、`main/providers/` 的 session store、`runner.ts` 的對話方式、`models.ts` 的能力描述，以及 `cliPaths.ts` / `auth.ts` 的對應項目。

### 跨平台注意事項

- Windows：子程序一律 `windowsHide`，`.cmd` 包裝的 CLI 要用 `killTree` 終止；agy 的自動更新會跳主控台視窗，以 `AGY_CLI_DISABLE_AUTO_UPDATE=true` 關閉（`shellEnv.ts`）。
- macOS / Linux：GUI 程式不會繼承登入 shell 的 `PATH`，`shellEnv.ts` 會讀一次登入 shell 環境。
- 標題列使用原生深色（`nativeTheme.themeSource = 'dark'`），沒有自訂標題列。

## Renderer `src/renderer/src`

React 19 + Zustand 5（搭配 Immer）。沒有路由，整個 UI 是一個畫面。

```
store.ts       唯一的狀態樹、selector、少量簡單 action
actions/       業務邏輯（不 import React），讀寫 store、呼叫 window.api
components/    React 元件，只讀 store 並呼叫 actions
lib/           純函式與小工具：api、markdown、streamBuffer、util、composer
styles/        CSS（以 id / class 選取，無 CSS-in-JS）
```

### 原則

- **狀態只在 store**：修改一律透過 `mutate((s) => { ... })`（Immer draft）。元件用 selector 讀取，selector 回傳物件或陣列時要用 `useShallow`，否則會無限重繪。
- **邏輯在 actions**：元件不直接呼叫 `window.api`，也不寫流程邏輯。
- **import 方向單向、無循環**：`lib`、`store` → `actions` → `components`。actions 內部依序為 `capabilities ← chat ← sessions ← drawer ← send ← drawerInput ← keys`，`stream` 依賴 `chat`、`send`、`sessions`；`attachments`（圖片與檔案附件）、`mention`、`lang`、`update` 只依賴 `lib` 與 `store`（或極少數核心模組）。
- **DOM id / class 是契約**：CSS 與 `docs/DEVELOPMENT.md` 提到的 CDP 測試腳本都依賴它們，改名要一起改。容器以 `hidden` 屬性切換顯示，因為 CSS 依賴 `[hidden]`。

### 重要資料流

- **串流**：main 送出 `StreamEvent` → `actions/stream.ts` 的 `onStreamEvent` 更新對應對話。`done` 時若有排隊訊息會自動送出。串流 handler 只註冊一次（StrictMode 下也是），因為 IPC bridge 沒有取消訂閱。
- **側欄檢視**：`view` 是 `'all'` 或單一 CLI；`provider` 是新對話要用的 CLI，開啟對話時會跟著換成該對話的 CLI。`viewSessions()` 合併各 CLI 的清單。
- **輸入框**：受控 textarea，值是每個對話各自的 `draft`；支援圖片附件（`attachments`）與拖曳檔案附件卡片（`fileAttachments`，送出時轉成開頭的 `@` 路徑參考並在對話氣泡顯示為可點擊開啟的檔案卡片）。
- **`@` 提及**：`actions/mention.ts` 依游標前的 `@關鍵字` 呼叫 `searchFiles`，狀態在 store 的 `mention`。
- **排隊**：回覆進行中送出的文字併入該對話的 `queued`（圖片在 `queuedImages`）；`Esc` 中斷時退回輸入框且不自動送出。
- **抽屜面板**（`/status`、`/model` 等）：內容是有型別的資料（`DrawerBody`），不拼 HTML 字串。
- **打字機效果**：`AssistantMessage` 以 requestAnimationFrame 逐步顯示新串流進來的文字，載入既有紀錄時直接顯示全文。

## 共用 `src/shared`

- `i18n.ts`、`i18n.en.ts`：介面語言。中文原文就是翻譯的 key，英文查不到時顯示中文。語言存在 `userData/preferences.json`，main 啟動時由 `main/lang.ts`（`index.ts` 第一個 import）讀取，renderer 透過 preload 同步取得；切換時存檔並透過 `store` 與 `actions/lang.ts` 即時更新介面，不重新載入畫面也不中斷對話。

- `types.ts`：所有跨程序型別與 `Api` 介面。
- `providers.ts`：各 CLI 的名稱、接續指令等靜態描述。
- `cliCommands.ts`：四個 CLI 各自的 `/` 指令表與 App 額外指令，選單與輸入路由都以此為準。
- `fileRefs.ts`：解析與格式化對話訊息開頭的檔案參考路徑，以及附件卡片副檔名徽章。
