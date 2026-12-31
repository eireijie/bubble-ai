import CoreTransferable
import Foundation
import ImageIO
import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers

extension Store {
  /** Uploads a file for a message (or a task); the hub keeps it with the channel it's shared in. */
  func uploadFile(_ data: Data, name: String, mime: String?, channelId: String? = nil) async throws -> UploadedFile {
    try await upload(name: name, mime: mime, channelId: channelId) { session, request in
      var request = request
      request.httpBody = data
      return try await session.data(for: request)
    }
  }

  /** The request every upload sends (the file is the whole body) and what the hub answers. */
  private func upload(name: String, mime: String?, channelId: String?,
                      send: (URLSession, URLRequest) async throws -> (Data, URLResponse)) async throws -> UploadedFile {
    let api = try connection()
    let gen = session
    var request = URLRequest(url: api.base.appending(path: "/api/files"), timeoutInterval: 120)
    request.httpMethod = "POST"
    if let token = api.token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
    request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
    request.setValue(name.addingPercentEncoding(withAllowedCharacters: .alphanumerics), forHTTPHeaderField: "x-filename")
    request.setValue(mime ?? UTType(filenameExtension: (name as NSString).pathExtension)?.preferredMIMEType ?? "application/octet-stream", forHTTPHeaderField: "x-mime-type")
    if let channelId { request.setValue(channelId, forHTTPHeaderField: "x-channel-id") }
    let (body, response) = try await send(api.session, request)
    guard gen == session else { throw Stale() }
    if (response as? HTTPURLResponse)?.statusCode == 401 {
      authenticationExpired(generation: gen)
      throw API.AuthenticationExpired()
    }
    guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
      let error = (try? JSONDecoder().decode([String: String].self, from: body))?["error"]
      throw API.Failure(status: (response as? HTTPURLResponse)?.statusCode ?? 0, message: error ?? "Couldn't upload this file. Try again.")
    }
    guard gen == session else { throw Stale() }
    return try Wire.decoder.decode(UploadedFile.self, from: body)
  }

  /**
   * A shared file on this phone, fetched once with the session's token (file links need it, so
   * they can't just be opened in a browser). Kept in the caches folder under its id.
   */
  func localFile(_ id: String, name: String) async throws -> URL {
    let url = Self.keptAt(id, name: name)
    if FileManager.default.fileExists(atPath: url.path()) { return url }
    // a file is one long request, often over a slower path than chat (a relayed Tailscale link on
    // cellular, say): it gets the same allowance as an upload instead of the 30 seconds a chat call gets
    let data = try await fetch { try await $0.withTimeout(120).raw("GET", "/api/files/\(id)", body: Optional<Empty>.none) }
    try await Self.write(data, to: url)
    return url
  }

  /** Where a shared file is kept once it's on this phone. */
  nonisolated static func keptAt(_ id: String, name: String) -> URL {
    let safe = name.replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: ":", with: "_")
    return URL.cachesDirectory.appending(path: "files/\(id)", directoryHint: .isDirectory).appending(path: safe.isEmpty ? "file" : safe)
  }

  /** Keeps bytes this phone already has (a picture it just sent), so they aren't fetched back. Not keeping them costs only that. */
  func keepFile(_ data: Data, id: String, name: String) async {
    try? await Self.write(data, to: Self.keptAt(id, name: name))
  }

  /** a file can be a hundred megabytes: written away from the main thread */
  private nonisolated static func write(_ data: Data, to url: URL) async throws {
    try await Task.detached(priority: .userInitiated) {
      try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
      try data.write(to: url, options: .atomic)
    }.value
  }

  /** the hub takes files up to this size */
  nonisolated static let mostUploadBytes = 100 * 1024 * 1024

  /**
   * A picked file's contents, read away from the main thread: a long video, or one iCloud has to fetch first, takes
   * seconds. One too big for the hub isn't read at all: a few long videos in memory at once end the app.
   */
  nonisolated static func read(_ url: URL) async throws -> Data {
    try await Task.detached(priority: .userInitiated) {
      let scoped = url.startAccessingSecurityScopedResource()
      defer { if scoped { url.stopAccessingSecurityScopedResource() } }
      if let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize, size > mostUploadBytes {
        throw API.Failure(status: 413, message: "\(url.lastPathComponent) is too big to send. Files can be up to 100 MB.")
      }
      return try Data(contentsOf: url)
    }.value
  }

  /** A picked file, streamed from disk by URLSession, so a big one is never held in memory. */
  func uploadTaskFile(_ url: URL) async throws -> UploadedFile {
    let scoped = url.startAccessingSecurityScopedResource()
    // held until the upload has finished reading the file
    defer { if scoped { url.stopAccessingSecurityScopedResource() } }
    if let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize, size > Self.mostUploadBytes {
      throw API.Failure(status: 413, message: "\(url.lastPathComponent) is too big to send. Files can be up to 100 MB.")
    }
    return try await upload(name: url.lastPathComponent, mime: UTType(filenameExtension: url.pathExtension)?.preferredMIMEType, channelId: nil) { session, request in
      try await session.upload(for: request, fromFile: url)
    }
  }
}

