# Slash 指令對齊規格

讓 App 裡的 `/` 指令和四個 CLI（Claude Code、Antigravity、Codex、OpenCode）在終端機裡的指令一致：名稱照各 CLI，會跳出選單或設定的指令在 App 裡有對應的面板，一般指令交給 CLI 執行，只有終端機專屬的特例不支援。

- 狀態：草案
- 指令清單來源：各 CLI 官方文件（2026-12）
  - Claude Code：<https://code.claude.com/docs/en/commands.md>
  - Antigravity：<https://antigravity.google/docs/cli/reference.md>
  - Codex：<https://learn.chatgpt.com/docs/developer-commands?surface=cli>
  - OpenCode：<https://opencode.ai/docs/tui/>（只列常用指令，實測時補齊）

## 1. 原則

1. **名稱照各 CLI。** 指令名稱與別名都用該 CLI 自己的，例如 OpenCode 選模型是 `/models`，Codex 的權限是 `/permissions`。同一個功能在不同 CLI 名稱不同時，各自用自己的名稱。
2. **行為照各 CLI。** 終端機裡會跳出選單或設定畫面的指令，App 開對應的面板；終端機裡直接執行的指令，App 交給 CLI 執行。
3. **資料與寫入走 CLI 自己的機制。** 優先順序：CLI 提供的指令或 API（例如 Claude 的 `/config key=value`、Codex app-server）→ CLI 的命令列參數 → 直接改 CLI 的設定檔（用 `jsonc-parser` 只改單一值，保留註解與格式）。不自行重做 CLI 的邏輯。
4. **App 自己的指令保留為額外功能。** 見第 6 節。名稱和該 CLI 的指令衝突時，以 CLI 的為準。
5. **終端機專屬的特例不做。** 打了就提示要在終端機使用，並提供一鍵用終端機開啟目前的對話。
6. 遵守 AGENTS.md：跨平台、參數通過 `SAFE_ID` / `SAFE_TOKEN`、不經 shell、不讀取或轉送認證 token、介面文字用 `t()`。

## 2. 指令分類

| 分類 | 定義 | App 的行為 |
|---|---|---|
| A. 選單與設定 | 終端機裡會跳出選單、選擇器或設定畫面 | 開輸入框上方的面板（drawer），可以選擇、修改並寫回 |
| B. 一般指令 | 終端機裡直接執行，結果是一段輸出或一輪對話 | 交給 CLI 執行，結果顯示在對話裡；CLI 在背景模式不支援的，由 App 用 CLI 的其他機制做出相同結果 |
| C. 特例 | 終端機外觀、語音、其他平台、雲端或遠端連線、帳號方案頁面 | 不執行；顯示提示與「用終端機開啟」按鈕 |

## 3. 指令路由

使用者在 provider P 的對話中送出 `/name 參數` 時，依序判斷：

1. **P 的指令表**（第 5 節）有這個名稱或別名：依表中的類型處理。
   - `panel`：開對應的面板，參數傳給面板（例如 `/model opus` 直接切換）。
   - `cli`：原樣交給 CLI。
   - `app`：由 App 實作（CLI 背景模式不支援，但 App 能用其他機制做到）。
   - `terminal`：C 類，顯示提示與「用終端機開啟」。
2. **App 的額外指令**（第 6 節），且 P 沒有同名指令：由 App 處理。
3. **CLI 回報的指令清單**有這個名稱，例如 Skill、自訂指令、外掛指令（Claude 的 init 事件、ACP 的 `available_commands_update`）：交給 CLI。
4. **其他**：原樣交給 CLI，由 CLI 決定。Claude 會回覆「isn't available in this environment」，不花費額度。

`/` 選單顯示 P 的指令表、CLI 回報的指令與 App 的額外指令（標示「App」）。C 類指令也列出，但標示「終端機」。

### 實作

- 新增 `src/shared/cliCommands.ts`：每個 provider 一份指令表，取代 `shared/slashCommands.ts` 的 `UNIVERSAL_COMMANDS` 與 `main/skills.ts` 的 `extraCommands`。
  ```ts
  interface CliCommand {
    name: string
    aliases?: string[]
    kind: 'panel' | 'cli' | 'app' | 'terminal'
    /** panel / app 的處理函式代號，對應 renderer 的處理表 */
    handler?: string
    argsHint?: string
    /** 繁體中文原文，顯示前 t() */
    description: string
    /** 選取或不帶參數輸入時立即執行 */
    immediate?: boolean
  }
  ```
