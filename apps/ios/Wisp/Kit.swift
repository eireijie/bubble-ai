import SwiftUI

// The pieces the redrawn screens are built from (the iPhone page of the December 22 boards): grouped
// rows, captions, pills, a segmented bar, a search box and a drop-down menu. Colours work in light and dark.

enum Kit {
  static let card = Color(light: 0xF1F1F6, dark: 0x1B1B1B)
  /** a round or pill button that isn't the main one */
  static let raised = Color(light: 0xE4E4EC, dark: 0x2F2F2F)
  /** the track under a segmented bar, a field inside a card */
  static let well = Color(light: 0xE4E4EC, dark: 0x121212)
  static let thumb = Color(light: 0xFFFFFF, dark: 0x393939)
  static let field = Color(light: 0xECECF2, dark: 0x242424)
  static let menu = Color(light: 0xFFFFFF, dark: 0x262626)
  static let menuLine = Color(light: 0xDCDCE4, dark: 0x3B3B3B)
  static let picked = Color(light: 0xE7E1FB, dark: 0x3A3550)
  static let line = Color(light: 0xDCDCE4, dark: 0x2C2C2C)
  static let icon = Color(light: 0x4A4A50, dark: 0xC9C9C9)
  static let on = Color(light: 0x1E9E52, dark: 0x5DDC8C)
  static let main = Color(light: 0x16161A, dark: 0xF2F2F2)
  static let mainInk = Color(light: 0xFFFFFF, dark: 0x161616)
  static let radius: CGFloat = 14
}

/** A small grey line over a card. */
struct KitCaption: View {
  var text: String
  init(_ text: String) { self.text = text }
  var body: some View {
    Text(text).font(.system(size: 14)).foregroundStyle(Palette.muted)
      .padding(.horizontal, 16).padding(.bottom, 7)
      .frame(maxWidth: .infinity, alignment: .leading)
      .accessibilityAddTraits(.isHeader)
  }
}

/** Rows in one rounded card, with a thin line between them that starts under the words (`inset`). */
struct KitCard<Content: View>: View {
  var inset: CGFloat = 50
  /** false: rows with nothing between them (Explore and your settings) */
  var lines = true
  @ViewBuilder var content: Content

