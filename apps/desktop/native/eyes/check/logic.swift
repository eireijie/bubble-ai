// The parts of bubble-eyes that need no screen, tried on their own: what counts as private (by name, app,
// title and address), where "Ask Bubble"'s words are from, when a thing is the same one again, where things are on displays this Mac may not have, what a picture leaves out, and how
// what a person did becomes steps. eyes-check.mjs compiles this with the helper's files but main.swift, and
// runs it with packages/core/src/private-boxes.json. One "ok" or "FAIL" line for each.
import CoreGraphics
import Foundation

// what the other files take from main.swift
func tell(_ event: String, _ d: [String: Any] = [:]) {}
let rules = Locked<Rules?>(nil)
let lockedNow = false

private func check(_ what: String, _ ok: Bool, _ got: @autoclosure () -> String = "") {
  let extra = ok ? "" : got()
  print("\(ok ? "ok  " : "FAIL") \(what)\(extra.isEmpty ? "" : ": \(extra)")")
}
/// The same, for a list of inputs that all have to come out the same way.
private func each<T>(_ what: String, _ inputs: [T], _ right: (T) -> Bool) {
  let wrong = inputs.filter { !right($0) }
  check("\(what) (\(inputs.count))", wrong.isEmpty, "\(wrong)")
}
private func R(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat) -> CGRect { CGRect(x: x, y: y, width: w, height: h) }
private func total(_ parts: [CGRect]) -> CGFloat { parts.reduce(0) { $0 + area($1) } }
/// No two of them cover the same spot.
private func apart(_ parts: [CGRect]) -> Bool { parts.indices.allSatisfy { i in parts.indices.allSatisfy { j in i == j || area(parts[i].intersection(parts[j])) == 0 } } }

private func names() {
  guard CommandLine.arguments.count > 1, let data = FileManager.default.contents(atPath: CommandLine.arguments[1]),
    let table = (try? JSONSerialization.jsonObject(with: data)) as? [String: [String]], let secret = table["private"], let ordinary = table["ordinary"] else {
    return check("reads the table of box names (private-boxes.json)", false)
  }
  each("every private box name in the table is private", secret) { namesSecret($0) }
  each("and no ordinary one is", ordinary) { !namesSecret($0) }
  check("an unnamed box isn't", !namesSecret(""))
}

private func cards() {
  each("card numbers are known, however spaced", ["4242424242424242", "4242 4242 4242 4242", "4111-1111-1111-1111", "5555555555554444", "378282246310005", "6011111111111117", "30569309025904", "4222222222222"]) { isCardNumber($0) }
  each("other numbers aren't", ["4242424242424241", "123456789012", "0000000000000000", "1234 5678 9012 3456", "12345678901234567890", "+44 20 7946 0958", "4242424242424242 is my card", "order 4242424242424242", ""]) { !isCardNumber($0) }
}

private func privateWindows() {
  each("private browser windows say so in their titles", [
    "新标签页 - Google Chrome（无痕模式）", "新しいタブ - Google Chrome（シークレット モード）", "새 탭 - Chrome (시크릿 모드)", "New tab - [InPrivate] - Microsoft Edge",
    "New Tab - Google Chrome (Incognito)", "Neuer Tab - Google Chrome (Inkognito)", "Nouvel onglet - Google Chrome (Navigation privée)", "Nueva pestaña - Google Chrome (Incógnito)",
    "Nova guia - Google Chrome (Anônima)", "Новая вкладка - Google Chrome (Инкогнито)", "新しいタブ - Google Chrome（シークレット）", "New Private Tab - Brave (Private)",
    "New tab - InPrivate - Microsoft Edge", "Example Domain — Mozilla Firefox Private Browsing", "Example — Mozilla Firefox (Privater Modus)", "Exemple — Mozilla Firefox (navigation privée)",
    "例 — Mozilla Firefox プライベートブラウジング",
  ]) { saysPrivate(title: $0) }
  each("a page about private browsing isn't one", [
    "How to use incognito mode - Google Search - Google Chrome", "Incognito mode - Wikipedia", "Private browsing - Wikipedia", "What is InPrivate browsing? | Microsoft Learn",
    "Firefox Private Browsing - Mozilla Support", "The incognito window (a guide)", "Incognito", "Private", "Shipping (details)",
  ]) { !saysPrivate(title: $0) }
  each("a browser's own badge for it (Safari has only that)", ["Privat", "Privé", "Privato", "Incognito", "Private", "InPrivate", "Private Browsing", "Navigation privée", "Inkognito", "シークレット", "You're incognito", "You’re incognito", "Incognito (2)"]) { isPrivateBadge($0) }
  each("other buttons aren't badges", ["Privacy", "Make private", "Incognito mode tips", "Private repository", "Reload", "Bookmarks"]) { !isPrivateBadge($0) }
}

