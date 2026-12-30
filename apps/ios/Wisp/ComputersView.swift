import SwiftUI

// Small pieces of a computer's screen shared by several pages: the picture on a row or card, and the box
// for a screen's code. A computer's own page is ComputerPage.swift; the Computers tab is ComputersHome.swift.

/** The latest screen, refreshed every few seconds while it's visible. */
struct ScreenThumb: View {
  @Environment(Store.self) private var store
  var computer: Computer
  /** where each agent has a screen of its own, whose to show */
  var agentId: String? = nil
  var radius: CGFloat = 18
  @State private var image: UIImage?

  var body: some View {
    let live = image != nil && computer.status == "ready" && computer.code == nil
    ZStack {
      RoundedRectangle(cornerRadius: radius, style: .continuous).fill(Color(hex: 0x0D0D0F))
      if let image, live {
        Image(uiImage: image).resizable().scaledToFit()
      } else {
        Image(systemName: computer.code != nil ? "lock" : computer.status == "ready" ? "display" : "moon.zzz")
          .font(.system(size: radius > 14 ? 26 : 16))
          .foregroundStyle(Color.white.opacity(0.35))
      }
    }
    .aspectRatio(16 / 10, contentMode: .fit)
    .clipShape(RoundedRectangle(cornerRadius: radius, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: radius, style: .continuous).strokeBorder(Palette.hairline))
    .opacity(computer.isOnline ? 1 : 0.6)
    .task(id: "\(computer.id):\(computer.status):\(computer.code ?? ""):\(store.session)") {
      image = nil
      // a screen with a code opens only with it, from its own page
      guard store.canViewComputers, computer.status == "ready", computer.code == nil else { return }
      while !Task.isCancelled {
        do {
          let f = try await store.screen(computer, maxAge: 5000, agent: computer.screenOf(agentId))
          try Task.checkCancellation()
          image = UIImage(data: f.image)
        } catch {
          if Task.isCancelled { return }
          image = nil
        }
        do { try await Task.sleep(for: .seconds(5)) } catch { return }
      }
    }
  }
}

/** The box for a screen's code: six digits, or a password. Typed codes stay in memory only. */
struct ScreenCodeField: View {
  var kind: String
  @Binding var code: String
  var onSubmit: () -> Void = {}

  static func ready(_ kind: String?, _ code: String) -> Bool { kind == nil || (kind == "pin" ? code.count == 6 : !code.isEmpty) }

  var body: some View {
    RevealField(placeholder: kind == "pin" ? "6-digit PIN" : "Password", text: $code, label: "The screen's \(kind == "pin" ? "PIN" : "password")")
      .keyboardType(kind == "pin" ? .numberPad : .default)
      .textContentType(.oneTimeCode) // keeps iOS from offering to save it as a password
      .textInputAutocapitalization(.never)
      .autocorrectionDisabled()
      .submitLabel(.go)
      .onSubmit { if Self.ready(kind, code) { onSubmit() } }
      .onChange(of: code) { _, v in
        if kind == "pin" {
          let digits = String(v.filter(\.isNumber).prefix(6))
          if digits != v { code = digits }
        } else if v.count > 200 { code = String(v.prefix(200)) }
      }
      .padding(.horizontal, 14)
      .padding(.vertical, 11)
      .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color(.secondarySystemBackground)))
  }
}
