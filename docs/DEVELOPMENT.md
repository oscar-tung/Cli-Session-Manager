# 開發指南

## 環境

- Node.js 22 以上（CI 使用 22）。
- 至少安裝一個支援的 CLI（`claude`、`agy`、`codex`、`opencode`）並登入，才能實際測試對話。

## 指令

| 指令 | 用途 |
|---|---|
| `npm install` | 安裝依賴 |
| `npm run dev` | 開發模式（renderer 熱更新；main / preload 變更需重新執行） |
| `npm run typecheck` | TypeScript 型別檢查（CI 會跑） |
| `npm run build` | 建置到 `out/` |
| `npm start` | 以建置結果啟動（`electron-vite preview`） |
| `npm run pack:win` | 打包成免安裝資料夾 `release/win-unpacked/`，本機測試用 |
| `npm run dist:win` / `dist:mac` / `dist:linux` | 產生正式發佈檔到 `release/` |
| `npm run icons` | 從 `build/icon.svg` 重新產生所有圖示（Windows PowerShell） |

### 依賴放置

renderer 用的套件（React、Zustand、Immer 等）會被 Vite 打包進 bundle，所以放在 `devDependencies`。只有 main 程序在執行時需要 `require` 的套件才放 `dependencies`，否則會被整包複製進 asar。

## 目錄

| 路徑 | 說明 |
|---|---|
| `src/` | 程式碼，見 [ARCHITECTURE.md](ARCHITECTURE.md) |
| `build/` | electron-builder 打包素材（圖示）。`icon.svg` 是唯一原圖 |
| `src/renderer/public/icon.png` | 執行時視窗圖示（256px），由 `npm run icons` 產生 |
| `scripts/` | `afterPack.cjs`（macOS ad-hoc 簽章）、`make-icons.ps1`、`update-manifests.mjs`、`install-linux.sh` |
| `bucket/`、`Casks/` | Scoop / Homebrew 安裝描述檔，位置由套件管理器規定，由 CI 自動更新，不要手動改 |
| `out/`、`release/` | 建置與打包產物，已忽略 |

## 測試

目前沒有自動化測試框架。改動後至少：

1. `npm run typecheck`
2. `npm run build`
3. `npm run dev` 實際操作受影響的功能：切換各 CLI、開啟既有 session、送出訊息、`/` 指令與面板、`Esc` 中斷、排隊訊息。

需要自動化驗證 UI 時，可用 `--remoteDebuggingPort` 啟動後以 Chrome DevTools Protocol 操作 renderer。注意輸入框是 React 受控元件，直接設定 `el.value` 不會生效，要用原生 setter 再送出會冒泡的事件：

```js
const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
set.call(el, '要輸入的文字')
el.dispatchEvent(new Event('input', { bubbles: true }))
```

`<select>` 同理，改用 `HTMLSelectElement.prototype` 並送出 `change` 事件。

## 發佈

1. 更新 `package.json` 與 `package-lock.json` 的 `version`，commit 到 `main`。
2. 推送 tag：`git tag v0.x.y && git push origin v0.x.y`。
3. `.github/workflows/release.yml` 會：
   - 在 Windows / macOS / Linux 各自建置並打包；
   - 產生 `SHA256SUMS.txt`；
   - 以 `scripts/update-manifests.mjs` 更新 `bucket/` 與 `Casks/`，並 commit 回 `main`；
   - 建立 GitHub Release 並附上所有檔案。

macOS 版只有 ad-hoc 簽章（無 Apple 開發者憑證），Windows 版未簽章，所以 README 提供了繞過 Gatekeeper / SmartScreen 的說明。
