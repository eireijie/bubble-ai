import XCTest
import SwiftUI
import Synchronization
@testable import Wisp

@MainActor
final class GhostTests: XCTestCase {
  private func agent(_ status: Agent.Status = .online) -> Agent {
    Agent(id: "agent-1", handle: "warren", name: "Warren", harness: "codex", computerId: "computer-1", status: status)
  }

  func testDefaultsMatchCoreIncludingUTF16Seeds() throws {
    let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "appearance-fixtures", withExtension: "json"))
    let expected = try JSONDecoder().decode([String: GhostLook].self, from: Data(contentsOf: url))
    for (seed, look) in expected { XCTAssertEqual(GhostLook.defaultAppearance(seed), look, seed) }
  }

  func testLegacyLookDecodesAndSavesAllAppearanceOptions() throws {
    let legacy = try JSONDecoder().decode(GhostLook.self, from: Data(##"{"color":"#2e2a4f"}"##.utf8))
    let look = legacy.resolved
    XCTAssertEqual(look.shape, "classic")
    XCTAssertEqual(look.motion, "float")
    XCTAssertNil(look.color2, "Keep the web's HSL shade for legacy single-color looks")
    let json = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(look)) as? [String: Any])
    XCTAssertEqual(Set(json.keys), Set(["color", "shape", "eyes", "cheeks", "glow", "motion"]))
    for palette in GhostLook.palettes {
      var look = GhostLook.defaultAppearance(palette.name)
      look.color = palette.top
      look.color2 = palette.bottom
      XCTAssertEqual(try JSONDecoder().decode(GhostLook.self, from: JSONEncoder().encode(look)), look)
    }
  }

  func testMoodPrecedenceAndCompletionExpiry() async throws {
    let store = Store(loadSession: false)
    var a = agent(.busy)
    store.agents = [a]
    XCTAssertEqual(store.mood(for: a), .working)
    a.status = .online
    store.agents = [a]
    XCTAssertEqual(store.mood(for: a), .done)
    store.computers = [Computer(id: "computer-1", name: "Mac", kind: "device", status: "error", statusText: "Error")]
    XCTAssertEqual(store.mood(for: a), .error)
    store.approvals = [Approval(id: "approval-1", agentId: a.id, channelId: "channel-1", summary: "OK?", details: "", status: "pending", note: "", createdAt: "")]
    XCTAssertEqual(store.mood(for: a), .waiting)
    store.computers[0].paused = true
    XCTAssertEqual(store.mood(for: a), .asleep)
    store.computers[0].paused = false
    store.computers[0].status = "offline"
    XCTAssertEqual(store.mood(for: a), .asleep)
    store.computers = []
    a.status = .offline
    XCTAssertEqual(store.mood(for: a), .asleep)
    store.approvals = []
    a.status = .online
    try await Task.sleep(for: .seconds(4.2))
    XCTAssertEqual(store.mood(for: a), .awake)
    XCTAssertEqual(store.mood(for: nil), .awake)
  }

  func testNewWorkCancelsCompletionAndRefreshDoesNotRestartIt() {
    let store = Store(loadSession: false)
    store.agents = [agent(.busy)]
    store.agents = [agent()]
    XCTAssertEqual(store.mood(for: store.agents[0]), .done)
    store.agents = [agent(.busy)]
    XCTAssertEqual(store.mood(for: store.agents[0]), .working)
    store.agents = [agent(.offline)]
    store.agents = [agent()]
    XCTAssertEqual(store.mood(for: store.agents[0]), .awake)
  }

  func testEveryBubbleShapeHasFiniteParts() {
    for shape in BubbleForm.allCases {
      XCTAssertFalse(shape.parts.isEmpty)
      for part in shape.parts {
        let box = BubblePainter.path(CGRect(x: 0, y: 0, width: 100 * part.rect.width, height: 100 * part.rect.height), part.radii).boundingRect
        XCTAssertTrue(box.width > 0 && box.width <= 100.5 && box.height <= 100.5, "\(shape)")
      }
    }
  }

  func testOldLooksAreRoundInTheirOwnColour() {
    // a look saved before bubbles has no shape: round, tinted with its more vivid colour
    let old = GhostLook(color: "#7516cf", color2: "#00e8d1", shape: "classic")
    XCTAssertEqual(BubbleForm(old), .round)
    XCTAssertEqual(BubbleColors.color(old, seed: "x"), "#00e8d1", "the more vivid of its two colours, as on the web")
    var shaped = old
    // Double and Cluster are gone: they, and anything unknown, are round
    for gone in ["double", "cluster", "nonsense"] {
      shaped.bubble = gone
      XCTAssertEqual(BubbleForm(shaped), .round, gone)
    }
    shaped.bubble = "capsule"
    XCTAssertEqual(BubbleForm(shaped), .capsule)
    XCTAssertEqual(BubbleForm.allCases.map(\.rawValue), ["round", "squircle", "egg", "drop", "blob", "capsule"])
    // white and grey looks get a colour from their seed, never white
    let white = GhostLook(color: "#ffffff", color2: "#ffffff")
    XCTAssertTrue(BubbleColors.all.map(\.hex).contains(BubbleColors.color(white, seed: "warren")))
    XCTAssertEqual(BubbleColors.color(white, seed: "warren"), BubbleColors.color(white, seed: "warren"))
  }

  func testBubbleLookSavesItsShape() throws {
    var look = GhostLook(color: "#6cc4ff")
    look.bubble = "egg"
    let json = try JSONSerialization.jsonObject(with: JSONEncoder().encode(look)) as? [String: Any]
    XCTAssertEqual(json?["bubble"] as? String, "egg")
    let back = try JSONDecoder().decode(GhostLook.self, from: Data(##"{"color":"#6cc4ff","bubble":"drop"}"##.utf8))
    XCTAssertEqual(back.bubble, "drop")
  }

  func testOldLooksWearNothingAndSmallBubblesKeepJustEyes() throws {
    // saved before parts came back: plain eyes, the usual float, whatever the old fields say
    let old = GhostLook(color: "#6cc4ff", eyes: "wink", motion: "bounce")
    XCTAssertEqual(BubbleWorn(old), .plain)
    XCTAssertEqual(BubbleWorn(nil), .plain)
    var look = old
    look.parts = true
    let worn = BubbleWorn(look)
    XCTAssertEqual([worn.eyes, worn.motion], ["wink", "bounce"])
    XCTAssertEqual(worn.sized(18), BubbleWorn(GhostLook(color: "#6cc4ff", eyes: "wink", motion: "bounce", parts: true)))
    // an eye style that is gone is plain
    for gone in ["big", "sparkle"] { XCTAssertEqual(BubbleWorn(GhostLook(color: "#6cc4ff", eyes: gone, parts: true)).eyes, "dots", gone) }
    // at rest the face is turned up and to the right, never dead ahead
    XCTAssertGreaterThan(BubblePose.rest.yaw, 30)
  }

  func testOldSavedLooksWithHatsAndWearLoadWithoutThem() throws {
    // a look saved before hats and things to wear went: they are read past and never sent back
    let json = ##"{"color":"#6cc4ff","eyes":"sparkle","mouth":"smile","hat":"crown","accessory":"glasses","bubble":"cluster","parts":true,"later":1}"##
    let look = try JSONDecoder().decode(GhostLook.self, from: Data(json.utf8))
    XCTAssertEqual(BubbleForm(look), .round)
    XCTAssertEqual(BubbleWorn(look).eyes, "dots")
    let back = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(look)) as? [String: Any])
    XCTAssertNil(back["hat"])
    XCTAssertNil(back["accessory"])
    XCTAssertNil(back["mouth"], "an old look's mouth is read past too")
    XCTAssertNotNil(back["later"], "fields this version doesn't know are still kept")
  }

  func testRenderWornParts() throws {
    let looks: [String] = ["dots", "dots", "happy", "wink", "dots", "dots"]
    for dark in [false, true] {
      let gallery = VStack(spacing: 10) {
        HStack {
          ForEach(Array(looks.enumerated()), id: \.offset) { i, l in
            self.sample(GhostLook(color: BubbleColors.all[i % BubbleColors.all.count].hex, eyes: l,
                                  bubble: BubbleForm.allCases[i % BubbleForm.allCases.count].rawValue, parts: true), mood: .awake, dark: dark)
          }
        }
        HStack {
          ForEach(BubbleForm.allCases) { shape in
            self.sample(GhostLook(color: "#6cc4ff", eyes: "dots", bubble: shape.rawValue, parts: true), mood: .awake, dark: dark)
          }
        }
      }.padding(20).background(dark ? Color.black : .white)
      let renderer = ImageRenderer(content: gallery)
      renderer.scale = 2
      let image = try XCTUnwrap(renderer.uiImage)
      let attachment = XCTAttachment(image: image)
      attachment.name = "Bubbles wearing parts (\(dark ? "dark" : "light"))"
      attachment.lifetime = .keepAlways
      add(attachment)
      if let dir = ProcessInfo.processInfo.environment["BUBBLE_RENDER_DIR"] {
        try? image.pngData()?.write(to: URL(fileURLWithPath: dir).appendingPathComponent("worn-\(dark ? "dark" : "light").png"))
      }
      XCTAssertGreaterThan(image.size.width, 500)
    }
  }

  func testRenderEveryShapeAndMood() throws {
    for dark in [false, true] {
      let gallery = VStack(spacing: 10) {
        HStack {
          ForEach(GhostMood.allCases, id: \.self) { mood in
            VStack {
              self.sample(GhostLook(color: "#6cc4ff"), mood: mood, dark: dark)
              Text(mood.rawValue).font(.caption)
            }
          }
        }
        HStack(spacing: 0) {
          ForEach(BubbleForm.allCases) { shape in
            self.sample(GhostLook(color: BubbleColors.all[shape.hashValue & 3].hex, bubble: shape.rawValue), mood: .awake, dark: dark)
          }
        }
      }.padding(20).background(dark ? Color.black : .white).foregroundStyle(dark ? .white : .black)
      let renderer = ImageRenderer(content: gallery)
      renderer.scale = 2
      let image = try XCTUnwrap(renderer.uiImage)
      let attachment = XCTAttachment(image: image)
      attachment.name = "Bubble shapes and moods (\(dark ? "dark" : "light"))"
      attachment.lifetime = .keepAlways
      add(attachment)
      XCTAssertGreaterThan(image.size.width, 500)
    }
  }

  func testSavePatchesOnlyAppearanceAndKeepsServerSettings() async throws {
    let store = Store(loadSession: false)
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [GhostHTTPStub.self]
    let session = URLSession(configuration: config)
    defer { session.invalidateAndCancel() }
    store.api = API(base: URL(string: "https://ghost.test")!, token: nil, session: session)
    var a = agent()
    a.settings = Agent.Settings(description: "Keep this description")
    store.agents = [a]
    let look = GhostLook.defaultAppearance("alice")
    var saved = a
    saved.settings?.appearance = look
    GhostHTTPStub.response.withLock { $0 = (200, try! JSONEncoder().encode(saved)) }
    GhostHTTPStub.requests.withLock { $0 = [] }
    try await store.saveLook(look, for: a)
    XCTAssertEqual(store.agents[0], saved)
    let request = try XCTUnwrap(GhostHTTPStub.requests.withLock { $0.last })
    XCTAssertEqual(request.httpMethod, "PATCH")
    XCTAssertEqual(request.url?.path, "/api/agents/agent-1")
    let data = try XCTUnwrap(request.httpBody)
    let json = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    XCTAssertEqual(Set(json.keys), ["settings"])
    let settings = try XCTUnwrap(json["settings"] as? [String: Any])
    XCTAssertEqual(Set(settings.keys), ["appearance"])
    let appearance = try JSONSerialization.data(withJSONObject: settings["appearance"]!)
    XCTAssertEqual(try JSONDecoder().decode(GhostLook.self, from: appearance), look)

    GhostHTTPStub.response.withLock { $0 = (403, Data(#"{"error":"Only the owner can change it"}"#.utf8)) }
    do {
      try await store.saveLook(GhostLook.defaultAppearance("other"), for: a)
      XCTFail("A rejected save must report the server error")
    } catch { XCTAssertTrue(error.localizedDescription.contains("owner")) }
    XCTAssertEqual(store.agents[0], saved, "A rejected save must not change the displayed look")
  }

  func testReducedMotionIsStillAcrossTimeAndSmallSizesRender() throws {
    func render(yaw: Double) throws -> Data {
      let view = HStack {
        ForEach(GhostMood.allCases, id: \.self) { mood in
          Canvas { context, _ in
            var c = context
            c.translateBy(x: 6, y: 6)
            BubblePainter(shape: .round, color: "#a59bff", mood: mood, size: 50, dark: true,
              frame: BubbleFrame(pose: BubblePose(yaw: yaw, pitch: 0, roll: 0)), ground: .black).draw(c)
          }.frame(width: 62, height: 62)
        }
      }.background(.black)
      return try XCTUnwrap(ImageRenderer(content: view).uiImage?.pngData())
    }
    XCTAssertEqual(try render(yaw: 0), try render(yaw: 0))
    XCTAssertNotEqual(try render(yaw: 0), try render(yaw: 20))
    // every working look, half way into its morph and all the way, draws at small sizes on every shape
    for size in [16.0, 24, 26, 28, 44] {
      for shape in BubbleForm.allCases {
        for state in [BubbleState.thinking, .searching, .waiting, .writing, .sending, .working, .finished] {
          let rig = BubbleRig(size: size, seed: 2)
          rig.begin(.rest)
          rig.setState(state)
          let half = rig.step(0.05)
          var full = half
          for _ in 0..<40 { full = rig.step(1.0 / 30) }
          for out in [half, full] {
            var frame = BubbleFrame(pose: out.pose, yawAdd: out.spin, blink: out.blink)
            frame.expr = out.face.mix
            frame.work = out
            let view = Canvas { context, _ in
              BubblePainter(shape: shape, color: "#ff7d8f", mood: .working, size: size, dark: false, frame: frame, ground: .white).draw(context)
            }.frame(width: size, height: size)
            XCTAssertNotNil(ImageRenderer(content: view).uiImage)
          }
        }
      }
    }
  }

  func testThirtySixLiveGhostsKeepAnimating() async throws {
    try XCTSkipIf(UIAccessibility.isReduceMotionEnabled, "This live-animation check requires Reduce Motion to be off")
    let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
    let previous = scene.windows.first { $0.isKeyWindow }
    let window = UIWindow(windowScene: scene)
    let grid = LazyVGrid(columns: Array(repeating: GridItem(.fixed(76)), count: 4), spacing: 8) {
      ForEach(0..<36) { i in
        // bubbles at rest only draw when they glance or blink; working ones keep moving (their working look)
        GhostView(look: nil, seed: "agent-\(i)", size: 68, mood: i % 2 == 0 ? .working : .thinking)
      }
    }.environment(\.scenePhase, .active)
      .frame(maxWidth: .infinity, maxHeight: .infinity).background(.white)
    window.rootViewController = UIHostingController(rootView: grid)
    window.makeKeyAndVisible()
    defer { window.isHidden = true; previous?.makeKey() }
    try await Task.sleep(for: .seconds(0.5))
    func snapshot() -> UIImage {
      UIGraphicsImageRenderer(bounds: window.bounds).image { _ in
        window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
      }
    }
    let first = snapshot()
    let probe = GhostFrameProbe()
    let link = CADisplayLink(target: probe, selector: #selector(GhostFrameProbe.tick(_:)))
    link.add(to: .main, forMode: .common)
    try await Task.sleep(for: .seconds(1.2))
    link.invalidate()
    let second = snapshot()
    XCTAssertNotEqual(first.pngData(), second.pngData(), "The live TimelineViews must update, not just the static renderer")
    let attachment = XCTAttachment(image: second)
    attachment.name = "36 live bubbles"
    attachment.lifetime = .keepAlways
    add(attachment)
    let report = XCTAttachment(string: "36 ghosts: \(probe.frames) display callbacks over 1.2 seconds; longest gap \(probe.longestGap) seconds")
    report.name = "Live animation timing"
    report.lifetime = .keepAlways
    add(report)
  }

  private func sample(_ look: GhostLook, mood: GhostMood, dark: Bool) -> some View {
    Canvas { context, _ in
      var c = context
      c.translateBy(x: 14, y: 14)
      BubblePainter(shape: BubbleForm(look), color: BubbleColors.color(look, seed: "warren"), mood: mood, size: 70, dark: dark, frame: .still(.rest), ground: dark ? .black : .white, worn: BubbleWorn(look).sized(70)).draw(c)
    }.frame(width: 98, height: 98)
  }
}

/** A private transport for testing the exact PATCH payload without touching a hub. */
final class GhostHTTPStub: URLProtocol, @unchecked Sendable {
  static let response = Mutex((200, Data()))
  static let requests = Mutex<[URLRequest]>([])

  override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "ghost.test" }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
  override func startLoading() {
    var captured = request
    if captured.httpBody == nil, let stream = request.httpBodyStream {
      stream.open()
      defer { stream.close() }
      var body = Data(), buffer = [UInt8](repeating: 0, count: 4096)
      while stream.hasBytesAvailable {
        let count = stream.read(&buffer, maxLength: buffer.count)
        if count <= 0 { break }
        body.append(contentsOf: buffer.prefix(count))
      }
      captured.httpBody = body
    }
    Self.requests.withLock { $0.append(captured) }
    let (status, data) = Self.response.withLock { $0 }
    let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
    client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
    client?.urlProtocol(self, didLoad: data)
    client?.urlProtocolDidFinishLoading(self)
  }
  override func stopLoading() {}
}

@MainActor
private final class GhostFrameProbe: NSObject {
  var frames = 0
  var last = 0.0
  var longestGap = 0.0
  @objc func tick(_ link: CADisplayLink) {
    if last != 0 { longestGap = max(longestGap, link.timestamp - last) }
    last = link.timestamp
    frames += 1
  }
}
