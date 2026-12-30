import SwiftUI

enum MarkdownBlock: Equatable {
  case heading(Int, String)
  case paragraph(String)
  case item(marker: String, text: String, indent: Int)
  case code(String)
  case quote(String)
  /** the first row is the header; a later row holds only the cells written, never more than the header's */
  case table([[String]], [ColumnAlign])
  case rule

  enum ColumnAlign: Equatable { case leading, center, trailing }

  static func split(_ text: String) -> [MarkdownBlock] {
    let lines = text.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
    var blocks: [MarkdownBlock] = []
    var paragraph: [String] = []
    var code: [String] = []
    var fence: String?
    /** how far the fence itself was indented (in a list): its code loses that much */
    var fenceIndent = 0
    func flush() {
      if !paragraph.isEmpty { blocks.append(.paragraph(paragraph.joined(separator: "\n"))); paragraph = [] }
    }
    var at = 0
    while at < lines.count {
      let line = lines[at]
      at += 1
      let trimmed = line.trimmed
      if let opening = fence {
        if trimmed.count >= opening.count && trimmed.allSatisfy({ $0 == opening.first! }) {
          blocks.append(.code(code.joined(separator: "\n"))); code = []; fence = nil
        } else {
          code.append(String(line.dropFirst(min(fenceIndent, line.prefix(while: { $0 == " " }).count))))
        }
        continue
      }
      if let run = openingFence(trimmed) {
        flush(); fence = run; fenceIndent = line.prefix(while: { $0 == " " }).count; continue
      }
      if trimmed.isEmpty { flush(); continue }
      let hashes = trimmed.prefix(while: { $0 == "#" }).count
      if (1...6).contains(hashes), trimmed.dropFirst(hashes).first == " " {
        var title = String(trimmed.dropFirst(hashes)).trimmed
        // "## Title ##"
        if title.hasSuffix("#") {
          let bare = String(title.reversed().drop(while: { $0 == "#" }).reversed())
          if bare.hasSuffix(" ") { title = bare.trimmed }
        }
        flush(); blocks.append(.heading(hashes, title)); continue
      }
      // a line under a paragraph makes it a heading; alone, three or more are a line across
      if !paragraph.isEmpty, trimmed.count >= 3, trimmed.allSatisfy({ $0 == "-" }) || trimmed.allSatisfy({ $0 == "=" }) {
        let title = paragraph.joined(separator: "\n").trimmed
        paragraph = []; blocks.append(.heading(trimmed.first == "=" ? 1 : 2, title)); continue
      }
      if isRule(trimmed) { flush(); blocks.append(.rule); continue }
      if trimmed.hasPrefix(">") {
        flush()
        var quote = trimmed.dropFirst()
        if quote.first == " " { quote = quote.dropFirst() }
        if case .quote(let previous) = blocks.last, at >= 2, lines[at - 2].trimmed.hasPrefix(">") { blocks[blocks.count - 1] = .quote(previous + "\n" + quote) }
        else { blocks.append(.quote(String(quote))) }
        continue
      }
      if at < lines.count, let align = tableAligns(head: trimmed, under: lines[at]) {
        flush()
        var rows = [cells(trimmed)]
        at += 1
        while at < lines.count {
          let row = lines[at].trimmed
          guard row.contains("|"), !row.hasPrefix(">"), openingFence(row) == nil else { break }
          // not padded to the header's width here: thousands of "|" lines under a wide header would be millions of cells
          rows.append(Array(cells(row).prefix(align.count)))
          at += 1
        }
        blocks.append(.table(rows, align)); continue
      }
      let indent = line.prefix(while: { $0 == " " || $0 == "\t" }).reduce(0) { $0 + ($1 == "\t" ? 4 : 1) }
      var marker: String?
      var content = ""
      if ["- ", "* ", "+ "].contains(where: { trimmed.hasPrefix($0) }) {
        marker = "•"; content = String(trimmed.dropFirst(2))
        if content.hasPrefix("[ ] ") { marker = "☐"; content = String(content.dropFirst(4)) }
        else if content.lowercased().hasPrefix("[x] ") { marker = "☑"; content = String(content.dropFirst(4)) }
      } else {
        let digits = trimmed.prefix(while: { $0.isASCII && $0.isNumber })
        let rest = trimmed.dropFirst(digits.count)
        if !digits.isEmpty && digits.count <= 9 && (rest.hasPrefix(". ") || rest.hasPrefix(") ")) {
          marker = String(digits) + "."; content = String(rest.dropFirst(2))
        }
      }
      if let marker {
        flush(); blocks.append(.item(marker: marker, text: content, indent: indent)); continue
      }
      if indent > 0, paragraph.isEmpty, case .item(let marker, let previous, let level) = blocks.last {
        blocks[blocks.count - 1] = .item(marker: marker, text: previous + "\n" + trimmed, indent: level)
      } else { paragraph.append(line) }
    }
    if fence != nil { blocks.append(.code(code.joined(separator: "\n"))) }
    flush()
    return blocks
  }

