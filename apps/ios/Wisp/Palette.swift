import SwiftUI

/* The design's colours, shared with the widget extension. */

extension UIColor {
  convenience init(hex: UInt32) {
    self.init(red: CGFloat((hex >> 16) & 0xff) / 255, green: CGFloat((hex >> 8) & 0xff) / 255, blue: CGFloat(hex & 0xff) / 255, alpha: 1)
  }
}

extension Color {
  /** A color that changes with light and dark mode. */
  init(light: UInt32, dark: UInt32) {
    self.init(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(hex: dark) : UIColor(hex: light) })
  }

  /** A translucent color that changes with light and dark mode. */
  init(light: UInt32, lightAlpha: Double, dark: UInt32, darkAlpha: Double) {
    self.init(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(hex: dark).withAlphaComponent(darkAlpha) : UIColor(hex: light).withAlphaComponent(lightAlpha) })
  }

  init(hex: UInt32) { self.init(uiColor: UIColor(hex: hex)) }
}

/** The design's colors. Dark is the design; light is its matching twin. */
enum Palette {
  /** the page behind everything (chat list, chat) */
  static let ground = Color(light: 0xFFFFFF, dark: 0x121212)
  /** sheets and settings pages */
  static let sheet = Color(light: 0xFFFFFF, dark: 0x121212)
  /** grouped rows and tiles */
  static let card = Color(light: 0xECECF5, dark: 0x1F1F1F)
  /** glass circle buttons, pills, the tab bar */
  static let control = Color(light: 0xECECF5, dark: 0x1F1F1F)
  /** search fields */
  static let field = Color(light: 0xDFDFEC, dark: 0x2A2A2A)
  /** an agent's chat bubble */
  static let bubble = Color(light: 0xECECF5, dark: 0x1F1F1F)
  static let text = Color(light: 0x0D0D0F, dark: 0xF0F0F0)
  static let muted = Color(light: 0x424246, dark: 0xB2B2B2)
  static let faint = Color(light: 0x696A6D, dark: 0x818181)
  static let separator = Color(light: 0xC3C3CC, dark: 0x333333)
  static let hairline = Color(light: 0xC3C3CC, dark: 0x333333)
  /** the 1px edge on cards and panels */
  static let cardBorder = Color(light: 0xC3C3CC, dark: 0x333333)
  /** the Bubble AI accent: checkmarks, switches, links and highlights (web --wisp-strong / --wisp) */
  static let accent = Color(light: 0x6D53C5, dark: 0xB2A0FF)
  /** your own message bubbles: Bubble AI violet with dark words (web --bubble-me) */
  static let mine = Color(light: 0x6D53C5, dark: 0xB2A0FF)
  static let mineInk = Color(light: 0xFCFCFC, dark: 0x16112B)
  static let red = Color(light: 0xD92D3A, dark: 0xFF6B6B)

  // MARK: small pops of color (pop-Palette). A pop is a solid icon or dot, usually on a 16% tint of itself; never a fill behind text.

  /** each tab's accent: its icon and highlight while you are on it */
  static let tabInbox = Color(light: 0xC77700, dark: 0xFF9F0A)
  static let tabChats = Color(light: 0x0A6FE0, dark: 0x0A84FF)
  static let tabAgents = Color(light: 0x9B3FD0, dark: 0xBF5AF2)
  static let tabComputers = Color(light: 0x0A8FB8, dark: 0x64D2FF)
  /** online and done: dots, checks, "handed back" */
  static let statusOnline = Color(light: 0x1E9E52, dark: 0x30D158)
  /** working: pulsing dots and the working line */
  static let statusWorking = Color(light: 0x0A6FE0, dark: 0x0A84FF)
  /** needs you: approvals, help requests, "took control" */
  static let statusNeeds = Color(light: 0xC47300, dark: 0xFEA92F)
  /** a problem, or recording */
  static let statusProblem = Color(light: 0xD92D3A, dark: 0xFF453A)
  /** offline and idle stay gray on purpose */
  static let statusOffline = Color(light: 0x7C7C86, dark: 0x919191)
  /** The same five colors as text (the pill words and status lines): 4.5:1 or better on white, the page ground and their own 16% tint in light; lighter in dark. */
  static let statusOnlineText = Color(light: 0x0F6F34, dark: 0x6EE58F)
  static let statusWorkingText = Color(light: 0x0A5CC4, dark: 0x7FB8FF)
  static let statusNeedsText = Color(light: 0x8F5200, dark: 0xFFC15C)
  static let statusProblemText = Color(light: 0xB3202C, dark: 0xFF8C85)
  static let statusOfflineText = Color(light: 0x5F5F68, dark: 0xB7B7B7)
  /** @mentions */
  static let mention = tabAgents
  /** computer and device icons */
  static let computer = tabComputers
  /** the tools while you are in control of a computer */
  static let toolTeach = statusProblem
  static let toolClipboard = Color(light: 0xB38F00, dark: 0xFFD60A)
  static let toolKeys = tabComputers
  static let toolScreenshot = tabAgents
  /** the call button's icon */
  static let call = statusOnline
}

extension Color {
  /** The 16% tint that sits behind a solid pop. */
  var tint16: Color { opacity(0.16) }
}
