import SwiftUI

/**
 * An agent's avatar: a bubble (Bubble.swift) in its own shape and colour. The name stays from the
 * ghost days so every screen that drew a ghost now draws a bubble.
 *
 * How it moves (BubbleMotion.swift): every bubble rests still with its face turned up and to the right (two
 * capsule eyes on its own surface, BubbleEyes). A tap on it, or being big, plays the idle clips with their
 * blinks (BubbleFace), and it goes back to rest. Things that happen play on top: you send this agent a
 * message, it works (the look for what it is doing: BubbleWork, BubbleRig), its reply lands (it celebrates), or
 * it messages you. A mood can hold a face (listening: calm, asleep: sleepy, an error: confused; BubbleExpr).
 * Reduce Motion (the system's or Bubble AI's) stills everything: the rest pose, or the end state of its look.
 * It also holds still while its tab is hidden or the app isn't in front.
 */
struct GhostView: View {
  var look: GhostLook?
  var seed: String
  var asleep = false
  /** the agent's device is disconnected: drawn drowsy */
  var offline = false
  var size: CGFloat = 36
  var mood: GhostMood = .awake
  var interactive = false
  var animate = true
  /** whose bubble and in which chat: it plays that agent's steps there (sending, working, replying) */
  var agentId: String? = nil
  var chat: String? = nil
  /** moves like a big bubble at any size (the empty chat's bubble) */
  var hero = false
  /** the active avatar under your message: it pops in when it appears (BubbleFx) */
  var pop = false
  /** while it works with no message sequence of its own: the look for what its agent is doing (BubbleWork) */
  var work: BubbleState = .working
  @Environment(\.accessibilityReduceMotion) private var systemReduceMotion
  @AppStorage(ThemeSettings.motionKey, store: WispPreferences.standard) private var motionSetting = false
  private var reduceMotion: Bool { systemReduceMotion || motionSetting }
  @Environment(\.scenePhase) private var scenePhase
  /** its tab is hidden (MainTabs keeps it built): the timeline pauses until the tab is shown */
  @Environment(\.paneActive) private var paneActive
  @Environment(\.colorScheme) private var colorScheme
  @State private var live = BubbleLive()
  @State private var pokeIndex = -1
  @State private var poke: BubblePoke?
  @State private var pokeAt = 0.0
  /** the work just ended: it keeps drawing while the rig turns back into the bubble */
  @State private var settling = false
  /** the face is turning or blinking right now (it draws only then; otherwise a timer wakes it for the next glance) */
  @State private var awake = false
  /** bumped by a tap on it: restarts the face's own loop */
  @State private var tapped = 0

  private var big: Bool { hero || size >= BubbleMath.bigAt }
  private var key: String? {
    guard let agentId, let chat else { return nil }
    return BubbleDirector.key(agentId, chat)
  }
  private var moving: Bool { animate && !reduceMotion && scenePhase == .active && paneActive && size >= 12 }
  private var currentMood: GhostMood { asleep || offline ? .asleep : mood }
  /** working with no message sequence playing: it shows the look for `work` (big bubbles too) */
  private var workingMood: Bool { currentMood == .working || currentMood == .thinking }
  private var workState: BubbleState { currentMood == .thinking ? .thinking : work }
  /** the face its mood holds when it is not working */
  private var heldFace: BubbleExpr.Face? { BubbleWork.face(for: currentMood) }

  var body: some View {
    let playing = key.map { BubbleDirector.shared.playing($0) } ?? false
    // only what is moving redraws: big bubbles, a message's steps, a poke, the working look
    let scripted = playing || workingMood
    let ticking = moving && (scripted || settling || poke != nil || awake)
    Group {
      if let id = LookPhoto.fileId(look?.photo) {
        photo(id, ticking: ticking)
      } else {
        bubble(ticking: ticking)
      }
    }
    // the face's own life: still at rest; a tap or being big plays the idle clips. It only draws while it moves.
    .task(id: FaceKey(moving: moving && LookPhoto.fileId(look?.photo) == nil, scripted: scripted, tapped: tapped, held: heldFace)) {
      guard moving, !scripted, LookPhoto.fileId(look?.photo) == nil else { awake = false; return }
      let form = BubbleForm(look)
      while !Task.isCancelled {
        let n = Date().timeIntervalSinceReferenceDate * 1000
        if live.seed && live.rig == nil { live.face.from(n, pose: live.pose); live.seed = false }
        live.face.step(n, playing: big, form: form, compact: size < BubbleFace.compactBelow)
        let want = heldFace ?? (n / 1000 < live.wakeUntil ? .surprised : .neutral)
        if live.face.moving(n) || big || live.held.moving || live.held.face != want || n / 1000 < live.wakeUntil + 0.1 || live.rig != nil {
          awake = true
          try? await Task.sleep(for: .milliseconds(30))
        } else {
          // a resting face has nothing to wake for: a tap restarts this task
          awake = false
          return
        }
      }
    }
    .onReceive(NotificationCenter.default.publisher(for: BubbleTouch.began)) { note in
      guard moving, !scripted, let p = note.object as? NSValue, live.frame.insetBy(dx: -4, dy: -4).contains(p.cgPointValue) else { return }
      live.face.tap(Date().timeIntervalSinceReferenceDate * 1000)
      tapped += 1
    }
    .onChange(of: scripted) { old, now in
      // the work ended: keep drawing while the body turns back from its look
      guard old, !now else { return }
      settling = true
      DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { settling = false }
    }
    .onChange(of: currentMood) { old, now in
      // waking up from asleep: a moment of surprise
      if old == .asleep && now != .asleep { live.wakeUntil = Date().timeIntervalSinceReferenceDate + BubbleWork.wakingFor }
    }
  }

