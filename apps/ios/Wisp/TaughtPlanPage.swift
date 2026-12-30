import SwiftUI

/** Everything that can be pressed on a plan's page. */
enum TaughtPlanAction: Equatable {
  case rename, schedule, tryAll, openChat, save, writeAgain, lookOver
  case input(String?)
  case edit(String, TaughtViewRules.Field)
  case words(TaughtViewRules.Words)
  case tryStep(String), asks(String, Bool), failing(String, String), recordAgain(String), add(String), move(String, Int), leaveOut(String), undo
  case otherwise(String), runs(String)
}

/** The plan as it reads: its name, what changes each time, the steps, and what to do when something goes wrong. */
struct TaughtPlanContent: View {
  var task: TaughtTask
  var draft: TaskPlan?
  var agent: Agent?
  var notes: [TaughtViewRules.Note]
  var rows: [TaughtViewRules.Row]
  var left: Int? = nil
  var inputProblem: TaughtProblem? = nil
  var saving = false
  var clock: TaughtDates.Clock = .auto
  var now = Date()
  var act: (TaughtPlanAction) -> Void

  var body: some View {
    if let plan = draft ?? task.plan {
      VStack(alignment: .leading, spacing: 16) {
        TaughtTitle(name: plan.name, status: TaughtStatus.head(task, draft, now: now, clock: clock), rename: { act(.rename) })
        buttons(plan)
        KitCard {
          Button { act(.schedule) } label: {
            // when it runs goes under the word: beside it, a date and a time don't fit
            KitRow("calendar.badge.clock", "Schedule", value: task.schedule?.enabled == true ? "" : "Off",
                   sub: task.schedule?.enabled == true ? TaughtSchedule.words(task.schedule!.schedule, clock: clock) : nil)
          }
          .buttonStyle(.pressRow)
        }
        if !notes.isEmpty {
          VStack(alignment: .leading, spacing: 4) {
            ForEach(notes) { note in
              TaughtNoteLine(text: note.text, bad: note.bad, agent: note.face ? agent : nil, actions: note.actions.map { a in
                switch a {
                case .openChat: ("Open chat", { act(.openChat) })
                case .writeAgain: ("Try again", { act(.writeAgain) })
                case .lookOver: ("Look it over", { act(.lookOver) })
                }
              })
            }
          }
        }
        section("Changes each time") { changes(plan) }
        TaughtStepsCard(task: task, plan: plan, rows: rows, left: left, agent: agent, act: act)
        section("If something goes wrong") {
          KitSeg(options: [("ask", "Ask me"), ("again", "Try once more"), ("skip", "Skip it")],
                 selection: Binding(get: { TaughtPlanEdit.commonOtherwise(plan) }, set: { act(.otherwise($0)) }), label: "If something goes wrong")
        }
        section("Runs on") {
          KitSeg(options: [("own", "\(agent?.name ?? "Agent")'s computer"), ("mine", "Your Mac")],
                 selection: Binding(get: { plan.runs }, set: { act(.runs($0)) }), label: "Runs on")
        }
        words(plan)
      }
    }
  }

