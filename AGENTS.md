# AGENTS.md

給 AI 程式助理（Claude Code、Codex、Antigravity、OpenCode 等）的專案說明。給人看的文件在 `README.md` 與 `docs/`。

## 專案

Electron 桌面程式，管理並接續 Claude Code、Antigravity（`agy`）、Codex、OpenCode 四種 CLI 的 session。它不實作 AI，只讀取各 CLI 的本機 session 檔、以子程序呼叫官方 CLI。

- 架構：[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
- 指令、測試、發佈：[docs/DEVELOPMENT.md](docs/DEVELOPMENT.md)

## 改完要跑

```bash
npm run typecheck
npm run build
```

沒有單元測試；UI 變更要用 `npm run dev` 實際操作確認。

## 規則

- **語言**：文件、程式碼註解、與使用者溝通都用台灣繁體中文；程式碼識別字用英文。
- **介面文字**：寫繁體中文並用 `t()`（`src/shared/i18n.ts`）包起來，同時在 `src/shared/i18n.en.ts` 加上英文。參數用 `t('已刪除 {0} 個', n)`。模組載入時就建立的清單（例如 `shared/slashCommands.ts`）保留中文原文，顯示前再 `t()`，否則切換語言後不會更新。
- **分層**：
  - main 碰檔案與子程序；renderer 只透過 `window.api`。
  - 新增 IPC 時要一起改 `src/shared/types.ts` 的 `Api`、`src/preload/index.ts`、`src/main/index.ts`。
- **Renderer**：
  - 狀態只放 `store.ts`，以 `mutate()` 修改；邏輯放 `actions/`，元件只負責顯示。
  - selector 回傳物件或陣列時要用 `useShallow`。
  - 不要造成 import 循環，方向是 `lib`、`store` → `actions` → `components`。
- **DOM id 與 class 是契約**：CSS 依賴它們，不要隨意改名。顯示與隱藏用 `hidden` 屬性。
- **跨平台**：功能必須在 Windows、macOS、Linux 都能用。
  - 子程序要加 `windowsHide`，終止時用 `killTree`。
  - 路徑一律用 `path.join`，CLI 設定目錄走 `cliPaths.ts`。
  - 不要假設 GUI 程式有登入 shell 的 `PATH`，要走 `shellEnv.ts`。
- **安全**：
  - 傳給 CLI 的 id、model 等參數要通過 `runner.ts` 的 `SAFE_ID` / `SAFE_TOKEN` 檢查。
  - 不經 shell 執行指令。
  - 不讀取或轉送 CLI 的認證 token。
- **依賴**：只給 renderer 用的套件放 `devDependencies`，因為它們會被 Vite 打包進 bundle。
- **不要手動修改**：
  - `bucket/`、`Casks/`（CI 產生）
  - `out/`、`release/`（建置產物）
- **Git**：不直接 commit 到 `main`，要開分支。未經要求不 push。commit message 語言不限。
