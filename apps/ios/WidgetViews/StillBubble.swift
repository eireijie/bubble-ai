import ImageIO
import SwiftUI
import WidgetKit

/** The widgets' colours: the app's own tokens, with a plain card behind them. */
enum WidgetColors {
  static let background = Color(light: 0xFFFFFF, dark: 0x1F1F1F)
  static let working = Palette.statusWorkingText
  static let needs = Palette.statusNeedsText
  static let ring = Palette.statusNeeds
  static let track = Color(light: 0xE2E2EA, dark: 0x3A3A3A)
  /** the main answer: white on dark, black on light */
  static let primary = Color(light: 0x0D0D0F, dark: 0xFFFFFF)
  static let primaryInk = Color(light: 0xFFFFFF, dark: 0x111111)
}

private struct WidgetMonoKey: EnvironmentKey { static let defaultValue: Bool? = nil }

extension EnvironmentValues {
  /** forces the one-colour drawing (tests, which can't set the rendering mode) */
  var widgetMonoOverride: Bool? {
    get { self[WidgetMonoKey.self] }
    set { self[WidgetMonoKey.self] = newValue }
  }
}

/**
 * Tinted, clear and Lock Screen styles keep only each pixel's opacity, so colour can't carry anything:
 * what draws there has to read by its alpha alone.
 */
@propertyWrapper
struct OneColour: DynamicProperty {
  @Environment(\.widgetRenderingMode) private var mode
  @Environment(\.widgetMonoOverride) private var forced
  var wrappedValue: Bool { forced ?? (mode != .fullColor) }
}

/**
 * An agent's bubble, standing still: the app's own glass and eyes in their resting pose, or the
 * agent's photo. Drawn once, so a widget stays far inside the extension's memory limit.
 */
struct StillBubble: View {
  var look: WidgetLook
  var seed: String
  var size: CGFloat
  /** where the photo of a photo look is kept (WidgetStore.photoFile) */
  var photo: URL? = nil
  @Environment(\.colorScheme) private var scheme
  @OneColour private var oneColour

  var body: some View {
    Group {
      if look.photo != nil, let image = photo.flatMap({ Self.thumbnail($0, pixels: size * 3) }) {
        Image(uiImage: image).resizable().widgetAccentedRenderingMode(.desaturated).scaledToFill()
          .frame(width: size, height: size).clipShape(Circle())
      } else {
        Canvas { ctx, _ in draw(ctx) }.frame(width: size, height: size)
      }
    }
    .accessibilityHidden(true)
  }

  /** a small decode: a full photo would cost more memory than the rest of the widget */
  static func thumbnail(_ file: URL, pixels: CGFloat) -> UIImage? {
    guard let source = CGImageSourceCreateWithURL(file as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary),
      let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceThumbnailMaxPixelSize: Int(pixels), kCGImageSourceCreateThumbnailWithTransform: true] as CFDictionary)
    else { return nil }
    return UIImage(cgImage: image)
  }

  private func draw(_ ctx: GraphicsContext) {
    let form = BubbleForm(named: look.bubble)
    let color = BubbleColors.color([look.color, look.color2], seed: seed)
    let dark = scheme == .dark
    let face = BubbleMath.glassFor(yaw: BubblePose.rest.yaw, pitch: BubblePose.rest.pitch)
    for part in form.parts {
      if oneColour {
        let box = CGRect(x: part.rect.minX * size, y: part.rect.minY * size, width: part.rect.width * size, height: part.rect.height * size).insetBy(dx: 1, dy: 1)
        var local = ctx
        if part.rotation != 0 {
          local.translateBy(x: box.midX, y: box.midY)
          local.rotate(by: .degrees(part.rotation))
          local.translateBy(x: -box.midX, y: -box.midY)
        }
        let outline = BubbleForm.path(box, part.radii)
        local.fill(outline, with: .color(.white.opacity(0.2)))
        local.stroke(outline, with: .color(.white.opacity(0.85)), lineWidth: max(1.2, size * 0.04))
      } else {
        BubbleGlass(shape: form, color: color, size: size, dark: dark).draw(part, ctx, face: face)
      }
    }
    // eyes as picked for the bubble (WidgetLook.parts), else plain
    let worn = look.parts == true ? look.eyes : nil
    let mode: BubbleEyes.Mode = worn == "happy" ? .happy : worn == "wink" ? .wink : .open
    var eyes = ctx
    var clip = Path()
    clip.addLines(BubbleRim.eyeClip(form, size, spin: 0).map { CGPoint(x: $0.x * size, y: $0.y * size) })
    clip.closeSubpath()
    eyes.clip(to: clip)
    let ink: Color = oneColour ? .white : Color(hex: dark ? "#141414" : "#1c1c1c")
    for outline in BubbleRim.placed(form, size, .rest, mode: mode) {
      guard let outline else { continue }
      var p = Path()
      p.addLines(outline.map { CGPoint(x: $0.x * size, y: $0.y * size) })
      p.closeSubpath()
      eyes.fill(p, with: .color(ink))
    }
  }
}
