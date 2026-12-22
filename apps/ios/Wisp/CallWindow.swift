import SwiftUI
import UIKit

/**
 * The full-screen call, in a window of its own: it can come up over any screen or sheet, and going
 * away leaves that screen exactly as it was.
 */
@MainActor
enum CallWindow {
  private(set) static var window: UIWindow?

  private static var reduceMotion: Bool { UIAccessibility.isReduceMotionEnabled || WispPreferences.standard.bool(forKey: ThemeSettings.motionKey) }

  static func show(_ call: CallController, store: Store) {
    guard window == nil, let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first else { return }
    // the chat's keyboard stays behind otherwise
    UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
    let host = UIHostingController(rootView: CallWindowRoot(call: call).environment(store))
    host.view.backgroundColor = .clear
    let made = UIWindow(windowScene: scene)
    // above the app and its sheets, below the system's alerts
    made.windowLevel = .normal + 1
    made.backgroundColor = .clear
    made.rootViewController = host
    made.accessibilityViewIsModal = true
    window = made
    made.makeKeyAndVisible()
    BubbleTouch.install()
    if reduceMotion { host.view.alpha = 0 } else { host.view.transform = CGAffineTransform(translationX: 0, y: made.bounds.height) }
    UIView.animate(withDuration: reduceMotion ? 0.2 : 0.3, delay: 0, options: .curveEaseOut) {
      host.view.alpha = 1
      host.view.transform = .identity
    } completion: { _ in
      UIAccessibility.post(notification: .screenChanged, argument: host.view)
    }
  }

  static func hide() {
    guard let leaving = window, let view = leaving.rootViewController?.view else { return }
    window = nil
    leaving.endEditing(true)
    leaving.isUserInteractionEnabled = false
    leaving.windowScene?.windows.first { $0 !== leaving && $0.windowLevel == .normal }?.makeKey()
    let reduced = reduceMotion
    UIView.animate(withDuration: reduced ? 0.2 : 0.25, delay: 0, options: .curveEaseIn) {
      if reduced { view.alpha = 0 } else { view.transform = CGAffineTransform(translationX: 0, y: leaving.bounds.height) }
    } completion: { _ in
      leaving.isHidden = true
      leaving.rootViewController = nil
      UIAccessibility.post(notification: .screenChanged, argument: nil)
    }
  }
}

/** What the call's window shows; it takes itself down when the call shrinks or ends. */
private struct CallWindowRoot: View {
  @Environment(Store.self) private var store
  @AppStorage(ThemeSettings.modeKey, store: WispPreferences.standard) private var mode = ThemeSettings.defaultMode
  var call: CallController

  private var up: Bool { store.call === call && call.expanded }

  var body: some View {
    CallScreen(call: call)
      .preferredColorScheme(mode == "dark" ? .dark : mode == "light" ? .light : nil)
      .appearance()
      .onChange(of: up, initial: true) { _, up in if !up { CallWindow.hide() } }
  }
}
