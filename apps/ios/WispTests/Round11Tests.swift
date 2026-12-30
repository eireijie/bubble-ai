import XCTest
@testable import Wisp

/** Round 11 (boards 8–14) and the home's two sheets: the four tabs, where the tour lands, Import memory's parsing, the twelve colours. */
@MainActor
final class Round11Tests: XCTestCase {
  // MARK: tabs

  func testFourTabsInOrder() {
    XCTAssertEqual(MainTab.allCases, [.chats, .computers, .memory, .marketplace])
    XCTAssertEqual(MainTab.allCases.map(\.title), ["Chats", "Computers", "Vault", "Marketplace"])
  }

  func testGuestsSeeChatsAndVaultOnly() {
    XCTAssertEqual(MainTab.shown(guest: false), [.chats, .computers, .memory, .marketplace])
    XCTAssertEqual(MainTab.shown(guest: true), [.chats, .memory])
  }

  func testTourPlacesLandOnTheRightTab() {
    XCTAssertEqual(Tour.Place.memory.tab, .memory)
    XCTAssertEqual(Tour.Place.marketplace.tab, .marketplace)
    // your settings and Explore are sheets over Chats; Needs you and Usage are in Explore
    for p in [Tour.Place.settings, .ai] {
      XCTAssertEqual(p.tab, .chats)
      XCTAssertEqual(HomeSheet(p), .settings)
    }
    for p in [Tour.Place.usage, .inbox] {
      XCTAssertEqual(p.tab, .chats)
      XCTAssertEqual(HomeSheet(p), .explore)
    }
    XCTAssertNil(HomeSheet(.memory))
    XCTAssertNil(HomeSheet(.chats))
  }

  func testNotificationsForTheInboxOpenExplore() {
    XCTAssertTrue(Route.inbox.inExplore)
    XCTAssertTrue(Route.approval(id: "a1").inExplore)
    XCTAssertFalse(Route.chat(channelId: "c", threadId: nil).inExplore)
    XCTAssertFalse(Route.device(id: nil).inExplore)
    XCTAssertFalse(Route.computer(id: "c1").inExplore)
  }

  // MARK: Import memory

  func testFactsStripBulletsNumbersAndHeadings() {
    let answer = """
    # What I know about you
    **Work:**
    - You run a small online shop selling candles.
    * You prefer short replies.
    1. Your partner is Alex.
    2) You walk the dog at 7am.
    • Never book meetings on Fridays.

    ok
    """
    XCTAssertEqual(ImportMemory.facts(answer), [
      "You run a small online shop selling candles.",
      "You prefer short replies.",
      "Your partner is Alex.",
      "You walk the dog at 7am.",
      "Never book meetings on Fridays.",
    ])
  }

  func testFactsDropDuplicatesAndCapAt200() {
    XCTAssertEqual(ImportMemory.facts("- Likes tea\n- Likes tea\n"), ["Likes tea"])
    let many = (1...300).map { "- Fact number \($0)" }.joined(separator: "\n")
    XCTAssertEqual(ImportMemory.facts(many).count, 200)
    XCTAssertTrue(ImportMemory.facts("   \n\n").isEmpty)
  }

  func testKindSplitsPreferencesFromDetails() {
    XCTAssertEqual(ImportMemory.kind("You prefer short replies."), "preference")
    XCTAssertEqual(ImportMemory.kind("Never book meetings on Fridays."), "preference")
    XCTAssertEqual(ImportMemory.kind("Always CC your manager."), "preference")
    XCTAssertEqual(ImportMemory.kind("Your partner is Alex."), "detail")
    XCTAssertEqual(ImportMemory.kind("You run a candle shop."), "detail")
  }

  // MARK: New agent / Bubble look

  func testTwelveDistinctColours() {
    let hexes = BubbleLookPage.swatches.map { $0.hex.lowercased() }
    XCTAssertEqual(hexes.count, 12)
    XCTAssertEqual(Set(hexes).count, 12)
    XCTAssertTrue(hexes.allSatisfy { $0.range(of: "^#[0-9a-f]{6}$", options: .regularExpression) != nil })
  }

  // MARK: This iPhone

  func testThisIPhoneListsEachAppOnce() {
    let apps = ThisIPhoneList.apps.map(\.0)
    XCTAssertEqual(apps, [.calendar, .reminders, .contacts, .location])
  }

  // MARK: Describe and Photo (board 12)

  func testDescribeKeepsTheWordsItKnowsInAllFour() {
    let looks = LookWords.looks("a calm green bubble", palette: ["#111111"])
    XCTAssertEqual(looks.count, 4)
    for look in looks {
      XCTAssertEqual(look.color, "#6cc4a1")
      XCTAssertEqual(look.motion, "still")
    }
    // what the words leave open differs, so there is something to pick
    XCTAssertEqual(Set(looks.compactMap(\.bubble)).count, 4)
  }

  func testDescribeIsTheSameForTheSameWords() {
    let palette = BubbleLookPage.swatches.map(\.hex)
    XCTAssertEqual(LookWords.looks("cheerful", palette: palette).map(\.color),
                   LookWords.looks("cheerful", palette: palette).map(\.color))
    XCTAssertTrue(palette.contains(LookWords.looks("cheerful", palette: palette)[0].color))
    // hats, glasses, Double and Cluster are no longer words it knows
    for look in LookWords.looks("a top hat, glasses, double cluster", palette: palette) {
      XCTAssertNotNil(BubbleForm(rawValue: look.bubble ?? ""))
    }
  }

  func testPhotoOnlyTakesAHubFile() {
    XCTAssertEqual(LookPhoto.fileId("/api/files/file_myehKOMxu-Ac"), "file_myehKOMxu-Ac")
    for bad in [nil, "", "https://example.com/a.jpg", "/api/files/../x", "/api/files/a/b", "/api/files/"] {
      XCTAssertNil(LookPhoto.fileId(bad), bad ?? "nil")
    }
  }

  func testPhotoSurvivesARoundTrip() throws {
    var look = GhostLook(color: "#6cc4a1")
    look.photo = "/api/files/file_abc"
    let back = try JSONDecoder().decode(GhostLook.self, from: JSONEncoder().encode(look))
    XCTAssertEqual(back.photo, "/api/files/file_abc")
    let none = try JSONDecoder().decode(GhostLook.self, from: JSONEncoder().encode(GhostLook(color: "#6cc4a1")))
    XCTAssertNil(none.photo)
  }
}
