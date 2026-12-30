import SwiftUI
import UIKit

/** What opens on top of Community: a box to paste into, a tool before it's added, or a tool's code. */
enum CommunityStep: Hashable {
  case paste(text: String, was: InstalledMod?)
  case look(ModPackage, was: InstalledMod?)
  case code(ModPackage, hash: String?)
}

struct CommunityStepPage: View {
  var step: CommunityStep
  /** leave the whole way of adding */
  var cancel: () -> Void
  /** it was added (or changed); its id */
  var done: (String) -> Void

  var body: some View {
    switch step {
    case .paste(let text, let was): CommunityPastePage(text: text, was: was, cancel: cancel, done: done)
    case .look(let pkg, let was): CommunityLookPage(package: pkg, was: was, cancel: cancel, done: done)
    case .code(let pkg, let hash): CommunityCodePage(package: pkg, hash: hash)
    }
  }
}

/** The two buttons at the foot of adding one. */
private struct CommunityFoot: View {
  var title: String
  var busy = false
  var cancel: () -> Void
  var action: () -> Void
  var body: some View {
    HStack(spacing: 10) {
      KitPill(title: "Cancel", grow: true, height: 50, action: cancel)
      KitPill(title: title, main: true, grow: true, height: 50, action: action).disabled(busy)
        .accessibilityIdentifier("community-confirm")
    }
    .padding(.horizontal, 16).padding(.vertical, 12)
    .background(Palette.ground)
  }
}

/**
 * Before a tool is added (or changed): what it does, who made it, what it wants. Everything is off until
 * you turn it on; only the same code asking for the same things keeps what you allowed before.
 */
struct CommunityLookPage: View {
  @Environment(Store.self) private var store
  var package: ModPackage
  var was: InstalledMod?
  var cancel: () -> Void
  var done: (String) -> Void
  @State private var grants: [ModCapability]
  @State private var agentIds: [String]
  @State private var busy = false
  @State private var problem: String?
  @State private var code: CommunityStep?

  init(package: ModPackage, was: InstalledMod?, cancel: @escaping () -> Void, done: @escaping (String) -> Void) {
    self.package = package; self.was = was; self.cancel = cancel; self.done = done
    let kept = Self.kept(package, was)
    _grants = State(initialValue: kept.grants)
    _agentIds = State(initialValue: kept.agentIds)
  }

  static func kept(_ package: ModPackage, _ was: InstalledMod?) -> (grants: [ModCapability], agentIds: [String]) {
    guard let was, was.package.code == package.code, was.package.capabilities == package.capabilities else { return ([], []) }
    return (was.grants, was.agentIds)
  }

  var body: some View {
    let by = Community.madeBy(package)
    KitPage(package.name, close: true, spacing: 22) {
      Color.clear.frame(width: 44, height: 44)
    } content: {
      VStack(alignment: .leading, spacing: 8) {
        if !package.description.isEmpty {
          Text(package.description).font(.system(size: 17)).foregroundStyle(Palette.text)
        }
        Text(by.text).font(.system(size: 15)).foregroundStyle(by.checked ? Palette.muted : MarketColor.warn)
        Button { code = .code(package, hash: nil) } label: {
          Text("See the code").font(.system(size: 15)).underline().foregroundStyle(Palette.accent)
            .frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.top, -8).padding(.bottom, -12)
      }
      .padding(.horizontal, 4)
      .frame(maxWidth: .infinity, alignment: .leading)
      if !package.asks.isEmpty {
        CommunityCanCard(title: "It wants to", asks: package.asks, grants: grants) { cap, on in
          grants = grants.filter { $0 != cap } + (on ? [cap] : [])
        }
      }
      CommunityWhoCard(ids: agentIds) { id, on in
        agentIds = agentIds.filter { $0 != id } + (on ? [id] : [])
      }
      InlineError(error: problem).padding(.horizontal, 4)
    }
    .safeAreaInset(edge: .bottom, spacing: 0) {
      CommunityFoot(title: was == nil ? "Add" : "Save", busy: busy, cancel: cancel, action: add)
    }
    .navigationDestination(item: $code) { CommunityStepPage(step: $0, cancel: cancel, done: done) }
  }

  private func add() {
    busy = true; problem = nil
    Task {
      do {
        try await store.installMod(package, grants: grants, agentIds: agentIds)
        done(package.id)
      } catch {
        problem = error.localizedDescription
        busy = false
      }
    }
  }
}

