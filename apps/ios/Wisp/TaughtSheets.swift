import SwiftUI

// The sheets of a taught task's page: changing words and values, trying, scheduling, versions, writing
// it up again and reordering (web StepText.tsx, Changes.tsx, TryDialog.tsx, ScheduleDialog.tsx,
// Versions.tsx, Ask.tsx, ValueField.tsx).

enum TaughtSheet: Identifiable, Hashable {
  case edit(String, TaughtViewRules.Field), add(after: String), input(String?), words(TaughtViewRules.Words)
  case tryIt(String?), schedule, versions, writeAgain, reorder
  var id: Self { self }
}

struct TaughtSheetView: View {
  var which: TaughtSheet
  var keeper: TaughtKeeper
  var agentName: String
  var trying: Bool
  var change: (TaskPlan) -> Void
  var startTry: (_ step: String?, _ inputs: [String: String]) async -> String?

  var body: some View {
    switch which {
    case .edit(let id, let field): TaughtStepSheet(keeper: keeper, stepId: id, field: field, change: change)
    case .add(let after): TaughtStepSheet(keeper: keeper, stepId: nil, field: .say, after: after, change: change)
    case .input(let key): TaughtInputSheet(keeper: keeper, key: key, change: change)
    case .words(let words): TaughtWordsSheet(keeper: keeper, words: words, change: change)
    case .tryIt(let step): TaughtTrySheet(keeper: keeper, step: step, busy: trying, startTry: startTry)
    case .schedule: TaughtScheduleSheet(keeper: keeper)
    case .versions: TaughtVersionsSheet(keeper: keeper)
    case .writeAgain: TaughtWriteAgainSheet(keeper: keeper, agentName: agentName)
    case .reorder: TaughtReorderSheet(keeper: keeper, change: change)
    }
  }
}

/** A sheet with a title, Cancel, and one thing that keeps it. */
struct TaughtSheetFrame<Content: View>: View {
  @Environment(\.dismiss) private var dismiss
  var title: String
  /** nil: only Close */
  var confirm: String? = "Done"
  var enabled = true
  var done: () -> Void = {}
  @ViewBuilder var content: Content

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 14) { content }
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(16)
      }
      .scrollDismissesKeyboard(.interactively)
      .background(Palette.sheet.ignoresSafeArea())
      .navigationTitle(title)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button(confirm == nil ? "Close" : "Cancel") { dismiss() } }
        if let confirm { ToolbarItem(placement: .confirmationAction) { Button(confirm, action: done).disabled(!enabled) } }
      }
    }
    .tint(Palette.text)
    .presentationDetents([.medium, .large])
    .presentationBackground(Palette.sheet)
    .presentationCornerRadius(Corner.sheet)
  }
}

private struct TaughtBox<Content: View>: View {
  @ViewBuilder var content: Content
  var body: some View {
    content.padding(.horizontal, 14).padding(.vertical, 12).frame(maxWidth: .infinity, alignment: .leading)
      .background(Kit.field, in: RoundedRectangle(cornerRadius: Corner.card, style: .continuous))
  }
}

private struct TaughtSheetError: View {
  var text: String?
  var body: some View {
    if let text { Text(text).font(.system(size: 13)).foregroundStyle(Palette.red).accessibilityLabel("Error: \(text)") }
  }
}

/** A step's words (or what goes with them), changed where they stand; also a new step. */
struct TaughtStepSheet: View {
  var keeper: TaughtKeeper
  /** nil: a new step */
  var stepId: String?
  var field: TaughtViewRules.Field
  var after: String? = nil
  var change: (TaskPlan) -> Void
  @Environment(\.dismiss) private var dismiss
  /** the plan as it was when the words were opened: what they change goes on top of that, so theirs stays */
  @State private var base: TaskPlan?
  @State private var typing: TaughtTyping?
  @State private var error: String?

  private var title: String {
    guard let stepId, let n = base?.steps.firstIndex(where: { $0.id == stepId }) else { return "New step" }
    return TaughtViewRules.title(field, step: n + 1)
  }

