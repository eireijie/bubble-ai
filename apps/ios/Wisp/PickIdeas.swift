import Foundation

/**
 * Up to three things you might ask about what you pointed at, worked out by plain rules from each
 * pick's role, words, kind and app (the web's pickIdeas.ts). The most particular comes first, and no
 * two mean the same. They only fill the message box; nothing is sent.
 */
enum PickIdeas {
  private static func re(_ pattern: String) -> NSRegularExpression { try! NSRegularExpression(pattern: pattern, options: .caseInsensitive) }
  private static func count(_ re: NSRegularExpression, _ s: String) -> Int { re.numberOfMatches(in: s, range: NSRange(s.startIndex..., in: s)) }
  private static func has(_ re: NSRegularExpression, _ s: String) -> Bool { count(re, s) > 0 }

  private static let writingApp = re(#"^(mail|microsoft outlook|outlook|gmail|messages|slack|whatsapp|telegram|signal|discord|microsoft teams|teams|spark|superhuman)$"#)
  private static let mailPage = re(#"^https?://(mail\.google\.com|outlook\.(live|office|office365)\.com|mail\.yahoo\.com|app\.slack\.com|web\.whatsapp\.com)/"#)
  private static let codeApp = re(#"^(terminal|iterm2?|warp|ghostty|kitty|alacritty|console|xcode|code|visual studio code|cursor|windows terminal|powershell|command prompt)$"#)
  private static let tableApp = re(#"^(numbers|microsoft excel|excel|google sheets|libreoffice calc)$"#)
  private static let wrong = re(#"\b(error|errors|exception|failed|failure|fatal|crashed|crash|denied|invalid|not found|timed out|time-?out|unable to|could not|couldn[’']t|cannot|refused|forbidden)\b"#)
  private static let alert = re(#"^(alert|alert ?dialog)$"#)
  // a Mac app's role names and a web page's (an agent's computer)
  private static let control = re(#"^(button|switch|toggle|check ?box|radio( button)?|menu( ?item( ?(checkbox|radio))?| ?button)?|pop ?up( button)?|combo ?box|list ?box|option|slider|spin ?button|stepper|tab|segmented control|setting|disclosure triangle)$"#)
  private static let textBox = re(#"^(text ?box|text ?field|text ?area|message( box)?|rich text)$"#)
  private static let picture = re(#"^(image|picture|graphic|figure|photo|img|canvas)$"#)
  private static let table = re(#"^(table|grid|tree ?grid|spreadsheet|outline|row|cell|column|grid ?cell|column ?header|row ?header|data ?grid)$"#)
  private static let page = re(#"^(web ?area|document|article|main|root ?web ?area|page)$"#)
  private static let columns = re(#"^(column|column ?header|table|grid|tree ?grid|data ?grid|spreadsheet)$"#)
  /** A price or an amount: with a currency sign, or with cents. */
  private static let money = re(#"[$€£¥₹]\s?[0-9]|\b[0-9]{1,3}(,[0-9]{3})*\.[0-9]{2}\b"#)
  private static let number = re(#"[0-9][0-9.,]*"#)
  private static let address = re(#"^https?://\S+$"#)

  /** Past this many characters, a pick's words are long enough to sum up. */
  private static let long = 240

  private struct Read {
    var error, writing, control, table, columns, money, long, page, code, picture: Bool
  }

  private static func read(_ p: ScreenPick) -> Read {
    let role = (p.element?.role ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let app = (p.app?.name ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let body = (p.text ?? p.element?.value ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    let isControl = has(control, role)
    let writing = has(textBox, role) || has(writingApp, app) || has(mailPage, p.url ?? "")
    let said = [p.element?.name, body, p.name].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " ")
    let named = p.element?.name ?? ""
    return Read(
      // a button called "Report an error" isn't one, and neither is a message that mentions one
      error: has(alert, role) || (!isControl && !writing && said.utf16.count <= 600 && has(wrong, said)),
      writing: writing,
      control: isControl,
      table: has(table, role) || (has(tableApp, app) && !isControl) || count(number, body) >= 6,
      columns: has(columns, role),
      money: count(money, body) >= 2,
      long: body.utf16.count > long,
      page: (!(p.url ?? "").isEmpty && (has(page, role) || p.kind == .window || p.kind == .app)) || has(address, body),
      code: has(codeApp, app) && body.utf16.count > 20,
      picture: has(picture, role) || (body.isEmpty && named.isEmpty && (p.kind == .region || p.kind == .element))
    )
  }

  /** The suggestions for these picks, most particular first, three at most. */
  static func ideas(_ picks: [ScreenPick]) -> [String] {
    if picks.isEmpty { return [] }
    let all = picks.map(read)
    let one = picks.count == 1 ? all[0] : nil
    var out: [(means: String, words: String)] = []
    func add(_ means: String, _ words: String) {
      if out.count < 3 && !out.contains(where: { $0.means == means }) { out.append((means, words)) }
    }
    let errors = all.filter(\.error).count
    if errors > 0 {
      add("explain", errors > 1 ? "Explain these errors" : "Explain this error")
      add("fix", errors > 1 ? "How do I fix these?" : "How do I fix this?")
    }
    // only what the picks make certain: prices in two of them, three columns or tables
    if all.filter(\.money).count >= 2 { add("increase", "Show the biggest increase") }
    if all.filter(\.columns).count >= 3 { add("chart", "Make a chart") }
    if one == nil { add("compare", "Compare these") }
    if all.contains(where: \.writing) { add("reply", "Write a reply") }
    if one?.page == true { add("summary", "Summarize this page") }
    if all.contains(where: { $0.table || $0.long }) { add("summary", one != nil ? "Summarize this" : "Summarize these") }
    if one?.control == true { add("explain", "What does this do?") }
    if one?.code == true { add("explain", "Explain this") }
    if one?.picture == true { add("explain", "Describe this") }
    if out.isEmpty { add("explain", "What is this?") }
    return out.map(\.words)
  }
}
