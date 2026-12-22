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
| `models.ts` | 各 CLI 的可用模型、模式、思考強度（`ProviderCapabilities`） |
| `skills.ts` | `/` 選單：App 共用指令加上各 CLI 的 Skills 與自訂指令 |
| `mcp.ts`、`cliCommands.ts` | `mcp`、`plugins`、用量、設定檔等子指令 |
| `auth.ts` | 登入狀態、登入 / 登出流程 |
| `cliDetect.ts`、`cliPaths.ts`、`shellEnv.ts` | 找 CLI 執行檔、各 CLI 設定目錄、補齊 GUI 程式缺少的登入 shell `PATH` |
| `cliExec.ts`、`procUtil.ts` | 執行子程序（不開主控台視窗）、整棵程序樹終止 |
| `terminal.ts` | 在系統原生終端機開啟接續指令 |
| `toolSummary.ts` | 把工具呼叫參數濃縮成一行說明 |
| `update.ts` | 啟動時查詢 GitHub 最新 Release；依安裝方式（Scoop / Homebrew / Linux 安裝腳本）產生更新腳本在終端機執行：等 App 結束、更新、確認新版已安裝後自動重新開啟；失敗時終端機停住顯示錯誤。其他安裝方式開啟下載頁面 |

### 各 CLI 的對話方式

| CLI | Session 來源 | 對話協定 |
|---|---|---|
| Claude Code | `~/.claude/projects/*/*.jsonl` | `claude -p --input-format stream-json --output-format stream-json --permission-prompt-tool stdio`，stdin 維持開啟以回覆權限請求 |
| Antigravity | `agy conversations list` | `agy acp --stdio`（ACP） |
| Codex | `~/.codex/sessions/**/rollout-*.jsonl` | `codex exec --json`，接續用 `exec resume <id>` |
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
lib/           純函式與小工具：api、markdown、util、composer
styles/        CSS（以 id / class 選取，無 CSS-in-JS）
```

### 原則

- **狀態只在 store**：修改一律透過 `mutate((s) => { ... })`（Immer draft）。元件用 selector 讀取，selector 回傳物件或陣列時要用 `useShallow`，否則會無限重繪。
- **邏輯在 actions**：元件不直接呼叫 `window.api`，也不寫流程邏輯。
- **import 方向單向、無循環**：`lib`、`store` → `actions` → `components`。actions 內部依序為 `capabilities ← chat ← sessions ← drawer ← send ← drawerInput ← keys`，`stream` 依賴 `chat`、`send`、`sessions`。
- **DOM id / class 是契約**：CSS 與 `docs/DEVELOPMENT.md` 提到的 CDP 測試腳本都依賴它們，改名要一起改。容器以 `hidden` 屬性切換顯示，因為 CSS 依賴 `[hidden]`。

### 重要資料流

- **串流**：main 送出 `StreamEvent` → `actions/stream.ts` 的 `onStreamEvent` 更新對應對話。`done` 時若有排隊訊息會自動送出。串流 handler 只註冊一次（StrictMode 下也是），因為 IPC bridge 沒有取消訂閱。
- **輸入框**：受控 textarea，值是每個對話各自的 `draft`。
- **排隊**：回覆進行中送出的文字併入該對話的 `queued`；`Esc` 中斷時退回輸入框且不自動送出。
- **抽屜面板**（`/status`、`/model` 等）：內容是有型別的資料（`DrawerBody`），不拼 HTML 字串。
- **打字機效果**：`AssistantMessage` 以 requestAnimationFrame 逐步顯示新串流進來的文字，載入既有紀錄時直接顯示全文。

## 共用 `src/shared`

- `types.ts`：所有跨程序型別與 `Api` 介面。
- `providers.ts`：各 CLI 的名稱、接續指令等靜態描述。
- `slashCommands.ts`：App 共用的 `/` 指令清單（名稱、別名、是否立即執行），選單與輸入解析都以此為準。