  var body: some View {
    VStack(spacing: 0) {
      Group(subviews: content) { rows in
        ForEach(rows.indices, id: \.self) { i in
          if lines && i > 0 { Rectangle().fill(Kit.line).frame(height: 1).padding(.leading, inset) }
          rows[i]
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(Kit.card)
    .clipShape(RoundedRectangle(cornerRadius: Kit.radius, style: .continuous))
  }
}

/** A row's face: a line icon (or anything else), words, a smaller second line, and what's at its end. */
struct KitRow<Leading: View, Trailing: View>: View {
  var title: String
  var sub: String?
  var subColor: Color
  var bold: Bool
  var tint: Color
  var minHeight: CGFloat
  @ViewBuilder var leading: Leading
  @ViewBuilder var trailing: Trailing

  init(_ title: String, sub: String? = nil, subColor: Color = Palette.faint, bold: Bool = false, tint: Color = Palette.text, minHeight: CGFloat = 52,
       @ViewBuilder leading: () -> Leading, @ViewBuilder trailing: () -> Trailing) {
    self.title = title; self.sub = sub; self.subColor = subColor; self.bold = bold; self.tint = tint; self.minHeight = minHeight
    self.leading = leading(); self.trailing = trailing()
  }

  var body: some View {
    HStack(spacing: 14) {
      leading
      VStack(alignment: .leading, spacing: 1) {
        Text(title).font(.system(size: 16, weight: bold ? .semibold : .regular)).foregroundStyle(tint)
        if let sub, !sub.isEmpty { Text(sub).font(.system(size: 13.5)).foregroundStyle(subColor) }
      }
      .multilineTextAlignment(.leading)
      Spacer(minLength: 4)
      trailing
    }
    .padding(.horizontal, 16).padding(.vertical, 8)
    .frame(minHeight: minHeight)
    .contentShape(Rectangle())
  }
}

/** A row's plain line icon. */
struct KitIcon: View {
  var symbol: String
  var tint: Color = Kit.icon
  init(_ symbol: String, tint: Color = Kit.icon) { self.symbol = symbol; self.tint = tint }
  @Environment(\.colorScheme) private var scheme
  /** Apple fills a smiley in on dark; its inverse is the outline there */
  private var drawn: String { symbol == "face.smiling" && scheme == .dark ? "face.smiling.inverse" : symbol }
  var body: some View { Image(systemName: drawn).font(.system(size: 17)).foregroundStyle(tint).frame(width: 20).accessibilityHidden(true) }
}

/** What a row says at its end: a value and a chevron (or up-down arrows for a menu). */
struct KitValue: View {
  enum End { case chevron, menu, none }
  var text: String
  var end: End = .chevron
  init(_ text: String = "", end: End = .chevron) { self.text = text; self.end = end }
  var body: some View {
    HStack(spacing: 6) {
      if !text.isEmpty { Text(text).font(.system(size: 16)).foregroundStyle(Palette.muted).lineLimit(1) }
      switch end {
      case .chevron: Image(systemName: "chevron.right").font(.system(size: 13, weight: .semibold)).foregroundStyle(Palette.faint)
      case .menu: Image(systemName: "chevron.up.chevron.down").font(.system(size: 12, weight: .medium)).foregroundStyle(Palette.faint)
      case .none: EmptyView()
      }
    }
    .accessibilityElement(children: .combine)
  }
}

extension KitRow where Leading == KitIcon {
  init(_ symbol: String, _ title: String, sub: String? = nil, subColor: Color = Palette.faint, bold: Bool = false, tint: Color = Palette.text, minHeight: CGFloat = 52, @ViewBuilder trailing: () -> Trailing) {
    self.init(title, sub: sub, subColor: subColor, bold: bold, tint: tint, minHeight: minHeight, leading: { KitIcon(symbol) }, trailing: trailing)
  }
}

extension KitRow where Leading == KitIcon, Trailing == KitValue {
  /** the everyday row: icon, words, value, chevron */
  init(_ symbol: String, _ title: String, value: String = "", sub: String? = nil, subColor: Color = Palette.faint, end: KitValue.End = .chevron, minHeight: CGFloat = 52) {
    self.init(symbol, title, sub: sub, subColor: subColor, minHeight: minHeight) { KitValue(value, end: end) }
  }
}

/** A switch row. The whole row is the switch for VoiceOver. */
struct KitSwitch: View {
  var symbol: String?
  var title: String
  var sub: String?
  @Binding var isOn: Bool
  init(_ symbol: String? = nil, _ title: String, sub: String? = nil, isOn: Binding<Bool>) { self.symbol = symbol; self.title = title; self.sub = sub; _isOn = isOn }
  var body: some View {
    Toggle(isOn: $isOn) {
      HStack(spacing: 14) {
        if let symbol { KitIcon(symbol) }
        VStack(alignment: .leading, spacing: 1) {
          Text(title).font(.system(size: 16)).foregroundStyle(Palette.text)
          if let sub { Text(sub).font(.system(size: 13.5)).foregroundStyle(Palette.faint) }
        }
      }
    }
    .tint(Kit.on)
    .padding(.horizontal, 16).padding(.vertical, 8)
    .frame(minHeight: sub == nil ? 52 : 62)
  }
}

/** A pill's face, for a Button, NavigationLink or Menu label. `grow` fills the width it's given. */
struct KitPillLabel: View {
  var title: String
  var symbol: String? = nil
  var main = false
  var grow = false
  var height: CGFloat = 44
  var tint: Color? = nil
  /** a small count after the words */
  var count: Int = 0
  @Environment(\.isEnabled) private var enabled
  var body: some View {
    HStack(spacing: 8) {
      if let symbol { Image(systemName: symbol).font(.system(size: 14, weight: .medium)) }
      Text(title).font(.system(size: 15, weight: .semibold)).lineLimit(1)
      if count > 0 { KitCount(count, size: 21) }
    }
    .foregroundStyle(tint ?? (main ? Kit.mainInk : Palette.text))
    .padding(.horizontal, 18)
    .frame(maxWidth: grow ? .infinity : nil).frame(height: height)
    .background(Capsule().fill(main ? Kit.main : Kit.raised))
    .opacity(enabled ? 1 : 0.45)
    .contentShape(Capsule())
  }
}

struct KitPill: View {
  var title: String
  var symbol: String? = nil
  var main = false
  var grow = false
  var height: CGFloat = 44
  var tint: Color? = nil
  var count: Int = 0
  var action: () -> Void
  var body: some View {
    Button(action: action) { KitPillLabel(title: title, symbol: symbol, main: main, grow: grow, height: height, tint: tint, count: count) }.buttonStyle(.press)
  }
}

/** A lavender count, like unread messages or sessions at work. */
struct KitCount: View {
  var n: Int
  var size: CGFloat = 22
  init(_ n: Int, size: CGFloat = 22) { self.n = n; self.size = size }
  var body: some View {
    Text(n > 99 ? "99+" : "\(n)").font(.system(size: size * 0.6, weight: .bold)).monospacedDigit().foregroundStyle(Palette.mineInk)
      .padding(.horizontal, size * 0.3).frame(minWidth: size, minHeight: size).background(Capsule().fill(Palette.accent))
  }
}

/** Side by side choices, one picked: Low / Medium / High, Notes / Files / Passwords. */
struct KitSeg<Value: Hashable>: View {
  var options: [(Value, String)]
  @Binding var selection: Value
  var label: String
  var height: CGFloat = 38
  /** the track, when the bar sits inside a card */
  var track: Color = Kit.card

  var body: some View {
    HStack(spacing: 2) {
      ForEach(Array(options.enumerated()), id: \.offset) { _, o in
        let on = o.0 == selection
        Button { selection = o.0 } label: {
          Text(o.1).font(.system(size: 15, weight: on ? .semibold : .regular)).lineLimit(1).minimumScaleFactor(0.75)
            .foregroundStyle(on ? Palette.text : Palette.muted)
            .frame(maxWidth: .infinity).frame(height: height)
            .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(on ? Kit.thumb : .clear))
            // drawn 38 tall in a 44 bar, pressed anywhere in it
            .contentShape(Rectangle().inset(by: -3))
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
      }
    }
    .padding(3)
    .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(track))
    .accessibilityElement(children: .contain).accessibilityLabel(label)
  }
}

/** The round search box over a list. */
struct KitSearch: View {
  var prompt: String
  @Binding var text: String
  var onSubmit: () -> Void = {}
  var body: some View {
    HStack(spacing: 9) {
      Image(systemName: "magnifyingglass").font(.system(size: 16)).foregroundStyle(Palette.faint).accessibilityHidden(true)
      TextField(prompt, text: $text).font(.system(size: 16)).textInputAutocapitalization(.never).autocorrectionDisabled().submitLabel(.search).onSubmit(onSubmit)
      if !text.isEmpty {
        Button { text = "" } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(Palette.faint).frame(width: 30, height: 44).contentShape(Rectangle()) }
          .buttonStyle(.plain).accessibilityLabel("Clear")
      }
    }
    .padding(.leading, 14).padding(.trailing, text.isEmpty ? 14 : 6)
    .frame(height: 44)
    .background(Capsule().fill(Kit.field))
  }
}

/** A page: round Back (or Close), a title in the middle, one thing on the right, and rows that scroll under it. */
struct KitPage<Trailing: View, Content: View>: View {
  @Environment(\.dismiss) private var dismiss
  var title: String
  var close = false
  /** room between the parts of the page */
  var spacing: CGFloat = 24
  /** one tab of an agent's profile: only what scrolls, the profile has the top bar */
  var inTab = false
  @ViewBuilder var trailing: Trailing
  @ViewBuilder var content: Content

