cask "cli-session-manager" do
  version "0.1.0"
  sha256 "a904b7e747bfa2cfa568a7c121f720ee2cd3944b97307829440f473993cff7f5"

  url "https://github.com/oscar-tung/Cli-Session-Manager/releases/download/v0.1.0/cli-session-manager-0.1.0-mac-arm64.dmg"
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