  /** The run of ``` or ~~~ a line opens a code block with ("```a```" on one line is inline code, not a block). */
  static func openingFence(_ trimmed: String) -> String? {
    guard trimmed.hasPrefix("```") || trimmed.hasPrefix("~~~") else { return nil }
    let run = trimmed.prefix(while: { $0 == trimmed.first! })
    if run.first == "`" && trimmed.dropFirst(run.count).contains("`") { return nil }
    return String(run)
  }

  private static func isRule(_ trimmed: String) -> Bool {
    let marks = trimmed.filter { $0 != " " }
    guard marks.count >= 3, let first = marks.first, "-*_".contains(first) else { return false }
    return marks.allSatisfy { $0 == first }
  }

  /** A table row's cells: split at each "|" that isn't written "\|". */
  static func cells(_ line: String) -> [String] {
    var body = Substring(line.trimmed)
    if body.hasPrefix("|") { body = body.dropFirst() }
    var out: [String] = []
    var cell = ""
    var slashed = false
    for c in body {
      if c == "|" && !slashed { out.append(cell.trimmed); cell = ""; continue }
      if c == "|" { cell.removeLast() }
      cell.append(c)
      slashed = c == "\\" && !slashed
    }
    if !cell.trimmed.isEmpty { out.append(cell.trimmed) }
    return out
  }

  /** The "|---|:--:|" line under a table's header: how each column lines up, nil for any other line. */
  static func columnAligns(_ line: String) -> [ColumnAlign]? {
    let trimmed = line.trimmed
    guard trimmed.contains("|"), trimmed.contains("-"), trimmed.allSatisfy({ "|-: \t".contains($0) }) else { return nil }
    let parts = cells(trimmed)
    guard !parts.isEmpty, parts.allSatisfy({ $0.contains("-") && !$0.contains(" ") && !$0.dropFirst().dropLast().contains(":") }) else { return nil }
    return parts.map { $0.hasSuffix(":") ? ($0.hasPrefix(":") ? .center : .trailing) : .leading }
  }

  /** How a table's columns line up, if `head` (trimmed) and the line under it start one: the two have as many cells. */
  static func tableAligns(head: String, under line: String) -> [ColumnAlign]? {
    // a quote, a heading or a fence stays what it is, whatever follows it
    guard head.contains("|"), !head.hasPrefix(">"), openingFence(head) == nil,
          head.range(of: "^#{1,6} ", options: .regularExpression) == nil,
          let align = columnAligns(line), cells(head).count == align.count else { return nil }
    return align
  }

  /** A message's words without the signs that lay them out: what a one-line preview shows. */
  static func words(_ text: String) -> String {
    split(text).map { block in
      switch block {
      case .heading(_, let text), .paragraph(let text), .item(_, let text, _), .code(let text): text
      case .quote(let text): words(text)
      case .table(let rows, _): rows.map { $0.joined(separator: " ") }.joined(separator: "\n")
      case .rule: ""
      }
    }.joined(separator: "\n")
  }
}

