import SwiftUI

// The first run's pages after "Which AI app" and before it (2026-11-26 canvas, iPhone board), each
// on the one stage (OnboardingFlow): How it starts (Simple or Advanced, each shown as the same small
// loop as the desktop), Make it yours (what it helps with, how it talks, when it checks in, with the
// message it would send on top so each pick lands), and Connect (only apps that can connect from
// here right now, each with its own sign-in or, for an Apple app on your Mac, Allow).

// MARK: - How it starts

struct OnboardingStartStep: View {
  var name: String
  @Binding var path: SetupPath
  var onNext: () -> Void
  @ReduceMotion private var reduceMotion

  var body: some View {
    ObScreen(top: 64) {
      VStack(spacing: 14) {
        ObSlot(size: 64)
        Text("How should \(name) start?").obTitle()
        VStack(spacing: 12) {
          PathTile(on: path == .simple, title: "Simple", sub: "Chat now", id: "simple") { SimpleLoop() } action: { pick(.simple) }
          PathTile(on: path == .advanced, title: "Advanced", sub: "Goals and apps first", id: "advanced") { AdvancedLoop() } action: { pick(.advanced) }
        }
        .padding(.top, 8)
        .accessibilityElement(children: .contain).accessibilityLabel("How it starts")
      }
    } bottom: {
      Button("Continue", action: onNext).buttonStyle(ObWide()).accessibilityIdentifier("ob-start-next")
    }
  }

  private func pick(_ p: SetupPath) {
    withAnimation(Motion.pick(Motion.pop, reduceMotion)) { path = p }
  }
}

/** A start to pick: its loop on the left, its name and a few words on the right. */
struct PathTile<Demo: View>: View {
  var on: Bool
  var title: String
  var sub: String
  var id: String
  /** dimmed and not tappable (nothing here can run it) */
  var disabled = false
  /** the tile's identifier prefix */
  var prefix = "ob-path"
  @ViewBuilder var demo: Demo
  var action: () -> Void

  var body: some View {
    Button(action: action) {
      HStack(spacing: 14) {
        demo
          .frame(width: 136, height: 118)
          .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Palette.field.opacity(0.6)))
          .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
          .accessibilityHidden(true)
        VStack(alignment: .leading, spacing: 2) {
          Text(title).font(.system(size: 17, weight: .semibold)).foregroundStyle(Palette.text)
          Text(sub).font(.system(size: 13)).foregroundStyle(Palette.muted)
        }
        Spacer(minLength: 0)
      }
      .padding(12)
      .obTile(on, radius: 20)
    }
    .buttonStyle(.pressRow)
    .accessibilityLabel("\(title). \(sub)")
    .accessibilityAddTraits(on ? .isSelected : [])
    .disabled(disabled)
    .opacity(disabled ? 0.45 : 1)
    .accessibilityIdentifier("\(prefix)-\(id)")
  }
}

/** Simple: a chat that just starts, messages coming in. */
private struct SimpleLoop: View {
  @ReduceMotion private var reduceMotion

  var body: some View {
    TimelineView(.animation(minimumInterval: 1.0 / 30, paused: reduceMotion)) { ctx in
      let t = reduceMotion ? 2.5 : ctx.date.timeIntervalSinceReferenceDate
      VStack(alignment: .leading, spacing: 8) {
        msg(t, delay: 0, width: 0.62, me: false)
        msg(t, delay: 0.9, width: 0.5, me: true)
        msg(t, delay: 1.8, width: 0.42, me: false)
      }
      .padding(12)
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
  }

  private func msg(_ t: Double, delay: Double, width: CGFloat, me: Bool) -> some View {
    let k = reduceMotion ? 1 : obEnvelope(t, delay: delay, rise: (0, 0.08), fall: (0.82, 0.92))
    return HStack {
      if me { Spacer(minLength: 0) }
      Capsule().fill(me ? Palette.text.opacity(0.85) : Palette.card)
        .overlay(Capsule().strokeBorder(me ? .clear : Palette.hairline))
        .frame(width: 112 * width, height: 22)
      if !me { Spacer(minLength: 0) }
    }
    .opacity(k).offset(y: (1 - k) * 8)
  }
}

/** Advanced: goals get picked, then the apps they need turn on. */
private struct AdvancedLoop: View {
  @ReduceMotion private var reduceMotion

