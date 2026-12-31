cask "cli-session-manager" do
  arch arm: "arm64", intel: "x64"

  version "0.2.4"
  sha256 arm:   "f1434cb229429558262c40fe83794e09c4c683d2c9b725e8b7d4aaa63693db68",
         intel: "cd496ce4df927437fdb01ca088cddd19a27aafa2e924f6f9a50637a5dc26b5b3"

  url "https://github.com/oscar-tung/Cli-Session-Manager/releases/download/v#{version}/cli-session-manager-#{version}-mac-#{arch}.dmg"
  name "CLI Session Manager"
  desc "Desktop UI to browse, resume and delete Claude Code, Antigravity, Codex, and OpenCode CLI sessions"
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
