import XCTest
@testable import Wisp

/** The web's pickText.test.ts and pickIdeas.test.ts: the numbers in the words, the picks in a box, what you might ask. */
final class PickTextTests: XCTestCase {
  private func pick(_ n: Int, _ name: String? = nil, id: String? = nil, element: ScreenPick.Element? = nil) -> DraftPick {
    let one = ScreenRect(x: 0, y: 0, width: 1, height: 1)
    return DraftPick(pick: ScreenPick(id: id ?? "p\(n)", n: n, name: name ?? "Thing \(n)", kind: .element, on: .init(kind: "mine"), element: element, rect: one, part: one, at: "2026-12-24T12:00:00Z"))
  }
  private func violet(_ text: String, _ numbers: Set<Int> = [1, 2, 3]) -> [String] { PickText.numeralsIn(text, numbers).map { String(text.unicodeScalars[$0.range]) } }

  func testNumbersStandingOnTheirOwnMeanPicks() {
    for text in ["Compare 1 against 2", "1, 2 and 3.", "(1) or [2]?", "See 1: the invoice", "1?", "比较1和2", "2's price", "Why is 1 more than 2!", "Total of 1.", "1\n2", "\"2\" looks wrong", "Café 1"] {
      XCTAssertFalse(violet(text).isEmpty, text)
    }
  }

  func testPricesPartsOfWordsAndLongerNumbersAreLeftAlone() {
    for text in ["$1", "1.5", "10:1", "1%", "v1", "#1", "1,000", ".5 off", "3D", "1st", "1-2", "1/2", "x[1]", "f(2)", "+1", "-1", "p.1", "GPT-1", "01", "100", "1€", "2x", "page/1", "?p=1", "1_000", "@2", "~1", "1°", "é1", "Ω2", "д1"] {
      XCTAssertEqual(violet(text, [0, 1, 2, 3, 5, 10]), [], text)
    }
  }

  func testTheNumbersOfAListAreLeftAloneButNotOneThatEndsASentence() {
    XCTAssertEqual(violet("Do this:\n1. Call them\n2) Send it\n  3. Done"), [])
    XCTAssertEqual(violet("The answer is 1.\nAnd 2 too"), ["1", "2"])
  }

  func testOnlyPicksThereAreAreMeant() {
    XCTAssertEqual(violet("Compare 1 with 4", [1, 2]), ["1"])
    XCTAssertEqual(PickText.numeralsIn("1 2 3", []), [])
  }

  func testEachNumberIsFoundWhereItIsEvenAfterAnEmoji() {
    let text = "👍 1 and 2"
    let found = PickText.numeralsIn(text, [1, 2])
    XCTAssertEqual(found.map { text.unicodeScalars.distance(from: text.startIndex, to: $0.range.lowerBound) }, [2, 8])
    XCTAssertEqual(found.map(\.n), [1, 2])
  }

  func testNumbersAreRewrittenAllAtOnceAndNothingElseIs() {
    XCTAssertEqual(PickText.rewriteNumerals("1 beats 2, not $1 or 1.5", [1, 2]) { String(3 - $0) }, "2 beats 1, not $1 or 1.5")
  }

  private var three: [DraftPick] { [pick(1, "Invoice"), pick(2, "November"), pick(3, "Change")] }
  private let words = "Compare 1 against 2 and update 3 with the differences, not $2"

  func testMovingAPickRenumbersAndTheWordsFollow() {
    let moved = PickText.movePick(text: words, picks: three, id: "p3", to: 0)
    XCTAssertEqual(moved.picks.map(\.n), [1, 2, 3])
    XCTAssertEqual(moved.picks.map(\.name), ["Change", "Invoice", "November"])
    XCTAssertEqual(moved.text, "Compare 2 against 3 and update 1 with the differences, not $2")
  }

  func testAMoveThatGoesNowhereChangesNothingAndStaysInRange() {
    let still = PickText.movePick(text: words, picks: three, id: "p2", to: 1)
    XCTAssertEqual(still.text, words)
    XCTAssertEqual(still.picks, three)
    XCTAssertEqual(PickText.movePick(text: words, picks: three, id: "nobody", to: 0).picks, three)
    XCTAssertEqual(PickText.movePick(text: words, picks: three, id: "p1", to: 99).picks.map(\.name), ["November", "Change", "Invoice"])
    XCTAssertEqual(PickText.movePick(text: words, picks: three, id: "p3", to: -5).picks.map(\.name), ["Change", "Invoice", "November"])
  }