  var body: some View {
    TimelineView(.animation(minimumInterval: 1.0 / 30, paused: reduceMotion)) { ctx in
      let t = reduceMotion ? 4 : ctx.date.timeIntervalSinceReferenceDate
      ZStack(alignment: .topLeading) {
        VStack(alignment: .leading, spacing: 8) {
          pick("Research", t, delay: 0)
          pick("Code", t, delay: 1)
          pick("Email", t, delay: 2)
        }
        VStack(alignment: .trailing, spacing: 8) {
          on("Notion ✓", t, delay: 3)
          on("Linear ✓", t, delay: 3.6)
        }
        // a row down, beside the short goals: the tile is too narrow for "Research" and an app side by side
        .padding(.top, 30)
        .frame(maxWidth: .infinity, alignment: .trailing)
      }
      .padding(10)
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
  }

  private func chip(_ text: String) -> some View {
    Text(text).font(.system(size: 11, weight: .semibold)).foregroundStyle(Palette.text).lineLimit(1)
      .padding(.horizontal, 7).frame(height: 22)
      .background(RoundedRectangle(cornerRadius: 6, style: .continuous).fill(Palette.card))
  }

  private func pick(_ text: String, _ t: Double, delay: Double) -> some View {
    let k = reduceMotion ? 1 : obEnvelope(t, delay: delay, rise: (0, 0.1), fall: (0.85, 0.95))
    return chip(text)
      .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).strokeBorder(k > 0.5 ? ObTint.wisp : Palette.hairline, lineWidth: k > 0.5 ? 1.5 : 1))
      .opacity(0.35 + 0.65 * k)
  }

  private func on(_ text: String, _ t: Double, delay: Double) -> some View {
    let k = reduceMotion ? 1 : obEnvelope(t, delay: delay, rise: (0.02, 0.1), fall: (0.8, 0.9))
    return chip(text)
      .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).strokeBorder(Palette.hairline))
      .opacity(k).offset(x: (1 - k) * 8)
  }
}

// MARK: - Where it works

/** Where an agent's computer is (POST /api/agents/:id/where): the shared desktop, the person's own computer, or none. */
enum WorkPlace: String, CaseIterable {
  case shared, device, none
  var title: String {
    switch self {
    case .shared: "Shared desktop"
    case .device: "My computer"
    case .none: "No screen"
    }
  }
  var sub: String {
    switch self {
    case .shared: "A screen for each agent"
    case .device: "Asks before using it"
    case .none: "Chat and files only"
    }
  }
}

struct OnboardingWhereStep: View {
  var name: String
  /** no device here can run a shared desktop: that tile is dimmed and My computer is picked */
  var sharedAvailable: Bool
  @Binding var place: WorkPlace
  var busy: Bool
  var onNext: () -> Void
  @ReduceMotion private var reduceMotion

  var body: some View {
    ObScreen(top: 64) {
      VStack(spacing: 14) {
        ObSlot(size: 64)
        Text("Where should \(name) work?").obTitle()
        VStack(spacing: 12) {
          PathTile(on: place == .shared, title: WorkPlace.shared.title, sub: WorkPlace.shared.sub, id: "shared", disabled: !sharedAvailable, prefix: "ob-where") { SharedDesktopLoop() } action: { pick(.shared) }
          PathTile(on: place == .device, title: WorkPlace.device.title, sub: WorkPlace.device.sub, id: "device", prefix: "ob-where") { MyComputerLoop() } action: { pick(.device) }
          PathTile(on: place == .none, title: WorkPlace.none.title, sub: WorkPlace.none.sub, id: "none", prefix: "ob-where") { NoScreenLoop() } action: { pick(.none) }
        }
        .padding(.top, 8)
        .accessibilityElement(children: .contain).accessibilityLabel("Where it works")
      }
    } bottom: {
      Button(action: onNext) {
        HStack(spacing: 8) {
          if busy { ProgressView().controlSize(.small).tint(Palette.ground) }
          Text("Continue")
        }
      }
      .buttonStyle(ObWide()).disabled(busy).accessibilityIdentifier("ob-where-next")
    }
  }

  private func pick(_ p: WorkPlace) {
    withAnimation(Motion.pick(Motion.pop, reduceMotion)) { place = p }
  }
}

/** Shared desktop: one computer, a screen for each agent, the highlight moving across. */
private struct SharedDesktopLoop: View {
  @ReduceMotion private var reduceMotion
  private let dots: [Color] = [ObTint.wisp, Color(hex: 0x4FB286), Color(hex: 0xE8A04C)]

  var body: some View {
    TimelineView(.animation(minimumInterval: 1.0 / 30, paused: reduceMotion)) { ctx in
      let t = reduceMotion ? 0 : ctx.date.timeIntervalSinceReferenceDate
      let active = reduceMotion ? 0 : Int((t / 1.4).truncatingRemainder(dividingBy: 3))
      HStack(spacing: 6) {
        ForEach(0..<3, id: \.self) { i in
          let on = i == active
          VStack(spacing: 6) {
            RoundedRectangle(cornerRadius: 4, style: .continuous).fill(on ? ObTint.fill : Palette.card)
              .overlay(RoundedRectangle(cornerRadius: 4, style: .continuous).strokeBorder(on ? ObTint.wisp : Palette.hairline, lineWidth: on ? 1.5 : 1))
              .frame(height: 38)
            Circle().fill(dots[i]).frame(width: 8, height: 8)
          }
        }
      }
      .padding(8)
      .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(Palette.muted.opacity(0.6), style: StrokeStyle(lineWidth: 1, dash: [4, 3])))
      .padding(8)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
  }
}

