import SwiftUI

// The steps of a taught task: as they were recorded (web Shown.tsx), and as the plan has them (StepList.tsx, StepRow.tsx).

/** A step's number, or how its try stands. */
struct TaughtStepNumber: View {
  var n: Int?
  var mark: TaughtViewRules.Mark? = nil
  var agent: Agent? = nil

  var body: some View {
    ZStack {
      switch mark {
      case .ok: Image(systemName: "checkmark").font(.system(size: 14, weight: .bold)).foregroundStyle(Palette.statusOnlineText)
      case .failed: Image(systemName: "xmark").font(.system(size: 14, weight: .bold)).foregroundStyle(Palette.red)
      case .working where agent != nil: AgentAvatar(agent: agent, size: 20, showStatus: false)
      default: Text(n.map(String.init) ?? "–").font(.system(size: 13, weight: .semibold)).monospacedDigit().foregroundStyle(Palette.faint)
      }
    }
    .frame(width: 24, height: 24)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(Self.spoken(n, mark))
  }

  static func spoken(_ n: Int?, _ mark: TaughtViewRules.Mark?) -> String {
    let step = n.map { "Step \($0)" } ?? "Left out"
    return switch mark {
    case .ok: "\(step), worked"
    case .failed: "\(step), didn't work"
    case .working: "\(step), being tried"
    case nil: step
    }
  }
}

/** What was recorded, in plain words: while it's sent, and while the agent writes it up (then a step can be left out or marked). */
struct TaughtShownList: View {
  var recording: Recording
  var mark: ((_ id: String, _ left: Bool?, _ important: Bool?) -> Void)? = nil

  var body: some View {
    let rows = TaughtViewRules.shown(recording)
    if rows.isEmpty {
      TaughtNoteLine(text: "Nothing was recorded.")
    } else {
      KitCard(inset: 46) {
        ForEach(rows) { row in
          HStack(spacing: 10) {
            TaughtStepNumber(n: row.n)
            VStack(alignment: .leading, spacing: 2) {
              Text(row.words).font(.system(size: 15)).foregroundStyle(Palette.text).strikethrough(row.n == nil).fixedSize(horizontal: false, vertical: true)
              if let sub = row.sub { Text(sub).font(.system(size: 13)).foregroundStyle(Palette.faint).lineLimit(1) }
            }
            .opacity(row.n == nil ? 0.5 : 1)
            Spacer(minLength: 4)
            if let mark {
              icon(row.n == nil ? "eye" : "eye.slash", "\(row.n == nil ? "Put back" : "Leave out"): \(row.words)") { mark(row.id, row.n != nil, nil) }
              let on = row.step.important == true
              icon(on ? "star.fill" : "star", "Important: \(row.words)", tint: on ? Palette.statusNeeds : Palette.muted, on: on) { mark(row.id, nil, !on) }
            }
            if row.step.imageFileId != nil { TaughtStepPicture(step: row.step, label: row.words) }
          }
          .padding(.horizontal, 12).padding(.vertical, 8).frame(minHeight: 56)
        }
      }
      .accessibilityElement(children: .contain).accessibilityLabel("What you showed")
    }
  }

  private func icon(_ symbol: String, _ label: String, tint: Color = Palette.muted, on: Bool = false, _ action: @escaping () -> Void) -> some View {
    Button(action: action) { Image(systemName: symbol).font(.system(size: 16)).foregroundStyle(tint).frame(width: 36, height: 44).contentShape(Rectangle()) }
      .buttonStyle(.press).accessibilityLabel(label).accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
  }
}

/** One step of the plan: its number, its sentence and what goes with it, its picture, and everything else behind "…". */
struct TaughtPlanRow: View {
  var row: TaughtViewRules.Row
  var inputs: [PlanInput]
  var can: TaughtViewRules.StepCan
  var agent: Agent?
  var act: (TaughtPlanAction) -> Void