  init(_ title: String, close: Bool = false, spacing: CGFloat = 24, inTab: Bool = false, @ViewBuilder trailing: () -> Trailing, @ViewBuilder content: () -> Content) {
    self.title = title; self.close = close; self.spacing = spacing; self.inTab = inTab; self.trailing = trailing(); self.content = content()
  }

  var body: some View {
    if inTab { AgentTabScroll(spacing: spacing) { content } } else { page }
  }

  private var page: some View {
    VStack(spacing: 0) {
      TopBar {
        CircleButton(symbol: close ? "xmark" : "chevron.left", label: close ? "Close" : "Back", id: "page-back") { dismiss() }
      } center: {
        Text(title).font(.system(size: 18, weight: .semibold)).foregroundStyle(Palette.text).lineLimit(1).accessibilityAddTraits(.isHeader)
      } trailing: { trailing }
      ScrollView {
        VStack(alignment: .leading, spacing: spacing) { content }
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, 16).padding(.top, 8).padding(.bottom, 60)
      }
      .scrollDismissesKeyboard(.interactively)
      .bubbleRefreshSlot()
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(Palette.ground.ignoresSafeArea())
    .toolbar(.hidden, for: .navigationBar)
    .toolbar(.hidden, for: .tabBar)
    .navigationBarBackButtonHidden(true)
  }
}

extension KitPage where Trailing == EmptyView {
  init(_ title: String, close: Bool = false, spacing: CGFloat = 24, inTab: Bool = false, @ViewBuilder content: () -> Content) {
    self.init(title, close: close, spacing: spacing, inTab: inTab, trailing: { EmptyView() }, content: content)
  }
}

/**
 * A menu that drops over the page: the page dims and the menu sits where `alignment` and `insets` say.
 * It opens and closes at once (working screens don't move). Taps outside, and VoiceOver's escape, close it.
 */
struct KitDrop<Items: View>: ViewModifier {
  @Binding var isOpen: Bool
  var alignment: Alignment
  var insets: EdgeInsets
  var width: CGFloat
  var label: String
  @ViewBuilder var items: Items

