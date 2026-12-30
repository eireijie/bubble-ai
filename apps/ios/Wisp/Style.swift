import SwiftUI

/**
 * Bubble AI's look on the phone: dark first with matching light colors, the system font, 12pt cards, glass circle buttons and pill buttons. Liquid Glass floats over content on iOS 26 and
 * later (frosted material before). The colors come from the approved design (Palette below).
 */
enum Corner {
  /** cards, screens, sheets */
  static let card: CGFloat = 12
  /** small chips (a team chart's cards) */
  static let tile: CGFloat = 10
  /** sheets: a modest rounded top */
  static let sheet: CGFloat = 16
}

extension View {
  /** A content card: a sharp-cornered surface with a 1px border. */
  func card(_ radius: CGFloat = Corner.card, padding: CGFloat = 16) -> some View {
    self.padding(padding).background(RoundedRectangle(cornerRadius: radius, style: .continuous).fill(Palette.card))
      .overlay(RoundedRectangle(cornerRadius: radius, style: .continuous).strokeBorder(Palette.cardBorder))
  }

  /** Liquid Glass in a rounded rectangle, for controls floating over content. */
  @ViewBuilder func glass(_ radius: CGFloat = Corner.card, tint: Color? = nil, interactive: Bool = false) -> some View {
    if #available(iOS 26, *) {
      self.glassEffect(glassStyle(tint, interactive), in: .rect(cornerRadius: radius, style: .continuous))
    } else {
      self.background(.regularMaterial, in: RoundedRectangle(cornerRadius: radius, style: .continuous))
    }
  }

  /** Liquid Glass in a capsule. */
  @ViewBuilder func glassCapsule(tint: Color? = nil, interactive: Bool = false) -> some View {
    if #available(iOS 26, *) {
      self.glassEffect(glassStyle(tint, interactive), in: .capsule)
    } else {
      self.background(.regularMaterial, in: Capsule())
    }
  }

  /** The one main action on a screen: a big, prominent capsule. */
  @ViewBuilder func primaryButton() -> some View {
    // the app's tint is the text color (black, or white in dark mode), so the label is the background's color
    if #available(iOS 26, *) {
      self.foregroundStyle(Color(.systemBackground)).buttonStyle(.glassProminent).buttonBorderShape(.capsule).controlSize(.large)
    } else {
      self.foregroundStyle(Color(.systemBackground)).buttonStyle(.borderedProminent).buttonBorderShape(.capsule).controlSize(.large)
    }
  }

  /** Everything else that's a button: a glass capsule. */
  @ViewBuilder func secondaryButton() -> some View {
    if #available(iOS 26, *) {
      self.buttonStyle(.glass).buttonBorderShape(.capsule)
    } else {
      self.buttonStyle(.bordered).buttonBorderShape(.capsule)
    }
  }

  /** The page color behind a screen; hides a list's own grey so the design's ground shows. */
  func groundBackground(_ color: Color = Palette.ground) -> some View {
    self.scrollContentBackground(.hidden).background(color.ignoresSafeArea())
  }
}

@available(iOS 26, *)
private func glassStyle(_ tint: Color?, _ interactive: Bool) -> Glass {
  var g = Glass.regular
  if let tint { g = g.tint(tint) }
  if interactive { g = g.interactive() }
  return g
}

/**
 * A plain line icon, like the design's: no colored tile behind it. (The old tile took a color;
 * callers still pass one, and it is ignored, so every screen gets the plain look.)
 */
struct IconTile: View {
  var symbol: String
  var color: Color = .secondary
  var size: CGFloat = 38

  var body: some View {
    Image(systemName: symbol)
      .font(.system(size: size * 0.52, weight: .regular))
      .foregroundStyle(Palette.muted)
      .frame(width: size, height: size)
      .accessibilityHidden(true)
  }
}

/** A colored dot with a soft glow, for status. */
struct GlowDot: View {
  var color: Color
  var body: some View {
    Circle().fill(color).frame(width: 8, height: 8).shadow(color: color.opacity(0.6), radius: 3)
  }
}