/** A box for a whole tool: pasted from someone, or the one you're changing. */
struct CommunityPastePage: View {
  var was: InstalledMod?
  var cancel: () -> Void
  var done: (String) -> Void
  @State private var text: String
  @State private var problem: String?
  @State private var next: CommunityStep?

  init(text: String, was: InstalledMod?, cancel: @escaping () -> Void, done: @escaping (String) -> Void) {
    self.was = was; self.cancel = cancel; self.done = done
    _text = State(initialValue: text)
  }

  var body: some View {
    KitPage(was.map { "Change \($0.package.name)" } ?? "Paste one", spacing: 12) {
      Color.clear.frame(width: 44, height: 44)
    } content: {
      InlineError(error: problem).padding(.horizontal, 4)
      CommunityTextBox(text: Binding(get: { text }, set: { text = $0; problem = nil }), editable: true, label: "The tool")
        .containerRelativeFrame(.vertical) { height, _ in max(160, height - (problem == nil ? 68 : 110)) }
        .background(RoundedRectangle(cornerRadius: Kit.radius, style: .continuous).fill(Kit.card))
    }
    .safeAreaInset(edge: .bottom, spacing: 0) {
      CommunityFoot(title: "Next", cancel: cancel, action: check)
    }
    .navigationDestination(item: $next) { CommunityStepPage(step: $0, cancel: cancel, done: done) }
  }

  private func check() {
    switch Self.checked(text, was: was) {
    case .success(let pkg): next = .look(pkg, was: was)
    case .failure(let p): problem = p.words
    }
  }

  static func checked(_ text: String, was: InstalledMod?) -> Result<ModPackage, ModProblem> {
    Community.readPackage(text).flatMap { pkg in
      if let was, pkg.id != was.package.id { return .failure(ModProblem(words: "Keep its id as \(was.package.id), or it would be added as another tool.")) }
      return .success(pkg)
    }
  }
}

/** The code, as text to read. It is never run here. */
struct CommunityCodePage: View {
  var package: ModPackage
  var hash: String?
  var body: some View {
    KitPage(package.name, spacing: 12) {
      CommunityTextBox(text: .constant(package.code), editable: false, label: "The code")
        .containerRelativeFrame(.vertical) { height, _ in max(160, height - 120) }
        .background(RoundedRectangle(cornerRadius: Kit.radius, style: .continuous).fill(Kit.card))
      Text("Version \(package.version), by \(package.publisher)" + (hash.map { " · \($0)" } ?? ""))
        .font(.system(size: 13)).foregroundStyle(Palette.faint).textSelection(.enabled)
        .padding(.horizontal, 4)
    }
  }
}

/**
 * Plain monospaced text that scrolls in its box. A UITextView on TextKit 1 (long text froze the app on
 * TextKit 2), with smart quotes and correcting off so what's typed stays what was typed.
 */
struct CommunityTextBox: UIViewRepresentable {
  @Binding var text: String
  var editable: Bool
  var label: String

  func makeCoordinator() -> Coordinator { Coordinator(text: $text) }

  func makeUIView(context: Context) -> UITextView {
    let view = UITextView(usingTextLayoutManager: false)
    view.delegate = context.coordinator
    view.backgroundColor = .clear
    view.font = UIFontMetrics(forTextStyle: .footnote).scaledFont(for: .monospacedSystemFont(ofSize: editable ? 16 : 13, weight: .regular))
    view.adjustsFontForContentSizeCategory = true
    view.textColor = UIColor(Palette.text)
    view.textContainerInset = UIEdgeInsets(top: 14, left: 10, bottom: 14, right: 10)
    view.autocorrectionType = .no
    view.autocapitalizationType = .none
    view.spellCheckingType = .no
    view.smartQuotesType = .no
    view.smartDashesType = .no
    view.smartInsertDeleteType = .no
    // a link or a number in a stranger's code stays plain text
    view.dataDetectorTypes = []
    view.isEditable = editable
    view.text = text
    view.accessibilityLabel = label
    view.accessibilityIdentifier = editable ? "community-paste" : "community-code"
    return view
  }

  func updateUIView(_ view: UITextView, context: Context) {
    context.coordinator.text = $text
    if view.text != text { view.text = text }
  }

  @MainActor final class Coordinator: NSObject, UITextViewDelegate {
    var text: Binding<String>
    init(text: Binding<String>) { self.text = text }
    func textViewDidChange(_ view: UITextView) { text.wrappedValue = view.text }
  }
}
