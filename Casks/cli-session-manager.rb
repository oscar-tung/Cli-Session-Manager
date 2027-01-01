cask "cli-session-manager" do
  arch arm: "arm64", intel: "x64"

  version "0.2.5"
  sha256 arm:   "14361053bea26306c5a39baef70fbf079ca5240b6ae6a3f96fef588290d01d03",
         intel: "f09a8e4210712cd7acd66dad45a5c23ba7766decb4d4fd1ee44608ecb19ef273"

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
