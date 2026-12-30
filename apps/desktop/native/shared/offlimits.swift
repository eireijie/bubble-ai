// The apps both helpers stay away from. Two lists, because reading and acting aren't the same risk:
// people point at an error in a terminal or a line of code, so bubble-eyes may read there, while
// bubble-hands must never work in one. What holds secrets is off limits to both.
import Foundation

/// Never read, pictured or worked in by either helper: passwords, keys, codes, wallets, and macOS's own login and security questions.
let secretApps: Set<String> = [
  "com.apple.keychainaccess", "com.apple.Passwords", "com.apple.SecurityAgent", "com.apple.loginwindow", "com.apple.wallet",
  "com.apple.LocalAuthentication.UIAgent", "com.apple.LocalAuthenticationRemoteService", "com.apple.coreservices.uiagent", "com.apple.AuthenticationServicesCore.AuthenticationServicesAgent", "com.apple.PassKit.PaymentAuthorizationUIExtension", "com.apple.ScreenSaver.Engine",
  "com.1password.1password", "com.agilebits.onepassword7", "com.bitwarden.desktop", "com.dashlane.dashlanephonefinal", "com.lastpass.LastPass", "org.keepassxc.keepassxc", "in.sinew.Enpass-Desktop",
  "com.nordsec.nordpass", "me.proton.pass.electron", "com.keepersecurity.passwordmanager", "com.roboform.desktop", "com.markmcguill.strongbox.mac", "com.markmcguill.strongbox",
  "com.callpod.keepermac.lite", "org.keeweb.keeweb", "com.outercorner.Secrets", "com.selznick.PasswordWallet", "com.apple.PasswordManagerBrowserExtensionHelper",
  "com.authy.authy-mac", "io.ente.auth.mac", "com.yubico.yubioath",
  "com.exodus.wallet", "io.exodus", "com.ledger.live", "com.electron.trezor-suite", "org.electrum.electrum",
]
let secretPrefix = ["com.lastpass.", "com.dashlane.", "com.bitwarden.", "org.keepass", "com.agilebits.", "com.1password.", "com.apple.security.", "com.apple.passwords.", "com.apple.localauthentication", "in.sinew.enpass", "com.nordpass.", "me.proton.pass"]
/// Some of macOS's own questions come from programs without a bundle id: then their name says it.
let secretNames: Set<String> = ["loginwindow", "securityagent", "coreauthd", "coreautha", "screensaverengine", "authorizationhost", "keychain access", "passwords"]

/// Never worked in: apps that change this Mac, run commands, reach other computers or drive other agents.
/// Working in one would be more than working in one app.
let never: Set<String> = [
  "com.apple.finder", "com.apple.AppStore", "com.apple.ScreenSharing", "com.apple.ScreenContinuity", "com.apple.dt.Xcode", "com.apple.archiveutility", "com.apple.SoftwareUpdate",
  "com.apple.RemoteDesktop", "com.apple.ColorSyncUtility", "com.apple.audio.AudioMIDISetup", "com.apple.AppleScriptUtility", "com.apple.FolderActionsSetup",
  "com.apple.systempreferences",
  "com.apple.Terminal", "com.apple.ScriptEditor2", "com.apple.Automator", "com.apple.shortcuts", "com.apple.ActivityMonitor", "com.apple.Console",
  "com.apple.DiskUtility", "com.apple.installer", "com.apple.MigrateAssistant", "com.apple.BootCampAssistant", "com.apple.DirectoryUtility",
  "com.googlecode.iterm2", "dev.warp.Warp-Stable", "com.mitchellh.ghostty", "net.kovidgoyal.kitty", "org.alacritty", "co.zeit.hyper", "com.github.wez.wezterm",
  "com.microsoft.VSCode", "com.microsoft.VSCodeInsiders", "org.gnu.Emacs", "org.vim.MacVim", "com.qvacua.VimR", "com.barebones.bbedit", "com.panic.Transmit", "com.binarynights.ForkLift", "com.cocoatech.PathFinder", "com.visualstudio.code.oss", "com.vscodium", "com.todesktop.230313mzl4w4u92", "com.exafunction.windsurf", "dev.zed.Zed", "com.panic.Nova", "com.sublimetext.4", "com.google.android.studio", "com.google.antigravity",
  "com.anthropic.claudefordesktop", "com.openai.chat", "com.openai.codex", "com.lmstudio.lmstudio", "com.ollama.ollama", "ai.perplexity.mac",
  "com.raycast.macos", "com.runningwithcrayons.Alfred", "org.hammerspoon.Hammerspoon", "com.hegenberg.BetterTouchTool", "com.stairways.keyboardmaestro.editor", "com.contextsformac.Contexts",
  "com.carriez.rustdesk", "com.microsoft.rdc.macos", "com.utmapp.UTM", "com.docker.docker", "dev.kdrag0n.MacVirt", "com.tailscale.ipn.macos", "io.tailscale.ipn.macsys",
]
let neverPrefix = ["ai.bubbleai.", "ai.bubblebeta.", "com.binarynights.", "com.p5sys.jump.", "com.edovia.screens", "com.jetbrains.", "com.teamviewer.", "com.anydesk.", "com.philandro.anydesk", "com.realvnc.", "com.parallels.", "com.vmware.", "org.virtualbox.", "com.citrix.", "com.todesktop.", "com.warp", "dev.warp.", "com.apple.systemuiserver"]

private func starts(_ bundle: String, _ with: [String]) -> Bool { with.contains { bundle.lowercased().hasPrefix($0.lowercased()) } }
/// Compared without case, as macOS itself does.
private let secretLower = Set(secretApps.map { $0.lowercased() })
func isSecretApp(_ bundle: String) -> Bool { secretLower.contains(bundle.lowercased()) || starts(bundle, secretPrefix) }
func refused(_ bundle: String) -> Bool { isSecretApp(bundle) || never.contains(bundle) || starts(bundle, neverPrefix) }

/// Browsers by bundle id; anything that starts with one of these is one too (betas, installed web apps).
let browserApps = [
  "com.google.chrome", "com.apple.safari", "com.apple.safaritechnologypreview", "org.mozilla", "com.microsoft.edgemac", "com.brave.browser", "company.thebrowser", "com.vivaldi.vivaldi",
  "com.operasoftware", "org.chromium.chromium", "app.zen-browser", "com.kagi", "com.duckduckgo.macos.browser", "ai.perplexity.comet", "com.openai.atlas", "net.imput.helium", "org.torproject", "com.sigmaos",
]
func isBrowserApp(_ bundle: String) -> Bool { let id = bundle.lowercased(); return browserApps.contains { id == $0 || id.hasPrefix($0 + ".") } }
