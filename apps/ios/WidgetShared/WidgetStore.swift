import Foundation

/** The last snapshot, as the hub sent it, and when it was last confirmed current. */
struct WidgetCache: Codable, Sendable, Equatable {
  var etag: String?
  /** the last time the hub answered, with a new snapshot or "unchanged" */
  var fetchedAt: Date
  var body: Data

  var snapshot: WidgetSnapshot? { try? JSONDecoder().decode(WidgetSnapshot.self, from: body) }
}

/**
 * The snapshot on disk, in the App Group container so the app and the widget extension read the same
 * one. Without the group (today's builds and signing) it is the app's own container.
 */
struct WidgetStore: Sendable {
  static let appGroup = "group.ai.bubbleai.ios"
  var directory: URL

  init(directory: URL) { self.directory = directory }

  init() {
    let group = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: Self.appGroup)
    let base = group ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    directory = base.appendingPathComponent("widgets", isDirectory: true)
  }

  private var file: URL { directory.appendingPathComponent("snapshot.json") }

  func load() -> WidgetCache? {
    guard let data = try? Data(contentsOf: file) else { return nil }
    return try? JSONDecoder().decode(WidgetCache.self, from: data)
  }

  func save(_ cache: WidgetCache) throws {
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    // readable by a Lock Screen widget once the phone has been unlocked after a restart
    try JSONEncoder().encode(cache).write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
  }

  /** Where a photo look's picture is kept (`/api/files/<id>`), so a widget draws it without asking. */
  func photoFile(_ photo: String) -> URL? {
    let name = photo.split(separator: "/").last.map(String.init) ?? ""
    guard !name.isEmpty, name.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_" || $0 == "-") }) else { return nil }
    return directory.appendingPathComponent("photo-\(name)")
  }

  /** The snapshot and the photos. */
  func clear() { try? FileManager.default.removeItem(at: directory) }
}
