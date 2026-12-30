import XCTest
@testable import Wisp

/** Reporting a problem to Bubble AI's developer (ReportSheet.swift). */
@MainActor
final class ReportTests: XCTestCase {
  func testSaysWhoseErrorGoesWithItAndWhen() throws {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = .current
    let now = try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 12, day: 28, hour: 15)))
    func line(_ day: Int) -> String {
      let at = calendar.date(from: DateComponents(year: 2026, month: 12, day: day, hour: 5, minute: 12))
      // the clock's own space before AM can be a narrow one
      return ReportDraft.About(runId: "r", name: "Scout", at: at).line(now: now, calendar: calendar, locale: Locale(identifier: "en_US")).replacingOccurrences(of: "\u{202F}", with: " ")
    }
    XCTAssertEqual(line(28), "With Scout's error from 5:12 AM")
    XCTAssertEqual(line(27), "With Scout's error from yesterday 5:12 AM")
    XCTAssertEqual(line(20), "With Scout's error from Dec 20, 5:12 AM")
  }

  func testShowsAllOfWhatsSentWithItsTitleOnce() {
    XCTAssertEqual(ReportDraft(title: "It broke.", text: "It broke. Then it stopped.").shown, "It broke. Then it stopped.")
    XCTAssertEqual(ReportDraft(title: "It broke", text: "Bubble AI 1").shown, "It broke\n\nBubble AI 1")
    XCTAssertEqual(ReportDraft(title: "", text: "Bubble AI 1").shown, "…\n\nBubble AI 1")
  }

  func testNamesTheFailedReplyOnlyWhenThereIsOne() {
    XCTAssertEqual(Store.reportBody("Hi", nil), ["what": "Hi"])
    XCTAssertEqual(Store.reportBody("", .init(runId: "r1", name: "Scout", at: nil)), ["what": "", "runId": "r1"])
  }

  /** An agent's report in the chat is cut after a few lines: the yes waits until the rest is open too. */
  func testApproveWaitsUntilAllOfAReportCanBeRead() {
    var ask = Approval(id: "a", agentId: "ag", channelId: "c", summary: "Report a problem", details: "All of it", status: "pending", note: "", createdAt: "", report: .init())
    XCTAssertFalse(ApprovalText.offersYes(ask, cut: nil, open: false))
    XCTAssertFalse(ApprovalText.offersYes(ask, cut: true, open: false))
    XCTAssertTrue(ApprovalText.offersYes(ask, cut: true, open: true))
    XCTAssertTrue(ApprovalText.offersYes(ask, cut: false, open: false))
    // any other approval is answered as before
    ask.report = nil
    XCTAssertTrue(ApprovalText.offersYes(ask, cut: true, open: false))
  }

  func testIsOfferedOnlyWhereNobodyCanFixItThemselves() {
    func failure(_ reason: String?, _ fix: String? = nil) -> RunFailure { RunFailure(runId: "r", retry: true, fix: fix, reason: reason) }
    XCTAssertTrue(failure("error").reportable)
    XCTAssertTrue(failure(nil).reportable)
    for f in [failure("not_installed", "install"), failure("not_installed"), failure("signed_out", "signin"), failure("no_device", "device"), failure("limit")] { XCTAssertFalse(f.reportable) }
    let store = Store()
    XCTAssertFalse(store.offersReport)
    store.canReport = true
    XCTAssertTrue(store.offersReport)
    store.role = "guest"
    XCTAssertFalse(store.offersReport)
  }
}
