import SwiftUI

// A question the agent asks during a call ("Send the email to Sam?"): two buttons on the call's screen, or a plain
// yes or no said out loud.

extension Approval {
  /**
   * Can it be answered with a plain yes or no, out loud too? The ones with something to look over first, a sign-in,
   * or a bigger choice are answered on their own card in the chat (`plainAsk` in the web's voice/ask.tsx).
   */
  var plain: Bool {
    login == nil && storage == nil && apple == nil && flow == nil && fullAccess == nil
      && device == nil && mods == nil && move == nil && mod == nil && taught == nil && report == nil
  }
}

/** The question on the call's screen, and whether a "yes" said now is meant for it (the web's voice/live.ts). */
struct CallAsk: Equatable {
  /** a question has to have been on screen this long before someone begins a "yes" that is meant for it */
  static let readTime: TimeInterval = 1.2
  struct Shown: Equatable { var id: String; var askedAt: Date; var plain: Bool; var shownAt: Date; var card: UUID }
  private(set) var shown: Shown?
  /** questions you said something else after: only their buttons answer them now */
  private(set) var talkedPast = Set<String>()
  /** its answer is on the way */
  var answering: String?
  /** the question whose answer didn't arrive, and why */
  var problem: Problem?
  struct Problem: Equatable { var id: String; var text: String }
  /** a "yes" to it was drowned out by its own voice */
  private(set) var missed = false

  /** `card`: which card shows it. SwiftUI can make a second one before it takes the first away. */
  mutating func show(_ approval: Approval, card: UUID = UUID(), now: Date = Date()) {
    if shown?.id == approval.id { shown?.card = card; return }
    shown = Shown(id: approval.id, askedAt: Wire.date(approval.createdAt) ?? .distantPast, plain: approval.plain, shownAt: now, card: card)
    missed = false
  }
  mutating func hide(card: UUID) { if shown?.card == card { shown = nil } }
  /** You said something else than yes or no. */
  mutating func passed() { if let shown { talkedPast.insert(shown.id) } }

  mutating func miss() { missed = shown != nil }

  /** Is "yes" an answer to it: a plain question, asked during this call, that you haven't talked past? One at a time. */
  func isSpoken(_ state: CallState) -> Bool {
    guard let shown, shown.plain, state.ready, !state.muted, let started = state.startedAt, !talkedPast.contains(shown.id), answering == nil else { return false }
    // the hub's clock can be a little behind this one
    return shown.askedAt >= started.addingTimeInterval(-5)
  }
  /** The question that a yes or no, begun then, answers. */
  func meant(from began: Date, _ state: CallState) -> String? {
    guard isSpoken(state), let shown, began.timeIntervalSince(shown.shownAt) >= Self.readTime else { return nil }
    return shown.id
  }
}

extension CallController {
  /** What this agent is waiting for you to answer in this chat, the newest. Not one from a thread: the call doesn't hear what comes of it. Guests answer nothing. */
  func question(_ store: Store) -> Approval? {
    if store.role == "guest" { return nil }
    return store.pendingApprovals.filter { $0.agentId == agent.id && $0.channelId == channel.id && $0.threadId == nil && $0.id != ask.answering }.max { $0.createdAt < $1.createdAt }
  }

  /** Answer it, with a button or out loud (`said`). It comes back when the answer doesn't arrive. */
  func answer(_ approval: Approval, yes: Bool, said: String = "", store: Store) async {
    guard ask.answering == nil else { return }
    ask.answering = approval.id; ask.problem = nil
    let send = { @MainActor [self] in
      do { try await store.decide(approval, approve: yes); return true }
      catch { ask.problem = .init(id: approval.id, text: error.localizedDescription); return false }
    }
    if let session { await session.answered(said, yes: yes, send: send) } else { _ = await send() }
    ask.answering = nil
  }

  /** What the session needs to know of the question on screen. */
  func questions(_ store: Store) -> CallQuestions {
    CallQuestions(
      // shrunk to its bar, no question is on screen
      asked: { [weak self] began in self.flatMap { $0.expanded ? $0.ask.meant(from: began, $0.state) : nil } },
      waiting: { [weak self, weak store] in store.flatMap { self?.question($0) } != nil },
      passed: { [weak self] in self?.ask.passed() },
      missed: { [weak self] in self?.ask.miss() },
      answer: { [weak self, weak store] id, yes, said in
        // only while it's still the question there
        guard let self, let store, let now = question(store), now.id == id, now.plain else { return }
        await answer(now, yes: yes, said: said, store: store)
      })
  }
}

/** The question on the call's screen: "Send the email to Sam?", "Say yes, or", Not now, Allow. */
struct CallQuestionCard: View {
  @Environment(Store.self) private var store
  var call: CallController
  var question: Approval
  /** something lies over it, so a "yes" can't be meant for it */
  var covered = false
  @State private var card = UUID()

  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      VStack(alignment: .leading, spacing: 4) {
        Text(question.summary).font(.system(.headline)).foregroundStyle(Palette.text).lineLimit(4)
          .frame(maxWidth: .infinity, alignment: .leading)
        if let problem = call.ask.problem, problem.id == question.id { Text(problem.text).font(.system(.footnote)).foregroundStyle(Palette.red) }
      }
      HStack(spacing: 8) {
        if question.plain, call.ask.isSpoken(call.state) { Text(call.ask.missed ? "Say it again, or" : "Say yes, or").font(.system(.subheadline)).foregroundStyle(Palette.muted).lineLimit(1) }
        Spacer(minLength: 0)
        if question.plain {
          button("Not now", id: "call-ask-no") { Task { await call.answer(question, yes: false, store: store) } }
          button("Allow", primary: true, id: "call-ask-yes") { Task { await call.answer(question, yes: true, store: store) } }
        } else {
          // the call shrinks to its bar on the way there
          button("Open", primary: true, id: "call-ask-open") { store.route = .chat(channelId: question.channelId, threadId: question.threadId) }
        }
      }
      // one before it is still being answered
      .disabled(call.ask.answering != nil).opacity(call.ask.answering == nil ? 1 : 0.5)
    }
    .padding(16)
    .background(RoundedRectangle(cornerRadius: 18, style: .continuous).fill(Palette.card))
    .padding(.horizontal, 16).padding(.top, 12)
    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    .accessibilityElement(children: .contain).accessibilityIdentifier("call-ask")
    .onChange(of: [question.id, covered ? "" : "seen"], initial: true) {
      if covered { call.ask.hide(card: card) } else { call.ask.show(question, card: card) }
    }
    .onDisappear { call.ask.hide(card: card) }
  }

  private func button(_ title: String, primary: Bool = false, id: String, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Text(title).font(.system(size: 15, weight: .semibold)).foregroundStyle(primary ? Palette.ground : Palette.text).lineLimit(1).fixedSize()
        .padding(.horizontal, 18).frame(height: 44).background(Capsule().fill(primary ? Palette.text : Palette.field)).contentShape(Capsule())
    }
    .buttonStyle(.press).accessibilityIdentifier(id)
  }
}