  var body: some View {
    TaughtSheetFrame(title: title, done: keep) {
      if let typing, let base {
        TaughtBox {
          TaughtTextBox(typing: typing, placeholder: TaughtViewRules.placeholder(field), label: title, done: keep)
            .overlay(alignment: .topLeading) {
              if typing.text.length == 0 { Text(TaughtViewRules.placeholder(field)).font(.system(size: 17)).foregroundStyle(Palette.faint).allowsHitTesting(false).accessibilityHidden(true) }
            }
        }
        if field == .say && stepId != nil {
          if typing.canMake {
            KitPill(title: "Changes each time", symbol: "repeat") { make() }
          } else if !base.inputs.isEmpty {
            putIn(typing, base.inputs)
          }
        }
        TaughtSheetError(text: error)
      }
    }
    .interactiveDismissDisabled()
    .onAppear {
      guard base == nil, let plan = keeper.plan else { return }
      base = plan
      let words = plan.steps.first { $0.id == stepId }.map { TaughtViewRules.words(field, $0) } ?? ""
      typing = TaughtTyping(words, plan.inputs)
    }
  }

  private func putIn(_ typing: TaughtTyping, _ inputs: [PlanInput]) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      Text("Put in").font(.system(size: 13)).foregroundStyle(Palette.faint)
      FlowLayout(spacing: 8) {
        ForEach(inputs) { input in
          Button { typing.put(input.key, inputs) } label: {
            Text(input.label).font(.system(size: 14)).foregroundStyle(Palette.text).padding(.horizontal, 12).frame(height: 34)
              .background(Capsule().fill(Kit.card)).frame(minHeight: 44).contentShape(Rectangle())
          }
          .buttonStyle(.press)
        }
      }
    }
  }

  /** Selected words become something that changes each time; it's kept at once, as on the web. */
  private func make() {
    guard let base, let typing, let stepId else { return }
    let sentence = typing.sentence
    do {
      let made = try TaughtPlanEdit.makeValue(base, stepId, sentence, TaughtSentence.stored(typing.selection, in: typing.text))
      self.base = made.plan
      change(made.plan)
      error = nil
      typing.show(made.plan.steps.first { $0.id == stepId }?.say ?? sentence, made.plan.inputs)
    } catch { self.error = error.localizedDescription }
  }

  private func keep() {
    guard let base, let typing else { return dismiss() }
    let text = typing.sentence
    do {
      if let stepId {
        if let next = try TaughtViewRules.finishEdit(base, stepId, field, text) { change(next) }
      } else if !TaughtPlanEdit.tidy(text).isEmpty {
        change(try TaughtPlanEdit.addStep(base, after: after, text).plan)
      }
      dismiss()
    } catch {
      // kept open, so what they typed isn't thrown away
      self.error = error.localizedDescription
    }
  }
}

/** The rest of what the agent goes by: a sentence, or a list, one to a line. */
struct TaughtWordsSheet: View {
  var keeper: TaughtKeeper
  var words: TaughtViewRules.Words
  var change: (TaskPlan) -> Void
  @Environment(\.dismiss) private var dismiss
  @State private var base: TaskPlan?
  @State private var typing: TaughtTyping?
  @State private var lines = ""
  @State private var error: String?

  var body: some View {
    TaughtSheetFrame(title: words.title, done: keep) {
      if words.isList {
        TaughtBox {
          PlainTextBox(placeholder: words.title, text: $lines, font: .systemFont(ofSize: 17), lines: 3...8, label: "\(words.title), one to a line")
        }
        Text("One to a line").font(.system(size: 13)).foregroundStyle(Palette.faint)
      } else if let typing {
        TaughtBox { TaughtTextBox(typing: typing, placeholder: words.title, label: words.title, done: keep) }
      }
      TaughtSheetError(text: error)
    }
    .interactiveDismissDisabled()
    .onAppear {
      guard base == nil, let plan = keeper.plan else { return }
      base = plan
      if words.isList { lines = TaughtViewRules.lines(words, plan).joined(separator: "\n") }
      else { typing = TaughtTyping(TaughtViewRules.text(words, plan), plan.inputs) }
    }
  }

