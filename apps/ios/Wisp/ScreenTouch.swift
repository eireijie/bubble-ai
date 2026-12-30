import SwiftUI
import UIKit

/**
 * Fingers on a picture of an agent's computer. Two fingers always zoom and move the picture; what one does
 * depends on what's going on: watching, in control, or pointing at things. Clear, so it lies over the picture.
 */
struct ScreenTouch: UIViewRepresentable {
  enum Drag { case began(CGPoint), moved(from: CGPoint, to: CGPoint), ended(from: CGPoint, to: CGPoint), cancelled }

  var tap: (CGPoint) -> Void
  /** nil: a second quick tap is just another tap, and none waits to see if there is one */
  var doubleTap: ((CGPoint) -> Void)? = nil
  var hold: ((CGPoint) -> Void)? = nil
  /** one finger dragged; nil: it moves a zoomed picture */
  var drag: ((Drag) -> Void)? = nil
  /** the picture moves by this much and grows this many times, round this point */
  var zoom: (_ by: CGSize, _ scaled: CGFloat, _ at: CGPoint) -> Void

  func makeCoordinator() -> Hands { Hands(self) }

  func makeUIView(context: Context) -> UIView {
    let v = UIView()
    v.backgroundColor = .clear
    v.isMultipleTouchEnabled = true
    context.coordinator.attach(v)
    return v
  }

  func updateUIView(_ v: UIView, context: Context) { context.coordinator.now = self }

  @MainActor
  final class Hands: NSObject, UIGestureRecognizerDelegate {
    var now: ScreenTouch { didSet { twice.isEnabled = now.doubleTap != nil; long.isEnabled = now.hold != nil } }
    private let once = UITapGestureRecognizer(), twice = UITapGestureRecognizer(), long = UILongPressGestureRecognizer()
    private let one = UIPanGestureRecognizer(), two = UIPanGestureRecognizer(), pinch = UIPinchGestureRecognizer()
    private var from = CGPoint.zero

    init(_ touch: ScreenTouch) { now = touch }

    func attach(_ v: UIView) {
      once.addTarget(self, action: #selector(tapped)); twice.addTarget(self, action: #selector(tappedTwice)); long.addTarget(self, action: #selector(held))
      one.addTarget(self, action: #selector(dragged)); two.addTarget(self, action: #selector(movedByTwo)); pinch.addTarget(self, action: #selector(pinched))
      twice.numberOfTapsRequired = 2
      once.require(toFail: twice)
      one.maximumNumberOfTouches = 1
      two.minimumNumberOfTouches = 2
      for g in [once, twice, long, one, two, pinch] as [UIGestureRecognizer] { g.delegate = self; v.addGestureRecognizer(g) }
      let first = now
      now = first
    }

    func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
      (g === two && other === pinch) || (g === pinch && other === two)
    }

    @objc private func tapped(_ g: UITapGestureRecognizer) { now.tap(g.location(in: g.view)) }
    @objc private func tappedTwice(_ g: UITapGestureRecognizer) { now.doubleTap?(g.location(in: g.view)) }
    @objc private func held(_ g: UILongPressGestureRecognizer) { if g.state == .began { now.hold?(g.location(in: g.view)) } }

    @objc private func dragged(_ g: UIPanGestureRecognizer) {
      let at = g.location(in: g.view)
      guard let drag = now.drag else {
        let by = g.translation(in: g.view)
        g.setTranslation(.zero, in: g.view)
        if g.state == .changed { now.zoom(CGSize(width: by.x, height: by.y), 1, at) }
        return
      }
      switch g.state {
      case .began:
        // it's noticed a few points in: the drag began where the finger came down
        let by = g.translation(in: g.view)
        from = CGPoint(x: at.x - by.x, y: at.y - by.y)
        drag(.began(from))
        drag(.moved(from: from, to: at))
      case .changed: drag(.moved(from: from, to: at))
      case .ended: drag(.ended(from: from, to: at))
      default: drag(.cancelled)
      }
    }

    @objc private func movedByTwo(_ g: UIPanGestureRecognizer) {
      let by = g.translation(in: g.view)
      g.setTranslation(.zero, in: g.view)
      if g.state == .changed { now.zoom(CGSize(width: by.x, height: by.y), 1, g.location(in: g.view)) }
    }

    @objc private func pinched(_ g: UIPinchGestureRecognizer) {
      guard g.state == .changed, g.numberOfTouches > 1 else { return }
      now.zoom(.zero, g.scale, g.location(in: g.view))
      g.scale = 1
    }
  }
}
