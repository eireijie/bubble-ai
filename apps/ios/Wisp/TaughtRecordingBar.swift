import SwiftUI

/**
 * The bar while a task is shown on an agent's computer (web TeachBar.tsx): what was done last, pause,
 * Undo step, Important, a note, Done, and a way to throw it away that asks first. It only drives the
 * recorder: finishing, sending and the computer are the page's.
 */
struct TaughtRecordingBar: View {
  var recorder: TeachRecorder
  var agent: Agent
  /** Done was pressed and it's being finished */
  var busy: Bool
  /** what stands in the way now ("The computer is offline", "Nothing was recorded.") */
  var problem: String?
  var done: () -> Void
  var throwAway: () -> Void

  @State private var note: String?
  @State private var refused = false
  @State private var asking: String?

  /** nil: there's nothing to lose, so nothing to ask. */
  static func throwAwayQuestion(_ steps: Int) -> String? {
    steps > 0 ? "Throw away \(steps == 1 ? "1 step" : "\(steps) steps")?" : nil
  }

  static let start = "Do the task as you always do"
  static let full = "That's 500 steps, the most it can hold"
  static let secretNote = "That looks like a password or a key, so it isn't added."

  /** The line under the count: what was done last, in words. What's being typed is never shown. */
  static func line(_ state: TeachState, busy: Bool, problem: String?) -> String {
    if busy { return "One moment" }
    if let problem { return problem }
    if state.full { return full }
    if state.paused { return "Paused" }
    guard let last = state.last else { return start }
    if last.typing { return "Typing" }
    return TaughtFromRecorder.barStep(last.step).map { TaughtWords.step($0) } ?? start
  }

  /** What can be pressed now. */
  struct Can: Equatable { var pause: Bool; var undo: Bool; var important: Bool; var note: Bool; var done: Bool; var close: Bool }

  static func can(_ state: TeachState, busy: Bool) -> Can {
    let free = !state.full && !busy
    return Can(pause: free, undo: free && state.steps > 0, important: free && state.markable, note: free && state.steps > 0, done: state.steps > 0 && !busy, close: !busy)
  }

  var body: some View {
    let state = recorder.state()
    let can = Self.can(state, busy: busy)
    let line = Self.line(state, busy: busy, problem: problem)
    VStack(spacing: 8) {
      HStack(alignment: .center, spacing: 10) {
        Circle().fill(state.paused ? Color.clear : Palette.statusProblem).frame(width: 10, height: 10)
          .overlay(Circle().strokeBorder(Palette.statusProblem, lineWidth: state.paused ? 1.5 : 0))
          .accessibilityLabel(state.paused ? "Paused" : "Recording")
        VStack(alignment: .leading, spacing: 1) {
          if state.steps > 0 && !state.full {
            Text(state.steps == 1 ? "1 step" : "\(state.steps) steps").font(.system(size: 12)).foregroundStyle(Palette.faint)
          }
          Text(line).font(.system(size: 15, weight: .medium)).foregroundStyle(problem != nil && !busy ? Palette.red : Palette.text).lineLimit(2)
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("teach-line")
        Spacer(minLength: 4)
        Button {
          if let question = Self.throwAwayQuestion(state.steps) { note = nil; asking = question } else { throwAway() }
        } label: {
          Image(systemName: "xmark").font(.system(size: 15, weight: .medium)).foregroundStyle(Palette.muted).frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .buttonStyle(.press).disabled(!can.close).accessibilityLabel("Cancel")
      }
      .padding(.leading, 6)

      if note != nil && state.steps > 0 {
        noteLine
      }

      HStack(spacing: 2) {
        tool(state.paused ? "play.fill" : "pause.fill", state.paused ? "Resume" : "Pause", enabled: can.pause) { state.paused ? recorder.resume() : recorder.pause() }
        tool("arrow.uturn.backward", "Undo step", enabled: can.undo) { recorder.undo() }
        tool(state.marked ? "star.fill" : "star", "Important", enabled: can.important, tint: state.marked ? Palette.statusNeeds : Palette.text, on: state.marked) { recorder.important() }
        tool("note.text", "Note", enabled: can.note, on: note != nil) { note = note == nil ? "" : nil; refused = false }
        Spacer(minLength: 6)
        KitPill(title: "Done", main: true) { done() }.disabled(!can.done).accessibilityIdentifier("teach-done")
      }
    }
    .padding(10)
    .background(RoundedRectangle(cornerRadius: 24, style: .continuous).fill(Palette.card))
    .overlay(RoundedRectangle(cornerRadius: 24, style: .continuous).strokeBorder(Palette.cardBorder))
    .accessibilityElement(children: .contain)
    .accessibilityLabel("Showing \(agent.name) a task")
    .confirmationDialog(asking ?? "", isPresented: Binding(get: { asking != nil }, set: { if !$0 { asking = nil } }), titleVisibility: .visible) {
      Button("Throw away", role: .destructive) { throwAway() }
      Button("Keep going", role: .cancel) {}
    }
  }

  private var noteLine: some View {
    VStack(alignment: .leading, spacing: 4) {
      HStack(spacing: 8) {
        TextField("Add a note", text: Binding(get: { note ?? "" }, set: { note = String($0.prefix(1000)); refused = false }))
          .font(.system(size: 16)).submitLabel(.done).onSubmit(addNote)
          .padding(.horizontal, 14).frame(height: 44)
          .background(Capsule().fill(Kit.field))
          .accessibilityLabel("Note")
        KitPill(title: "Add") { addNote() }.disabled(note?.trimmed.isEmpty != false)
      }
      if refused { Text(Self.secretNote).font(.system(size: 13)).foregroundStyle(Palette.red).padding(.horizontal, 6) }
    }
  }

  private func addNote() {
    let words = note?.trimmed ?? ""
    if words.isEmpty { return }
    // a password or a key typed as a note would be kept and sent: it isn't added
    if PrivateWords.holdsSecret(words) { refused = true; return }
    recorder.note(words)
    note = nil
  }

  private func tool(_ symbol: String, _ label: String, enabled: Bool, tint: Color = Palette.text, on: Bool = false, _ action: @escaping () -> Void) -> some View {
    Button(action: action) {
      VStack(spacing: 3) {
        Image(systemName: symbol).font(.system(size: 17, weight: .medium)).frame(height: 20)
        Text(label).font(.system(size: 11)).lineLimit(1).minimumScaleFactor(0.8)
      }
      .foregroundStyle(tint)
      .frame(width: 62, height: 48)
      .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(on ? Kit.raised : .clear))
      .contentShape(Rectangle())
      .opacity(enabled ? 1 : 0.35)
    }
    .buttonStyle(.press).disabled(!enabled)
    .accessibilityLabel(label)
    .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
  }
}
