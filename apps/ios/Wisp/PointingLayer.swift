import SwiftUI

/** What's picked on an agent's screen, drawn over its picture: a violet line round each thing, its number, and the one being dragged out. */
struct PointingMarks: View {
  var pointing: Pointing
  /** where the picture is in this view, and how big that screen is */
  var picture: CGRect
  var screen: ScreenSize

  var body: some View {
    ZStack(alignment: .topLeading) {
      ForEach(pointing.picks) { p in
        if let rect = p.rect {
          let r = PointingGeometry.onView(rect, picture: picture, screen: screen)
          outline(r)
          number(p, at: CGPoint(x: r.minX, y: r.minY))
        } else {
          // the computer is still being asked what's there
          number(p, at: PointingGeometry.onView(ScreenRect(x: p.at.x, y: p.at.y, width: 0, height: 0), picture: picture, screen: screen).origin)
        }
      }
      if let drag = pointing.drag { outline(PointingGeometry.onView(drag, picture: picture, screen: screen)) }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
  }

  private func outline(_ r: CGRect) -> some View {
    RoundedRectangle(cornerRadius: 6, style: .continuous).strokeBorder(Palette.pick, lineWidth: 2)
      .frame(width: max(12, r.width + 4), height: max(12, r.height + 4)).position(x: r.midX, y: r.midY).allowsHitTesting(false)
  }

  /** On its corner, kept on the picture; a tap takes it off. */
  private func number(_ p: Pointing.Mark, at: CGPoint) -> some View {
    let x = min(max(at.x, picture.minX + 11), picture.maxX - 11), y = min(max(at.y, picture.minY + 11), picture.maxY - 11)
    let label = p.name.isEmpty ? "Take off \(p.n)" : "Take off \(p.n), \(p.name)"
    return Button { pointing.remove(p.id) } label: {
      PickNumber(n: p.n, size: 22, ringed: true).frame(width: 44, height: 44).contentShape(Circle())
    }
    .buttonStyle(.plain)
    .position(x: x, y: y)
    .accessibilityLabel(label)
  }
}

/** The pill over the picture while pointing: what to do or what just couldn't be, Done, and a way out. */
struct PointingPill: View {
  var pointing: Pointing

  static func words(_ said: String) -> String { said == Pointing.privateWords || said == Pointing.fullWords ? said : Pointing.hint }

  var body: some View {
    HStack(spacing: 8) {
      Text(Self.words(pointing.said)).font(.system(size: 14, weight: .medium)).foregroundStyle(.white).lineLimit(1)
      if !pointing.picks.isEmpty {
        Button { pointing.finish() } label: {
          Text(pointing.finishing ? "One moment…" : "Done").font(.system(size: 14, weight: .semibold)).foregroundStyle(.black)
            .padding(.horizontal, 14).frame(height: 30).background(Capsule().fill(.white)).frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain).disabled(pointing.finishing).accessibilityIdentifier("pointing-done")
      }
      Button { pointing.cancel() } label: {
        Image(systemName: "xmark").font(.system(size: 13, weight: .semibold)).foregroundStyle(.white).frame(width: 36, height: 44).contentShape(Rectangle())
      }
      .buttonStyle(.plain).accessibilityLabel("Stop pointing").accessibilityIdentifier("pointing-cancel")
    }
    .padding(.leading, 16).padding(.trailing, 4)
    .background(Capsule().fill(Color(hex: 0x141416).opacity(0.92)))
    .overlay(Capsule().strokeBorder(Color.white.opacity(0.14)))
    .onChange(of: pointing.said) { _, said in if !said.isEmpty { AccessibilityNotification.Announcement(said).post() } }
  }
}
