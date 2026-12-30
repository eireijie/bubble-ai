import SwiftUI

/**
 * What was pointed at, above the message box: a chip for each with its picture, number and name (the web's
 * PickChips.tsx). A tap on a chip offers what a phone can do with it; its × takes it off.
 */
struct PickChips: View {
  var picks: [DraftPick]
  /** the message they're in is going: nothing changes until it has */
  var busy = false
  var preview: (Int) -> Void
  var rename: (DraftPick) -> Void
  var move: (_ id: String, _ to: Int) -> Void
  var remove: (String) -> Void
  @State private var height: CGFloat = 44
  /** about three rows, then they scroll: nine mustn't push the messages away */
  private static let most: CGFloat = 144

  var body: some View {
    ScrollViewReader { proxy in
      ScrollView {
        rows.onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
      }
      .frame(height: min(height, Self.most))
      .scrollBounceBehavior(.basedOnSize)
      // what was just pointed at is in view, however many there are
      .onChange(of: picks.count) { was, now in if now > was, let last = picks.last { proxy.scrollTo(last.id) } }
    }
    .accessibilityElement(children: .contain)
    .accessibilityLabel("Pointed at")
  }

  /** The chips themselves, wrapping onto more lines. */
  var rows: some View {
    FlowLayout(spacing: 6) {
      ForEach(Array(picks.enumerated()), id: \.element.id) { i, p in
        PickChip(pick: p, busy: busy, preview: { preview(i) }, rename: { rename(p) },
                 earlier: i > 0 ? { move(p.id, i - 1) } : nil, later: i < picks.count - 1 ? { move(p.id, i + 1) } : nil, remove: { remove(p.id) })
          .id(p.id)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

struct PickChip: View {
  var pick: DraftPick
  var busy: Bool
  var preview: () -> Void
  var rename: () -> Void
  var earlier: (() -> Void)?
  var later: (() -> Void)?
  var remove: () -> Void

  var body: some View {
    PickChipFrame(name: pick.name, remove: busy ? nil : remove) {
      Menu {
        Button("Preview", systemImage: "eye", action: preview)
        Button("Rename", systemImage: "pencil", action: rename)
        if let earlier { Button("Move left", systemImage: "arrow.left", action: earlier) }
        if let later { Button("Move right", systemImage: "arrow.right", action: later) }
      } label: {
        PickChipFace(pick: pick, busy: busy)
      }
      .menuOrder(.fixed)
      .disabled(busy)
      .accessibilityLabel("Preview \(pick.n), \(pick.name)\(pick.bare ? ", no picture" : "")\(busy ? ", going up" : "")")
    }
  }
}

/** A chip's card: what it shows, and its × (none while its message is going). */
struct PickChipFrame<Face: View>: View {
  var name: String
  var remove: (() -> Void)?
  @ViewBuilder var face: Face

  var body: some View {
    HStack(spacing: 0) {
      face
      if let remove {
        Button(action: remove) {
          Image(systemName: "xmark").font(.system(size: 11, weight: .bold)).foregroundStyle(Palette.muted)
            .frame(width: 36, height: 44).contentShape(Rectangle().inset(by: -4))
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Remove \(name)")
      } else {
        Color.clear.frame(width: 12, height: 1)
      }
    }
    .background(Palette.card, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
  }
}

/** A chip's picture, number and name. */
struct PickChipFace: View {
  var pick: DraftPick
  var busy = false

  static func symbol(_ kind: ScreenPick.Kind) -> String {
    switch kind {
    case .element: "cursorarrow.click"
    case .region: "rectangle.dashed"
    case .window, .app: "macwindow"
    case .display: "display"
    case .text: "textformat"
    }
  }

  var body: some View {
    HStack(spacing: 6) {
      thumb
      PickNumber(n: pick.n)
      // as wide as its words, to a point
      ViewThatFits(in: .horizontal) {
        name.fixedSize()
        name.frame(width: 120, alignment: .leading)
      }
      .frame(maxWidth: 120, alignment: .leading)
      if pick.bare { Text("No picture").font(.system(size: 12)).foregroundStyle(Palette.faint).lineLimit(1).fixedSize() }
    }
    .padding(.leading, 9)
    .frame(height: 44)
    .fixedSize(horizontal: true, vertical: false)
    .contentShape(Rectangle())
  }

  private var name: some View { Text(pick.name).font(.system(size: 13, weight: .medium)).foregroundStyle(Palette.text).lineLimit(1) }

  private var thumb: some View {
    PickPicture(pick: pick.pick, data: pick.image) { image, _ in
      ZStack {
        Palette.text.opacity(0.09)
        if let image { Image(uiImage: image).resizable().scaledToFill() }
        else { Image(systemName: Self.symbol(pick.pick.kind)).font(.system(size: 12)).foregroundStyle(Palette.muted) }
        if busy { Color.black.opacity(0.5); ProgressView().controlSize(.mini).tint(.white) }
      }
      .frame(width: 26, height: 26)
      .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
      // a hairline, so a dark picture keeps its edges on a dark chip and a light one on a light chip
      .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).strokeBorder(Palette.text.opacity(0.14)))
      .accessibilityHidden(true)
    }
  }
}

extension DraftPick {
  /** nothing to show: it was left out to be safe, or no picture was made */
  var bare: Bool { image == nil && pick.fileId == nil }
}

/** Things you might ask about what you pointed at, while nothing is typed. They fill the box; nothing is sent. */
struct PickSuggestions: View {
  var picks: [DraftPick]
  /** a message is on its way */
  var disabled = false
  var choose: (String) -> Void

  var body: some View {
    FlowLayout(spacing: 6) {
      ForEach(PickIdeas.ideas(picks.map(\.pick)), id: \.self) { idea in
        Button { choose(idea) } label: {
          Text(idea).font(.system(size: 13, weight: .medium)).foregroundStyle(Palette.muted).lineLimit(1)
            .padding(.horizontal, 12).frame(height: 34)
            .background(Capsule().strokeBorder(Palette.hairline))
            .frame(height: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .opacity(disabled ? 0.5 : 1)
    .disabled(disabled)
    .accessibilityElement(children: .contain)
    .accessibilityLabel("Suggestions")
  }
}
