cask "cli-session-manager" do
  arch arm: "arm64", intel: "x64"

  version "0.2.6"
  sha256 arm:   "50a17aaa109351d82a3c6a6003d59c7ad0aed5c887c0756ad07fdd24e923b48a",
         intel: "2d4b0b899c8bd33f65175548bb4d8d92250472663cde23b28ad856ab9be8c80e"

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
    "~/Library/Application Support/CLI Session Manager",
    "~/Library/Application Support/cli-session-manager",
    "~/Library/Preferences/com.local.cli-session-manager.plist",
    "~/Library/Saved Application State/com.local.cli-session-manager.savedState",
  ]
end