struct NoteMarkdown: View {
  var text: String
  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      ForEach(Array(MarkdownBlock.split(text).enumerated()), id: \.offset) { _, block in
        switch block {
        case .heading(let level, let text):
          inline(text).font(level == 1 ? .title2.bold() : level == 2 ? .headline : .subheadline.bold())
        case .paragraph(let text): inline(text)
        case .item(let marker, let text, let indent):
          HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(marker).frame(minWidth: 24, alignment: .trailing)
            inline(text).frame(maxWidth: .infinity, alignment: .leading)
          }.padding(.leading, CGFloat(indent) * 6)
        case .code(let text):
          ScrollView(.horizontal) {
            Text(text).font(.system(.callout, design: .monospaced)).padding(12)
          }.background(.quaternary, in: RoundedRectangle(cornerRadius: 10))
        case .quote(let text):
          HStack(alignment: .top, spacing: 10) {
            RoundedRectangle(cornerRadius: 2).fill(.secondary).frame(width: 3)
            inline(text).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading)
          }.fixedSize(horizontal: false, vertical: true)
        case .table(let rows, let align):
          switch DrawnBlock.table(rows, align, Self.inlineText) {
          case .table(let cells, let align): MessageTable(rows: cells, align: align, size: 15)
          case .code(let text):
            ScrollView(.horizontal) {
              Text(verbatim: text).font(.system(.callout, design: .monospaced)).padding(12)
            }.background(.quaternary, in: RoundedRectangle(cornerRadius: 10))
          default: EmptyView()
          }
        case .rule: Rectangle().fill(.quaternary).frame(height: 1)
        }
      }
    }.textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
  }
  private func inline(_ text: String) -> Text { Text(Self.inlineText(text)) }

  static func inlineText(_ text: String) -> AttributedString {
    // Linked notes below the body own navigation; wiki references only get link styling here.
    var result = (try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(text)
    let plain = String(result.characters)
    guard let regex = try? NSRegularExpression(pattern: "\\[\\[([^\\]]+)\\]\\]") else { return result }
    for match in regex.matches(in: plain, range: NSRange(plain.startIndex..., in: plain)).reversed() {
      guard let range = Range(match.range, in: plain), let content = Range(match.range(at: 1), in: plain) else { continue }
      let lower = result.characters.index(result.startIndex, offsetBy: plain.distance(from: plain.startIndex, to: range.lowerBound))
      let upper = result.characters.index(lower, offsetBy: plain.distance(from: range.lowerBound, to: range.upperBound))
      if result[lower..<upper].runs.contains(where: { $0.inlinePresentationIntent?.contains(.code) == true || $0.link != nil }) { continue }
      let label = plain[content].lastIndex(of: "|").map { plain.index(after: $0) } ?? content.lowerBound
      let labelStart = result.characters.index(lower, offsetBy: plain.distance(from: range.lowerBound, to: label))
      let labelEnd = result.characters.index(lower, offsetBy: plain.distance(from: range.lowerBound, to: content.upperBound))
      var link = AttributedString(result[labelStart..<labelEnd])
      link.foregroundColor = .accentColor
      result.replaceSubrange(lower..<upper, with: link)
    }
    return result
  }
}


// MARK: a chat message's headings, lists, tables and code (sizes and spacing: .prose-w in the web app)

/** One block of a message, parsed and styled once. */
enum DrawnBlock: Equatable {
  case heading(Int, AttributedString)
  case text(AttributedString)
  case item(marker: String, level: Int, text: AttributedString)
  case code(String)
  indirect case quote([DrawnBlock])
  case table([[AttributedString]], [MarkdownBlock.ColumnAlign])
  case rule

  /** a piece with more blocks than this shows the rest as plain lines: each block is a view of its own */
  static let mostBlocks = 80
  /** a table with more cells than this is one block of aligned text, not a view per cell */
  static let mostCells = 240

  private final class Box {
    let blocks: [DrawnBlock]?
    init(_ blocks: [DrawnBlock]?) { self.blocks = blocks }
  }
  nonisolated(unsafe) private static let cache: NSCache<NSString, Box> = {
    let cache = NSCache<NSString, Box>()
    cache.countLimit = 600
    cache.totalCostLimit = 4_000_000
    return cache
  }()

