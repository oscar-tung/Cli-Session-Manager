<div align="center">

# CLI Session Manager

**A desktop interface for managing Claude Code, Antigravity, Codex, and OpenCode CLI sessions.**

[![Release](https://img.shields.io/github/v/release/oscar-tung/Cli-Session-Manager?style=flat-square)](https://github.com/oscar-tung/Cli-Session-Manager/releases)
[![Build](https://img.shields.io/github/actions/workflow/status/oscar-tung/Cli-Session-Manager/release.yml?style=flat-square&label=build)](https://github.com/oscar-tung/Cli-Session-Manager/actions)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-blue?style=flat-square)](#安裝--更新--解除安裝)
[![License](https://img.shields.io/badge/license-MIT-green?style=flat-square)](package.json)

</div>

---

像 Claude Desktop 一樣，用滑鼠瀏覽、切換、搜尋、清理與接續多個 AI CLI 的對話紀錄。本程式在背景直接呼叫你本機已安裝的官方 CLI，提供一致的原生對話介面與互動選單。

![CLI Session Manager 主畫面](docs/images/screenshot-chat.png)

## 支援的 CLI

| CLI | Session 來源 | 繼續對話指令 |
|---|---|---|
| **Claude Code** | `~/.claude/projects/*/*.jsonl` | `claude --resume <id>` |
| **Antigravity (`agy`)** | `agy conversations list`（對話走 `agy acp`） | `agy --conversation <id>` |
| **Codex CLI** | `~/.codex/sessions/**/rollout-*.jsonl`（對話走 `codex app-server`） | `codex resume <id>` |
| **OpenCode (`opencode`)** | `~/.local/share/opencode/opencode.db`（對話走 `opencode acp`） | `opencode -s <id>` |

## 主要功能

- **所有 CLI 的對話在同一個清單**：預設「全部 CLI」檢視，依專案或時間分組，每筆以顏色標示是哪個 CLI；也可以切換成只看單一 CLI。新 session 可選擇要用哪個 CLI。
- **終端機裡的舊對話也能接續**：直接讀取各 CLI 存在本機的 session，不只是在本程式開過的對話。
- **多 Session 並存**：同時開啟多個對話並在背景執行，切換 AI 與對話不中斷。
- **連續下指令**：AI 回覆中仍可繼續輸入，訊息會排隊並在回覆完成後自動送出（比照 Claude Code CLI）；`Esc` 中斷時排隊內容會退回輸入框。
- **互動式工具權限確認卡片**：四種 CLI 都支援允許一次 / 總是允許 / 拒絕（快捷鍵 `Y` / `Enter` 允許、`N` / `Esc` 拒絕），不因需要確認權限而中斷。背景對話在等你確認時，側欄會閃爍並標示「等待確認」。
- **圖片與檔案附件**：在輸入框貼上或拖曳圖片即可附加到訊息；拖曳一般檔案也會以可點擊開啟的檔案卡片呈現，而不是只插入純文字路徑。
- **`@` 提及檔案**：輸入 `@` 會列出專案裡的檔案，選取後插入路徑。
- **動態模型與思考強度**：自動讀取各帳號實際可用模型，支援 Antigravity **Orchestrator（Planner + Executor 雙模型與各自思考強度）**。
- **完整的 `/` 指令**：各 CLI 自己的指令直接交給 CLI 執行，結果與在終端機輸入相同；Codex 的 `/compact`、`/review`、`/init`、`/diff` 也能用。`/model`、`/mode`、`/effort`、`/mcp` 等有圖形介面，`/usage` 以用量條顯示額度，Claude 的 `/context` 以長條圖顯示 context 佔用，`/config` 是四個 CLI 都能直接修改的設定面板。另支援自訂 Skills。
- **未安裝偵測**：未安裝的 CLI 會顯示安裝提示與一鍵複製指令，不會報錯。
- **內建深色主題對話框與彈性清理**：提供「專案 / 時間」檢視切換、即時搜尋、釘選置頂、改名、手動多選及 7 天 / 30 天快速清理（自動保護已釘選項目），並使用一致的深色主題確認框。
- **便利操作與通知**：支援點擊附件卡片與網址直接開啟、在系統原生終端機開啟接續對話，以及跨平台桌面通知。
- **繁體中文 / English 介面**：依系統語言自動選擇，側欄右上角可即時切換、不中斷目前對話。
- **更新提示**：啟動時檢查新版本；透過 Scoop、Homebrew 或 Linux 安裝腳本安裝時可一鍵更新，完成後自動重新開啟。

## 安裝 / 更新 / 解除安裝

### Windows（推薦：Scoop，免跳 SmartScreen 警告）

```powershell
# 安裝
scoop bucket add csm https://github.com/oscar-tung/Cli-Session-Manager
scoop install csm/cli-session-manager

# 更新
scoop update cli-session-manager

# 解除安裝
scoop uninstall cli-session-manager
```

### macOS（推薦：Homebrew Cask，含 ad-hoc 簽章並自動移除隔離標記）

```bash
# 安裝
brew tap oscar-tung/csm https://github.com/oscar-tung/Cli-Session-Manager.git
brew install --cask --no-quarantine oscar-tung/csm/cli-session-manager

# 更新
brew upgrade --cask cli-session-manager

# 解除安裝
brew uninstall --cask cli-session-manager
```

### Linux（AppImage 安裝腳本）

```bash
# 安裝 / 更新
curl -fsSL https://raw.githubusercontent.com/oscar-tung/Cli-Session-Manager/main/scripts/install-linux.sh | sh

# 解除安裝
curl -fsSL https://raw.githubusercontent.com/oscar-tung/Cli-Session-Manager/main/scripts/install-linux.sh | sh -s -- --uninstall
```

### 直接下載（GitHub Releases）

也可前往 [Releases](https://github.com/oscar-tung/Cli-Session-Manager/releases) 直接下載單一平台檔案（附 `SHA256SUMS.txt` 校驗碼）：

| 平台 | 檔案格式 | 說明 |
|---|---|---|
| **Windows** | `cli-session-manager-*-win-x64.zip` | 解壓前建議右鍵「內容 → 解除封鎖」以避免 SmartScreen 攔截 |
| **macOS** | `cli-session-manager-*-mac-arm64.dmg`（Apple Silicon）<br>`cli-session-manager-*-mac-x64.dmg`（Intel） | 拖進 Applications；若被 Gatekeeper 擋下請執行 `xattr -cr "/Applications/CLI Session Manager.app"` |
| **Linux** | `cli-session-manager-*-linux-x86_64.AppImage` | 加上執行權限 `chmod +x` 後直接執行 |

## 前置需求

- 需由使用者在本機自行安裝並登入對應的官方 CLI（`claude`、`agy`、`codex`、`opencode`），且執行檔位於 `PATH` 中。
- 本程式僅在個人本機環境透過官方 CLI 執行檔（ACP / headless / subcommand 模式）進行互動，**不**擷取或代理轉發認證 Token，僅供個人本機開發使用。

## 快捷鍵

macOS 上 `Ctrl` 改為 `Cmd`。

| 按鍵 | 功能 |
|---|---|
| `Enter` / `Shift+Enter` | 送出 / 換行 |
| `Ctrl+N` | 開新對話 |
| `Shift+Tab` | 切換執行模式（例如一般 / 自動接受 / 規劃） |
| `Esc` | 中斷 AI 回覆、關閉選單或面板 |
| `↑`（輸入框為空時） | 把排隊中的訊息拉回輸入框編輯 |
| `Y` / `Enter`、`N` / `Esc` | 權限確認卡片：允許 / 拒絕 |
| `Ctrl+=` / `Ctrl+-` / `Ctrl+0` | 放大 / 縮小 / 重設對話字級 |
| `/` | 開啟指令選單（輸入 `/help` 看全部指令） |

## License

MIT