  private func section(_ title: String, @ViewBuilder _ content: () -> some View) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      KitCaption(title)
      content()
    }
  }

  private func buttons(_ plan: TaskPlan) -> some View {
    let saved = TaughtStatus.nothingToSave(task, draft)
    return HStack(spacing: 10) {
      // a task on their Mac can't be tried from here, so there's no button that would do nothing
      if task.trying != nil {
        KitPill(title: "Trying…", symbol: "bubble.left", grow: true) { act(.openChat) }.accessibilityLabel("Trying it. Open chat")
      } else if TaughtTry.blocked(plan) == nil {
        KitPill(title: "Try it all", symbol: "play.fill", grow: true) { act(.tryAll) }
      }
      KitPill(title: saved ? "Saved" : "Save", main: true, grow: true) { act(.save) }.disabled(saved || saving)
    }
  }

  private func changes(_ plan: TaskPlan) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      FlowLayout(spacing: 8) {
        ForEach(plan.inputs) { input in
          Button { act(.input(input.key)) } label: {
            HStack(spacing: 5) {
              Text("\(input.label):").foregroundStyle(Palette.muted)
              if let usual = input.usual?.trimmed, !usual.isEmpty { Text(usual).fontWeight(.semibold).foregroundStyle(Palette.text) }
              else { Text("asked each time").italic().foregroundStyle(Palette.faint) }
              Image(systemName: "chevron.down").font(.system(size: 10, weight: .semibold)).foregroundStyle(Palette.faint).accessibilityHidden(true)
            }
            .font(.system(size: 14)).lineLimit(1)
            .padding(.horizontal, 12).frame(height: 34)
            .background(Capsule().fill(Kit.card))
            .overlay(Capsule().strokeBorder(inputProblem?.inputKey == input.key ? Palette.red : .clear))
            .frame(minHeight: 44).contentShape(Rectangle())
          }
          .buttonStyle(.press)
        }
        if plan.inputs.count < TaughtPlanEdit.mostInputs {
          Button { act(.input(nil)) } label: {
            HStack(spacing: 5) {
              Image(systemName: "plus").font(.system(size: 13, weight: .semibold))
              if plan.inputs.isEmpty { Text("Add").font(.system(size: 14)) }
            }
            .foregroundStyle(Palette.muted)
            .padding(.horizontal, 12).frame(height: 34)
            .background(Capsule().fill(Kit.card))
            .frame(minHeight: 44).contentShape(Rectangle())
          }
          .buttonStyle(.press).accessibilityLabel("Add something that changes each time")
        }
      }
      if let problem = inputProblem, problem.inputKey != nil { Text(problem.text).font(.system(size: 13)).foregroundStyle(Palette.red).padding(.horizontal, 4) }
    }
  }

  /** The rest of what the agent follows. Each shows only when there's something in it. */
  @ViewBuilder private func words(_ plan: TaskPlan) -> some View {
    let shown = TaughtViewRules.Words.allCases.filter { !TaughtViewRules.text($0, plan).isEmpty }
    if !shown.isEmpty {
      KitCard(inset: 16) {
        ForEach(shown) { row in
          Button { act(.words(row)) } label: {
            VStack(alignment: .leading, spacing: 3) {
              Text(row.title).font(.system(size: 13)).foregroundStyle(Palette.faint)
              Text(row.isList ? AttributedString(TaughtViewRules.text(row, plan)) : TaughtSay.attributed(TaughtViewRules.text(row, plan), plan.inputs))
                .font(.system(size: 15)).foregroundStyle(Palette.text).multilineTextAlignment(.leading)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 16).padding(.vertical, 10).frame(minHeight: 52).contentShape(Rectangle())
          }
          .buttonStyle(.plain).accessibilityHint("Changes it")
        }
      }
    }
  }
}

/** The page of a task that has a plan (web PlanView.tsx and StepList.tsx). */
struct TaughtPlanPage: View {
  var keeper: TaughtKeeper
  var task: TaughtTask
  @Environment(Store.self) private var store
  @Environment(\.dismiss) private var dismiss

  @State private var said: String?
  @State private var saving = false
  @State private var trying = false
  @State private var sheet: TaughtSheet?
  @State private var local: TaughtProblem?
  /** a step just left out, offered back while the steps are as they were then */
  @State private var left: (step: PlanStep, index: Int, rest: [String])?
  @State private var renaming = false
  @State private var newName = ""
  @State private var deleting = false
  @State private var chat: TaughtChat?
  @State private var teach: TaughtShow?

  private var plan: TaskPlan? { keeper.plan }
  private var agent: Agent? { store.agent(task.agentId) }
  private var agentName: String { agent?.name ?? "Your agent" }

  var body: some View {
    KitPage("", spacing: 0, trailing: { menu }) {
      if let plan {
        TaughtPlanContent(
          task: task, draft: keeper.draft, agent: agent,
          notes: TaughtViewRules.notes(task, draft: keeper.draft, refused: keeper.refused, unsent: keeper.unsent, said: said, agentName: agentName),
          rows: TaughtViewRules.rows(task, plan: plan, draft: keeper.draft, local: local, refused: keeper.refused),
          left: left.flatMap { $0.rest == plan.steps.map(\.id) ? $0.index : nil },
          inputProblem: keeper.refused, saving: saving, clock: store.taughtClock, act: act)
      }
    }
    .sheet(item: $sheet) { which in
      TaughtSheetView(which: which, keeper: keeper, agentName: agentName, trying: trying, change: change, startTry: { step, inputs in await run(step, inputs) })
    }
    .alert("Name", isPresented: $renaming) {
      TextField("Name", text: $newName)
      Button("Cancel", role: .cancel) {}
      Button("Save") { if let plan { attempt(nil) { try TaughtPlanEdit.rename(plan, newName) } } }
    }
    .confirmationDialog("Delete “\(plan?.name ?? "")”?", isPresented: $deleting, titleVisibility: .visible) {
      Button("Delete", role: .destructive) {
        Task {
          said = await keeper.delete()
          if said == nil { store.forgetTaughtKeeper(task.id); dismiss() }
        }
      }
    } message: {
      Text(task.schedule?.enabled == true ? "Its schedule stops, and \(agentName) forgets how to do it." : "\(agentName) forgets how to do it.")
    }
    .taughtChat($chat)
    .taughtTeaching($teach, agent: agent)
  }