private func addresses() {
  let kept: [(String, String)] = [
    ("https://shop.test/orders?token=abc#x", "https://shop.test/orders"), ("https://user:secret@Example.COM:8080/a/b", "https://example.com:8080/a/b"),
    ("HTTP://example.com", "http://example.com/"), ("http://localhost:5173/x?y=1", "http://localhost:5173/x"), ("https://example.com/a%20b#c", "https://example.com/a%20b"),
  ]
  each("an address keeps no query, fragment or sign-in", kept) { plainAddress(URL(string: $0.0)) == $0.1 }
  each("only web addresses are kept", ["file:///etc/passwd", "chrome://settings/passwords", "about:blank", "data:text/html,hi", "mailto:a@b.test", "javascript:alert(1)"]) { plainAddress(URL(string: $0)) == nil }
  check("a long one is cut", (plainAddress(URL(string: "https://example.com/" + String(repeating: "a", count: 900)))?.utf16.count ?? 0) <= 600)
  check("and none is none", plainAddress(nil) == nil)
}

private func ruled() {
  let plain = Rules()
  check("with nothing said, nothing is skipped and pictures go", !plain.skips(123) && !plain.wordsOnly && !plain.hides(app: "com.example.notes", name: "Notes"))
  let own = Rules(["own": [5], "only": [5, 7]])
  check("Bubble AI's own windows are skipped, also when named by `only`", own.skips(5) && !own.skips(7) && own.skips(6))
  check("`only` with nothing in it leaves nothing", Rules(["only": [Int]()]).skips(1) && !Rules(["own": [5]]).skips(6))
  let diary = Rules(["private": ["Com.Example.Diary"], "secret": ["com.example.Vault"]])
  each("a private app is private however its id is written", ["com.example.diary", "COM.EXAMPLE.DIARY", "com.Example.vault"]) { diary.hides(app: $0, name: "x") }
  each("password managers and macOS's own questions are never read", ["com.1password.1password", "com.agilebits.onepassword4", "com.apple.Passwords", "com.apple.keychainaccess", "com.apple.SecurityAgent", "com.apple.notificationcenterui"]) { plain.hides(app: $0, name: "x") }
  check("a program with no id is known by its name", plain.hides(app: "", name: "SecurityAgent") && !plain.hides(app: "", name: "Calculator"))
  check("banners the rules name count too", Rules(["banners": ["test.Banner"]]).isBanner("Test.banner") && plain.isBanner("com.apple.notificationcenterui") && !plain.isBanner("test.banner"))
  each("browsers and their betas are browsers", ["com.google.Chrome", "com.google.Chrome.beta", "com.google.Chrome.app.abc", "com.apple.Safari", "com.apple.SafariTechnologyPreview", "org.mozilla.firefox", "org.mozilla.nightly", "com.brave.Browser.nightly", "com.microsoft.edgemac.Dev"]) { plain.isBrowser($0) }
  each("others aren't", ["com.google.chromecast", "com.apple.safarifoo", "com.example.notes", ""]) { !plain.isBrowser($0) }
  check("the rules can name more browsers", Rules(["browsers": ["My.Browser"]]).isBrowser("my.browser"))
  check("pictures stay here only when told", Rules(["pictures": "words"]).wordsOnly && !Rules(["pictures": "send"]).wordsOnly && !Rules([:]).wordsOnly)
}

