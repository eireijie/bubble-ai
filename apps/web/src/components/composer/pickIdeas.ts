/**
 * Up to three things you might ask about what you pointed at, worked out by plain rules from each
 * pick's role, words, kind and app. The most particular comes first, and no two mean the same. They
 * only fill the message box; nothing is sent.
 */
import type { ScreenPick } from "@bubble-ai/core";

const WRITING_APP = /^(mail|microsoft outlook|outlook|gmail|messages|slack|whatsapp|telegram|signal|discord|microsoft teams|teams|spark|superhuman)$/i;
const MAIL_PAGE = /^https?:\/\/(mail\.google\.com|outlook\.(live|office|office365)\.com|mail\.yahoo\.com|app\.slack\.com|web\.whatsapp\.com)\//i;
const CODE_APP = /^(terminal|iterm2?|warp|ghostty|kitty|alacritty|console|xcode|code|visual studio code|cursor|windows terminal|powershell|command prompt)$/i;
const TABLE_APP = /^(numbers|microsoft excel|excel|google sheets|libreoffice calc)$/i;
const WRONG = /\b(error|errors|exception|failed|failure|fatal|crashed|crash|denied|invalid|not found|timed out|time-?out|unable to|could not|couldn[’']t|cannot|refused|forbidden)\b/i;
const ALERT = /^(alert|alert ?dialog)$/i;
// a Mac app's role names and a web page's (an agent's computer)
const CONTROL = /^(button|switch|toggle|check ?box|radio( button)?|menu( ?item( ?(checkbox|radio))?| ?button)?|pop ?up( button)?|combo ?box|list ?box|option|slider|spin ?button|stepper|tab|segmented control|setting|disclosure triangle)$/i;
const TEXT_BOX = /^(text ?box|text ?field|text ?area|message( box)?|rich text)$/i;
const PICTURE = /^(image|picture|graphic|figure|photo|img|canvas)$/i;
const TABLE = /^(table|grid|tree ?grid|spreadsheet|outline|row|cell|column|grid ?cell|column ?header|row ?header|data ?grid)$/i;
const PAGE = /^(web ?area|document|article|main|root ?web ?area|page)$/i;
const COLUMNS = /^(column|column ?header|table|grid|tree ?grid|data ?grid|spreadsheet)$/i;
/** A price or an amount: with a currency sign, or with cents. */
const MONEY = /[$€£¥₹]\s?\d|\b\d{1,3}(,\d{3})*\.\d{2}\b/g;

/** Past this many characters, a pick's words are long enough to sum up. */
const LONG = 240;

function read(p: ScreenPick) {
  const role = p.element?.role.trim() ?? "";
  const app = p.app?.name.trim() ?? "";
  const body = (p.text ?? p.element?.value ?? "").trim();
  const control = CONTROL.test(role);
  const writing = TEXT_BOX.test(role) || WRITING_APP.test(app) || MAIL_PAGE.test(p.url ?? "");
  const said = [p.element?.name, body, p.name].filter(Boolean).join(" ");
  return {
    // a button called "Report an error" isn't one, and neither is a message that mentions one
    error: ALERT.test(role) || (!control && !writing && said.length <= 600 && WRONG.test(said)),
    writing,
    control,
    table: TABLE.test(role) || (TABLE_APP.test(app) && !control) || (body.match(/\d[\d.,]*/g)?.length ?? 0) >= 6,
    columns: COLUMNS.test(role),
    money: (body.match(MONEY)?.length ?? 0) >= 2,
    long: body.length > LONG,
    page: (!!p.url && (PAGE.test(role) || p.kind === "window" || p.kind === "app")) || /^https?:\/\/\S+$/i.test(body),
    code: CODE_APP.test(app) && body.length > 20,
    picture: PICTURE.test(role) || (!body && !p.element?.name && (p.kind === "region" || p.kind === "element")),
  };
}

/** The suggestions for these picks, most particular first, three at most. */
export function pickIdeas(picks: readonly ScreenPick[]): string[] {
  if (!picks.length) return [];
  const all = picks.map(read);
  const one = picks.length === 1 ? all[0] : null;
  const out: { means: string; words: string }[] = [];
  const add = (means: string, words: string) => {
    if (out.length < 3 && !out.some((o) => o.means === means)) out.push({ means, words });
  };
  const errors = all.filter((a) => a.error).length;
  if (errors) {
    add("explain", errors > 1 ? "Explain these errors" : "Explain this error");
    add("fix", errors > 1 ? "How do I fix these?" : "How do I fix this?");
  }
  // only what the picks make certain: prices in two of them, three columns or tables
  if (all.filter((a) => a.money).length >= 2) add("increase", "Show the biggest increase");
  if (all.filter((a) => a.columns).length >= 3) add("chart", "Make a chart");
  if (!one) add("compare", "Compare these");
  if (all.some((a) => a.writing)) add("reply", "Write a reply");
  if (one?.page) add("summary", "Summarize this page");
  if (all.some((a) => a.table || a.long)) add("summary", one ? "Summarize this" : "Summarize these");
  if (one?.control) add("explain", "What does this do?");
  if (one?.code) add("explain", "Explain this");
  if (one?.picture) add("explain", "Describe this");
  if (!out.length) add("explain", "What is this?");
  return out.map((o) => o.words);
}