  private func keep() {
    guard let base else { return dismiss() }
    do {
      let next = try TaughtViewRules.keep(base, words, words.isList ? lines : typing?.sentence ?? "")
      if next != base { change(next) }
      dismiss()
    } catch { self.error = error.localizedDescription }
  }
}

/** A value for something that changes each time, by its kind: words, a number, a choice, a file's name, or a date. */
struct TaughtValueField: View {
  var kind: String
  var choices: [String]? = nil
  var label: String
  @Binding var value: String
  var placeholder: String? = nil

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(label).font(.system(size: 13)).foregroundStyle(Palette.faint).accessibilityHidden(true)
      if kind == "choice", let choices, !choices.isEmpty {
        KitCard(inset: 16) {
          ForEach(choices, id: \.self) { choice in
            Button { value = choice } label: {
              HStack {
                Text(choice).font(.system(size: 16)).foregroundStyle(Palette.text)
                Spacer()
                if choice == value { Image(systemName: "checkmark").font(.system(size: 14, weight: .semibold)).foregroundStyle(Palette.accent).accessibilityHidden(true) }
              }
              .padding(.horizontal, 16).frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain).accessibilityAddTraits(choice == value ? [.isButton, .isSelected] : .isButton)
          }
        }
      } else {
        HStack(spacing: 8) {
          TaughtBox {
            TextField(placeholder ?? Self.placeholder(kind), text: Binding(get: { value }, set: { value = String($0.prefix(300)) }))
              .font(.system(size: 17)).keyboardType(kind == "number" ? .numbersAndPunctuation : .default)
              .autocorrectionDisabled().accessibilityLabel(label)
          }
          if kind == "date" {
            DatePicker("Pick a day for \(label)", selection: Binding(get: { TaughtDates.read(value)?.from ?? Date() }, set: { value = TaughtDates.words($0) }), displayedComponents: .date)
              .labelsHidden()
          }
        }
        if kind == "date", let meant = Self.meant(value) { Text(meant).font(.system(size: 13)).foregroundStyle(Palette.faint) }
      }
    }
  }

  static func placeholder(_ kind: String) -> String { kind == "date" ? "yesterday, the 1st, next Monday" : kind == "file" ? "sales.csv" : "" }

  /** "Today that's Nov 2026", when the words don't already say the day. */
  static func meant(_ value: String, today: Date = Date()) -> String? {
    guard let range = TaughtDates.read(value, today: today) else { return nil }
    let said = TaughtDates.say(range, today: today)
    return said.lowercased() == value.trimmed.lowercased() ? nil : "Today that's \(said)"
  }
}

/** One thing that changes each time: its name, its usual value, and taking it away. */
struct TaughtInputSheet: View {
  var keeper: TaughtKeeper
  var key: String?
  var change: (TaskPlan) -> Void
  @Environment(\.dismiss) private var dismiss
  @State private var label = ""
  @State private var usual = ""
  @State private var error: String?
  @State private var loaded = false

  private var input: PlanInput? { key.flatMap { k in keeper.plan?.inputs.first { $0.key == k } } }

  var body: some View {
    TaughtSheetFrame(title: input?.label ?? "Changes each time", done: keep) {
      VStack(alignment: .leading, spacing: 6) {
        Text("Name").font(.system(size: 13)).foregroundStyle(Palette.faint).accessibilityHidden(true)
        TaughtBox { TextField("Month", text: Binding(get: { label }, set: { label = String($0.prefix(60)) })).font(.system(size: 17)).accessibilityLabel("Name") }
      }
      TaughtValueField(kind: input?.kind ?? "text", choices: input?.choices, label: "Usual value", value: $usual)
      if let example = input?.example, !example.isEmpty { Text("When you showed it: \(example)").font(.system(size: 13)).foregroundStyle(Palette.faint) }
      TaughtSheetError(text: error)
      if input != nil {
        KitPill(title: "Remove", symbol: "trash", tint: Palette.red) { remove() }
      }
    }
    .onAppear {
      guard !loaded else { return }
      loaded = true
      label = input?.label ?? ""
      usual = input?.usual ?? ""
    }
  }