private func places() {
  // the main display at 2x, one left of it and one above it at 1x: coordinates below zero
  let main = Display(id: 1, frame: R(0, 0, 1470, 956), scale: 2), left = Display(id: 2, frame: R(-1920, -100, 1920, 1080), scale: 1), above = Display(id: 3, frame: R(0, -1440, 2560, 1440), scale: 1)
  let all = [main, left, above]
  check("a rectangle is on the display that holds most of it", display(holding: R(-500, 10, 200, 100), all) == left && display(holding: R(100, -300, 200, 100), all) == above && display(holding: R(-50, 100, 400, 100), all) == main)
  check("or, on none, the nearest", display(holding: R(-3000, 500, 10, 10), all) == left && display(holding: R(700, 2000, 10, 10), all) == main && display(holding: R(0, 0, 1, 1), []) == nil)
  let retina = fit(CGSize(width: 520, height: 452), scale: 2, max: 1600), big = fit(CGSize(width: 1470, height: 956), scale: 2, max: 1600), wide = fit(CGSize(width: 2000, height: 500), scale: 1, max: 1600)
  check("a picture's size: each display's pixels, no side over the limit", retina.width == 1040 && retina.height == 904 && retina.scale == 2 && big.width == 1600 && big.height == 1041 && wide.width == 1600 && wide.height == 400 && wide.scale == 0.8, "\(retina) \(big) \(wide)")
  check("a rectangle's place in a picture, grown to whole pixels", inPicture(R(-1900, -90, 10, 10), of: R(-1920, -100, 500, 400), scale: 1) == R(20, 10, 10, 10) && inPicture(R(110.25, 110.25, 10, 10), of: R(100, 100, 200, 200), scale: 2) == R(20, 20, 21, 21))
  check("padded, and none when it's outside", inPicture(R(100, 100, 10, 10), of: R(0, 0, 200, 200), scale: 1, pad: 3) == R(97, 97, 16, 16) && inPicture(R(0, 0, 10, 10), of: R(100, 100, 50, 50), scale: 2) == nil)
  check("Vision's boxes count from the bottom", onScreen(R(0, 0, 0.5, 0.25), of: R(-1920, -100, 400, 200)) == R(-1920, 50, 200, 50))
  let holed = subtract(R(-100, -100, 100, 100), [R(-75, -75, 50, 50)])
  check("what's left of a rectangle under others, without overlaps", total(holed) == 7500 && apart(holed) && subtract(R(0, 0, 10, 10), [R(-5, -5, 20, 20)]).isEmpty && subtract(R(0, 0, 10, 10), [R(20, 20, 5, 5)]) == [R(0, 0, 10, 10)], "\(holed)")
  check("how much of it shows", shown(R(0, 0, 10, 10), in: [R(0, 0, 10, 5), R(0, 5, 5, 5)]) == 0.75 && share(R(0, 0, 10, 10), in: R(5, 0, 100, 100)) == 0.5)
  check("two parts of a window that round to the same points", portion(R(-1920, -100, 1000, 800), R(0, 0, 0.5, 0.5)) == R(-1920, -100, 500, 400) && portion(R(0, 0, 10, 10), R(0.1, 0, 0.2, 1)) == R(1, 0, 2, 10) && portion(R(0, 0, 10, 10), nil) == R(0, 0, 10, 10))
  check("a part from outside is kept inside", sane(part: ["x": 0.5, "y": 0.5, "width": 1.0, "height": 1.0]) == R(0.5, 0.5, 0.5, 0.5) && sane(part: ["x": -0.5, "y": 0, "width": 1.0, "height": 1.0]) == R(0, 0, 0.5, 1))
  each("or refused when nothing is left", [["x": 1.5, "y": 0, "width": 1, "height": 1], ["x": 0, "y": 0, "width": 0, "height": 1], ["x": 0, "y": 0, "width": 1], ["x": "0", "y": 0, "width": 1, "height": 1]] as [[String: Any]]) { sane(part: $0) == nil }
  check("numbers no screen has are refused", sane(1e9) == nil && sane(Double.nan) == nil && sane("3") == nil && sane(-5) == -5 && sane(rect: ["x": 0, "y": 0, "width": 0, "height": 5]) == nil)
}

