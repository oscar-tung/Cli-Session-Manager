cask "cli-session-manager" do
  version "0.2.3"
  sha256 "d3b16cd387bc2595fb6eaab4549d1930fbdf6b4c846d936f9c79402f72d1e17b"

  url "https://github.com/oscar-tung/Cli-Session-Manager/releases/download/v0.2.3/cli-session-manager-0.2.3-mac-arm64.dmg"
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
