import SwiftUI

/**
 * "Full access to MacBook Air": an agent asks for any file and any command on the computer it runs on.
 * The phone can only say no: a yes is a click in Bubble AI at that computer, so a phone someone else
 * holds, or a stolen sign-in, can't give it. A cloud server has nobody at it, so its owner answers here.
 */
struct FullAccessContent: View {
  @Environment(Store.self) private var store
  var approval: Approval
  var request: Approval.FullAccess
  @State private var busy = false
  @State private var error: String?

  /** What an answered card says. */
  static func settled(_ status: String, until: String?) -> String {
    status != "approved" ? "Not now" : until == "job" ? "Allowed for this job" : "Allowed until it's turned off"
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: 12) {
        Image(systemName: "laptopcomputer").font(.system(size: 19)).accessibilityHidden(true)
        VStack(alignment: .leading, spacing: 1) {
          Text("Full access to \(request.deviceName)").font(.system(size: 15, weight: .semibold))
          if !approval.details.isEmpty { Text(approval.details).font(.system(size: 13)).foregroundStyle(Palette.muted) }
        }
        .fixedSize(horizontal: false, vertical: true)
      }
      if approval.status != "pending" {
        Label(Self.settled(approval.status, until: request.until), systemImage: approval.status == "approved" ? "checkmark" : "xmark")
          .font(.system(size: 13)).foregroundStyle(Palette.muted).padding(.top, 12)
      } else {
        VStack(alignment: .leading, spacing: 6) {
          Text("Can open and change any file")
          Text("Can run any command")
        }
        .font(.system(size: 13)).foregroundStyle(Palette.statusNeedsText).padding(.top, 14)
        if request.ownerId != store.me?.id {
          Text("Waiting for \(store.members.first { $0.id == request.ownerId }?.name ?? "its owner").")
            .font(.system(size: 13)).foregroundStyle(Palette.muted).padding(.top, 16)
        } else if request.anywhere == true {
          HStack(spacing: 10) {
            Button("Allow") { answer(true) }.buttonStyle(CardButtonStyle(prominent: true)).accessibilityIdentifier("full-access-allow")
            Button("Not now") { answer(false) }.buttonStyle(CardButtonStyle()).accessibilityIdentifier("full-access-not-now")
          }
          .disabled(busy).padding(.top, 16)
        } else {
          Text("Say yes at your \(request.deviceName)").font(.system(size: 14, weight: .semibold)).padding(.top, 16)
          Button("Not now") { answer(false) }.buttonStyle(CardButtonStyle()).disabled(busy).padding(.top, 12).accessibilityIdentifier("full-access-not-now")
        }
      }
      if let error { Text(error).font(.caption).foregroundStyle(Palette.red).padding(.top, 8) }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .contain)
  }

  private func answer(_ yes: Bool) {
    busy = true
    error = nil
    Task {
      do { try await store.decide(approval, approve: yes) } catch { self.error = error.localizedDescription }
      busy = false
    }
  }
}

/** The card itself, as it stands in a chat and in the list of what needs you. */
struct FullAccessCard: View {
  var approval: Approval
  var request: Approval.FullAccess
  var wide = false

  var body: some View {
    FullAccessContent(approval: approval, request: request)
      .padding(18)
      .frame(maxWidth: wide ? .infinity : 340, alignment: .leading)
      .background(Palette.card, in: RoundedRectangle(cornerRadius: Corner.card, style: .continuous))
      .overlay(RoundedRectangle(cornerRadius: Corner.card, style: .continuous).strokeBorder(Palette.cardBorder))
  }
}