  func testARemovedPicksNameTakesItsNumbersPlace() {
    let left = PickText.removePick(text: words, picks: three, id: "p2")
    XCTAssertEqual(left.text, "Compare 1 against November and update 2 with the differences, not $2")
    XCTAssertEqual(left.picks.map(\.n), [1, 2])
    XCTAssertEqual(left.picks.map(\.name), ["Invoice", "Change"])
    let unnamed = PickText.removePick(text: "Fix 1", picks: [pick(1, "", element: .init(role: "button", name: "Export CSV"))], id: "p1")
    XCTAssertEqual(unnamed.text, "Fix Export CSV")
    XCTAssertEqual(unnamed.picks, [])
  }

  func testAPickIsRenamedButNeverToNothing() {
    XCTAssertEqual(PickText.renamePick(three, id: "p1", name: "  Delivery   note ")[0].name, "Delivery note")
    XCTAssertEqual(PickText.renamePick(three, id: "p1", name: "   ")[0].name, "Invoice")
    XCTAssertEqual(PickText.renamePick(three, id: "p1", name: String(repeating: "x", count: 200))[0].name.count, 120)
  }

  func testNewPicksGoAfterTheOthersNineAtMost() {
    let have = (1...8).map { pick($0) }
    let next = PickText.addPicks(have, [pick(1, "Again", id: "p1"), pick(9, "A", id: "a"), pick(10, "B", id: "b"), pick(11, "C", id: "c")])
    XCTAssertEqual(next.picks.count, PickText.maxInBox)
    XCTAssertEqual(next.picks.map(\.n), Array(1...9))
    XCTAssertEqual(next.added.map(\.id), ["a"])
    // the one already there isn't added twice, and doesn't count as left out
    XCTAssertEqual(next.dropped.map(\.id), ["b", "c"])
    XCTAssertEqual(PickText.tooMany, "Up to 9 at a time.")
  }

  func testOneWithoutANameIsCalledByWhatItIsAndEachIdIsTakenOnce() {
    XCTAssertEqual(PickText.addPicks([], [pick(1, "  ", id: "a", element: .init(role: "button", name: "Export CSV"))]).picks[0].name, "Export CSV")
    let once = PickText.addPicks([], [pick(5, "A", id: "a"), pick(5, "A", id: "a"), pick(7, "B", id: "b")])
    XCTAssertEqual(once.picks.map(\.id), ["a", "b"])
    XCTAssertEqual(once.picks.map(\.n), [1, 2])
  }

  func testOneBoxsWordsAndPicksJoinAnothers() {
    let joined = PickText.joinDrafts(text: "Compare 1", picks: [pick(1, "A")], from: ("with 1 now", [pick(1, "B", id: "b")]))
    XCTAssertEqual(joined.text, "Compare 1 with 2 now")
    XCTAssertEqual(joined.picks.map(\.id), ["p1", "b"])
    // past nine a newcomer is named where the words meant it
    let full = PickText.joinDrafts(text: "", picks: (1...9).map { pick($0) }, from: ("and 1?", [pick(1, "Ten", id: "t")]))
    XCTAssertEqual(full.text, "and Ten?")
    XCTAssertEqual(full.dropped.map(\.id), ["t"])
  }

  func testASpaceGoesBetweenWordsUnlessThereIsOneOrTheNextArePunctuation() {
    XCTAssertEqual(PickText.joinText("Compare", "1 and 2"), "Compare 1 and 2")
    XCTAssertEqual(PickText.joinText("Compare ", "1"), "Compare 1")
    XCTAssertEqual(PickText.joinText("Why", "?"), "Why?")
    XCTAssertEqual(PickText.joinText("", "x"), "x")
    XCTAssertEqual(PickText.joinText("x", ""), "x")
    XCTAssertEqual(PickText.joinText("Ex", "port", follows: true), "Export")
  }

  func testAPicturesFileNameDropsWhatOneCantHoldAndStaysShort() {
    XCTAssertEqual(PickText.pictureName("a/b\\c:d*?\"<>|e"), "a b c d e.jpg")
    XCTAssertEqual(PickText.pictureName("  ..hidden  "), "hidden.jpg")
    XCTAssertEqual(PickText.pictureName("", suffix: " (around)"), "Picture (around).jpg")
    let long = PickText.pictureName(String(repeating: "👩‍💻", count: 40))
    XCTAssertLessThanOrEqual(long.dropLast(4).unicodeScalars.count, 60)
    XCTAssertTrue(long.dropLast(4).allSatisfy { $0 == "👩‍💻" })
  }

