import UIKit

/** Cutting a pick's pictures out of the picture of a screen: Pointing says which part and what to paint over, this draws it. */
enum PickPictures {
  /** The screen as `image` shows it now. `screen` is its size in the computer's own pixels, whatever the image's. */
  @MainActor static func snapshot(_ image: UIImage, screen: ScreenSize) -> PointingSnapshot {
    PointingSnapshot(cut: { rect, size, covers in
      guard rect.width > 0, rect.height > 0 else { return nil }
      let format = UIGraphicsImageRendererFormat()
      format.scale = 1
      format.opaque = true
      let sx = size.width / rect.width, sy = size.height / rect.height
      return UIGraphicsImageRenderer(size: CGSize(width: size.width, height: size.height), format: format).jpegData(withCompressionQuality: PointingGeometry.quality) { context in
        image.draw(in: CGRect(x: -rect.x * sx, y: -rect.y * sy, width: screen.width * sx, height: screen.height * sy))
        // private boxes: a plain dark box, drawn before anything is kept
        UIColor(white: 0.12, alpha: 1).setFill()
        for c in covers { context.fill(CGRect(x: c.x, y: c.y, width: c.width, height: c.height)) }
      }
    }, look: { look(at: $0, of: image, screen: screen) })
  }

  @MainActor private static func look(at rect: ScreenRect, of image: UIImage, screen: ScreenSize) -> [UInt8]? {
    let n = PointingSnapshot.cells
    guard rect.width > 0, rect.height > 0, let picture = image.cgImage else { return nil }
    var out = [UInt8](repeating: 0, count: n * n * 4)
    let drawn = out.withUnsafeMutableBytes { bytes in
      guard let context = CGContext(data: bytes.baseAddress, width: n, height: n, bitsPerComponent: 8, bytesPerRow: n * 4, space: CGColorSpaceCreateDeviceRGB(),
                                    bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return false }
      context.interpolationQuality = .high
      // its first row is the bottom one
      let sx = Double(n) / rect.width, sy = Double(n) / rect.height
      context.draw(picture, in: CGRect(x: -rect.x * sx, y: Double(n) + (rect.y - screen.height) * sy, width: screen.width * sx, height: screen.height * sy))
      return true
    }
    return drawn ? out : nil
  }
}
