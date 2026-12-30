import SwiftUI

/** A message that shows an agent what was taught: the task's name and how it stands, opening its page (web TaughtCard.tsx). */
struct TaughtCard: View {
  @Environment(Store.self) private var store
  var taskId: String
  /** what the message called it */
  var name: String
  @State private var opening = false

  var body: some View {
    let state = store.taught.cards[taskId]
    let card = TaughtViewRules.card(state?.task, hidden: state?.hidden == true, failed: state?.failed == true, name: name, clock: store.taughtClock)
    Button { opening = true } label: { TaughtCardFace(card: card) }
      .buttonStyle(.pressRow)
      .disabled(!card.opens)
      .accessibilityHint(card.opens ? "Opens the task" : "")
      .navigationDestination(isPresented: $opening) { TaughtPage(.task(taskId)) }
      .task(id: "\(taskId):\(store.session)") { await store.loadTaughtCard(taskId) }
  }
}

struct TaughtCardFace: View {
  var card: TaughtViewRules.Card

  var body: some View {
    HStack(spacing: 12) {
      VStack(alignment: .leading, spacing: 4) {
        HStack(spacing: 6) {
          Image(systemName: "video").font(.system(size: 12, weight: .medium)).accessibilityHidden(true)
          Text("Taught task").font(.system(size: 13))
        }
        .foregroundStyle(Palette.faint)
        Text(card.title).font(.system(size: 16, weight: .semibold)).foregroundStyle(Palette.text).lineLimit(1)
        if let line = card.line { Text(line.text).font(.system(size: 13.5)).foregroundStyle(taughtTint(line.tone)).lineLimit(2).multilineTextAlignment(.leading) }
      }
      Spacer(minLength: 4)
      if card.opens { Image(systemName: "chevron.right").font(.system(size: 13, weight: .semibold)).foregroundStyle(Palette.faint).accessibilityHidden(true) }
    }
    .padding(16)
    .background(Palette.card)
    .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
    .contentShape(Rectangle())
    .padding(.horizontal, 16).padding(.top, 6).padding(.bottom, 4)
    .accessibilityElement(children: .combine)
  }
}