/**
 * A video picked from the library, as a file rather than in memory: `loadTransferable(type: Data.self)` reads a
 * long one whole, however big it is.
 */
struct PickedMovie: Transferable {
  var url: URL

  static var transferRepresentation: some TransferRepresentation {
    FileRepresentation(importedContentType: .movie) { received in
      // the system's own copy is gone once this returns
      let copy = FileManager.default.temporaryDirectory.appending(path: "\(UUID().uuidString)-\(received.file.lastPathComponent)")
      try FileManager.default.copyItem(at: received.file, to: copy)
      return PickedMovie(url: copy)
    }
  }

  /** The video's contents, unless it's too big to send. */
  static func data(_ item: PhotosPickerItem) async throws -> Data? {
    guard let movie = try await item.loadTransferable(type: PickedMovie.self) else { return nil }
    defer { try? FileManager.default.removeItem(at: movie.url) }
    do { return try await Store.read(movie.url) }
    catch let e as API.Failure where e.status == 413 { throw API.Failure(status: 413, message: "That video is too big to send. Files can be up to 100 MB.") }
  }
}

extension UploadedFile {
  static func isImage(_ name: String) -> Bool {
    ["png", "jpg", "jpeg", "gif", "webp", "heic"].contains((name as NSString).pathExtension.lowercased())
  }
}

/**
 * Pictures decoded no bigger than they're shown, and away from the main thread: a 12-megapixel photo takes 48 MB
 * decoded whole, and long enough to stall a scroll.
 */
enum Picture {
  static func decode(_ url: URL, maxPixelSize: Int) -> UIImage? {
    CGImageSourceCreateWithURL(url as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary).flatMap { shrink($0, maxPixelSize) }
  }

  static func decode(_ data: Data, maxPixelSize: Int) -> UIImage? {
    CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary).flatMap { shrink($0, maxPixelSize) }
  }

  static func load(_ url: URL, maxPixelSize: Int) async -> UIImage? {
    await Task.detached(priority: .userInitiated) { decode(url, maxPixelSize: maxPixelSize) }.value
  }

  static func load(_ data: Data, maxPixelSize: Int) async -> UIImage? {
    await Task.detached(priority: .userInitiated) { decode(data, maxPixelSize: maxPixelSize) }.value
  }

  /** A picture with more pixels than this isn't opened: a small file can claim billions, and unpacking them ends the app. iPhone panoramas are under 100 million. */
  static let mostPixels = 150_000_000.0

  private static func shrink(_ source: CGImageSource, _ maxPixelSize: Int) -> UIImage? {
    let info = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
    let width = (info?[kCGImagePropertyPixelWidth] as? NSNumber)?.doubleValue ?? 0, height = (info?[kCGImagePropertyPixelHeight] as? NSNumber)?.doubleValue ?? 0
    guard width * height <= mostPixels else { return nil }
    return CGImageSourceCreateThumbnailAtIndex(source, 0, [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceShouldCacheImmediately: true,
      kCGImageSourceThumbnailMaxPixelSize: maxPixelSize,
    ] as CFDictionary).map { UIImage(cgImage: $0) }
  }
}

/** A picture from the web in a link card. AsyncImage would unpack it at full size, whatever that is. */
struct WebPicture: View {
  var url: URL
  @State private var image: UIImage?
  @MainActor private static let loaded: NSCache<NSURL, UIImage> = {
    let cache = NSCache<NSURL, UIImage>()
    cache.countLimit = 64
    return cache
  }()
  private static let mostBytes = 25 * 1024 * 1024

  var body: some View {
    Group {
      if let picture = image ?? Self.loaded.object(forKey: url as NSURL) { Image(uiImage: picture).resizable().scaledToFill() }
      else { Palette.hairline }
    }
    .task(id: url) {
      guard Self.loaded.object(forKey: url as NSURL) == nil, let (file, _) = try? await URLSession.shared.download(from: url) else { return }
      defer { try? FileManager.default.removeItem(at: file) }
      guard let size = try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize, size <= Self.mostBytes,
            let picture = await Picture.load(file, maxPixelSize: AttachmentThumbnail.maxPixelSize) else { return }
      Self.loaded.setObject(picture, forKey: url as NSURL)
      image = picture
    }
  }
}

@MainActor
enum AttachmentThumbnail {
  static let maxPixelSize = 780
  private static let cache: NSCache<NSURL, UIImage> = {
    let cache = NSCache<NSURL, UIImage>()
    cache.countLimit = 64
    cache.totalCostLimit = 24 * 1024 * 1024
    return cache
  }()

  static func image(at url: URL) async -> UIImage? {
    if let image = cache.object(forKey: url as NSURL) { return image }
    guard let image = await Picture.load(url, maxPixelSize: maxPixelSize) else { return nil }
    // asked for twice at once: both get the same picture
    if let first = cache.object(forKey: url as NSURL) { return first }
    cache.setObject(image, forKey: url as NSURL, cost: image.cgImage.map { $0.bytesPerRow * $0.height } ?? 0)
    return image
  }
}