private func sharing() {
  // what macOS 27 puts over a shared window's buttons, as seen on a window of this check's own
  let badge = (pid: Int32(7), layer: 0, frame: R(936, 437, 66, 20)), shared = (pid: Int32(7), layer: 0, frame: R(930, 431, 520, 452)), other = (pid: Int32(8), layer: 0, frame: R(900, 400, 600, 500))
  check("macOS's own badge on a shared window isn't a window of the app", sharingBadges([badge, shared, other]) == [0] && sharingBadges([other, badge, shared]) == [1])
  check("  a small window elsewhere, on another app's, or behind is", sharingBadges([(7, 0, R(1200, 600, 66, 20)), shared]).isEmpty && sharingBadges([badge, other]).isEmpty && sharingBadges([shared, badge]).isEmpty && sharingBadges([(7, 3, badge.frame), shared]).isEmpty)
}

private func words() {
  let read = lines([("Item", R(0, 0, 40, 16)), ("Price", R(100, 1, 40, 16)), ("Bread", R(0, 20, 40, 16)), ("flour", R(44, 20, 40, 16)), ("  ", R(0, 40, 1, 16)), ("$4.20", R(100, 40, 40, 16))])
  check("words on one line stay on one line, far apart ones tabbed", read == "Item\tPrice\nBread flour\n$4.20", read.debugDescription)
  let ordered = readingOrder([R(100, 1, 10, 10), R(0, 20, 10, 10), R(0, 0, 10, 10)]) { $0 }
  check("and are read top to bottom, left to right", ordered == [R(0, 0, 10, 10), R(100, 1, 10, 10), R(0, 20, 10, 10)])
}