- `renderer/src/actions/send.ts` 的 `tryHandleLocalSlashCommand` 改成照上面的順序查表，移除 `APP_COMMANDS` 與 `DRAWER_COMMANDS` 的寫死邏輯。

## 4. 共用元件

| 元件 | 用途 | 用在 |
|---|---|---|
| 終端機提示 | C 類指令：說明「需要在終端機使用」，按鈕呼叫既有的 `openInTerminal` | 所有 C 類 |
| 訊息選擇器 | 從目前對話列出使用者訊息，選一則 | 復原、分支 |
| 對話選擇器 | 列出這個 CLI 的對話（沿用側邊欄資料），選一個開啟 | `/resume`、`/sessions`、`/switch`、`/conversation` |
| 開關與選項面板 | 沿用 `/config` 的設定面板樣式，單一項目 | `/fast`、`/sandbox`、`/thinking`、`/experimental` |
| 唯讀清單面板 | 分組顯示項目，可展開細節、開啟來源檔 | `/hooks`、`/warnings`、`/debug-config`、`/notifications` |

## 5. 各 CLI 指令表

欄位：
- **類**：A / B / C。
- **類型**：路由類型，對應第 3 節的 `panel`、`cli`、`app`、`terminal`。
- **現況**：✅ 已支援、⚠️ 部分支援、❌ 未支援。
- **做法**：目標行為與資料來源；標「待驗證」的要先查證可行性。

### 5.1 Claude Code