  /** nil for plain writing (only paragraphs), which is drawn as one Text like before. Remembered by the text. */
  static func of(_ source: String) -> [DrawnBlock]? {
    let key = source as NSString
    if let hit = cache.object(forKey: key) { return hit.blocks }
    let split = MarkdownBlock.split(source)
    let plain = split.allSatisfy { if case .paragraph = $0 { true } else { false } }
    let blocks = plain ? nil : draw(split, depth: 0)
    cache.setObject(Box(blocks), forKey: key, cost: source.utf8.count)
    return blocks
  }

  private static func draw(_ blocks: [MarkdownBlock], depth: Int) -> [DrawnBlock] {
    /** the indents of the list items above this one: how deep it is */
    var indents: [Int] = []
    var out: [DrawnBlock] = blocks.prefix(mostBlocks).map { block in
      if case .item(let marker, let text, let indent) = block {
        while let last = indents.last, last >= indent { indents.removeLast() }
        indents.append(indent)
        return .item(marker: marker, level: min(indents.count - 1, 5), text: MarkdownText.parse(text))
      }
      indents = []
      switch block {
      case .heading(let level, let text): return .heading(level, MarkdownText.parse(text))
      case .paragraph(let text): return .text(MarkdownText.parse(text))
      case .item: return .rule // handled above
      case .code(let text): return .code(text)
      // (a quote in a quote in a quote stays words)
      case .quote(let text): return .quote(depth < 2 ? draw(MarkdownBlock.split(text), depth: depth + 1) : [.text(MarkdownText.parse(text))])
      case .table(let rows, let align): return table(rows, align, MarkdownText.parse)
      case .rule: return .rule
      }
    }
    if blocks.count > mostBlocks { out.append(.text(flat(Array(blocks.dropFirst(mostBlocks))))) }
    return out
  }

  /** A small table's cells, every row filled out to the header's width; a big one as aligned text. */
  static func table(_ rows: [[String]], _ align: [MarkdownBlock.ColumnAlign], _ style: (String) -> AttributedString) -> DrawnBlock {
    if rows.count * align.count > mostCells { return .code(columns(rows)) }
    return .table(rows.map { row in (row + Array(repeating: "", count: max(0, align.count - row.count))).map(style) }, align)
  }

  /** The blocks past `mostBlocks` as one run of lines. Code and tables stay as written: never read as Markdown. */
  private static func flat(_ blocks: [MarkdownBlock], depth: Int = 0) -> AttributedString {
    var out = AttributedString()
    /** lines of writing not yet styled: parsed together, not one by one */
    var lines: [String] = []
    func add(_ text: AttributedString) {
      if !out.characters.isEmpty { out += AttributedString("\n") }
      out += text
    }
    func flush() {
      if !lines.isEmpty { add(MarkdownText.parse(lines.joined(separator: "\n"))); lines = [] }
    }
    func verbatim(_ text: String) {
      flush()
      var code = AttributedString(text)
      code.inlinePresentationIntent = .code
      code.font = .system(size: 15, design: .monospaced)
      add(code)
    }
    for block in blocks {
      switch block {
      case .item(let marker, let text, let indent): lines.append(String(repeating: " ", count: indent) + marker + " " + text)
      case .heading(_, let text), .paragraph(let text): lines.append(text)
      case .code(let text): verbatim(text)
      case .table(let rows, _): verbatim(columns(rows))
      case .quote(let text):
        if depth < 2 { flush(); add(flat(MarkdownBlock.split(text), depth: depth + 1)) } else { lines.append(text) }
      case .rule: lines.append("")
      }
    }
    flush()
    return out
  }

  /** A big table as text: each column padded to its widest cell, unless the spaces would far outweigh the words. */
  static func columns(_ rows: [[String]]) -> String {
    var widths: [Int] = []
    for row in rows {
      for (i, cell) in row.enumerated() {
        if i == widths.count { widths.append(0) }
        widths[i] = max(widths[i], min(cell.count, 40))
      }
    }
    // mostly empty cells beside wide ones: padding them all would be many times the message
    let written = rows.reduce(0) { sum, row in row.reduce(sum + 1) { $0 + $1.count + 1 } }
    if rows.count * (widths.reduce(0, +) + 2 * widths.count) > max(4_000, written * 4) { widths = widths.map { _ in 0 } }
    return rows.map { row in
      row.enumerated().map { i, cell in i == row.count - 1 ? cell : cell + String(repeating: " ", count: max(0, widths[i] - cell.count)) }.joined(separator: "  ")
    }.joined(separator: "\n")
  }
}