private func pictures() {
  // front to back: another app's window over a password manager's, over an ordinary one
  let cover = Pane(id: 10, pid: 2, app: "com.example.other", name: "Other", frame: R(200, 200, 200, 200), layer: 0)
  let vault = Pane(id: 11, pid: 3, app: "com.1password.1password", name: "1Password", frame: R(100, 100, 300, 300), layer: 0)
  let main = Pane(id: 12, pid: 1, app: "com.example.main", name: "Main", frame: R(0, 0, 500, 500), layer: 0)
  let everything = R(0, 0, 500, 500)
  let s = Stack([cover, vault, main], Rules())
  check("a private window is left out, the rest kept", s.hidden == [11] && s.leftOut == [11] && s.named(only: false) == [11] && s.named(only: true) == [10, 12])
  let grey = s.greyed(11, in: everything)
  // all of it but what the window over it surely hides (its corners are round)
  check("and painted where it would have shown", total(grey) == 90_000 - (40_000 - 1600) && apart(grey) && s.greyed(12, in: everything).isEmpty, "\(total(grey))")
  let own = Stack([cover, vault, main], Rules(["own": [2]]))
  check("Bubble AI's own windows are left out, and hide nothing", own.leftOut == [10, 11] && total(own.greyed(11, in: everything)) == 90_000 && own.named(only: true) == [12])
  let incognito = Stack([cover, main], Rules(), privately: { $0.id == 10 })
  check("a private browser window too", incognito.hidden == [10])
  let see = Stack([cover, vault, main], Rules(), clear: [10])
  check("a see-through window hides nothing", total(see.greyed(11, in: everything)) == 90_000)
  let banner = Pane(id: 20, pid: 4, app: "test.banner", name: "Banner", frame: R(0, 0, 480, 300), layer: 20)
  let b = Stack([banner, main], Rules(["banners": ["test.banner"]]), insides: { _ in [R(10, 10, 100, 40)] })
  check("only where a banner really shows is painted", b.hidden == [20] && b.greyed(20, in: everything) == [R(10, 10, 100, 40)], "\(b.greyed(20, in: everything))")
  // the real filter, without the test-only rule: everything private or Bubble AI's own is named to it, nothing else
  let real = Stack([Pane(id: 30, pid: 9, app: "ai.bubbleai.desktop", name: "Bubble AI", frame: everything, layer: 25), banner, vault, cover, main], Rules(["own": [9], "private": ["com.example.OTHER"], "banners": ["test.banner"]]), insides: { _ in [R(10, 10, 100, 40)] })
  check("without the test-only rule: names its own, a banner, a vault and a private app to leave out, and only those", real.named(only: false) == [30, 20, 11, 10])
  check("one macOS doesn't list can't be left out, so all of it is painted", real.inPicture(listed: [30, 11, 10]) == [20] && total(real.greyed(20, in: everything, whole: true)) == 480 * 300 && real.greyed(20, in: everything) == [R(10, 10, 100, 40)])
  check("and none when macOS lists them all", real.inPicture(listed: [30, 20, 11, 10]).isEmpty && real.greyed(12, in: everything, whole: true).isEmpty)
  // a password box on the main window, half under the other app's window
  let half = Stack([cover, main], Rules())
  let box = half.showing(box: R(250, 150, 100, 100), of: 1, on: 12, whole: [], in: everything)
  check("a secret box is painted where it shows, not on what covers it", total(box) == 100 * 100 - 100 * 50 && apart(box), "\(box)")
  check("and on a sheet of the app, whatever else of the app is over it", total(half.showing(box: R(0, 0, 50, 50), of: 1, on: nil, whole: [], in: everything)) == 2500)
}

