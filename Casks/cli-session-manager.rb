cask "cli-session-manager" do
  version "0.6.0"
  sha256 "d4c234a85af56aa51b6f4d737fbe44adf7dec6aba6a2ac699e6970c0d3cc7206"

  url "https://github.com/oscar-tung/Cli-Session-Manager/releases/download/v0.6.0/cli-session-manager-0.6.0-mac-arm64.dmg"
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
