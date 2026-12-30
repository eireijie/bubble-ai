import SwiftUI

/** Step pictures already read, so a redrawn row doesn't fetch and unpack its picture again. */
@MainActor enum TaughtPictures {
  private static let cache: NSCache<NSString, UIImage> = {
    let c = NSCache<NSString, UIImage>()
    c.countLimit = 60
    return c
  }()

  static func kept(_ id: String) -> UIImage? { cache.object(forKey: id as NSString) }
  static func keep(_ image: UIImage, _ id: String) { cache.setObject(image, forKey: id as NSString) }
}

/** The small picture of where a step was done: the part round it with a mark. A tap shows it large. */
struct TaughtStepPicture: View {
  static let size = CGSize(width: 72, height: 45)

  @Environment(Store.self) private var store
  var step: TaughtStep
  /** the step's words, for VoiceOver and over the large picture */
  var label: String
  @State private var fetched: UIImage?
  @State private var large = false

  private var image: UIImage? { step.imageFileId.flatMap(TaughtPictures.kept) ?? fetched }

  var body: some View {
    Button { large = true } label: {
      let crop = image.map { TaughtViewRules.crop(natural: $0.size, box: Self.size, part: step.on?.part) }
      Palette.separator.opacity(0.5)
        .frame(width: Self.size.width, height: Self.size.height)
        .overlay(alignment: .topLeading) {
          if let image, let crop { Image(uiImage: image).resizable().frame(width: crop.size.width, height: crop.size.height).offset(x: crop.origin.x, y: crop.origin.y) }
        }
        .overlay { if let mark = crop?.mark { TaughtTapMark().position(mark) } }
      .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
      .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).strokeBorder(Palette.cardBorder))
      .contentShape(Rectangle().inset(by: -4))
    }
    .buttonStyle(.plain)
    .disabled(image == nil)
    .accessibilityLabel("Show the picture of \(label)")
    .task(id: step.imageFileId) {
      guard let id = step.imageFileId, TaughtPictures.kept(id) == nil, let url = try? await store.localFile(id, name: "step.jpg"), let picture = await Picture.load(url, maxPixelSize: 1600) else { return }
      TaughtPictures.keep(picture, id)
      fetched = picture
    }
    .fullScreenCover(isPresented: $large) {
      if let image { TaughtLargePicture(image: image, part: step.on?.part, label: label) }
    }
  }
}

/** The dot where something was tapped or clicked. */
struct TaughtTapMark: View {
  var size: CGFloat = 9
  var body: some View {
    Circle().fill(Palette.accent).frame(width: size, height: size).overlay(Circle().strokeBorder(.white, lineWidth: 1.5)).accessibilityHidden(true)
  }
}

struct TaughtLargePicture: View {
  @Environment(\.dismiss) private var dismiss
  var image: UIImage
  var part: ScreenRect?
  var label: String

  var body: some View {
    VStack(spacing: 12) {
      HStack {
        Spacer()
        CircleButton(symbol: "xmark", label: "Close") { dismiss() }
      }
      Spacer(minLength: 0)
      Image(uiImage: image).resizable().scaledToFit()
        .overlay {
          if let part {
            GeometryReader { geo in TaughtTapMark(size: 16).position(x: (part.x + part.width / 2) * geo.size.width, y: (part.y + part.height / 2) * geo.size.height) }
          }
        }
        .accessibilityLabel("The screen at \(label)")
      Text(label).font(.system(size: 15)).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
      Spacer(minLength: 0)
    }
    .padding(16)
    .background(Color.black.ignoresSafeArea())
    .environment(\.colorScheme, .dark)
  }
}