  var body: some View {
    let id = row.step.id
    HStack(alignment: .top, spacing: 8) {
      TaughtStepNumber(n: row.n, mark: row.mark, agent: agent)
      VStack(alignment: .leading, spacing: 4) {
        Button { act(.edit(id, .say)) } label: {
          Text(TaughtSay.attributed(row.step.say, inputs)).font(.system(size: 16)).foregroundStyle(Palette.text)
            .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, minHeight: 24, alignment: .leading).contentShape(Rectangle())
        }
        .buttonStyle(.plain).accessibilityHint("Changes the words")
        if let when = row.step.when, !when.isEmpty { quiet("Only if", .when, when) }
        if let check = row.check { quiet("Worked when", .check, check) }
        if let instead = row.step.instead, !instead.isEmpty { quiet("Faster:", .instead, instead) }
        if row.differs { sub("If it doesn't work: \(TaughtViewRules.ifItFails[row.step.otherwise] ?? row.step.otherwise)") }
        if row.step.final == true {
          Button { act(.asks(id, false)) } label: {
            Label("Asks first", systemImage: "star.fill").font(.system(size: 13, weight: .medium)).foregroundStyle(Palette.statusNeedsText).frame(minHeight: 32).contentShape(Rectangle())
          }
          .buttonStyle(.plain).accessibilityLabel("Asks first. Tap to stop asking")
        }
        if row.mark == .failed {
          HStack(spacing: 12) {
            Text(row.why?.isEmpty == false ? row.why! : "It didn't work").font(.system(size: 13)).foregroundStyle(Palette.red).fixedSize(horizontal: false, vertical: true)
            Button("Fix") { act(.edit(id, .say)) }.font(.system(size: 13, weight: .semibold)).foregroundStyle(Palette.accent).buttonStyle(.plain).frame(minWidth: 32, minHeight: 32)
          }
        }
        if let problem = row.problem { Text(problem).font(.system(size: 13)).foregroundStyle(Palette.red) }
      }
      if let picture = row.picture { TaughtStepPicture(step: picture, label: TaughtPlanEdit.readable(row.step.say, inputs)) }
      menu
    }
    .padding(.leading, 10).padding(.trailing, 4).padding(.vertical, 10)
    .frame(minHeight: 64, alignment: .top)
    .opacity(row.dim ? 0.45 : 1)
  }

  private func sub(_ text: String) -> some View { Text(text).font(.system(size: 13)).foregroundStyle(Palette.faint) }

  private func quiet(_ lead: String, _ field: TaughtViewRules.Field, _ text: String) -> some View {
    Button { act(.edit(row.step.id, field)) } label: {
      (Text(lead + " ").foregroundColor(Palette.faint) + Text(TaughtSay.attributed(text, inputs)).foregroundColor(Palette.muted))
        .font(.system(size: 13.5)).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
    }
    .buttonStyle(.plain).accessibilityLabel("\(lead) \(TaughtPlanEdit.readable(text, inputs))").accessibilityHint("Changes it")
  }

  private var menu: some View {
    let id = row.step.id
    return Menu {
      if can.tryIt { Button("Try this step", systemImage: "play") { act(.tryStep(id)) } }
      Toggle(isOn: Binding(get: { row.step.final == true }, set: { act(.asks(id, $0)) })) { Label("Ask first", systemImage: "star") }
      Button("Only if…", systemImage: "arrow.triangle.branch") { act(.edit(id, .when)) }
      Button("How to tell it worked", systemImage: "checkmark.circle") { act(.edit(id, .check)) }
      Menu {
        Picker("If it doesn't work", selection: Binding(get: { row.step.otherwise }, set: { act(.failing(id, $0)) })) {
          ForEach(TaughtViewRules.fails, id: \.0) { Text($0.1).tag($0.0) }
        }
      } label: { Label("If it doesn't work", systemImage: "lifepreserver") }
      Divider()
      Button("Record again", systemImage: "video") { act(.recordAgain(id)) }
      Button("Add a step below", systemImage: "plus") { act(.add(id)) }.disabled(!can.add)
      Button("Move up", systemImage: "arrow.up") { act(.move(id, -1)) }.disabled(!can.up)
      Button("Move down", systemImage: "arrow.down") { act(.move(id, 1)) }.disabled(!can.down)
      Divider()
      Button("Leave out", systemImage: "eye.slash") { act(.leaveOut(id)) }.disabled(!can.leave)
    } label: {
      Image(systemName: "ellipsis").font(.system(size: 15, weight: .semibold)).foregroundStyle(Palette.muted).frame(width: 32, height: 44).contentShape(Rectangle())
    }
    .menuOrder(.fixed)
    .accessibilityLabel("More for step \(row.n)")
  }
}

/** The steps card: the rows, one just left out with its Undo, and the last step's check as a row of its own. */
struct TaughtStepsCard: View {
  var task: TaughtTask
  var plan: TaskPlan
  var rows: [TaughtViewRules.Row]
  /** where a step was just left out: offered back while the steps are as they were then */
  var left: Int?
  var agent: Agent?
  var act: (TaughtPlanAction) -> Void

  private enum Item: Identifiable {
    case step(Int, TaughtViewRules.Row), left, check(PlanStep, Bool)
    var id: String {
      switch self {
      case .step(_, let row): "s:\(row.id)"
      case .left: "left"
      case .check: "check"
      }
    }
  }

  private var items: [Item] {
    var out = rows.enumerated().map { Item.step($0.offset, $0.element) }
    if let left { out.insert(.left, at: max(0, min(left, out.count))) }
    if let last = plan.steps.last, last.check?.isEmpty == false {
      // a green tick beside a last step that failed would read as a pass
      out.append(.check(last, rows.last?.mark == .failed))
    }
    return out
  }

  var body: some View {
    KitCard(inset: 42) {
      ForEach(items) { item in
        switch item {
        case .step(let i, let row):
          TaughtPlanRow(row: row, inputs: plan.inputs, can: TaughtViewRules.can(task, plan, i), agent: agent, act: act)
        case .left:
          HStack(spacing: 8) {
            Color.clear.frame(width: 24, height: 24)
            Text("Left out").font(.system(size: 15)).foregroundStyle(Palette.faint)
            Spacer(minLength: 8)
            Button("Undo") { act(.undo) }.font(.system(size: 15, weight: .semibold)).foregroundStyle(Palette.accent).buttonStyle(.plain).frame(minWidth: 44, minHeight: 44)
          }
          .padding(.horizontal, 10).frame(minHeight: 48)
        case .check(let step, let unsure):
          Button { act(.edit(step.id, .check)) } label: {
            HStack(alignment: .top, spacing: 8) {
              Image(systemName: "checkmark").font(.system(size: 15, weight: .bold)).foregroundStyle(unsure ? Palette.faint : Palette.statusOnlineText).frame(width: 24, height: 22).accessibilityHidden(true)
              Text(TaughtSay.attributed(step.check ?? "", plan.inputs)).font(.system(size: 15)).foregroundStyle(Palette.text).multilineTextAlignment(.leading)
              Spacer(minLength: 0)
            }
            .padding(.horizontal, 10).padding(.vertical, 10).frame(minHeight: 48, alignment: .center).contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .accessibilityLabel("Worked when \(TaughtPlanEdit.readable(step.check ?? "", plan.inputs))").accessibilityHint("Changes it")
        }
      }
    }
  }
}
