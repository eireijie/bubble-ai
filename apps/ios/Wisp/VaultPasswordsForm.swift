import SwiftUI

/**
 * One small form: the fewest fields for one job. What's typed lives only here: it's gone when the
 * sheet closes, is covered while the app is in the background, and is sent only in a request body.
 */
struct VaultFormSheet: View {
  @Environment(Store.self) private var store
  @Environment(\.dismiss) private var dismiss
  @Environment(\.scenePhase) private var scenePhase
  var model: VaultPasswordsModel
  var kind: VaultFormKind
  /** the new item's ref, after adding one */
  var added: (String) -> Void
  @State private var values: [String: String] = [:]
  @State private var errors: [String: String] = [:]
  @State private var failed: String?
  @State private var busy = false
  /** bumped on the way to the background, so a shown password is hidden again on return */
  @State private var hidden = 0

  var body: some View {
    KitPage(VaultLogic.title(kind), close: true, spacing: 16) {
      ForEach(VaultLogic.fields(kind)) { field in
        VStack(alignment: .leading, spacing: 6) {
          KitCard(inset: 16) { input(field) }
          if let bad = errors[field.key] { VaultError(bad) }
        }
      }
      if let failed { VaultError(failed) }
      KitPill(title: busy ? "Saving…" : saveWord, main: true, grow: true, height: 50) { submit() }
        .disabled(busy).accessibilityIdentifier("vault-save")
    }
    .onAppear { if values.isEmpty { values = Dictionary(uniqueKeysWithValues: VaultLogic.fields(kind).map { ($0.key, $0.initial) }) } }
    .onChange(of: scenePhase) { _, phase in if phase == .background { hidden += 1 } }
    .overlay { if scenePhase != .active { Palette.ground.ignoresSafeArea().accessibilityHidden(true) } }
    .interactiveDismissDisabled(busy)
  }

  private var saveWord: String {
    switch kind {
    case .login, .key, .note: "Add"
    case .edit, .code: "Save"
    }
  }

  private func input(_ field: VaultField) -> some View {
    let text = Binding(get: { values[field.key] ?? "" }, set: { values[field.key] = $0; errors[field.key] = nil })
    return VStack(alignment: .leading, spacing: 1) {
      Text(field.label).font(.system(size: 13.5)).foregroundStyle(Palette.faint).accessibilityHidden(true)
      Group {
        if field.secret {
          RevealField(placeholder: field.prompt, text: text, label: field.label, id: "vault-\(field.key)").id(hidden).textContentType(.oneTimeCode)
        } else if field.area {
          TextField(field.prompt, text: text, axis: .vertical).lineLimit(4...12).privacySensitive().accessibilityLabel(field.label).accessibilityIdentifier("vault-\(field.key)")
        } else {
          TextField(field.prompt, text: text).keyboardType(field.web ? .URL : .default).accessibilityLabel(field.label).accessibilityIdentifier("vault-\(field.key)")
        }
      }
      .font(.system(size: 16)).foregroundStyle(Palette.text)
      .textInputAutocapitalization(.never).autocorrectionDisabled()
      .frame(minHeight: 30)
    }
    .padding(.horizontal, 16).padding(.vertical, 8)
    .frame(maxWidth: .infinity, minHeight: 58, alignment: .leading)
  }

  private func submit() {
    guard !busy else { return }
    let result = VaultLogic.check(kind, values)
    errors = result.errors
    failed = nil
    guard let body = result.body else { return }
    if body.isEmpty { dismiss(); return }
    busy = true
    Task {
      do {
        var made: String?
        switch kind {
        case .login, .key, .note: made = try await store.vaultAdd(body)
        case .edit(let e), .code(let e): try await store.vaultChange(e.itemId, body)
        }
        await model.load(store)
        values = [:]
        dismiss()
        if let made { added("vault:\(made)") }
      } catch {
        // what was typed stays, to fix or send again
        failed = DriveLogic.problem(error, "save")
        busy = false
      }
    }
  }
}
