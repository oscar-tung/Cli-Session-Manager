cask "cli-session-manager" do
  version "0.5.0"
  sha256 "c926a3c4e5a93db901347d965e1af4a45c33b5d17ae5129eea706412b6076ce6"

  url "https://github.com/oscar-tung/Cli-Session-Manager/releases/download/v0.5.0/cli-session-manager-0.5.0-mac-arm64.dmg"
  name "CLI Session Manager"
  desc "Desktop UI to browse, resume and delete Claude Code, Antigravity, and Codex CLI sessions"
  homepage "https://github.com/oscar-tung/Cli-Session-Manager"

  app "CLI Session Manager.app"

  postflight do
    system_command "/usr/bin/xattr",
                   args: ["-dr", "com.apple.quarantine", "#{appdir}/CLI Session Manager.app"],
                   sudo: false,
                   must_succeed: false
  end

  zap trash: [
    "~/Library/Application Support/cli-session-manager",
    "~/Library/Preferences/com.local.cli-session-manager.plist",
    "~/Library/Saved Application State/com.local.cli-session-manager.savedState",
  ]
end