  private func keep() {
    guard let plan = keeper.plan else { return dismiss() }
    do {
      if let next = try TaughtViewRules.keepInput(plan, key: key, label: label, usual: usual), next != plan { change(next) }
      dismiss()
    } catch { self.error = error.localizedDescription }
  }

  private func remove() {
    guard let plan = keeper.plan, let key else { return }
    do {
      change(try TaughtPlanEdit.removeInput(plan, key))
      dismiss()
    } catch { self.error = error.localizedDescription }
  }
}

/** Before a try: the things with no usual value, and the others folded away. */
struct TaughtTrySheet: View {
  var keeper: TaughtKeeper
  var step: String?
  var busy: Bool
  var startTry: (_ step: String?, _ inputs: [String: String]) async -> String?
  @Environment(\.dismiss) private var dismiss
  @State private var values: [String: String] = [:]
  @State private var error: String?
  @State private var loaded = false

  var body: some View {
    let inputs = keeper.plan?.inputs ?? []
    let n = step.flatMap { id in keeper.plan?.steps.firstIndex { $0.id == id } }
    let asked = inputs.filter { $0.usual?.trimmed.isEmpty != false }
    let usual = inputs.filter { $0.usual?.trimmed.isEmpty == false }
    TaughtSheetFrame(title: n.map { "Try step \($0 + 1)" } ?? "Try it", confirm: busy ? "Starting…" : "Try it",
                     enabled: TaughtTry.ready(inputs, values) && !busy, done: go) {
      ForEach(asked) { field($0) }
      if !usual.isEmpty {
        DisclosureGroup {
          VStack(alignment: .leading, spacing: 14) { ForEach(usual) { field($0) } }.padding(.top, 8)
        } label: {
          Text(usual.map { "\($0.label): \(values[$0.key]?.isEmpty == false ? values[$0.key]! : $0.usual ?? "")" }.joined(separator: ", "))
            .font(.system(size: 14)).foregroundStyle(Palette.muted).lineLimit(1)
        }
        .tint(Palette.muted)
      }
      TaughtSheetError(text: error)
    }
    .onAppear {
      guard !loaded else { return }
      loaded = true
      for i in usual { values[i.key] = i.usual }
    }
  }

  private func field(_ i: PlanInput) -> some View {
    TaughtValueField(kind: i.kind, choices: i.choices, label: i.label, value: Binding(get: { values[i.key] ?? "" }, set: { values[i.key] = $0 }),
                     placeholder: i.usual?.isEmpty != false && i.example?.isEmpty == false ? "\(i.example!), as you showed" : nil)
  }

  private func go() {
    let inputs = keeper.plan?.inputs ?? []
    Task {
      if let why = await startTry(step, TaughtTry.values(inputs, values)) { error = why }
      else { dismiss() }
    }
  }
}

/** "Look it over first": what it opens, changes and stops to ask about, how the last try went, and when it runs. */
struct TaughtScheduleSheet: View {
  var keeper: TaughtKeeper
  @Environment(Store.self) private var store
  @Environment(\.dismiss) private var dismiss
  @State private var choice: TaughtWhen?
  @State private var zone = TaughtSchedule.myTimezone
  @State private var values: [String: String] = [:]
  @State private var busy = false
  @State private var error: String?

