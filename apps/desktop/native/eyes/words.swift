// The words in a picture, read on this Mac by Vision. Reading fast is ready at once. The better (accurate)
// reader has to be prepared by macOS first, once, which takes about a minute or much longer on a busy Mac,
// and every read in the process doing it waits until it's done. So a second copy of this program prepares
// it, and reads stay fast until then.
import CoreGraphics
import CoreText
import Foundation
import Vision

/// A line as read: where it is on the screen and how sure the reader is of it, 0 to 1.
struct Word { let text: String; let frame: CGRect; let sure: Float }

private let reader = Locked((asked: false, ready: false))

/// The accurate reader is ready: until then reads are fast and a little less exact.
func wordsReady() -> Bool { reader.now.ready }

/// Gets the accurate reader ready, once, behind everything else, however long that takes. Nothing ever waits for
/// it: it runs in another program, on a thread of its own here, and reads are fast ones until it's done.
func warmWords() {
  let first = reader.with { r -> Bool in
    defer { r.asked = true }
    return !r.asked
  }
  guard first else { return }
  let thread = Thread {
    // the copy does the slow part, then one read here loads what it made, in well under a second
    var said = preparedByCopy()
    // one from before is still at it: asked again now and then, so none are left waiting for each other
    while said == .already { Thread.sleep(forTimeInterval: 60); said = preparedByCopy() }
    autoreleasepool {
      guard said == .done, let picture = sample(), (try? recognize(picture, of: .zero, accurate: true)) != nil else { return }
      reader.with { $0.ready = true }
    }
  }
  thread.qualityOfService = .background
  thread.start()
}

private let prepareFlag = "--prepare-words"

/// This program's own file. Not Bundle.main's: inside Bubble AI.app that may be the app itself.
private func ownFile() -> URL? {
  var size: UInt32 = 0
  _ = _NSGetExecutablePath(nil, &size)
  var path = [CChar](repeating: 0, count: Int(size))
  return _NSGetExecutablePath(&path, &size) == 0 ? URL(fileURLWithPath: String(cString: path)) : nil
}

private enum Prepared { case done, already, failed }
/// How the copy says that another one is already preparing it.
private let alreadyGoing: Int32 = 3

private func preparedByCopy() -> Prepared {
  let p = Process(), said = Pipe()
  p.executableURL = ownFile()
  p.arguments = [prepareFlag]
  p.standardInput = FileHandle.nullDevice
  p.standardOutput = said
  p.standardError = FileHandle.nullDevice
  p.qualityOfService = .background
  guard (try? p.run()) != nil else { return .failed }
  let out = said.fileHandleForReading.readDataToEndOfFile()
  p.waitUntilExit()
  if p.terminationReason == .exit && p.terminationStatus == alreadyGoing { return .already }
  return p.terminationStatus == 0 && out == Data("prepared\n".utf8) ? .done : .failed
}

/// What that second copy does: main.swift calls this first of all when it's started with --prepare-words.
func prepareWordsIfAsked() {
  guard CommandLine.arguments.contains(prepareFlag) else { return }
  // This one goes on after Bubble AI quits, so opening it again could start a second beside it. Only one works at a
  // time and none wait for it: on a busy Mac that could be hours, with one more after every restart.
  let lock = open(NSTemporaryDirectory() + "bubble-eyes-words.lock", O_CREAT | O_RDWR | O_CLOEXEC, 0o600)
  if lock >= 0 && flock(lock, LOCK_EX | LOCK_NB) != 0 && errno == EWOULDBLOCK { exit(alreadyGoing) }
  guard let picture = sample(), (try? recognize(picture, of: .zero, accurate: true)) != nil else { exit(1) }
  FileHandle.standardOutput.write(Data("prepared\n".utf8))
  exit(0)
}

/// A little picture with words in it, to read once.
private func sample() -> CGImage? {
  guard let ctx = CGContext(data: nil, width: 480, height: 80, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue),
    let font = CTFontCreateUIFontForLanguage(.system, 22, nil) else { return nil }
  ctx.setFillColor(CGColor(gray: 1, alpha: 1))
  ctx.fill(CGRect(x: 0, y: 0, width: 480, height: 80))
  ctx.textPosition = CGPoint(x: 12, y: 30)
  CTLineDraw(CTLineCreateWithAttributedString(NSAttributedString(string: "Invoice INV-2048 total 1,284.50", attributes: [NSAttributedString.Key(kCTFontAttributeName as String): font])), ctx)
  return ctx.makeImage()
}

private func recognize(_ image: CGImage, of rect: CGRect, accurate: Bool) throws -> [Word] {
  let request = VNRecognizeTextRequest()
  request.recognitionLevel = accurate ? .accurate : .fast
  // numbers, codes, paths and error messages go as written: correcting them into words would invent what isn't there
  request.usesLanguageCorrection = false
  if #available(macOS 13.0, *) { request.automaticallyDetectsLanguage = true }
  try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
  let found = (request.results ?? []).compactMap { r in r.topCandidates(1).first.map { Word(text: $0.string, frame: onScreen(r.boundingBox, of: rect), sure: $0.confidence) } }
  return readingOrder(found) { $0.frame }
}

/// The words in a picture of `rect`, where they are on the screen, in reading order.
func words(in image: CGImage, of rect: CGRect) throws -> [Word] { try recognize(image, of: rect, accurate: wordsReady()) }

/// {op:"read"}: the words of a window, a screen or part of one, read from every pixel of the picture, after
/// what's private was painted over, so none of that is read either.
func readWords(_ shot: Shot, _ rules: Rules) throws -> [String: Any] {
  try autoreleasepool {
    let taken = try take(shot, rules, max: nil)
    let accurate = wordsReady()
    // without Accessibility nothing in it was checked for private boxes, or painted over: then none of its words
    let found = mayLook() ? try recognize(taken.image, of: taken.rect, accurate: accurate) : []
    var d: [String: Any] = [
      "text": lines(found.map { ($0.text, $0.frame) }),
      "lines": found.map { ["text": $0.text, "frame": json($0.frame), "sure": (Double($0.sure) * 100).rounded() / 100] as [String: Any] },
      "rect": json(taken.rect), "blanked": taken.blanked, "reading": accurate ? "accurate" : "fast",
    ]
    if taken.unsure { d["unsure"] = true }
    return d
  }
}