/** A message's blocks, one under the other. No lazy stacks and nothing that reads its own size. */
struct MessageBlocks: View {
  var blocks: [DrawnBlock]
  /** 14.5 in a bubble, 15 outside */
  var size: CGFloat
  var spacing: CGFloat
  var edited = false
  /** the code block at this end carries on in the piece next to it */
  var joinTop = false
  var joinBottom = false

  var body: some View {
    let ruled = blocks.contains(.rule)
    // one width for every number, so "9." and "10." line their words up
    let digits = blocks.reduce(0) { most, block in
      if case .item(let marker, _, _) = block, marker.first?.isNumber == true { max(most, marker.count) } else { most }
    }
    Down {
      ForEach(blocks.indices, id: \.self) { i in
        view(i, digits: digits).padding(.top, i == 0 ? 0 : gap(i))
      }
      if edited && !endsInWords { Self.editedMark }
    }
    // the line across is drawn wider than any bubble and cut to the words' width, so it never widens one
    .modifier(Clip(on: ruled))
  }

  private struct Clip: ViewModifier {
    var on: Bool
    func body(content: Content) -> some View {
      if on { content.clipped() } else { content }
    }
  }

  private static var editedMark: Text { Text(" (edited)").font(.caption).foregroundStyle(.tertiary) }

  /** the last block puts "(edited)" after its own words (a quote's, inside it) */
  private var endsInWords: Bool {
    switch blocks.last {
    case .heading, .text, .item, .quote: true
    default: false
    }
  }

  private func gap(_ i: Int) -> CGFloat {
    switch (blocks[i - 1], blocks[i]) {
    case (.item, .item): size * 0.15
    case (_, .heading(let level, _)): size * (level == 1 ? 0.6 : 0.8)
    default: size * 0.5
    }
  }

  private func words(_ text: AttributedString, last: Bool, size: CGFloat, weight: Font.Weight = .regular) -> some View {
    (last && edited ? Text(text) + Self.editedMark : Text(text))
      .font(.system(size: size, weight: weight))
      .lineSpacing(spacing)
      .fixedSize(horizontal: false, vertical: true)
  }

  @ViewBuilder private func view(_ i: Int, digits: Int) -> some View {
    let last = i == blocks.count - 1
    switch blocks[i] {
    case .heading(let level, let text):
      words(text, last: last, size: size * (level == 1 ? 1.4 : level == 2 ? 1.25 : level == 3 ? 1.05 : 1), weight: .semibold)
        .accessibilityAddTraits(.isHeader)
    case .text(let text):
      words(text, last: last, size: size)
    case .item(let marker, let level, let text):
      let number = marker.first?.isNumber == true
      let width = max(size * 1.4, number ? CGFloat(digits) * size * 0.62 + 5 : 0)
      // beside the words and not in an HStack with them, which would measure them more than once
      words(text, last: last, size: size)
        .padding(.leading, width)
        .overlay(alignment: .topLeading) {
          Group {
            if marker == "☐" || marker == "☑" {
              Image(systemName: marker == "☑" ? "checkmark.square" : "square").font(.system(size: size * 0.9))
                .padding(.top, 1)
            } else {
              Text(marker).font(.system(size: size)).lineLimit(1)
            }
          }
          .frame(width: width, alignment: .leading)
          .accessibilityHidden(true)
        }
        .padding(.leading, CGFloat(level) * size * 1.4)
        .accessibilityElement(children: .combine)
        // the number or tick is said before the words
        .accessibilityLabel(Text(number ? "\(marker) " : marker == "☑" ? "Done, " : marker == "☐" ? "To do, " : "") + Text(text))
    case .code(let code):
      // nothing left of a block that was cut right before its closing fence
      if !(code.isEmpty && i == 0 && joinTop) {
        MessageCode(code: code, size: size * 0.88, joinTop: i == 0 && joinTop, joinBottom: last && joinBottom)
      }
    case .quote(let inner):
      MessageBlocks(blocks: inner, size: size, spacing: spacing, edited: last && edited)
        .foregroundStyle(.secondary)
        .padding(.leading, size * 0.8 + 3)
        .overlay(alignment: .leading) { Rectangle().fill(.tertiary).frame(width: 3) }
    case .table(let rows, let align):
      MessageTable(rows: rows, align: align, size: size)
    case .rule:
      // one with nothing beside it takes a line's height: a bubble 1pt tall comes apart
      Color.clear.frame(width: 120, height: blocks.count == 1 ? size * 1.35 : 1)
        .overlay(alignment: .leading) { Rectangle().fill(.quaternary).frame(width: 2000, height: 1) }
        .accessibilityHidden(true)
    }
  }
}