| 指令（別名） | 類 | 類型 | 現況 | 做法 |
|---|---|---|---|---|
| `/model` | A | panel | ✅ | 維持 |
| `/effort` | A | panel | ✅ | 維持 |
| `/config`（`/settings`） | A | panel | ✅ | 維持；`key=value` 參數直接寫入 |
| `/permissions`（`/allowed-tools`） | A | panel | ❌ | 列出使用者、專案、本機三層 `settings.json` 的 `permissions.allow/ask/deny`，可新增、刪除規則，寫回該層檔案 |
| `/mcp` | A | panel | ✅ | 維持 |
| `/plugin` | A | panel | ✅ | 維持 |
| `/skills` | A | panel | ✅ | 維持 |
| `/agents` | A | panel | ✅ | 維持 |
| `/hooks` | A | panel | ❌ | 唯讀列出三層 `settings.json` 與外掛的 `hooks`，依事件分組，可開啟來源檔 |
| `/memory` | A | panel | ❌ | 列出使用者、專案、本機的 CLAUDE.md 與自動記憶資料夾，選了用系統預設編輯器開啟；檔案不存在時可建立 |
| `/output-style` | A | panel | ⚠️ | 列出內建與 `output-styles` 資料夾裡的風格，選了用 `/config outputStyle=…` 寫入 |
| `/status` | A | panel | ✅ | 維持 |
| `/usage`（`/cost`、`/stats`） | A | panel | ✅ | 維持 |
| `/context` | A | panel | ✅ | 維持 |
| `/diff` | A | panel | ✅ | 維持 |
| `/resume`（`/continue`） | A | panel | ⚠️ | 開對話選擇器；帶參數時直接開啟指定的 id 或名稱 |
| `/rewind`（`/checkpoint`、`/undo`） | A | panel | ❌ | 訊息選擇器，選「只還原對話」、「只還原程式碼」或「兩者」。待驗證：Claude 背景模式回到某則訊息與還原檔案的參數（例如 `--resume-session-at`、檔案檢查點） |
| `/branch` | A | app | ❌ | 用 `--resume <id> --fork-session` 分出新對話並切換過去；帶參數時當成新對話名稱 |
| `/tasks`（`/bashes`） | A | panel | ❌ | 待驗證：背景模式下背景工作的生命週期；不可行就改列 C |
| `/add-dir` | A | app | ❌ | 存進對話的中繼資料，之後每輪都加 `--add-dir` 參數 |
| `/cd` | A | app | ❌ | 待驗證：對話換目錄後 Claude 能否接續（對話紀錄依專案目錄存放） |
| `/sandbox` | A | panel | ❌ | 開關，寫 `settings.json` 的 `sandbox.enabled` |
| `/fast` | A | panel | ⚠️ | 開關，執行 `/fast on` 或 `/fast off` |
| `/import` | A | panel | ⚠️ | 先執行 `/import --dry-run` 顯示結果，確認後執行 `/import --yes` |
| `/notifications` | A | panel | ❌ | 待驗證：資料來源；不可行就改列 C |
| `/bug`（`/share`）、`/feedback` | A | panel | ❌ | 待驗證：背景模式能否送出；不可行就改列 C |
| `/login`、`/logout` | A | panel | ✅ | 維持 |
| `/help` | A | panel | ✅ | 維持 |
| `/changelog`（`/release-notes`） | A | panel | ✅ | 維持 |
| `/doctor`（`/checkup`） | A | panel | ✅ | 維持 |
| `/copy [N]` | B | app | ⚠️ | 支援 N（倒數第 N 則回覆） |
| `/export [檔名]` | B | app | ✅ | 帶檔名時存檔，不帶時複製 |
| `/rename` | B | app | ✅ | 維持 |
| `/clear`（`/reset`、`/new`） | B | app | ✅ | 維持 |
| `/plan` | B | app | ✅ | 維持 |
| `/btw` | B | app | ❌ | 用 `--resume <id> --fork-session --no-session-persistence` 問一次，答案顯示在浮動框，不寫進對話 |
| `/fork` | B | app | ❌ | 和 `/branch` 相同，但不切換過去；帶參數時送出為新對話的第一句 |
| `/subtask` | B | cli | ❌ | 待驗證：背景模式能否執行；不可行就改列 C |
| `/reload-plugins` | B | cli | ⚠️ | 交給 CLI（目前被排除） |
| `/compact`、`/init`、`/goal`、`/recap`、`/insights`、`/autocompact`、`/advisor`、`/list-agents`（`/peers`）、`/code-review`（`/review`）、`/security-review`、`/ultrareview`、`/loop`、`/schedule`、`/usage-credits`（`/extra-usage`）、`/skill-doctor`、`/reload-skills`、`/team-onboarding`、`/auto-mode-setup`、`/heapdump`，以及所有 Skill | B | cli | ✅ | 維持 |
| `/theme`、`/color`、`/statusline`、`/keybindings`、`/terminal-setup`、`/scroll-speed`、`/tui`、`/focus`、`/voice`、`/radio`、`/buddy`、`/stickers`、`/powerup`、`/chrome`、`/desktop`（`/app`）、`/mobile`（`/ios`、`/android`）、`/ide`、`/install-github-app`、`/install-slack-app`、`/web-setup`、`/artifacts`、`/remote-control`（`/rc`）、`/remote-env`、`/teleport`（`/tp`）、`/background`（`/bg`）、`/stop`、`/workflows`、`/autofix-pr`、`/big-bets`、`/upgrade`、`/passes`、`/privacy-settings`、`/access`、`/project`、`/tags`、`/rate-limit-options`、`/exit`（`/quit`）、`/restart`（`/update`）、`/setup-bedrock`、`/setup-vertex` | C | terminal | ❌ | 終端機提示 |

### 5.2 Antigravity

