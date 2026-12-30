import SwiftUI

/** How far up the sheet is. */
enum VaultDetent { case rest, mid, full }

/**
 * The sheet over the map. It follows the finger and then sits at once on the nearest height. The drag
 * lives here alone, so pulling it redraws neither the map nor the list.
 */
struct VaultSheet<Head: View, Content: View>: View {
  @Binding var detent: VaultDetent
  /** where the sheet's top sits at each height it has */
  var tops: [VaultDetent: CGFloat]
  var height: CGFloat
  var head: Head
  var content: Content
  @State private var drag: CGFloat = 0

  private var top: CGFloat { tops[detent] ?? tops[.rest] ?? 0 }

  var body: some View {
    let full = detent == .full
    VStack(spacing: 0) {
      VStack(spacing: 0) {
        Button { detent = full ? .rest : .full } label: {
          Capsule().fill(Palette.faint.opacity(0.6)).frame(width: 38, height: 5)
            .frame(width: 120, height: 30, alignment: .top).padding(.top, 8).contentShape(Rectangle().inset(by: -7))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(full ? "Show the map" : "Show the list")
        .accessibilityIdentifier("vault-grabber")
        head
      }
      .contentShape(Rectangle())
      .highPriorityGesture(pull)
      content
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .contentShape(Rectangle())
        .highPriorityGesture(pull, isEnabled: !full)
    }
    .frame(height: height, alignment: .top)
    .background(UnevenRoundedRectangle(topLeadingRadius: 22, topTrailingRadius: 22, style: .continuous).fill(Kit.card)
      .shadow(color: .black.opacity(0.25), radius: 20, y: -6))
    .offset(y: max(tops[.full] ?? 0, top + drag))
  }

  private var pull: some Gesture {
    DragGesture(minimumDistance: 8, coordinateSpace: .global)
      .onChanged { drag = $0.translation.height }
      .onEnded { value in
        detent = Self.nearest(to: top + value.predictedEndTranslation.height, tops: tops)
        drag = 0
      }
  }

  static func nearest(to y: CGFloat, tops: [VaultDetent: CGFloat]) -> VaultDetent {
    tops.min { abs($0.value - y) < abs($1.value - y) }?.key ?? .rest
  }
}
