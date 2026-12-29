cask "cli-session-manager" do
  version "0.2.0"
  sha256 "6a043ce3885af179259c7c0786f6ee13f9b7d9938534e6598fdef982a20a9f92"

  url "https://github.com/oscar-tung/Cli-Session-Manager/releases/download/v0.2.0/cli-session-manager-0.2.0-mac-arm64.dmg"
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