| 指令（別名） | 類 | 類型 | 現況 | 做法 |
|---|---|---|---|---|
| `/model` | A | panel | ✅ | 維持；`/model <模型> <提示>` 用指定模型跑一次 |
| `/effort` | A | panel | ✅ | 維持 |
| `/config`（`/settings`） | A | panel | ✅ | 維持 |
| `/mcp` | A | panel | ✅ | 維持 |
| `/plugin`（`/plugins`） | A | panel | ✅ | 維持；參數 `install/uninstall/enable/disable/list` 交給 `agy plugin` |
| `/skills` | A | panel | ✅ | 維持；`/skills reload` 交給 CLI |
| `/agents` | A | panel | ⚠️ | 加上切換自訂代理：對話的中繼資料記錄代理，之後每輪加 `--agent`。待驗證：ACP 下的切換方式 |
| `/permissions` | A | panel | ❌ | 列出 `settings.json` 的 `permissions.allow/ask/deny`，可新增、刪除規則 |
| `/context` | A | panel | ⚠️ | 改成 context 用量圖。待驗證：資料來源 |
| `/usage`（`/quota`） | A | panel | ✅ | 維持 |
| `/credits` | A | panel | ❌ | 顯示剩餘 AI 點數與購買連結。待驗證：資料來源 |
| `/diff` | A | panel | ✅ | 維持 |
| `/help` | A | panel | ✅ | 維持 |
| `/changelog` | A | panel | ✅ | 維持 |
| `/resume`（`/switch`、`/conversation`） | A | panel | ⚠️ | 對話選擇器 |
| `/rewind`（`/undo`） | A | panel | ❌ | 訊息選擇器。待驗證：ACP 或命令列的回溯方式 |
| `/tasks` | A | panel | ❌ | 待驗證；不可行就改列 C |
| `/hooks` | A | panel | ❌ | 唯讀清單。待驗證：hooks 設定位置 |
| `/artifact` | A | panel | ❌ | 審閱計畫等產出。待驗證：ACP 是否傳送審閱請求 |
| `/projects` | A | panel | ❌ | 待驗證：本機專案清單的來源；雲端專案歸 C |
| `/thinking` | A | panel | ⚠️ | 開關，寫 `settings.json` 的 `showThinking`；`on`、`off` 參數直接寫入 |
| `/feedback` | A | panel | ❌ | 待驗證；不可行就改列 C |
| `/plan [任務]` | B | cli | ⚠️ | 交給 Antigravity（目前被 App 的 `/plan` 攔下） |
| `/copy [n\|btw]` | B | app | ⚠️ | 支援 n 與 btw |
| `/btw` | B | app | ❌ | 待驗證：不寫進對話的單次提問方式 |
| `/fork [project_id]`（`/branch`） | B | app | ❌ | 待驗證：ACP 分支方式 |
| `/add-dir` | B | app | ❌ | 對話的中繼資料記錄資料夾，之後每輪加 `--add-dir`。待驗證：ACP 的對應方式 |
| `/open <路徑>` | B | app | ❌ | 用系統預設程式開啟路徑（Electron `shell.openPath`） |
| `/migrate-agent-settings` | B | cli | ❌ | 待驗證：ACP 能否執行 |
| `/compact`、`/goal`、`/schedule`、`/browser`、`/grill-me`、`/teamwork`、`/learn`、`/boost`、`/swarm`、`/run-workflow`、`/agy-customizations`、`/antigravity-guide`、`/clear`（`/new`）、`/rename`、`/logout`，以及所有 Skill | B | cli / app | ✅ | 維持 |
| `/theme`、`/title`、`/statusline`、`/keybindings`、`/swarm board`、`/voice`、`/record`、`/detach`、`/remote-control`、`/credentials`（`/creds`）、`/exit`（`/quit`）、`/codesearch`（`/cs`、`/search`，已移除） | C | terminal | ❌ | 終端機提示 |

### 5.3 Codex

透過 `codex app-server` 實作。方法名稱以 app-server 的型別定義為準，標「待驗證」的要先確認存在。