  var body: some View {
    TaughtSheetFrame(title: "Look it over first", confirm: nil) {
      if let task = keeper.task, let plan = keeper.plan, let choice {
        TaughtScheduleContent(task: task, draft: keeper.draft, plan: plan, choice: choice, zone: zone, values: $values, busy: busy, error: error, clock: store.taughtClock,
                              pick: { self.choice = $0; zone = TaughtSchedule.myTimezone },
                              keepOther: { self.choice = TaughtSchedule.read($0); zone = task.schedule?.timezone ?? zone },
                              turnOn: { run { await keeper.turnOn(TaughtSchedule.write(choice), timezone: zone, inputs: TaughtSchedule.given(plan, values: values)) } },
                              turnOff: { run { await keeper.turnOff() } }, close: { dismiss() })
      }
    }
    .onAppear {
      guard choice == nil, let task = keeper.task, let plan = keeper.plan else { return }
      let was = task.schedule
      choice = was.map { TaughtSchedule.read($0.schedule) } ?? TaughtSchedule.first(plan)
      zone = was?.timezone ?? TaughtSchedule.myTimezone
      values = was?.inputs ?? [:]
    }
  }

  private func run(_ action: @escaping () async -> String?) {
    busy = true
    error = nil
    Task {
      error = await action()
      busy = false
      if error == nil { dismiss() }
    }
  }
}

struct TaughtScheduleContent: View {
  var task: TaughtTask
  var draft: TaskPlan?
  var plan: TaskPlan
  var choice: TaughtWhen
  var zone: String
  @Binding var values: [String: String]
  var busy: Bool
  var error: String?
  var clock: TaughtDates.Clock = .auto
  var now = Date()
  var pick: (TaughtWhen) -> Void
  /** back to the schedule it had, when the choices couldn't say it */
  var keepOther: (String) -> Void
  var turnOn: () -> Void
  var turnOff: () -> Void
  var close: () -> Void

  var body: some View {
    let cron = TaughtSchedule.write(choice)
    let review = TaughtSchedule.review(plan, cron: cron, timezone: zone)
    let last = TaughtStatus.lastTryWords(task, draft, now: now, clock: clock)
    let buttons = TaughtViewRules.scheduleButtons(task, draft: draft, plan: plan, cron: cron, timezone: zone, values: values, busy: busy)
    VStack(alignment: .leading, spacing: 14) {
      KitCard {
        fact("macwindow", "Opens", [TaughtSchedule.andList(review.opens).isEmpty ? "Nothing else" : TaughtSchedule.andList(review.opens)])
        fact("tablecells", "Changes", [review.changes.isEmpty ? "Nothing that can't be undone" : review.changes.joined(separator: "; ")])
        fact("hand.raised", "Asks you", review.asks.isEmpty ? ["Never"] : review.asks)
        if !review.faster.isEmpty { fact("bolt", "Faster", review.faster) }
        if !review.atEnd.isEmpty { fact("flag", "At the end", [review.atEnd]) }
        fact(last.tone == .ok ? "checkmark" : last.tone == .bad ? "xmark" : "clock.arrow.circlepath", "Last try", [last.text], tint: last.tone == nil ? nil : taughtTint(last.tone))
      }
      KitCard {
        Menu { often } label: { KitRow("calendar.badge.clock", "Runs", value: TaughtSchedule.label(choice), end: .menu) }.menuOrder(.fixed)
        if choice.every != .other {
          Menu {
            Picker("Time", selection: Binding(get: { choice.hour * 60 + choice.minute }, set: { var c = choice; c.hour = $0 / 60; c.minute = $0 % 60; pick(c) })) {
              ForEach(TaughtSchedule.times(choice), id: \.self) { Text(TaughtSchedule.time($0 / 60, $0 % 60, clock: clock)).tag($0) }
            }
          } label: { KitRow("clock", "Time", value: TaughtSchedule.time(choice.hour, choice.minute, clock: clock), sub: zone == TaughtSchedule.myTimezone ? nil : TaughtSchedule.zoneWords(zone), end: .menu) }
        }
      }
      ForEach(TaughtSchedule.missing(plan)) { i in
        TaughtValueField(kind: i.kind, choices: i.choices, label: "\(i.label) each time", value: Binding(get: { values[i.key] ?? "" }, set: { values[i.key] = $0 }))
      }
      if TaughtStatus.olderRuns(task, draft) { note("It still runs the version from before your changes. Press Update to use this one.") }
      if TaughtSchedule.skipsMonths(choice) { note("Months without a \(TaughtSchedule.ordinal(choice.date)) are skipped.") }
      if let block = TaughtStatus.scheduleBlock(task, plan) { note(block) }
      TaughtSheetError(text: error)
      HStack(spacing: 10) {
        if buttons.turnOff { KitPill(title: "Turn off") { turnOff() }.disabled(busy) }
        Spacer(minLength: 0)
        if buttons.notNow { KitPill(title: "Not now") { close() } }
        KitPill(title: buttons.main, main: true) { buttons.notNow ? turnOn() : close() }.disabled(!buttons.enabled)
      }
    }
  }

