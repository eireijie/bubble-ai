import SwiftUI
import XCTest
@testable import Wisp

/** Pictures of the computer's page, light and dark, for a person to look at (see ScreenPicturesTests). */
@MainActor
final class ComputerPicturesTests: XCTestCase {
  func testTheBarUnderAComputer() throws {
    func facts(_ change: (inout ComputerWatch.Facts) -> Void) -> ComputerWatch.Words {
      var f = ComputerWatch.Facts(whose: "Scout's computer", agent: "Scout")
      change(&f)
      return ComputerWatch.words(f)
    }
    let watching = facts { $0.doing = "Checking prices on greenway.example" }, asked = facts { $0.ask = "Sign in to Greenway" }
    let mine = facts { $0.mine = true }, moved = facts { $0.moved = "Mini" }
    try ScreenPicturesTests.save("computer-bar", VStack(spacing: 14) {
      ComputerBar(words: watching) { ComputerPointLabel(); KitPill(title: "Take control", height: 40) {} }
      ComputerBar(words: asked) { ComputerPointLabel(); KitPill(title: "Take control", main: true, height: 40) {} }
      ComputerBar(words: mine, mine: true) { ComputerPointLabel(); KitPill(title: "Hand back", main: true, height: 40) {} }
      ComputerBar(words: moved) { KitPill(title: "Show it", height: 40) {}; ComputerPointLabel(); KitPill(title: "Take control", height: 40) {} }
    }.environment(\.colorScheme, .dark))
  }
}