| 指令（別名） | 類 | 類型 | 現況 | 做法 |
|---|---|---|---|---|
| `/model` | A | panel | ✅ | 維持（模型與思考強度） |
| `/permissions` | A | panel | ⚠️ | 打 `/permissions` 開現有的核准方式與沙盒面板 |
| `/config` | A | panel | ✅ | 維持 |
| `/mcp` | A | panel | ✅ | 維持；`verbose`、`login <name>` 參數 |
| `/plugins` | A | panel | ✅ | 維持 |
| `/skills` | A | panel | ✅ | 維持 |
| `/hooks` | A | panel | ❌ | 唯讀清單，來源 `config/read` 的 hooks |
| `/memories` | A | panel | ❌ | 記憶相關設定，寫入走 `config/value/write` |
| `/experimental` | A | panel | ❌ | 實驗功能開關。待驗證：功能清單的 API |
| `/agents` | A | panel | ❌ | 待驗證：代理清單與切換的 API |
| `/subagents` | A | panel | ❌ | 待驗證：切換子代理 thread 的 API |
| `/apps` | A | panel | ❌ | 列出連接器，選了插入輸入框。待驗證：API |
| `/presets` | A | panel | ❌ | 儲存並執行常用提示或指令。待驗證：存放位置 |
| `/status` | A | panel | ✅ | 維持 |
| `/usage` | A | panel | ✅ | 維持 |
| `/diff` | A | panel | ✅ | 維持 |
| `/review` | A | panel | ⚠️ | 範圍選單：未 commit 的變更、和基準分支比較、指定 commit、自訂說明，對應 `review/start` 的 target：`uncommittedChanges`、`baseBranch`、`commit`、`custom` |
| `/resume` | A | panel | ⚠️ | 對話選擇器 |
| `/approve` | A | panel | ❌ | 列出最近被自動審查拒絕的動作，選一個重試。待驗證：API |
| `/fast` | A | panel | ❌ | 開關，寫 `service_tier` 設定 |
| `/ps` | A | panel | ❌ | 背景終端機與最近的輸出。待驗證：API |
| `/import` | A | panel | ❌ | 待驗證：API；不可行就改列 C |
| `/feedback` | A | panel | ❌ | 待驗證：API；不可行就改列 C |
| `/warnings` | A | panel | ❌ | 唯讀清單。待驗證：API |
| `/debug-config` | A | panel | ❌ | 唯讀，`config/read` 加 `includeLayers` 顯示各層來源 |
| `/mention` | A | panel | ⚠️ | 打 `/mention` 開現有的 `@` 檔案選擇器 |
| `/delete` | A | panel | ⚠️ | 打 `/delete` 開現有的刪除確認 |
| `/compact`、`/init`、`/clear`、`/new`、`/rename`、`/copy`、`/export`、`/logout`、`/plan` | B | app | ✅ | 維持 |
| `/goal` | B | app | ❌ | 待驗證：goal 的 API |
| `/fork` | B | app | ❌ | `thread/fork`（待驗證），切換到新對話 |
| `/side`（`/btw`） | B | app | ❌ | 不寫進主對話的旁支提問。待驗證：ephemeral fork |
| `/recap` | B | app | ❌ | 待驗證：API；沒有就以一般提示請模型摘要 |
| `/cd` | B | app | ❌ | 待驗證：thread 換目錄 |
| `/pwd`（`/cwd`） | B | app | ❌ | 顯示對話的工作目錄 |
| `/archive` | B | app | ❌ | `thread/archive`（待驗證），並從列表移除 |
| `/stop`（`/clean`） | B | app | ❌ | 停止所有背景終端機。待驗證：API |
| `/vim`、`/keymap`、`/theme`、`/statusline`、`/title`、`/tui`、`/raw`、`/pets`（`/pet`）、`/voice`、`/ide`、`/app`、`/daemon`、`/worktree`、`/daybreak`、`/setup-default-sandbox`、`/quit`（`/exit`） | C | terminal | ❌ | 終端機提示 |

### 5.4 OpenCode

官方文件只列常用指令。實作前先用 `opencode` 的 ACP 指令清單與 `opencode api` 補齊，補上的指令照本節原則分類。

| 指令（別名） | 類 | 類型 | 現況 | 做法 |
|---|---|---|---|---|
| `/models` | A | panel | ⚠️ | 由 `/model` 改名為 `/models` |
| `/agents` | A | panel | ⚠️ | 加上切換代理。待驗證：ACP 的 mode 是否就是代理 |
| `/sessions` | A | panel | ⚠️ | 對話選擇器 |
| `/connect` | A | panel | ✅ | 維持 |
| `/undo` | B | app | ❌ | 回到上一則使用者訊息之前，連同檔案變更。待驗證：伺服器 API 的 revert |
| `/redo` | B | app | ❌ | 恢復 `/undo` 還原的內容。待驗證：伺服器 API 的 unrevert |
| `/btw` | B | app | ❌ | 待驗證：不寫進對話的單次提問方式 |
| `/new`、`/init`、`/review`、`/goal`、`/automation`、`/compact`、`/report`、`/browser`、`/opencode`，以及所有 Skill | B | cli / app | ✅ | 維持 |
| `/editor`、`/highlights` | C | terminal | ❌ | 終端機提示 |