private func steps() {
  var out: [Step] = []
  let s = Steps { out.append($0) }
  let button = Target(app: "Notes", window: "Draft", role: "button", name: "Send")
  func kinds() -> [String] { s.flush(); defer { out = [] }; return out.map(\.kind) }
  s.click(button, at: 0, count: 1); s.click(button, at: 150, count: 2)
  check("two clicks on one thing are a double click", kinds() == ["double_click"])
  s.click(button, at: 1000, count: 1); s.click(button, at: 1100, count: 2); s.click(button, at: 1200, count: 3)
  check("and a third is still that", kinds() == ["double_click"])
  s.scroll(button, dx: 0, dy: -30, at: 2000); s.scroll(button, dx: 0, dy: -30, at: 2100); s.scroll(button, dx: 0, dy: 2, at: 2150)
  s.flush()
  check("a long scroll is one step, a finger's drift and all", out.map(\.kind) == ["scroll"] && out.first?.direction == "down" && out.first?.at == 2000)
  out = []
  s.scroll(button, dx: 0, dy: -5, at: 3000)
  check("a twitch isn't a scroll", kinds().isEmpty)
  s.scroll(button, dx: 0, dy: -30, at: 4000); s.scroll(button, dx: 0, dy: 30, at: 4100)
  check("turning back is another", kinds() == ["scroll", "scroll"])
  s.click(Target(app: "Dock", role: "Dock item", name: "Notes"), at: 5000, count: 1); s.switched("Notes", opened: false, at: 5100)
  check("a click in the Dock is just going there", kinds() == ["switch"])
  s.click(button, at: 6000, count: 1); s.switched("Notes", opened: false, at: 6050)
  s.flush()
  check("a click in another app comes after going there", out.map(\.kind) == ["switch", "click"] && out.first?.at == 6000, "\(out.map(\.kind))")
  // one display is recorded: an app that came forward on another one is never named
  out = []
  s.came("Messages", pid: 9, opened: false, at: 6500); s.here(7); s.click(button, at: 6600, count: 1)
  check("an app that came forward on another screen isn't told", kinds() == ["click"])
  s.here(9)
  check("  and is once a window of it is on the recorded one", { s.flush(); defer { out = [] }; return out.map(\.kind) == ["switch"] && out[0].on?.app == "Messages" && out[0].at == 6500 }())
  s.came("Messages", pid: 9, opened: false, at: 6700); s.came("Notes", pid: 7, opened: false, at: 6800); s.here(7); s.here(9)
  check("  nor one they left again before that", { s.flush(); defer { out = [] }; return out.compactMap { $0.on?.app } == ["Notes"] }())
  s.came("Mail", pid: 5, opened: true, at: 6900); s.here(5); s.came("Messages", pid: 9, opened: false, at: 7000); s.wentElsewhere(); s.here(9)
  check("  one that just opened is told when its window is there, and nothing after something private", { s.flush(); defer { out = [] }; return out.map(\.kind) == ["open"] && out[0].text == "Mail" }())
  s.click(Target(app: "Reminders", role: "button", name: "Add"), at: 7100, count: 1); s.came("Reminders", pid: 4, opened: false, at: 7110); s.here(4)
  check("  and still before what was clicked there", kinds() == ["switch", "click"])
  out = []
  s.key("down", on: nil, at: 7000); s.key("down", on: nil, at: 7050); s.key("enter", on: nil, at: 7100); s.key("enter", on: nil, at: 7150); s.key("cmd+z", on: nil, at: 7200); s.key("cmd+z", on: nil, at: 7250)
  check("an arrow held down is one step, Return and shortcuts are each their own", out.map { $0.keys ?? "" } == ["down", "enter", "enter", "cmd+z", "cmd+z"], "\(out.map { $0.keys ?? "" })")
  out = []
  s.fill(Target(app: "Notes", role: "text box", name: "Password"), "hunter2-fake", secret: true, at: 8000)
  let json = out.first?.json ?? [:]
  check("a secret box says only that it was filled in", json["secret"] as? Bool == true && json["text"] == nil && json["keys"] == nil && !"\(json)".contains("hunter2"), "\(json)")
  out = []
  s.click(button, at: 9000, count: 1); s.after("it is on", clicked: 9000)
  s.page("https://shop.test/orders", on: button, at: 9100); s.page("https://shop.test/orders", on: button, at: 9200)
  check("what a click changed, and a page told once", out.map(\.kind) == ["click", "open"] && out.first?.after == "it is on" && out.last?.text == "https://shop.test/orders", "\(out.map(\.json))")
}

private func texts() {
  check("only the part that's new", changedPart(from: "hello world", to: "hello brave world") == "brave " && changedPart(from: "", to: "abc") == "abc" && changedPart(from: "abc", to: "abc") == "")
  check("what a box says, or just what changed when it's long", changedText(from: "x", to: "y") == "y" && changedText(from: "aaaa", to: "aaaaZZ", limit: 4) == "ZZ")
  check("cut as JavaScript counts, never half a character", cut("héllo", 3) == "hél" && cut("a🙂b", 2) == "a" && cut("ab", 5) == "ab")
  check("shortcuts in one order", chord(cmd: true, ctrl: false, alt: false, shift: true, "s") == "cmd+shift+s" && chord(cmd: true, ctrl: true, alt: true, shift: true, "x") == "cmd+ctrl+alt+shift+x")
}

