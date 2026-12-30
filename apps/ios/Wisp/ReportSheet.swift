import SwiftUI

/** What the hub says would be sent (POST /api/reports/preview). `look`: what still reads as private in it. */
struct ReportDraft: Decodable, Equatable {
  var title: String
  var text: String
  var look: [String]?

  /** The failed reply a report is about: whose it was, and when. */
  struct About: Hashable {
    var runId: String
    var name: String
    var at: Date?

    /** "With Scout's error from 5:12 AM"; an older one says its day. */
    func line(now: Date = Date(), calendar: Calendar = .current, locale: Locale = .current) -> String {
      guard let at else { return "With \(name)'s error" }
      var when = ChatFormat.stamp(at, now: now, calendar: calendar, locale: locale)
      if when.hasPrefix("Today ") { when.removeFirst("Today ".count) }
      if when.hasPrefix("Yesterday") { when = "y" + when.dropFirst() }
      return "With \(name)'s error from \(when)"
    }
  }

  /** A report being opened, for `.sheet(item:)`. */
  struct Request: Identifiable {
    let id = UUID()
    var about: About?
  }

  /** All of it as one text. Its title is usually its first words already, so it isn't said twice. */
  var shown: String {
    if title.isEmpty { return "…\n\n\(text)" }
    return text.hasPrefix(title) ? text : "\(title)\n\n\(text)"
  }
}

extension Store {
  /** Whether to offer Report here. Guests can't send one. */
  var offersReport: Bool { canReport == true && role != "guest" }

  /** Asks once; a hub from before reports says no. */
  func askCanReport() async {
    guard canReport == nil, role != "guest" else { return }
    struct Answer: Decodable { var on: Bool }
    do {
      let answer: Answer = try await fetch { try await $0.get("/api/reports") }
      canReport = answer.on
    } catch let e as API.Failure where e.status == 404 {
      canReport = false
    } catch {}
  }

  func previewReport(_ what: String, about: ReportDraft.About?) async throws -> ReportDraft {
    try await fetch { try await $0.post("/api/reports/preview", Self.reportBody(what, about)) }
  }

  func sendReport(_ what: String, about: ReportDraft.About?) async throws {
    struct Sent: Decodable { var ok: Bool }
    let _: Sent = try await fetch { try await $0.post("/api/reports", Self.reportBody(what, about)) }
  }

  static func reportBody(_ what: String, _ about: ReportDraft.About?) -> [String: String] {
    var body = ["what": what]
    if let about { body["runId"] = about.runId }
    return body
  }
}

/** Tell Bubble AI's developer about a problem: what went wrong, all of what's sent, and Send. */
struct ReportSheet: View {
  @Environment(Store.self) private var store
  @Environment(\.dismiss) private var dismiss
  var about: ReportDraft.About?
  @State private var what = ""
  @State private var look = true
  @State private var draft: ReportDraft?
  /** why what's sent can't be shown */
  @State private var unseen: String?
  @State private var sent = false
  @State private var action = FormAction()

  /** what's sent of it: the hub takes 4000 characters, and the box below shows where it ends */
  private var words: String { String(decoding: what.trimmingCharacters(in: .whitespacesAndNewlines).utf16.prefix(4000), as: UTF16.self) }

  var body: some View {
    VStack(spacing: 0) {
      SheetHeader(title: sent ? "" : "Report a problem") { dismiss() }
        .overlay(alignment: .trailing) {
          if !sent {
            Button(action.busy ? "Sending…" : "Send") { action.run { try await store.sendReport(words, about: about); sent = true } }
              .buttonStyle(CardPill(tone: .primary)).disabled(action.busy || (words.isEmpty && about == nil)).accessibilityIdentifier("report-send")
              // the header's own insets
              .fixedSize().padding(.trailing, 18).padding(.top, 8)
          }
        }
      if sent {
        Text("Sent. Thank you.").font(.system(size: 20, weight: .semibold)).foregroundStyle(Palette.text)
          .frame(maxWidth: .infinity, maxHeight: .infinity)
          .accessibilityIdentifier("report-sent")
      } else {
        form
      }
    }
    .background(Palette.sheet.ignoresSafeArea()).presentationBackground(Palette.sheet).presentationCornerRadius(Corner.sheet)
    .task(id: words) {
      // not on every key
      if !words.isEmpty { try? await Task.sleep(for: .milliseconds(300)) }
      if Task.isCancelled { return }
      do {
        let read = try await store.previewReport(words, about: about)
        if !Task.isCancelled { draft = read; unseen = nil }
      } catch {
        if !Task.isCancelled { unseen = error.localizedDescription }
      }
    }
  }

  private var form: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 14) {
        PlainTextBox(placeholder: "What went wrong?", text: $what, font: .systemFont(ofSize: 16), lines: 5...10, identifier: "report-what")
          .padding(.horizontal, 15).padding(.vertical, 13)
          .background(Palette.card, in: RoundedRectangle(cornerRadius: Corner.card, style: .continuous))
          .overlay(RoundedRectangle(cornerRadius: Corner.card, style: .continuous).strokeBorder(Palette.cardBorder))
        if let about {
          HStack(spacing: 10) {
            Image(systemName: "exclamationmark.circle").font(.system(size: 14)).accessibilityHidden(true)
            Text(about.line()).font(.system(size: 14))
          }
          .foregroundStyle(Palette.muted).padding(.horizontal, 4).accessibilityElement(children: .combine).accessibilityIdentifier("report-about")
        }
        Button { look.toggle() } label: {
          Text(look ? "Hide what's sent" : "See what's sent").font(.system(size: 14)).foregroundStyle(Palette.muted)
            .padding(.horizontal, 4).frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain).accessibilityIdentifier("report-look")
        if look {
          Text(unseen ?? draft?.shown ?? " ").font(.system(size: 12, design: .monospaced)).lineSpacing(3).foregroundStyle(Palette.muted).textSelection(.enabled)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 15).padding(.vertical, 13).frame(maxWidth: .infinity, alignment: .leading)
            .background(Palette.card, in: RoundedRectangle(cornerRadius: Corner.card, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Corner.card, style: .continuous).strokeBorder(Palette.cardBorder))
            .accessibilityIdentifier("report-text")
        }
        if let warn = draft?.look, !warn.isEmpty {
          Text("Look it over first: it \(warn.joined(separator: ", and ")).").font(.system(size: 13)).foregroundStyle(Palette.statusNeedsText).padding(.horizontal, 4)
        }
        InlineError(error: action.error).padding(.horizontal, 4)
      }
      .padding(.horizontal, 18).padding(.top, 8).padding(.bottom, 24)
    }
    .scrollDismissesKeyboard(.interactively)
  }
}