  private func photo(_ id: String, ticking: Bool) -> some View {
    let color = BubbleColors.color(look, seed: seed)
    let dark = colorScheme == .dark
    return TimelineView(.animation(minimumInterval: 1.0 / 60, paused: !ticking)) { tl in
      let f = frameAt(tl.date.timeIntervalSinceReferenceDate, ticking: ticking)
      let b = f.body(size)
      // a photo has no face: the look is its body, and the parts go round it
      LookPhoto(id: id, size: size, dim: asleep || offline)
        .scaleEffect(x: b.sx, y: b.sy, anchor: UnitPoint(x: 0.5, y: b.oy))
        .rotationEffect(.degrees(b.rot), anchor: UnitPoint(x: 0.5, y: b.oy))
        .offset(x: b.px, y: b.py - f.lift)
        .opacity(b.op)
        .overlay {
          if let m = f.work?.morph {
            let overflow = max(8, size * 0.3)
            Canvas { ctx, _ in
              var c = ctx
              c.translateBy(x: overflow, y: overflow)
              BubbleParts.draw(c, core: m, size: size, color: color, dark: dark)
            }
            .frame(width: size + overflow * 2, height: size + overflow * 2)
            .allowsHitTesting(false)
          }
        }
    }
    .frame(width: size, height: size)
  }

  @ViewBuilder private func bubble(ticking: Bool) -> some View {
    let mood = currentMood
    let shape = BubbleForm(look)
    let color = BubbleColors.color(look, seed: seed)
    let worn = BubbleWorn(look).sized(size)
    let overflow = max(8, size * 0.3)
    let dark = colorScheme == .dark
    let rendered = TimelineView(.animation(minimumInterval: size >= 60 ? 1.0 / 60 : 1.0 / 30, paused: !ticking)) { timeline in
      let now = timeline.date.timeIntervalSinceReferenceDate
      let f = frameAt(now, ticking: ticking)
      Canvas { context, _ in
        var context = context
        context.translateBy(x: overflow, y: overflow)
        BubblePainter(shape: shape, color: color, mood: mood, size: size, dark: dark, frame: f,
          ground: Palette.ground, worn: worn).draw(context)
      }
      .frame(width: size + overflow * 2, height: size + overflow * 2)
    }
    .frame(width: size, height: size)
    .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { live.frame = $0 }
    if interactive && size >= 24 {
      rendered
        .contentShape(Rectangle())
        .onTapGesture(perform: react)
        .accessibilityLabel("Bubble, \(mood.rawValue)")
        .accessibilityAddTraits(.isButton)
        .accessibilityAction(.default, react)
    } else {
      rendered.allowsHitTesting(false).accessibilityHidden(true)
    }
  }

