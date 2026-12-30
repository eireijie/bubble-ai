import SwiftUI
import UIKit

extension Palette {
  /** the violet of what was pointed at: its numbers, everywhere */
  static let pick = Color(light: 0x7D59DD, dark: 0x7D59DD)
}

/** A pick's number on its violet disc. */
struct PickNumber: View {
  var n: Int
  var size: CGFloat = 16
  var ringed = false

  var body: some View {
    Text("\(n)").font(.system(size: size * 0.66, weight: .bold)).monospacedDigit().foregroundStyle(.white)
      .frame(width: size, height: size).background(Circle().fill(Palette.pick))
      .overlay { if ringed { Circle().strokeBorder(.white, lineWidth: 1.5).padding(-1.5) } }
  }
}

/** A pick's picture: the bytes still here while it waits in a box, else the server's copy (kept like any shared file). */
struct PickPicture<Content: View>: View {
  @Environment(Store.self) private var store
  var pick: ScreenPick
  var data: Data? = nil
  /** what its file is called in the message */
  var fileName: String? = nil
  var longest = AttachmentThumbnail.maxPixelSize
  @ViewBuilder var content: (_ image: UIImage?, _ failed: Bool) -> Content
  @State private var fetched: UIImage?
  @State private var failed = false

  var body: some View {
    content(data.flatMap { PickImages.decoded("\(pick.id)-\($0.count)", $0, longest) } ?? pick.fileId.flatMap { PickImages.kept($0, longest) } ?? fetched, failed)
      .task(id: pick.fileId) {
        guard data == nil, let id = pick.fileId, PickImages.kept(id, longest) == nil else { return }
        let url = try? await store.localFile(id, name: fileName ?? PickText.pictureName(pick.name))
        var image: UIImage?
        if let url { image = await Picture.load(url, maxPixelSize: longest) }
        if Task.isCancelled { return }
        if let image { PickImages.keep(image, id, longest) }
        fetched = image
        failed = image == nil
      }
  }
}

/**
 * Pictures of picks already decoded: a chip isn't decoded again on every redraw, and a message just sent shows
 * its pictures at once, from the bytes that were here (the web's keepSent).
 */
@MainActor enum PickImages {
  private static let cache: NSCache<NSString, UIImage> = {
    let c = NSCache<NSString, UIImage>()
    c.countLimit = 48
    return c
  }()

  static func kept(_ id: String, _ longest: Int) -> UIImage? { cache.object(forKey: "\(id)@\(longest)" as NSString) }
  static func keep(_ image: UIImage, _ id: String, _ longest: Int) { cache.setObject(image, forKey: "\(id)@\(longest)" as NSString) }

  static func decoded(_ id: String, _ data: Data, _ longest: Int) -> UIImage? {
    if let image = kept(id, longest) { return image }
    guard let image = Picture.decode(data, maxPixelSize: longest) else { return nil }
    keep(image, id, longest)
    return image
  }
}

/** Which picks are open large, and where it starts. */
struct PickViewing: Identifiable {
  var id = UUID()
  var items: [PickViewer.Item]
  var start: Int
}

/**
 * What was pointed at, opened large over the chat (from a chip in the message box, or a sent message), with its
 * number and name under it; a swipe goes between them (the web's PickViewer.tsx).
 */
struct PickViewer: View {
  struct Item: Identifiable {
    var pick: ScreenPick
    var data: Data? = nil
    var fileName: String? = nil
    var id: String { pick.id }
  }

  var items: [Item]
  @State private var at: Int
  /** the picture on screen, for Download */
  @State private var shown: [String: UIImage] = [:]
  @State private var sharing = false
  @Environment(\.dismiss) private var dismiss

  init(items: [Item], start: Int) {
    self.items = items
    _at = State(initialValue: max(0, min(items.count - 1, start)))
  }

  private var item: Item? { items.indices.contains(at) ? items[at] : nil }

