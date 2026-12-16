import SwiftUI

/**
 * An agent's avatar: a bubble (Bubble.swift) in its own shape and colour. The name stays from the
 * ghost days so every screen that drew a ghost now draws a bubble.
 *
 * How it moves (BubbleMotion.swift): every bubble rests with its face turned up and to the right (two
 * pills on its own sphere, BubbleFace), glances a little every 3-6 s and blinks every 4-7 s. A tap on
 * it faces the screen, blinks, and goes back. Things that happen play on top: you send this agent a
 * message, it works (three tiny bubbles), its reply lands (a happy spin and hop), or it messages you.
 * Reduce Motion (the system's or Bubble AI's) stills everything in the rest pose. It also holds still
 * while its tab is hidden or the app isn't in front.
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
  @State private var merging = false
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
  /** working with no message sequence playing: small bubbles turn into the three dots */
  private var workingMood: Bool { !big && (currentMood == .working || currentMood == .thinking) }

  var body: some View {
    let playing = key.map { BubbleDirector.shared.playing($0) } ?? false
    // only what is moving redraws: big bubbles, a message's steps, a poke, the working dots
    let scripted = playing || workingMood || merging
    let ticking = moving && (scripted || poke != nil || awake)
    Group {
      if let id = LookPhoto.fileId(look?.photo) {
        photo(id, ticking: ticking)
      } else {
        bubble(ticking: ticking)
      }
    }
    // the face's own life: rest, glance, blink; it only draws while it moves
    .task(id: FaceKey(moving: moving && LookPhoto.fileId(look?.photo) == nil, scripted: scripted, tapped: tapped)) {
      guard moving, !scripted, LookPhoto.fileId(look?.photo) == nil else { awake = false; return }
      while !Task.isCancelled {
        let n = Date().timeIntervalSinceReferenceDate * 1000
        if live.seed { let c = BubbleMath.poseNow(live.pose); live.face.from(n, lx: c.lx, ly: c.ly, tw: c.tw); live.seed = false }
        live.face.step(n)
        if live.face.moving(n) {
          awake = true
          try? await Task.sleep(for: .milliseconds(30))
        } else {
          awake = false
          try? await Task.sleep(for: .milliseconds(max(16, live.face.nextEvent(n) - n)))
        }
      }
    }
    .onReceive(NotificationCenter.default.publisher(for: BubbleTouch.began)) { note in
      guard moving, !scripted, let p = note.object as? NSValue, live.frame.insetBy(dx: -4, dy: -4).contains(p.cgPointValue) else { return }
      live.face.tap(Date().timeIntervalSinceReferenceDate * 1000)
      tapped += 1
    }
    .onChange(of: workingMood, initial: true) { old, now in
      let t = Date().timeIntervalSinceReferenceDate
      if now { live.workingSince = old == now ? -1e9 : t }
      else if old != now {
        live.workingUntil = t
        merging = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.75) { merging = false }
      }
    }
  }

  private func photo(_ id: String, ticking: Bool) -> some View {
    let color = BubbleColors.color(look, seed: seed)
    return TimelineView(.animation(minimumInterval: 1.0 / 60, paused: !ticking)) { tl in
      let f = frameAt(tl.date.timeIntervalSinceReferenceDate, ticking: ticking)
      LookPhoto(id: id, size: size, dim: asleep || offline)
        .scaleEffect(x: f.scaleX * CGFloat(f.fx?.sx ?? 1), y: f.scaleY * CGFloat(f.fx?.sy ?? 1), anchor: UnitPoint(x: 0.5, y: f.fx == nil ? 0.6 : 0.5))
        .offset(y: -f.lift)
        .opacity(f.fx?.body ?? 1)
        .overlay {
          if let dots = f.fx?.dots {
            Canvas { ctx, _ in GlassDot.drawDots(ctx, size: size, color: color, dots: dots) }
              .frame(width: size, height: size)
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
        BubblePainter(shape: shape, color: color, mood: mood, size: size, dark: dark, time: now, animated: ticking, frame: f,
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

  /** How it looks at `now`: a message's steps, the working dots, its idle and the finger (big), a poke. */
  private func frameAt(_ now: Double, ticking: Bool) -> BubbleFrame {
    // Reduce Motion: still, in the rest pose; working shows the three dots standing still
    guard moving else {
      var f = BubbleFrame.still(.rest)
      if workingMood { f.fx = BubbleFx.split(1, nil) }
      return f
    }
    let dt = live.last == 0 ? 1.0 / 60 : min(0.1, max(0, now - live.last))
    live.last = now
    let ss = BubbleMath.ss
    var f = BubbleFrame()
    var bob = 0.0
    var bounceU: Double?
    let seq = key.flatMap { BubbleDirector.shared.current($0, now) }
    if let seq {
      live.seed = true
      let l = seq.lookAt(now)
      f.pose = l.pose
      f.happy = l.happy
      f.blink = l.blink
      // big bubbles have no dots; the pop is the avatar's own
      if let k = l.fx, !big, k.kind != .pop || pop { f.fx = BubbleFx.at(k.kind, k.q) }
      bob = l.bob
      bounceU = l.bounce
    } else if workingMood || now - live.workingUntil < 0.75 {
      live.seed = true
      // working with no message of yours to answer: shrink into the dots, float, pop back when done
      if workingMood {
        let u = now - live.workingSince
        f.fx = BubbleFx.split(ss(u / 0.2), u)
        f.pose = BubblePose.rest.mix(.front, ss(u / 0.3))
      } else {
        let u = now - live.workingUntil
        f.fx = BubbleFx.split(1 - ss(u / 0.25), u)
        f.pose = BubblePose.front.mix(.rest, ss(u / 0.45))
      }
    } else {
      // its own face: rest, a glance now and then, a blink (stepped by the task above)
      let ms = now * 1000
      let c = live.face.cur(ms)
      let p = BubbleFace.lookToPose(lx: c.lx, ly: c.ly, tw: c.tw)
      f.pose = BubblePose(yaw: p.yaw, pitch: p.pitch, roll: p.roll)
      f.blink = live.face.blinkClosed(ms)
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

  /** a tap: spin, then a bounce, then a nod, in turn */
  private func react() {
    guard moving, !(key.map { BubbleDirector.shared.playing($0) } ?? false) else { return }
    pokeIndex = (pokeIndex + 1) % BubblePoke.allCases.count
    let kind = BubblePoke.allCases[pokeIndex]
    let at = Date().timeIntervalSinceReferenceDate
    poke = kind
    pokeAt = at
    UIImpactFeedbackGenerator(style: .light).impactOccurred()
    DispatchQueue.main.asyncAfter(deadline: .now() + kind.duration + 0.05) { if pokeAt == at { poke = nil } }
  }
}

private struct FaceKey: Hashable { var moving: Bool; var scripted: Bool; var tapped: Int }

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

  var body: some View {
    let current = agent.flatMap { store.agent($0.id) } ?? agent
    GhostView(look: current?.settings?.appearance, seed: current?.handle ?? "agent", size: size,
      mood: store.mood(for: current), interactive: interactive, agentId: current?.id, chat: chat, hero: hero, pop: pop)
      .overlay(alignment: .bottomTrailing) {
        if showStatus, let s = current?.status, s != .offline {
          StatusDot(status: s).offset(x: 2, y: 1)
        }
      }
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

extension Color {
  init(hex: String) {
    var v: UInt64 = 0
    Scanner(string: hex.trimmingCharacters(in: CharacterSet(charactersIn: "#"))).scanHexInt64(&v)
    self.init(red: Double((v >> 16) & 0xff) / 255, green: Double((v >> 8) & 0xff) / 255, blue: Double(v & 0xff) / 255)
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
      guard let url = try? await store.localFile(id, name: "face"), let picture = UIImage(contentsOfFile: url.path()) else { return }
      Self.loaded[id] = picture
      image = picture
    }
  }
}