/**
 * What's in it one under the other, from the left. Not a VStack: that measures a block again and again, and asks each
 * how it lines up, which places and measures all of them once more. Here a block is measured once for a width.
 */
private struct Down: Layout {
  func makeCache(subviews: Subviews) -> [CGFloat?: [CGSize]] { [:] }

  private func sizes(_ width: CGFloat?, _ subviews: Subviews, _ cache: inout [CGFloat?: [CGSize]]) -> [CGSize] {
    if let kept = cache[width] { return kept }
    let sizes = subviews.map { $0.sizeThatFits(ProposedViewSize(width: width, height: nil)) }
    cache[width] = sizes
    return sizes
  }

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout [CGFloat?: [CGSize]]) -> CGSize {
    let sizes = sizes(proposal.width, subviews, &cache)
    // Never wider than the room there is. A list's indent is a fraction of a point and the words beside it are rounded
    // up, so the whole came out 0.3 too wide, and the page with its message box was laid out anew, up to four times.
    let width = min(sizes.map(\.width).max() ?? 0, proposal.width ?? .infinity)
    return CGSize(width: width, height: sizes.reduce(0) { $0 + $1.height })
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout [CGFloat?: [CGSize]]) {
    var y = bounds.minY
    for (view, size) in zip(subviews, sizes(proposal.width, subviews, &cache)) {
      view.place(at: CGPoint(x: bounds.minX, y: y), proposal: ProposedViewSize(width: proposal.width, height: nil))
      y += size.height
    }
  }

  func explicitAlignment(of guide: HorizontalAlignment, in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout [CGFloat?: [CGSize]]) -> CGFloat? { nil }
  func explicitAlignment(of guide: VerticalAlignment, in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout [CGFloat?: [CGSize]]) -> CGFloat? { nil }
}

/** As wide as what's in it, up to the room there is: a scroll view alone would take all of it. */
private struct Hug: Layout {
  /** what's in it, measured once */
  func makeCache(subviews: Subviews) -> CGSize { subviews[0].sizeThatFits(.unspecified) }

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache ideal: inout CGSize) -> CGSize {
    CGSize(width: min(ideal.width, proposal.width ?? ideal.width), height: ideal.height)
  }
  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout CGSize) {
    subviews[0].place(at: bounds.origin, proposal: ProposedViewSize(bounds.size))
  }

  // (asked how it lines up, a layout places everything in it to find out, unless it says so itself)
  func explicitAlignment(of guide: HorizontalAlignment, in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout CGSize) -> CGFloat? { nil }
  func explicitAlignment(of guide: VerticalAlignment, in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout CGSize) -> CGFloat? { nil }
}

/**
 * Cells in rows, each column as wide as its widest and each row as tall as its tallest. Every cell is measured
 * once (one past the widest a cell may be, twice): a Grid asks again and again, on every word of a table being written.
 */
private struct Columns: Layout {
  var count: Int
  /** a cell's words wrap past this width (a frame's maxWidth doesn't do that inside a sideways scroll) */
  var widest: CGFloat

  struct Sizes { var widths: [CGFloat]; var heights: [CGFloat] }