  var body: some View {
    VStack(spacing: 12) {
      HStack(spacing: 10) {
        Spacer()
        if let item, shown[item.id] != nil {
          PickViewerButton(symbol: "square.and.arrow.down", label: "Download") { sharing = true }
        }
        PickViewerButton(symbol: "xmark", label: "Close") { dismiss() }
      }
      .padding(.horizontal, 16)
      TabView(selection: $at) {
        ForEach(Array(items.enumerated()), id: \.element.id) { i, item in
          PickPage(item: item) { shown[item.id] = $0 }.tag(i)
        }
      }
      .tabViewStyle(.page(indexDisplayMode: .never))
      if let item {
        PickCaption(pick: item.pick, many: items.count > 1,
                    previous: at > 0 ? { at -= 1 } : nil, next: at < items.count - 1 ? { at += 1 } : nil)
      }
    }
    .padding(.vertical, 8)
    .presentationBackground(.black.opacity(0.85))
    .environment(\.colorScheme, .dark)
    .accessibilityAddTraits(.isModal)
    .accessibilityAction(.escape) { dismiss() }
    .sheet(isPresented: $sharing) {
      if let item, let image = shown[item.id] { PickShare(image: image).presentationDetents([.medium, .large]) }
    }
  }
}

/** One of them, large: its picture, or (without one) the words it holds. */
private struct PickPage: View {
  var item: PickViewer.Item
  var loaded: (UIImage) -> Void

  var body: some View {
    PickPicture(pick: item.pick, data: item.data, fileName: item.fileName, longest: Int(PointingGeometry.longest)) { image, failed in
      Group {
        if let image {
          Image(uiImage: image).resizable().scaledToFit()
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
            .accessibilityLabel(item.pick.name)
            .onAppear { loaded(image) }
        } else if failed {
          PickWords(app: nil, words: "Couldn't open this picture.")
        } else if item.data == nil && item.pick.fileId != nil {
          ProgressView().accessibilityLabel("Opening the picture")
        } else {
          PickWords(app: item.pick.app?.name, words: PickWords.held(item.pick))
        }
      }
      .padding(.horizontal, 16)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
  }
}

/** A pick without a picture: the words it holds. */
struct PickWords: View {
  var app: String?
  var words: String

  static func held(_ p: ScreenPick) -> String { [p.text, p.element?.value, p.element?.name].compactMap { $0 }.first { !$0.isEmpty } ?? p.name }

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      if let app, !app.isEmpty { Text(app).font(.system(size: 13)).foregroundStyle(Palette.muted) }
      Text(words).font(.system(size: 15)).foregroundStyle(Palette.text).lineLimit(20)
    }
    .padding(16)
    .background(Palette.card, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
  }
}

/** The number and name under a picture, what app and computer it was on, and the way to the others. */
struct PickCaption: View {
  var pick: ScreenPick
  var many: Bool
  var previous: (() -> Void)?
  var next: (() -> Void)?

  var body: some View {
    HStack(spacing: 8) {
      if many { PickViewerButton(symbol: "chevron.left", label: "Previous", action: previous ?? {}).disabled(previous == nil).opacity(previous == nil ? 0.35 : 1) }
      VStack(spacing: 2) {
        HStack(spacing: 8) {
          PickNumber(n: pick.n, size: 22, ringed: true)
          Text(pick.name).font(.system(size: 15, weight: .semibold)).foregroundStyle(.white).lineLimit(1)
        }
        if !pick.place.isEmpty { Text(pick.place).font(.system(size: 13)).foregroundStyle(.white.opacity(0.7)).lineLimit(1) }
      }
      .frame(maxWidth: .infinity)
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(["\(pick.n), \(pick.name)", pick.place].filter { !$0.isEmpty }.joined(separator: ", "))
      if many { PickViewerButton(symbol: "chevron.right", label: "Next", action: next ?? {}).disabled(next == nil).opacity(next == nil ? 0.35 : 1) }
    }
    .padding(.horizontal, 16)
  }
}

/** Solid, so nothing under the dim shows through. */
struct PickViewerButton: View {
  var symbol: String
  var label: String
  var action: () -> Void

  var body: some View {
    Button(action: action) {
      Image(systemName: symbol).font(.system(size: 16, weight: .semibold)).foregroundStyle(.white)
        .frame(width: 44, height: 44)
        .background(Circle().fill(Color(white: 0.2)).overlay(Circle().strokeBorder(.white.opacity(0.16))))
    }
    .buttonStyle(.press)
    .accessibilityLabel(label)
  }
}

/** The system's share sheet for a picture. "Save Image" is left out: the app has no leave to write to Photos, and choosing it would end the app. */
private struct PickShare: UIViewControllerRepresentable {
  var image: UIImage
  func makeUIViewController(context: Context) -> UIActivityViewController {
    let sheet = UIActivityViewController(activityItems: [image], applicationActivities: nil)
    sheet.excludedActivityTypes = [.saveToCameraRoll]
    return sheet
  }
  func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