/** My computer: a monitor, a cursor moving, a small "Use your computer?" chip fading in and out. */
private struct MyComputerLoop: View {
  @ReduceMotion private var reduceMotion

  var body: some View {
    TimelineView(.animation(minimumInterval: 1.0 / 30, paused: reduceMotion)) { ctx in
      let t = reduceMotion ? 2.5 : ctx.date.timeIntervalSinceReferenceDate
      let k = reduceMotion ? 1 : obEnvelope(t, delay: 0, rise: (0.3, 0.4), fall: (0.75, 0.85))
      let m = reduceMotion ? 0.5 : (sin(t * 1.1) + 1) / 2
      VStack(spacing: 0) {
        ZStack(alignment: .topLeading) {
          RoundedRectangle(cornerRadius: 5, style: .continuous).fill(Palette.card)
            .overlay(RoundedRectangle(cornerRadius: 5, style: .continuous).strokeBorder(Palette.hairline, lineWidth: 1.5))
          Image(systemName: "cursorarrow").font(.system(size: 13)).foregroundStyle(Palette.text)
            .offset(x: 14 + 52 * m, y: 12 + 16 * m)
          Text("Use your computer?").font(.system(size: 9, weight: .semibold)).foregroundStyle(.white).lineLimit(1)
            .padding(.horizontal, 6).frame(height: 18)
            .background(RoundedRectangle(cornerRadius: 5, style: .continuous).fill(Color(hex: 0x1F1F24)))
            .opacity(k).offset(x: 10, y: 52)
        }
        .frame(width: 108, height: 72)
        Rectangle().fill(Palette.hairline).frame(width: 3, height: 8)
        Capsule().fill(Palette.hairline).frame(width: 32, height: 4)
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
  }
}

/** No screen: a chat, and a small terminal strip. */
private struct NoScreenLoop: View {
  @ReduceMotion private var reduceMotion

  var body: some View {
    TimelineView(.animation(minimumInterval: 1.0 / 30, paused: reduceMotion)) { ctx in
      let t = reduceMotion ? 2.5 : ctx.date.timeIntervalSinceReferenceDate
      VStack(alignment: .leading, spacing: 8) {
        msg(t, delay: 0, me: false)
        msg(t, delay: 0.9, me: true)
        RoundedRectangle(cornerRadius: 5, style: .continuous).fill(Color(hex: 0x1F1F24))
          .overlay(alignment: .leading) {
            Text("> _").font(.system(size: 10, design: .monospaced)).foregroundStyle(.white.opacity(0.85)).padding(.leading, 7)
          }
          .frame(height: 24)
          .opacity(reduceMotion ? 1 : obEnvelope(t, delay: 1.8, rise: (0, 0.08), fall: (0.82, 0.92)))
      }
      .padding(12)
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
  }

  private func msg(_ t: Double, delay: Double, me: Bool) -> some View {
    let k = reduceMotion ? 1 : obEnvelope(t, delay: delay, rise: (0, 0.08), fall: (0.82, 0.92))
    return HStack {
      if me { Spacer(minLength: 0) }
      Capsule().fill(me ? Palette.text.opacity(0.85) : Palette.card)
        .overlay(Capsule().strokeBorder(me ? .clear : Palette.hairline))
        .frame(width: me ? 56 : 70, height: 22)
      if !me { Spacer(minLength: 0) }
    }
    .opacity(k).offset(y: (1 - k) * 8)
  }
}

// MARK: - Introduce yourself (was Make it yours)

struct OnboardingYoursStep: View {
  var name: String
  var person: String
  var look: GhostLook
  @Binding var goals: [String]
  @Binding var about: String
  @Binding var talk: SetupTalk
  @Binding var checkIn: SetupCheckIn
  var busy: Bool
  var onNext: () -> Void
  @FocusState private var aboutFocused: Bool
  @ReduceMotion private var reduceMotion

  /** what goes to it, word for word */
  private var message: String { SetupGoals.introMessage(agent: name, person: person, goals: goals, about: about, talk: talk, when: checkIn) }

  /**
   * Introduce yourself (2026-11-28, board 16b): the person meets their agent. What it should help
   * with, anything about them, how it talks and when it checks in write their own first message,
   * shown on the right like any message they send. "Send to Juno" sends exactly that; it answers in
   * its chat and suggests the apps to connect.
   */
  var body: some View {
    ObScreen(top: 56, focus: aboutFocused ? "about" : nil) {
      VStack(spacing: 0) {
        ObSlot(size: 56)
        Text("Introduce yourself to \(name)").obTitle(23)
          .padding(.top, 12)
        Text("Tap what fits. It becomes your first message.")
          .font(.system(size: 14)).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
          .fixedSize(horizontal: false, vertical: true)
          .padding(.top, 4)

        ObLabel(text: "I'd like help with").padding(.top, 14)
        VStack(spacing: 6) {
          ForEach(SetupGoals.all) { g in
            let on = goals.contains(g.id)
            Button { toggle(g.id) } label: {
              HStack(spacing: 10) {
                Image(systemName: g.symbol).font(.system(size: 16)).foregroundStyle(Palette.text.opacity(0.85)).frame(width: 22)
                Text(g.label).font(.system(size: 14.5, weight: .medium)).foregroundStyle(Palette.text).lineLimit(1).minimumScaleFactor(0.85)
                Spacer(minLength: 6)
                Image(systemName: "checkmark").font(.system(size: 9, weight: .heavy)).foregroundStyle(.white)
                  .frame(width: 18, height: 18).background(Circle().fill(ObTint.wisp))
                  .opacity(on ? 1 : 0)
              }
              .padding(.horizontal, 12).frame(height: 46)
              .obTile(on, radius: 12)
            }
            .buttonStyle(.pressRow)
            .accessibilityLabel(g.label).accessibilityAddTraits(on ? .isSelected : [])
            .accessibilityIdentifier("ob-goal-\(g.id)")
          }
        }
        .padding(.top, 4)
        .animation(Motion.pick(Motion.fade, reduceMotion), value: goals)

        ObLabel(text: "About me").padding(.top, 8)
        // the hint wraps instead of being cut short at phone width
        TextField("", text: $about, axis: .vertical)
          .font(.system(size: 15)).foregroundStyle(Palette.text)
          .lineLimit(1...4)
          .background(alignment: .topLeading) {
            if about.isEmpty {
              Text("I work weekends, I'm a student, I love hiking…")
                .font(.system(size: 15)).foregroundStyle(Palette.faint)
                .fixedSize(horizontal: false, vertical: true)
                .allowsHitTesting(false).accessibilityHidden(true)
            }
          }
          .frame(minHeight: about.isEmpty ? 22 : nil, alignment: .topLeading)
          .focused($aboutFocused)
          .submitLabel(.done)
          .onChange(of: about) { _, v in if v.count > 300 { about = String(v.prefix(300)) } }
          .padding(.horizontal, 14).padding(.vertical, 12)
          .frame(maxWidth: .infinity, alignment: .leading)
          .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Palette.field))
          .accessibilityLabel("About me")
          .accessibilityIdentifier("ob-about")
          .id(OnboardingFocus.id)
          .padding(.top, 4)

        VStack(alignment: .leading, spacing: 6) {
          ObLabel(text: "Talk to me")
          ObSegmented(label: "Talk to me", options: SetupTalk.allCases.map { ($0, $0.label) }, selection: $talk)
          ObLabel(text: "Check in").padding(.top, 6)
          ObSegmented(label: "Check in", options: SetupCheckIn.allCases.map { ($0, $0.label) }, selection: $checkIn)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.top, 8)
      }
    } bottom: {
      // your own first message, on the right like any you send, pinned just above Send (the picks
      // scroll under it), so it's in view before the tap; it is what gets sent, word for word
      HStack {
        Spacer(minLength: 40)
        Bubble(side: .mine, tail: true) {
          // a long one keeps its end (the latest picks) in view
          Text(message).font(.system(size: 15)).lineLimit(6).truncationMode(.head)
            .fixedSize(horizontal: false, vertical: true)
        }
        .contentTransition(.opacity)
        // as it will look in the agent's chat
        .environment(\.mineLook, MineLook.of(look))
      }
      .padding(.bottom, 8)
      .animation(Motion.pick(Motion.soft, reduceMotion), value: message)
      .accessibilityElement(children: .combine)
      .accessibilityLabel("Your message: \(message)")
      .accessibilityIdentifier("ob-yours-preview")
      Button {
        aboutFocused = false
        onNext()
      } label: {
        HStack(spacing: 8) {
          if busy { ProgressView().controlSize(.small).tint(Palette.ground) }
          Text("Send to \(name)")
        }
      }
      .buttonStyle(ObWide()).disabled(busy).accessibilityIdentifier("ob-yours-next")
    }
  }

  private func toggle(_ id: String) {
    if let i = goals.firstIndex(of: id) { goals.remove(at: i) } else { goals.append(id) }
  }
}