private func asked() {
  let app = Win(id: 5, pid: 8, app: "com.example.notes", name: "Notes", path: nil, title: "Draft", frame: R(0, 0, 400, 300), layer: 0)
  let words = Given(files: [], text: "  Total due: $42\n")!
  check("Ask Bubble: words are trimmed, and nothing is nothing", words.text == "Total due: $42" && !words.more && Given(files: [], text: " \n") == nil && Given(files: [], text: nil) == nil)
  let long = Given(files: [], text: String(repeating: "é", count: 9000))!, many = Given(files: (0..<30).map { URL(fileURLWithPath: "/tmp/f\($0)") }, text: "f0")!
  check("  long ones are cut and many files are too, and it says so", long.text.count == 8000 && long.more && many.files.count == 20 && many.more && many.text.isEmpty && many.files[1] == "/tmp/f1")

  let began = Date(), book = taken("  " + String(repeating: "word ", count: 2_000_000))
  check("  and a whole book doesn't hold up the app that asks", book.more && book.text.count == 7999 && Date().timeIntervalSince(began) < 0.5, "\(Date().timeIntervalSince(began)) s, \(book.text.count)")

  check("by their own hand: a click just now", byHand(click: 0.4, key: 9))
  check("  not an old one, nor one they've pressed a key since, as when copying", !byHand(click: 2, key: 9) && !byHand(click: 0.4, key: 0.1) && !byHand(click: 60, key: 0.1))

  func told(_ g: Given, own: Bool = false, isPrivate: Bool = false, _ s: Selection? = nil) -> [String: Any]? { askedTells(g, own: own, isPrivate: isPrivate, selected: s, chosen: true) }
  let sure = told(words, Selection(window: app, text: "Total due: $42 ", url: "https://shop.test/a", frame: R(5, 5, 50, 10)))
  check("told where it's from when the app says that very text is selected", (sure?["app"] as? [String: Any])?["id"] as? String == "com.example.notes" && sure?["window"] != nil && sure?["url"] as? String == "https://shop.test/a" && sure?["frame"] != nil && sure?["text"] as? String == "Total due: $42")
  for (what, s) in [("another text is", Selection(window: app, text: "Total due: $43")), ("nothing is", Selection(window: app)), ("it couldn't be asked", nil)] as [(String, Selection?)] {
    let d = told(words, s)
    check("  only the words when \(what)", d.map { Set($0.keys) } == ["text", "chosen"], "\(d ?? [:])")
  }
  let whole = Selection(window: app, text: String(repeating: "é", count: 9000))
  check("  a long one is known by what's kept of it", told(long, whole)?["app"] != nil && told(long, whole)?["more"] as? Bool == true)
  let nothing: Set<String> = ["private", "chosen"]
  check("private: nothing but that", [told(words, isPrivate: true), told(many, isPrivate: true), told(words, Selection(window: app, hidden: true)), told(Given(files: [], text: "4242 4242 4242 4242")!)].allSatisfy { $0.map { Set($0.keys) } == nothing && $0?["private"] as? Bool == true })
  check("in Bubble AI itself: nothing at all, private or not", told(words, own: true) == nil && told(words, own: true, isPrivate: true) == nil)
  check("files come as their paths, with no app", told(many).map { Set($0.keys) } == ["files", "more", "chosen"])
}

private func wheels() {
  var s = Scrolling()
  check("a wheel is told at its first turn, and at most ten times a second after", s.turned(10) && !s.turned(10.02) && !s.turned(10.09) && s.turned(10.11) && !s.turned(10.15))
  check("  once more when it has been still for 150 ms, not before", !s.stopped(10.2) && abs(s.due - 10.3) < 0.001 && s.stopped(10.31))
  check("  and the next turn is a first one again", s.turned(10.32))
}