  @ViewBuilder private var often: some View {
    if let was = task.schedule, TaughtSchedule.read(was.schedule).every == .other {
      Button(TaughtSchedule.label(TaughtSchedule.read(was.schedule))) { keepOther(was.schedule) }
    }
    Button("Every day") { pick(TaughtSchedule.with(choice, every: .day)) }
    Button("Every weekday") { pick(TaughtSchedule.with(choice, every: .weekday)) }
    Menu("Each week on") {
      ForEach([1, 2, 3, 4, 5, 6, 0], id: \.self) { d in Button("Every \(TaughtSchedule.weekdays[d])") { pick(TaughtSchedule.with(choice, every: .week, day: d)) } }
    }
    Menu("Each month on the") {
      // a later date an agent typed stays on offer
      ForEach(TaughtSchedule.dates(choice.every == .month ? choice : task.schedule.map { TaughtSchedule.read($0.schedule) } ?? choice), id: \.self) { d in
        Button("\(TaughtSchedule.ordinal(d)) of each month") { pick(TaughtSchedule.with(choice, every: .month, date: d)) }
      }
    }
  }

  private func note(_ text: String) -> some View { Text(text).font(.system(size: 13)).foregroundStyle(Palette.faint) }

  private func fact(_ symbol: String, _ name: String, _ values: [String], tint: Color? = nil) -> some View {
    HStack(alignment: .top, spacing: 14) {
      KitIcon(symbol, tint: tint ?? Kit.icon)
      Text(name).font(.system(size: 15)).foregroundStyle(Palette.faint).frame(width: 72, alignment: .leading)
      VStack(alignment: .leading, spacing: 3) {
        ForEach(values.indices, id: \.self) { Text(values[$0]).font(.system(size: 15)).foregroundStyle(tint ?? Palette.text).fixedSize(horizontal: false, vertical: true) }
      }
      Spacer(minLength: 0)
    }
    .padding(.horizontal, 16).padding(.vertical, 12)
    .accessibilityElement(children: .combine)
  }
}

/** Every saved version, newest first: its steps to read, and an older one to bring back (as a new version). */
struct TaughtVersionsSheet: View {
  var keeper: TaughtKeeper
  @Environment(Store.self) private var store
  @Environment(\.dismiss) private var dismiss
  @State private var versions: [TaughtVersion]?
  @State private var error: String?
  @State private var sure: Int?
  @State private var busy = false

  var body: some View {
    TaughtSheetFrame(title: "Versions", confirm: nil) {
      TaughtSheetError(text: error)
      if let versions {
        if versions.isEmpty { Text("Nothing saved yet.").font(.system(size: 15)).foregroundStyle(Palette.faint) }
        ForEach(versions) { version in row(version) }
      } else if error == nil {
        Text("Loading…").font(.system(size: 15)).foregroundStyle(Palette.faint)
      }
    }
    .task {
      do { versions = try await keeper.versions() } catch { self.error = TaughtTrouble.said(error) }
    }
  }

