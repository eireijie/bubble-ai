import Foundation
import Security

/**
 * What a widget extension needs to talk to the hub: its address and the widget-only token (from
 * POST /api/widgets/token). Never the person's own sign-in: this one can only read the snapshot
 * and answer what it offers.
 */
struct WidgetCredential: Codable, Equatable, Sendable {
  var hub: URL
  var token: String
  /** which sign-in of the app it was made for, so a new one gets a new token */
  var signIn: String
}

/**
 * The credential in the Keychain, in an access group the app and the extension share. Info.plist
 * names the group under `BubbleKeychainGroup`; without it, or without the entitlement, the item is
 * the app's own (which is all today's builds need).
 */
struct WidgetKeychain: Sendable {
  var service = "ai.bubbleai.widgets"
  var accessGroup: String? = Bundle.main.object(forInfoDictionaryKey: "BubbleKeychainGroup") as? String
  /** the Keychain itself, swapped out in tests (an unsigned test build has none) */
  var add: @Sendable (CFDictionary) -> OSStatus = { SecItemAdd($0, nil) }
  var copy: @Sendable (CFDictionary, UnsafeMutablePointer<AnyObject?>) -> OSStatus = { SecItemCopyMatching($0, $1) }
  var delete: @Sendable (CFDictionary) -> OSStatus = { SecItemDelete($0) }

  private func query(_ group: String?) -> [String: Any] {
    var q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service]
    if let group { q[kSecAttrAccessGroup as String] = group }
    return q
  }

  /** `work` in the shared group, and in the app's own when this build isn't entitled to that. */
  private func inGroup(_ work: ([String: Any]) -> OSStatus) -> OSStatus {
    let status = work(query(accessGroup))
    return status == errSecMissingEntitlement && accessGroup != nil ? work(query(nil)) : status
  }

  func load() -> WidgetCredential? {
    var out: AnyObject?
    let status = inGroup { q in
      copy(q.merging([kSecReturnData as String: true]) { a, _ in a } as CFDictionary, &out)
    }
    guard status == errSecSuccess, let data = out as? Data else { return nil }
    return try? JSONDecoder().decode(WidgetCredential.self, from: data)
  }

  @discardableResult
  func save(_ credential: WidgetCredential) -> Bool {
    clear()
    guard let data = try? JSONEncoder().encode(credential) else { return false }
    return inGroup { q in
      // this phone only: never in a backup that could move it elsewhere
      add(q.merging([kSecValueData as String: data, kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]) { a, _ in a } as CFDictionary)
    } == errSecSuccess
  }

  func clear() { _ = inGroup { delete($0 as CFDictionary) } }
}