  func makeCache(subviews: Subviews) -> Sizes {
    // (rounded up: while a table changes shape, cells on their way out may be here too)
    var sizes = Sizes(widths: Array(repeating: 0, count: count), heights: Array(repeating: 0, count: (subviews.count + max(count, 1) - 1) / max(count, 1)))
    for i in subviews.indices {
      var size = subviews[i].sizeThatFits(.unspecified)
      if size.width > widest { size = subviews[i].sizeThatFits(ProposedViewSize(width: widest, height: nil)) }
      sizes.widths[i % count] = max(sizes.widths[i % count], size.width)
      sizes.heights[i / count] = max(sizes.heights[i / count], size.height)
    }
    return sizes
  }

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout Sizes) -> CGSize {
    CGSize(width: cache.widths.reduce(0, +), height: cache.heights.reduce(0, +))
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout Sizes) {
    var y = bounds.minY
    for r in cache.heights.indices {
      var x = bounds.minX
      for c in 0..<count where r * count + c < subviews.count {
        subviews[r * count + c].place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(width: cache.widths[c], height: cache.heights[r]))
        x += cache.widths[c]
      }
      y += cache.heights[r]
    }
  }

  func explicitAlignment(of guide: HorizontalAlignment, in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout Sizes) -> CGFloat? { nil }
  func explicitAlignment(of guide: VerticalAlignment, in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout Sizes) -> CGFloat? { nil }
}

/** Code as written, every line break and space, scrolling sideways. A block cut into pieces wraps instead: each piece would scroll by itself. */
private struct MessageCode: View {
  var code: String
  var size: CGFloat
  var joinTop: Bool
  var joinBottom: Bool
  /** a line longer than this wraps: one Text that wide can't be drawn */
  private static let longestLine = 600

  var body: some View {
    let top: CGFloat = joinTop ? 0 : 8, bottom: CGFloat = joinBottom ? 0 : 8
    let shape = UnevenRoundedRectangle(topLeadingRadius: top, bottomLeadingRadius: bottom, bottomTrailingRadius: bottom, topTrailingRadius: top, style: .continuous)
    let text = Text(verbatim: code).font(.system(size: size, design: .monospaced))
    let padded = EdgeInsets(top: joinTop ? 0 : 10, leading: 12, bottom: joinBottom ? 0 : 10, trailing: 12)
    Group {
      if joinTop || joinBottom || (code.utf8.count > Self.longestLine && code.split(separator: "\n").contains(where: { $0.utf8.count > Self.longestLine })) {
        // (the pieces are all the full width, so they line up)
        text.fixedSize(horizontal: false, vertical: true).padding(padded).frame(maxWidth: joinTop || joinBottom ? .infinity : nil, alignment: .leading)
      } else {
        Hug { ScrollView(.horizontal) { text.fixedSize().padding(padded) }.scrollBounceBehavior(.basedOnSize, axes: .horizontal) }
      }
    }
    .background(Color(.secondarySystemFill), in: shape)
  }
}

/** A table in columns, scrolling sideways when it's wider than the message. VoiceOver reads it row by row. */
struct MessageTable: View {
  var rows: [[AttributedString]]
  var align: [MarkdownBlock.ColumnAlign]
  var size: CGFloat

  var body: some View {
    Hug {
      ScrollView(.horizontal) {
        Columns(count: align.count, widest: 240 + size * 1.2) {
          ForEach(0..<rows.count * align.count, id: \.self) { i in
            let r = i / align.count, c = i % align.count
            Text(rows[r][c]).font(.system(size: size, weight: r == 0 ? .semibold : .regular))
              .multilineTextAlignment(align[c] == .center ? .center : align[c] == .trailing ? .trailing : .leading)
              .padding(.horizontal, size * 0.6).padding(.vertical, size * 0.25)
              .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: align[c] == .center ? .center : align[c] == .trailing ? .trailing : .leading)
              .border(.quaternary, width: 0.5)
          }
        }
        .fixedSize()
      }
      .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
    }
    .accessibilityRepresentation {
      VStack(alignment: .leading) {
        ForEach(rows.indices, id: \.self) { r in
          Text(Self.row(rows[r])).accessibilityAddTraits(r == 0 ? .isHeader : [])
        }
      }
    }
  }

  static func row(_ cells: [AttributedString]) -> AttributedString {
    cells.enumerated().reduce(into: AttributedString()) { line, cell in
      if cell.offset > 0 { line += AttributedString(", ") }
      line += cell.element.characters.isEmpty ? AttributedString("empty") : cell.element
    }
  }
}