  /** How it looks at `now`: a message's steps, the working look, its idle and the finger (big), a poke. */
  private func frameAt(_ now: Double, ticking: Bool) -> BubbleFrame {
    // Reduce Motion: still, in the rest pose with the face its mood holds; working shows the end state of its look, with no morph
    guard moving else {
      var f = BubbleFrame.still(.rest)
      if workingMood {
        let out = live.settled(workState, size: size)
        f.pose = out.pose
        f.yawAdd = out.spin
        f.expr = out.face.mix
        f.work = out
      } else {
        f.expr = .still(heldFace ?? .neutral)
      }
      return f
    }
    let dt = live.last == 0 ? 1.0 / 60 : min(0.1, max(0, now - live.last))
    live.last = now
    let seq = key.flatMap { BubbleDirector.shared.current($0, now) }
    let l = seq?.lookAt(now)
    // working: what the agent's sequence says, or the look it was given when it works with no sequence of its own
    let want: BubbleState = l?.state ?? (seq == nil && workingMood ? workState : .idle)
    if want != .idle || !(live.rig?.resting ?? true) { return rigFrame(now, dt, want, l) }
    var f = BubbleFrame()
    var bob = 0.0
    var bounceU: Double?
    if let l {
      // an agent messaging you: the pose is scripted
      live.seed = true
      f.pose = l.pose
      f.happy = l.happy
      f.blink = l.blink
      bob = l.bob
      bounceU = l.bounce
    } else {
      // its own face: still at rest, the idle clips while it plays (stepped by the task above), and the face its mood holds
      let ms = now * 1000
      let blinking = live.face.blinkClosed(ms) > 0
      live.held.set(heldFace ?? (now < live.wakeUntil ? .surprised : .neutral), blinking: blinking)
      if !blinking { live.held.release() }
      live.held.step(dt)
      let fn = live.held.now()
      f.pose = live.face.out
      f.yawAdd = live.face.spin
      f.blink = max(live.face.blinkClosed(ms), fn.lids)
      f.expr = fn.mix
    }
    live.pose = f.pose
    // a poke: spin, bounce or nod (not while it's in the middle of a message)
    if seq == nil, let poke {
      let u = (now - pokeAt) / poke.duration
      if u < 1 {
        switch poke {
        case .spin: f.yawAdd += BubbleMath.spinYaw(u)
        case .nod: f.pose.pitch += BubbleMath.nodPitch(u)
        case .bounce: bounceU = u
        }
      }
    }
    var sc: CGFloat = 1, sx: CGFloat = 1, sy: CGFloat = 1
    if bob > 0 { f.lift = 0.07 * (size / 2) * CGFloat(bob); sc *= 1 + 0.03 * CGFloat(bob) }
    if let bu = bounceU {
      let b = BubbleMath.bounce(bu)
      f.lift = CGFloat(b.lift) * size / 2
      sx = CGFloat(b.sx); sy = CGFloat(b.sy)
    }
    f.scaleX *= sc * sx
    f.scaleY *= sc * sy
    return f
  }

  /** Working: the rig plays the state's moves, faces and morph; when it is back at rest the bubble's own face takes over. */
  private func rigFrame(_ now: Double, _ dt: Double, _ want: BubbleState, _ l: BubbleSeq.Look?) -> BubbleFrame {
    let rig = live.rig ?? BubbleRig(size: size, seed: 1 + Int.random(in: 0..<1000))
    if live.rig == nil { live.rig = rig }
    if rig.state == .idle && rig.resting { rig.begin(live.pose) }
    rig.setState(want)
    let out = rig.step(dt)
    var f = BubbleFrame(pose: out.pose, yawAdd: out.spin, blink: out.blink)
    f.expr = out.face.mix
    f.work = out
    if let q = l?.appear, pop { f.pop = BubbleFx.pop(q) }
    live.seed = true
    live.pose = out.pose
    if rig.resting && want == .idle {
      // back at rest: hand over to the bubble's own face
      live.rig = nil
      live.face = BubbleFace.State(now: now * 1000)
      live.pose = .rest
      live.held = BubbleExpr.FaceMotion()
    }
    return f
  }

  /** a tap: spin, then a bounce, then a nod, in turn */
  private func react() {
    guard moving, !(key.map { BubbleDirector.shared.playing($0) } ?? false), !workingMood else { return }
    pokeIndex = (pokeIndex + 1) % BubblePoke.allCases.count
    let kind = BubblePoke.allCases[pokeIndex]
    let at = Date().timeIntervalSinceReferenceDate
    poke = kind
    pokeAt = at
    UIImpactFeedbackGenerator(style: .light).impactOccurred()
    DispatchQueue.main.asyncAfter(deadline: .now() + kind.duration + 0.05) { if pokeAt == at { poke = nil } }
  }
}

private struct FaceKey: Hashable { var moving: Bool; var scripted: Bool; var tapped: Int; var held: BubbleExpr.Face? }

struct AgentAvatar: View {
  @Environment(Store.self) private var store
  var agent: Agent?
  var size: CGFloat = 36
  var showStatus = true
  var interactive = false
  /** the chat it stands for here: it plays this agent's steps in that chat */
  var chat: String? = nil
  var hero = false
  /** the active avatar under your message: it pops in when it appears */
  var pop = false
  /** where it's working here, when that's one of several things it's on: its look follows that one */
  var spot: RunSpot? = nil

  var body: some View {
    let current = agent.flatMap { store.agent($0.id) } ?? agent
    let mood = store.mood(for: current)
    GhostView(look: current?.settings?.appearance, seed: current?.handle ?? "agent", size: size,
      mood: mood, interactive: interactive, agentId: current?.id, chat: chat, hero: hero, pop: pop,
      work: mood == .working ? store.workState(current?.id, at: spot ?? chat.map { RunSpot(channelId: $0) }) : .working)
      .overlay(alignment: .bottomTrailing) {
        if showStatus, let s = current?.status, s != .offline {
          StatusDot(status: s).offset(x: 2, y: 1)
        }
      }
  }
}

