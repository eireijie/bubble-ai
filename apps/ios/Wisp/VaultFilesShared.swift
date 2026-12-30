import SwiftUI

/** A few plain words where something is empty, loading or not allowed. */
struct VaultNote: View {
  var text: String
  init(_ text: String) { self.text = text }
  var body: some View {
    Text(text).font(.system(size: 15)).foregroundStyle(Palette.muted)
      .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 4)
  }
}

/** An error where it happened, with a way to try again when there is one. */
struct VaultError: View {
  var text: String
  var retry: (() -> Void)?
  init(_ text: String, retry: (() -> Void)? = nil) { self.text = text; self.retry = retry }
  var body: some View {
    HStack(spacing: 10) {
      Text(text).font(.system(size: 14)).foregroundStyle(Palette.red).accessibilityLabel("Error: \(text)")
        .frame(maxWidth: .infinity, alignment: .leading)
      if let retry { KitPill(title: "Try again", action: retry) }
    }
    .padding(.horizontal, 4)
  }
}

enum VaultDots { static let text = "••••••••••" }

/** A line of an item's card: what it is in small words, what it says, and its buttons. */
struct VaultValueRow<Trailing: View>: View {
  var label: String
  var value: String
  var spoken: String?
  @ViewBuilder var trailing: Trailing
  init(_ label: String, _ value: String, spoken: String? = nil, @ViewBuilder trailing: () -> Trailing) {
    self.label = label; self.value = value; self.spoken = spoken; self.trailing = trailing()
  }
  var body: some View {
    HStack(spacing: 12) {
      VStack(alignment: .leading, spacing: 1) {
        Text(label).font(.system(size: 13.5)).foregroundStyle(Palette.faint)
        Text(value).font(.system(size: 16)).foregroundStyle(Palette.text).textSelection(.disabled)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .accessibilityElement(children: .ignore)
      .accessibilityLabel("\(label): \(spoken ?? value)")
      trailing
    }
    .padding(.leading, 16).padding(.trailing, 8).padding(.vertical, 8)
    .frame(minHeight: 58)
  }
}

extension VaultValueRow where Trailing == EmptyView {
  init(_ label: String, _ value: String, spoken: String? = nil) { self.init(label, value, spoken: spoken) { EmptyView() } }
}

/** A bare icon that's still a whole press target. */
struct VaultIconButton: View {
  var symbol: String
  var label: String
  var action: () -> Void
  init(_ symbol: String, _ label: String, action: @escaping () -> Void) { self.symbol = symbol; self.label = label; self.action = action }
  var body: some View {
    Button(action: action) {
      Image(systemName: symbol).font(.system(size: 17)).foregroundStyle(Kit.icon).frame(width: 44, height: 44).contentShape(Rectangle())
    }
    .buttonStyle(.plain).accessibilityLabel(label)
  }
}