private func again() {
  func known(_ before: [String] = [], _ after: [String] = [], role: String = "text", name: String = "Reply", path: [String] = ["list Messages"], alone: Bool = false) -> Known { Known(role: role, name: name, path: path, before: before, after: after, frame: R(10, 10, 80, 20), alone: alone) }
  let was = known(["a", "b", "c"], ["d", "e", "f"], alone: true)
  check("the same thing again: same name, same place, same neighbours", same(was, was) && same(known(), known()))
  each("  not with another role, name or place", [known(["a", "b", "c"], ["d", "e", "f"], role: "button"), known(["a", "b", "c"], ["d", "e", "f"], name: "Reply all"), known(["a", "b", "c"], ["d", "e", "f"], path: ["list Sent"])]) { !same(was, $0) }
  each("  one neighbour changed, gone or new is still it", [known(["a", "x", "c"], ["d", "e", "f"]), known(["b", "c"], ["d", "e", "f"]), known(["a", "b", "c"], ["n", "d", "e", "f"])]) { same(was, $0) }
  each("  two aren't", [known(["x", "b", "c"], ["y", "e", "f"]), known(["c"], ["d", "e", "f"]), known(["x", "y", "c"], ["d", "e", "f"])]) { !same(was, $0) }
  check("  nor one different with fewer than three the same", !same(known(["a"], ["b"], alone: true), known(["a"], ["x"])) && !same(known(["a", "b"], ["c"], alone: true), known(["a", "b"], ["x"])))
  let full = known(["1", "2", "3", "4", "5", "6"], ["7"], alone: true)
  check("  a new one near it pushes the last off a full list: that's one change, not two", same(full, known(["n", "1", "2", "3", "4", "5"], ["7"])))
  // rows that say the same but for a name: this one's Delete, and the next one's, just as far down
  let mine = known(["ok", "ok", "ok", "ok", "ok", "ok"], ["Cy", "ok", "ok", "ok", "ok", "ok"], name: "Delete"), next = known(["ok", "ok", "ok", "ok", "ok", "ok"], ["Di", "ok", "ok", "ok", "ok", "ok"], name: "Delete")
  check("  the next row's button is only nearly like this one's: never taken for it, alone in view or not", alike(mine, next) == .nearly && !same(mine, next) && choose(mine, among: [next], all: true) == .unsure && choose(mine, among: [next, mine], all: true) == .found(1))
  let list = [known(["a"], ["b"]), known(["b"], ["c"]), known(["c"], ["d"])]
  check("of many of one name, the one with its neighbours", choose(list[1], among: list, all: true) == .found(1))
  check("  none that shows: out of view; one that shows but isn't sure to be it: unsure", choose(list[1], among: [], all: true) == .unseen && choose(list[1], among: [list[0]], all: true) == .unsure)
  check("  two that could be it, one that can't be described, or a window not looked through: unsure", choose(list[1], among: [list[1], list[1]], all: true) == .unsure && choose(list[1], among: [list[1], nil], all: true) == .unsure && choose(list[1], among: [list[1]], all: false) == .unsure && choose(list[1], among: [], all: false) == .unsure)
  let box = R(0, 0, 100, 100)
  check("what shows of it: all, much of it, or much of the room there is", viewOf(R(10, 10, 20, 20), in: box) == R(10, 10, 20, 20) && viewOf(R(10, 90, 20, 20), in: box) == R(10, 90, 20, 10) && viewOf(R(0, -500, 100, 2000), in: box) == box)
  check("  a sliver, or nothing, is out of view", viewOf(R(10, 95, 20, 20), in: box) == nil && viewOf(R(10, 200, 20, 20), in: box) == nil)
  check("two things speak for a part they reach over, one round it too, a bar at its top doesn't", speakFor(box, [R(0, 0, 40, 10), R(0, 70, 40, 10)]) && speakFor(box, [R(-10, -50, 200, 300)]) && !speakFor(box, [R(0, 0, 20, 10), R(50, 0, 20, 10)]) && !speakFor(box, []))
  check("comes back as it was told, or not at all", Known(was.json) == was && Known(known().json)?.alone == false && Known(was.json.merging(["before": ["a", "b", "c", "d", "e", "f", "g"]]) { $1 }) == nil && Known(was.json.merging(["name": 5]) { $1 }) == nil && Known("x") == nil)
  check("neighbours are kept unreadably, and what they are counts", hashed("text", "Total due") == hashed("text", "Total due") && hashed("text", "Total due") != hashed("button", "Total due") && !hashed("text", "Total due").contains("Total"))
}

@main struct Logic {
  static func main() {
    names()
    cards()
    privateWindows()
    addresses()
    ruled()
    places()
    sharing()
    words()
    pictures()
    steps()
    texts()
    asked()
    wheels()
    again()
  }
}
