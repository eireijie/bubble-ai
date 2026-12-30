import Foundation

/** Sending what was pointed at: its pictures go up first, and come back down when the message doesn't go (the web's pickStore.ts). */
extension Store {
  /**
   * Up go the pictures, for the chat they'll be in. Answers with the picks as the message has them; if one doesn't go
   * up, the ones that did are taken back. The box's own picks never hold the files' ids, so another try starts clean.
   */
  func uploadPicks(_ picks: [DraftPick], channelId: String) async throws -> [ScreenPick] {
    guard !picks.isEmpty else { return [] }
    // side by side, and all of them finish before any are taken back
    let going = picks.map { p in
      Task { () -> (pick: ScreenPick, went: [String], failed: (any Error)?) in
        var pick = p.pick
        var went: [String] = []
        func up(_ data: Data, _ name: String) async throws -> String {
          let file = try await uploadFile(data, name: name, mime: "image/jpeg", channelId: channelId)
          went.append(file.id)
          // the message shows it at once, from the bytes already here
          _ = await PickImages.decoded(file.id, data, AttachmentThumbnail.maxPixelSize)
          await keepFile(data, id: file.id, name: file.name)
          return file.id
        }
        do {
          if let image = p.image { pick.fileId = try await up(image, PickText.pictureName(p.name)) }
          if let around = p.around { pick.aroundFileId = try await up(around, PickText.pictureName(p.name, suffix: " (around)")) }
          return (pick, went, nil)
        } catch {
          return (pick, went, error)
        }
      }
    }
    var results: [(pick: ScreenPick, went: [String], failed: (any Error)?)] = []
    for upload in going { results.append(await upload.value) }
    if let failed = results.compactMap(\.failed).first {
      takeBack(results.flatMap(\.went))
      if failed is Stale || failed is API.AuthenticationExpired { throw failed }
      throw API.Failure(status: 0, message: "A picture didn't upload.")
    }
    return results.map(\.pick)
  }

  /** Pictures of a message that didn't go: off the server again, without waiting. A file a message did use stays there. */
  func takeBack(_ ids: [String]) {
    for id in ids {
      // nor does it stay on this phone
      try? FileManager.default.removeItem(at: Self.keptAt(id, name: "file").deletingLastPathComponent())
      Task { _ = try? await fetch { try await $0.delete("/api/files/\(id)") } }
    }
  }

  func takeBack(_ picks: [ScreenPick]) { takeBack(picks.flatMap { [$0.fileId, $0.aroundFileId].compactMap { $0 } }) }

  /** `startSession` opened by what was pointed at as well. */
  func startSession(with agentId: String, text: String, fileIds: [String], picks: [DraftPick], channelId: String) async throws -> ThreadRef {
    if picks.isEmpty { return try await startSession(with: agentId, text: text, fileIds: fileIds) }
    struct Body: Encodable { var text: String; var fileIds: [String]; var picks: [ScreenPick] }
    struct Started: Decodable { var channelId: String; var threadId: String; var message: Message }
    let pointed = try await uploadPicks(picks, channelId: channelId)
    do {
      let s: Started = try await fetch { try await $0.post("/api/agents/\(agentId)/sessions", Body(text: text, fileIds: fileIds, picks: pointed)) }
      roots[s.threadId] = s.message
      return ThreadRef(channelId: s.channelId, rootId: s.threadId)
    } catch {
      takeBack(pointed)
      throw error
    }
  }
}
