import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'

const { values } = parseArgs({
  options: {
    version: { type: 'string' },
    'win-file': { type: 'string' },
    'win-sha': { type: 'string' },
    'mac-file': { type: 'string' },
    'mac-sha': { type: 'string' },
    'mac-arm-file': { type: 'string' },
    'mac-arm-sha': { type: 'string' },
    'mac-x64-file': { type: 'string' },
    'mac-x64-sha': { type: 'string' },
    'out-dir': { type: 'string' }
  }
})

const version = (values.version || '0.2.0').replace(/^v/, '')
const winFile = values['win-file'] || `cli-session-manager-${version}-win-x64.zip`
const winSha = values['win-sha'] || '0'.repeat(64)
const macArmSha = values['mac-arm-sha'] || values['mac-sha'] || '0'.repeat(64)
const macX64Sha = values['mac-x64-sha'] || '0'.repeat(64)

const repo = 'https://github.com/oscar-tung/Cli-Session-Manager'
const baseUrl = `${repo}/releases/download/v${version}`

const scoopManifest = {
  version,
  description: 'Desktop UI to browse, resume and delete Claude Code / Antigravity / Codex / OpenCode CLI sessions',
  homepage: repo,
  license: 'MIT',
  architecture: {
    '64bit': {
      url: `${baseUrl}/${winFile}`,
      hash: winSha
    }
  },
  shortcuts: [['CLI Session Manager.exe', 'CLI Session Manager']],
  checkver: 'github',
  autoupdate: {
    architecture: {
      '64bit': {
        url: `${repo}/releases/download/v$version/cli-session-manager-$version-win-x64.zip`
      }
    }
  }
}

const caskContent = `cask "cli-session-manager" do
  arch arm: "arm64", intel: "x64"

  version "${version}"
  sha256 arm:   "${macArmSha}",
         intel: "${macX64Sha}"

  url "${repo}/releases/download/v#{version}/cli-session-manager-#{version}-mac-#{arch}.dmg"
  name "CLI Session Manager"
  desc "Desktop UI to browse, resume and delete Claude Code, Antigravity, Codex, and OpenCode CLI sessions"
  homepage "${repo}"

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
`

const root = values['out-dir'] || process.cwd()
mkdirSync(join(root, 'bucket'), { recursive: true })
mkdirSync(join(root, 'Casks'), { recursive: true })

writeFileSync(join(root, 'bucket', 'cli-session-manager.json'), JSON.stringify(scoopManifest, null, 2) + '\n', 'utf8')
writeFileSync(join(root, 'Casks', 'cli-session-manager.rb'), caskContent, 'utf8')

console.log(`Updated Scoop manifest and Homebrew Cask for v${version}`)