/** One place an agent works: a chat, or a thread (a session) in it. */
struct RunSpot: Hashable {
  var channelId: String
  var threadId: String? = nil
}

extension Store {
  /** the look an agent's bubble shows while it works: the tool its run is on, or writing its reply (BubbleWork) */
  func workState(_ agentId: String?, at spot: RunSpot? = nil) -> BubbleState {
    guard let agentId else { return .working }
    #if DEBUG
    if let w = BubbleWork.debugWork, agent(agentId)?.status == .busy { return w }
    #endif
    let looks = liveLooks
    return (spot.map { looks[LiveLook(agentId: agentId, spot: $0)] } ?? looks[LiveLook(agentId: agentId)]) ?? BubbleWork.state(tool: nil, writing: false)
  }
}

struct StatusDot: View {
  var status: Agent.Status
  var body: some View {
    Circle()
      .fill(status == .busy ? Color.blue : Color.green)
      .frame(width: 9, height: 9)
      .overlay(Circle().stroke(Color(.systemBackground), lineWidth: 2))
      .shadow(color: (status == .busy ? Color.blue : Color.green).opacity(0.6), radius: 3)
  }
}

struct PersonAvatar: View {
  var name: String
  var size: CGFloat = 36
  /** their picture ("/api/files/<id>"), shown instead of the initials */
  var photo: String? = nil
  var body: some View {
    if let id = LookPhoto.fileId(photo) { LookPhoto(id: id, size: size) } else { letters }
  }
  private var letters: some View {
    Text(initials)
      .font(.system(size: size * 0.38, weight: .semibold))
      .foregroundStyle(Color(.systemBackground))
      .frame(width: size, height: size)
      .background(Circle().fill(Color.primary.opacity(0.85)))
      .accessibilityHidden(true)
  }
  private var initials: String {
    let parts = name.split(separator: " ").prefix(2)
    return parts.map { String($0.prefix(1)) }.joined().uppercased()
  }
}

/**
 * An agent's face when its look is a photo (round 11, board 12): the hub file in a circle. Loaded
 * once per file id and kept for the session. Works without a Store in the environment (shows a plain
 * circle), so a preview or a context-menu peek never crashes.
 */
struct LookPhoto: View {
  @Environment(Store.self) private var store: Store?
  var id: String
  var size: CGFloat
  var dim = false
  @State private var image: UIImage?
  @MainActor static var loaded: [String: UIImage] = [:]

  /** "/api/files/<id>" → id; anything else (an outside address, junk) → nil, so it shows the bubble */
  static func fileId(_ photo: String?) -> String? {
    guard let photo, photo.hasPrefix("/api/files/") else { return nil }
    let id = String(photo.dropFirst("/api/files/".count))
    guard (1...64).contains(id.count), id.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_" || $0 == "-") }) else { return nil }
    return id
  }

  /** a picked photo as a square JPEG, at most 512 points across, so a face is small to upload and load */
  static func jpeg(_ data: Data) -> Data? {
    guard let picture = UIImage(data: data) else { return nil }
    let side = min(picture.size.width, picture.size.height)
    guard side > 0 else { return nil }
    let out = min(512, side)
    let format = UIGraphicsImageRendererFormat.default()
    format.scale = 1
    let scaled = UIGraphicsImageRenderer(size: CGSize(width: out, height: out), format: format).image { _ in
      let k = out / side
      picture.draw(in: CGRect(x: (out - picture.size.width * k) / 2, y: (out - picture.size.height * k) / 2, width: picture.size.width * k, height: picture.size.height * k))
    }
    return scaled.jpegData(compressionQuality: 0.85)
  }

  var body: some View {
    let shown = image ?? Self.loaded[id]
    Group {
      if let shown { Image(uiImage: shown).resizable().scaledToFill() }
      else { Palette.faint.opacity(0.25) }
    }
    .frame(width: size, height: size)
    .clipShape(Circle())
    .overlay(Circle().strokeBorder(Palette.hairline, lineWidth: size >= 40 ? 1 : 0.5))
    .saturation(dim ? 0 : 1).opacity(dim ? 0.7 : 1)
    .accessibilityHidden(true)
    .task(id: id) {
      guard Self.loaded[id] == nil, let store else { return }
      guard let url = try? await store.localFile(id, name: "face"), let picture = await Picture.load(url, maxPixelSize: 512) else { return }
      Self.loaded[id] = picture
      image = picture
    }
  }
}