  private var menu: some View {
    Menu {
      Button("Versions", systemImage: "clock.arrow.circlepath") { sheet = .versions }.disabled(task.version == 0)
      Button("Write it up again", systemImage: "square.and.pencil") { sheet = .writeAgain }.disabled(task.writing)
      if (plan?.steps.count ?? 0) > 1 { Button("Reorder steps", systemImage: "arrow.up.arrow.down") { sheet = .reorder } }
      Button("Open chat", systemImage: "bubble.left") { openChat() }
      Divider()
      Button("Delete", systemImage: "trash", role: .destructive) { deleting = true }
    } label: { CircleLabel(symbol: "ellipsis", interactive: false) }
    .menuOrder(.fixed)
    .accessibilityLabel("More")
  }

  // MARK: doing

  /** Their change: shown at once, kept on the server shortly after. */
  private func change(_ next: TaskPlan) {
    said = nil
    local = nil
    keeper.edit(next)
  }

  /** A change that may be refused, said beside the step it's about. */
  @discardableResult
  private func attempt(_ stepId: String?, _ make: () throws -> TaskPlan) -> Bool {
    do {
      change(try make())
      left = nil
      return true
    } catch {
      if let stepId { local = TaughtProblem(text: error.localizedDescription, stepId: stepId) } else { said = error.localizedDescription }
      return false
    }
  }

  private func openChat() {
    let to = task.trying != nil ? keeper.tryChat : nil
    Task { chat = await store.taughtChat(agentId: task.agentId, channelId: to?.channelId ?? task.chat?.channelId, threadId: to != nil ? to?.threadId : task.chat?.threadId) }
  }

  /** "Try it all" and "Try this step": asked first only when something changes each time. */
  private func startTry(_ step: String?) {
    guard let plan, !trying else { return }
    if TaughtTry.asksFirst(plan) { sheet = .tryIt(step) }
    else { Task { if let why = await run(step, [:]) { said = why } } }
  }

  private func run(_ step: String?, _ inputs: [String: String]) async -> String? {
    trying = true
    said = nil
    defer { trying = false }
    return await keeper.tryIt(step: step, inputs: inputs)
  }

  private func act(_ action: TaughtPlanAction) {
    guard let plan else { return }
    switch action {
    case .rename: newName = plan.name; renaming = true
    case .schedule, .lookOver: sheet = .schedule
    case .tryAll: startTry(nil)
    case .openChat: openChat()
    case .save:
      saving = true
      said = nil
      Task { said = await keeper.save(); saving = false }
    case .writeAgain: Task { said = await keeper.writeAgain("") }
    case .input(let key): sheet = .input(key)
    case .edit(let id, let field): local = nil; left = nil; sheet = .edit(id, field)
    case .words(let words): sheet = .words(words)
    case .tryStep(let id): startTry(id)
    case .asks(let id, let on): change(TaughtPlanEdit.setFinal(plan, id, on))
    case .failing(let id, let otherwise): change(TaughtPlanEdit.setOtherwise(plan, id, otherwise))
    case .recordAgain(let id):
      if let why = keeper.recordAgain() { said = why; return }
      teach = TaughtShow(again: TaughtAgain(taskId: task.id, stepId: id))
    case .add(let id): local = nil; left = nil; sheet = .add(after: id)
    case .move(let id, let by):
      let from = plan.steps.firstIndex { $0.id == id } ?? 0
      attempt(id) { TaughtPlanEdit.moveStep(plan, id, to: from + by) }
    case .leaveOut(let id):
      do {
        let out = try TaughtPlanEdit.leaveOut(plan, id)
        change(out.plan)
        left = (out.step, out.index, out.plan.steps.map(\.id))
      } catch { local = TaughtProblem(text: error.localizedDescription, stepId: id) }
    case .undo:
      if let left { attempt(left.step.id) { try TaughtPlanEdit.putBack(plan, left.step, at: left.index) } }
    case .otherwise(let word): change(TaughtPlanEdit.setOtherwiseAll(plan, word))
    case .runs(let runs):
      var next = plan
      next.runs = runs
      change(next)
    }
  }
}