  private func row(_ v: TaughtVersion) -> some View {
    AgentCard {
      DisclosureGroup {
        VStack(alignment: .leading, spacing: 6) {
          ForEach(v.plan.steps.indices, id: \.self) { i in
            let step = v.plan.steps[i]
            Text("\(i + 1). \(TaughtPlanEdit.readable(step.say, v.plan.inputs))").font(.system(size: 14)).foregroundStyle(Palette.text)
            if let instead = step.instead, !instead.isEmpty { Text("Faster: \(TaughtPlanEdit.readable(instead, v.plan.inputs))").font(.system(size: 13)).foregroundStyle(Palette.faint) }
          }
          if !v.plan.result.isEmpty { Text("At the end: \(TaughtPlanEdit.readable(v.plan.result, v.plan.inputs))").font(.system(size: 13)).foregroundStyle(Palette.faint) }
        }
        .frame(maxWidth: .infinity, alignment: .leading).padding(.top, 6)
      } label: {
        Text("Version \(v.version), \(TaughtDates.when(v.createdAt, clock: store.taughtClock)), \(who(v.by))")
          .font(.system(size: 14)).foregroundStyle(Palette.text).multilineTextAlignment(.leading).frame(minHeight: 36)
      }
      .tint(Palette.muted)
      if v.version < (keeper.task?.version ?? 0) {
        if sure == v.version {
          Text("Replaces your unsaved changes").font(.system(size: 13)).foregroundStyle(Palette.faint)
          HStack(spacing: 10) {
            KitPill(title: "Cancel") { sure = nil }
            KitPill(title: "Bring back", main: true) { bring(v.version) }.disabled(busy)
          }
        } else {
          KitPill(title: "Bring back") { bring(v.version) }.disabled(busy)
        }
      }
    }
  }

  private func who(_ by: TaughtVersion.By) -> String {
    by.kind == "user" && by.id == store.me?.id ? "you" : store.name(of: Actor(kind: by.kind == "agent" ? .agent : .user, id: by.id))
  }

  private func bring(_ version: Int) {
    let changed = keeper.task?.changed == true || keeper.draft != nil
    if changed && sure != version { sure = version; return }
    busy = true
    error = nil
    Task {
      error = await keeper.bringBack(version)
      busy = false
      if error == nil { dismiss() }
    }
  }
}

struct TaughtWriteAgainSheet: View {
  var keeper: TaughtKeeper
  var agentName: String
  @Environment(\.dismiss) private var dismiss
  @State private var note = ""
  @State private var error: String?
  @State private var busy = false

  var body: some View {
    TaughtSheetFrame(title: "Write it up again", confirm: "Write it again", enabled: !busy, done: go) {
      Text("Anything \(agentName) should change? (optional)").font(.system(size: 13)).foregroundStyle(Palette.faint).accessibilityHidden(true)
      TaughtBox { PlainTextBox(placeholder: "", text: $note, font: .systemFont(ofSize: 17), lines: 3...8, label: "Anything \(agentName) should change? (optional)") }
      TaughtSheetError(text: error)
    }
  }

  private func go() {
    busy = true
    error = nil
    Task {
      error = await keeper.writeAgain(String(note.prefix(4000)))
      busy = false
      if error == nil { dismiss() }
    }
  }
}

/** The steps to drag into another order, with the system's own handles. */
struct TaughtReorderSheet: View {
  var keeper: TaughtKeeper
  var change: (TaskPlan) -> Void
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    NavigationStack {
      List {
        ForEach(keeper.plan?.steps ?? []) { step in
          Text(TaughtPlanEdit.readable(step.say, keeper.plan?.inputs ?? [])).font(.system(size: 15)).listRowBackground(Palette.card)
        }
        .onMove { from, to in
          if let plan = keeper.plan { change(TaughtViewRules.moved(plan, from: from, to: to)) }
        }
      }
      .environment(\.editMode, .constant(.active))
      .scrollContentBackground(.hidden)
      .background(Palette.sheet.ignoresSafeArea())
      .navigationTitle("Reorder steps")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
    }
    .tint(Palette.text)
    .presentationBackground(Palette.sheet)
  }
}