  // MARK: suggestions

  private func thing(_ role: String? = nil, _ name: String = "", kind: ScreenPick.Kind = .element, app: String? = nil, url: String? = nil, text: String? = nil, on: String = "mine", id: String = "p") -> ScreenPick {
    let one = ScreenRect(x: 0, y: 0, width: 1, height: 1)
    return ScreenPick(id: id, n: 1, name: "Thing", kind: kind, on: .init(kind: on), app: app.map { .init(name: $0) }, url: url,
                      element: role.map { .init(role: $0, name: name) }, text: text, rect: one, part: one, at: "now")
  }
  private func ideas(_ picks: ScreenPick...) -> [String] { PickIdeas.ideas(picks) }

  func testAnErrorIsAskedAboutFirstThenHowToFixIt() {
    XCTAssertEqual(ideas(thing("alert", text: "Something happened")), ["Explain this error", "How do I fix this?"])
    XCTAssertEqual(ideas(thing("text", text: "Error: could not open the file")), ["Explain this error", "How do I fix this?"])
  }

  func testAButtonOrMessageAboutAnErrorIsNotOne() {
    XCTAssertEqual(ideas(thing("button", "Report an error")), ["What does this do?"])
    XCTAssertEqual(ideas(thing(app: "Mail", text: "I couldn't make it on Tuesday")), ["Write a reply"])
  }

  func testTwoOrMoreAreComparedAndTablesSummedUp() {
    XCTAssertEqual(ideas(thing(), thing(id: "q")), ["Compare these"])
    XCTAssertEqual(ideas(thing("table"), thing("table", id: "q")), ["Compare these", "Summarize these"])
  }

  func testATableManyNumbersOrALongTextIsSummedUp() {
    XCTAssertEqual(ideas(thing("table", "Prices")), ["Summarize this"])
    XCTAssertEqual(ideas(thing(text: "38.50 27.00 24.75 21.40 74.00 41.25")), ["Summarize this"])
    XCTAssertEqual(ideas(thing(text: String(repeating: "A long note. ", count: 30))), ["Summarize this"])
  }

  func testATextBoxOrAMessageGetsAReply() {
    XCTAssertEqual(ideas(thing("text field", "Message")), ["Write a reply"])
    XCTAssertEqual(ideas(thing(app: "Slack", text: "Are we on for Friday?")), ["Write a reply"])
    XCTAssertEqual(ideas(thing(url: "https://mail.google.com/mail/u/0", text: "Hello")), ["Write a reply"])
  }

  func testAButtonSwitchOrSettingIsAskedWhatItDoes() {
    for role in ["button", "switch", "checkbox", "menu item", "slider", "Pop up button"] { XCTAssertEqual(ideas(thing(role, "Export CSV")), ["What does this do?"], role) }
    for role in ["menuitemcheckbox", "listbox", "spinbutton", "option"] { XCTAssertEqual(ideas(thing(role, "Size", on: "computer")), ["What does this do?"], role) }
  }

  func testAPictureOrAPlaceWithNoWordsIsDescribed() {
    XCTAssertEqual(ideas(thing("canvas")), ["Describe this"])
    XCTAssertEqual(ideas(thing("image")), ["Describe this"])
    XCTAssertEqual(ideas(thing(kind: .region)), ["Describe this"])
    XCTAssertEqual(ideas(thing("searchbox", "Search")), ["What is this?"])
  }

  func testAPageIsSummedUpAndCodeExplained() {
    XCTAssertEqual(ideas(thing(kind: .window, url: "https://example.com/menu")), ["Summarize this page"])
    XCTAssertEqual(ideas(thing(text: "https://example.com/menu")), ["Summarize this page"])
    XCTAssertEqual(ideas(thing(app: "Terminal", text: "git log --oneline --graph --all --decorate")), ["Explain this"])
    XCTAssertEqual(ideas(thing("heading", "Menu")), ["What is this?"])
  }

  func testNeverMoreThanThreeAndNeverTwoThatMeanTheSame() {
    let busy = thing("table", text: "Error 500: failed to load 1 2 3 4 5 6 7")
    var mail = busy
    mail.id = "q"
    mail.app = .init(name: "Mail")
    XCTAssertEqual(ideas(busy, mail, thing("button", "Save", id: "r")), ["Explain this error", "How do I fix this?", "Compare these"])
    XCTAssertEqual(ideas(thing("button", kind: .region)).count, 1)
    XCTAssertEqual(PickIdeas.ideas([]), [])
  }
}