  func body(content: Content) -> some View {
    content
      .accessibilityHidden(isOpen)
      .overlay {
        if isOpen {
          ZStack(alignment: alignment) {
            // for fingers only: to VoiceOver it would lie over the menu and take the touches meant for its lines,
            // so there the menu itself closes (escape, or its Close action)
            Color.black.opacity(0.5).ignoresSafeArea()
              .contentShape(Rectangle()).onTapGesture { isOpen = false }
              .accessibilityHidden(true)
            ViewThatFits(in: .vertical) {
              VStack(spacing: 0) { items }
              ScrollView { VStack(spacing: 0) { items } }
            }
            .padding(6)
            .frame(width: width)
            .background(RoundedRectangle(cornerRadius: 18, style: .continuous).fill(Kit.menu))
            .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(Kit.menuLine))
            .shadow(color: .black.opacity(0.4), radius: 24, y: 14)
            .padding(insets)
            .accessibilityElement(children: .contain).accessibilityLabel(label)
            .accessibilityAction(named: "Close") { isOpen = false }
          }
          .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: alignment)
          .transaction { $0.animation = nil }
          .accessibilityAddTraits(.isModal)
          .accessibilityAction(.escape) { isOpen = false }
        }
      }
  }
}

extension View {
  func kitDrop<Items: View>(isOpen: Binding<Bool>, alignment: Alignment = .topTrailing, insets: EdgeInsets = EdgeInsets(top: 8, leading: 16, bottom: 16, trailing: 16), width: CGFloat = 300, label: String, @ViewBuilder items: () -> Items) -> some View {
    modifier(KitDrop(isOpen: isOpen, alignment: alignment, insets: insets, width: width, label: label, items: items))
  }
}

/** One line of a KitDrop: an icon and words. */
struct KitMenuRow: View {
  var symbol: String
  var title: String
  var destructive = false
  var chevron = false
  var action: () -> Void
  init(_ symbol: String, _ title: String, destructive: Bool = false, chevron: Bool = false, action: @escaping () -> Void) {
    self.symbol = symbol; self.title = title; self.destructive = destructive; self.chevron = chevron; self.action = action
  }
  var body: some View {
    Button(action: action) {
      HStack(spacing: 12) {
        KitIcon(symbol, tint: destructive ? Palette.red : Kit.icon)
        Text(title).font(.system(size: 16)).foregroundStyle(destructive ? Palette.red : Palette.text)
        Spacer(minLength: 0)
        if chevron { Image(systemName: "chevron.right").font(.system(size: 12, weight: .semibold)).foregroundStyle(Palette.faint) }
      }
      .padding(.horizontal, 12).frame(minHeight: 44).contentShape(Rectangle())
    }
    .buttonStyle(.plain)
  }
}

/** The line between groups in a KitDrop. */
struct KitMenuLine: View {
  var body: some View { Rectangle().fill(Kit.menuLine).frame(height: 1).padding(.horizontal, 10).padding(.vertical, 5) }
}