## 6. App 的額外指令

保留，在 `/` 選單標示「App」。只在該 CLI 沒有同名指令時生效。

| 指令 | 用途 | 提供給 |
|---|---|---|
| `/mode` | 切換執行與授權模式 | 四個 CLI |
| `/terminal` | 在系統終端機接續目前的對話 | 四個 CLI |
| `/login` | 登入或重新驗證 | 沒有 `/login` 的 CLI |
| `/connect` | 連線 AI 服務 | 沒有 `/connect` 的 CLI |
| `/doctor` | 檢查 CLI 環境與連線 | 沒有 `/doctor` 的 CLI |
| `/usage`、`/status`、`/config`、`/diff`、`/changelog`、`/help`、`/copy`、`/export`、`/rename` | 面板與對話操作 | 沒有同名指令的 CLI |

## 7. 測試

每個指令都要在 App 裡實際執行一次，結果記在測試表（第 7.3 節）。

### 7.1 不動到使用者的東西

- **工作目錄**：在 App 的暫存工作區（`scratch-workspaces`）另建測試資料夾，不在使用者的專案裡執行。
- **對話**：只用測試時新開的對話；測完刪除，並確認各 CLI 的資料夾裡沒有殘留。
- **設定檔**：測試前備份，測完比對，有差異就還原。
  - Claude：`~/.claude/settings.json`、`~/.claude.json`
  - Antigravity：`~/.gemini/antigravity-cli/settings.json`
  - Codex：`~/.codex/config.toml`（不存在的話，測完刪除）
  - OpenCode：`~/.config/opencode/opencode.jsonc`
- **記憶與指引檔**：只在測試資料夾裡建立 CLAUDE.md、AGENTS.md，不改使用者既有的。
- **認證**：不讀取、不複製任何 token；登入、登出類指令只測到開啟流程為止，不實際登出。
- **其他**：會開瀏覽器、送出回報、安裝 App、購買或升級方案的指令，只測到出現確認畫面為止。

### 7.2 前提與成本

- 測試用本機已登入的帳號，會呼叫模型的指令會花費額度；這類指令用最短的提示。
- Codex 需要使用者先登入。
- 每批測試前先列出要測的指令與預估影響，經使用者同意再執行。

### 7.3 測試表

| CLI | 指令 | 類 | 預期 | 結果 | 備註 |
|---|---|---|---|---|---|

一個指令一列。結果填「通過」、「失敗」或「略過」，失敗與略過要在備註寫原因。

## 8. 分階段

| 階段 | 內容 |
|---|---|
| 1 | 指令表與路由（第 3 節）；名稱修正（OpenCode `/models`、Codex `/permissions`、`/mention`、`/delete`）；C 類終端機提示；小修正（`/copy N`、Antigravity `/plan` 交給 CLI、Claude `/reload-plugins`、`/resume` 對話選擇器、Antigravity `/thinking`、Claude `/output-style`） |
| 2 | 對話操作：復原（`/rewind`、`/undo`、`/redo`）、分支（`/branch`、`/fork`）、`/btw`、`/add-dir` |
| 3 | 設定與管理：`/permissions`、`/agents` 切換、Codex `/review` 範圍選單、Antigravity `/context`、`/hooks`、`/memory`、`/memories`、`/sandbox`、`/fast`、`/import`、`/experimental` |
| 4 | 其餘 A 類與 Codex 的 B 類：`/tasks`、`/ps`、`/stop`、`/approve`、`/apps`、`/presets`、`/warnings`、`/debug-config`、`/notifications`、`/feedback`、`/credits`、`/artifact`、`/projects`、`/goal`、`/recap`、`/cd`、`/pwd`、`/archive` |

每個階段：
1. 先查證該階段所有「待驗證」項目，查不到可行做法的改列 C，並更新本文件。
2. 實作。
3. 依第 7 節測試，填測試表。
4. 跑 `npm run typecheck`、`npm run build`。
5. 給使用者確認後再進下一階段。

## 9. 待決定

- C 類指令要不要出現在 `/` 選單裡（目前規劃：列出但標示「終端機」）。
- 復原（rewind）是否要支援「只還原程式碼」：取決於各 CLI 是否提供檔案檢查點。
