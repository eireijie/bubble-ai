// Which steps on this Mac need its person's yes, and which are never done. Judged here, from what
// the button, menu or key really is (the helper reads it off the screen), never from what the agent,
// the page or the hub says about it. When it can't tell, it asks: one click is cheap, an order isn't.

/** Apps where Return starts a new line or the next cell, so it isn't asked about. */
const WRITING = new Set([
  "com.apple.iWork.Numbers", "com.apple.iWork.Pages", "com.apple.iWork.Keynote", "com.apple.Numbers", "com.apple.Pages", "com.apple.Keynote",
  "com.microsoft.Excel", "com.microsoft.Word", "com.microsoft.Powerpoint", "com.apple.TextEdit", "com.apple.Notes", "org.libreoffice.script", "org.openoffice.script", "md.obsidian",
]);

/** Without accents, invisible characters or doubled spaces, in small letters: "Löschen" → "loschen". */
const plain = (s) => String(s ?? "").normalize("NFKD").replace(/\p{M}/gu, "").replace(/[\p{C}\u2800\u3164\u115f\u1160\uffa0]/gu, "").replace(/[’‘`´]/g, "'").replace(/ß/g, "ss").replace(/ø/gi, "o").replace(/ł/gi, "l").replace(/ı/g, "i").replace(/\s+/g, " ").trim().toLowerCase();

/** A name fit to show in a question: one line, nothing invisible, nothing that turns text around, not endless. */
function shown(s, max) {
  const t = String(s ?? "").replace(/[\p{C}\p{Zl}\p{Zp}\u2800\u3164\u115f\u1160\uffa0]/gu, " ").replace(/\s+/g, " ").trim();
  const chars = [...t];
  return chars.length > max ? `${chars.slice(0, max - 1).join("").trimEnd()}…` : t;
}

/** Anywhere in the words: buys, pays, sends, publishes, removes, agrees, or changes the Mac. By the start of a word ("delet"), or as a whole one ("=send", not "Sender"). */
const FINAL = [
  // English
  "buy", "purchas", "=pay", "=payment", "=refund", "=charge", "=top up", "=add funds", "=paid", "checkout", "check-out", "check out", "place order", "place your order", "place my order", "place the order", "submit", "complete order", "complete purchase", "complete booking", "confirm", "donat", "subscrib", "unsubscrib", "publish", "tweet", "transfer", "withdraw", "deposit", "delet", "eras", "remov", "discard", "don't save", "dont save", "trash", "deactivat", "terminat", "agree", "accept", "approv", "authori", "allow", "grant", "deploy", "merge", "=release", "reset", "restor", "replac", "overwrit", "revert", "log out", "logout", "sign out", "shut down", "restart", "=install", "=uninstall", "installieren", "installer", "instalar", "eject", "unfollow", "unfriend", "=erase", "=block", "=print", "empty", "=wipe", "=purge", "=destroy", "=make public", "=ship it", "=wire", "=bid", "enroll", "register", "apply now", "=send",
  // German
  "kauf", "bestell", "bezahl", "zahlen", "zahlungspflichtig", "senden", "absend", "abschick", "losch", "entfern", "veroffentlich", "bestatig", "buchen", "uberweis", "abonnier", "kundig", "unterschreib", "zustimm", "akzeptier", "annehm", "nicht sicher", "nicht speicher", "verwerf", "zur kasse", "ersetz", "drucken", "abmeld", "papierkorb",
  // French
  "achet", "la commande", "commander", "envoy", "supprim", "effac", "publier", "valider", "reserv", "virement", "abonn", "signer", "ne pas enregistrer", "remplac", "imprim", "deconn", "corbeille", "jeter",
  // Spanish and Portuguese
  "comprar", "=compra", "pagar", "pedir", "=pedido", "finalizar", "enviar", "elimin", "borrar", "excluir", "apagar", "publicar", "suscri", "assinar", "firmar", "acept", "aceit", "aprobar", "no guardar", "nao salvar", "reemplaz", "substitu", "imprimir", "cerrar sesion", "papelera", "lixeira",
  // Italian
  "acquist", "=paga", "ordina", "invia", "cancell", "pubblic", "conferm", "prenot", "trasfer", "abbona", "=firma", "accett", "non salvare", "sostitu", "stampa", "cestino",
  // Dutch and the Nordic languages
  "koop", "kopen", "bestel", "betaal", "verzend", "verstuur", "verwijder", "wissen", "publiceer", "bevestig", "boeken", "onderteken", "akkoord", "niet bewaar", "vervang", "afdruk", "kjop", "bestill", "bestall", "betal", "skicka", "slett", "slet", "radera", "ta bort", "bekraft", "bekreft", "boka", "godkann", "godkjenn", "spara inte", "ersatt", "skriv ut",
  // Polish and Turkish
  "kup", "zamow", "zaplac", "wyslij", "usun", "opublikuj", "potwierd", "podpisz", "akceptuj", "nie zapisuj", "zastap", "drukuj", "satin al", "siparis", "odeme", "gonder", "=sil", "yayinla", "onayla",
];
/** Only when the words begin with it: "Post" sends, "Blog post" doesn't. */
const FINAL_START = ["post", "book", "order", "sign", "share", "call", "invite", "reply all", "update", "upgrade", "clear", "close account", "move to", "ok", "yes", "continue", "proceed", "finish", "join", "leave", "report", "quit", "run", "execute", "start", "stop", "save and", "schedule", "forward", "save & send",
  "reply", "comment", "add comment", "sell", "trade", "swap", "convert", "request money", "venmo", "zelle", "redeem", "claim", "tip", "renew", "add card", "add money", "reload", "open position", "create account", "open account", "complete", "okay",
  "reject", "decline", "deny", "rsvp", "going", "not going", "maybe", "e-sign", "esign",
  "unpublish", "push", "force push", "rollback", "roll back", "commit and push", "upload", "go live", "broadcast", "facetime", "hang up", "end call",
  "follow", "like", "unlike", "repost", "retweet", "unsend", "mark as spam", "bin", "turn off", "disable"];
/** Plainly harmless, by how they begin. Anything a button says that is neither here nor above is asked about: it can't tell. */
const FINE_WORDS = [
  "cancel", "close", "dismiss", "skip", "not now", "later", "got it", "back", "go back", "go to", "next", "previous", "first", "last", "open", "choose", "select", "deselect", "pick", "browse", "done", "add", "search", "find", "clear search", "show", "hide", "view", "see", "read", "preview", "edit", "rename", "new", "create", "duplicate", "compose", "write", "insert", "draft", "attach", "save", "export", "more", "less", "load more", "options?", "details?", "info", "about", "help", "learn", "menu", "sidebar", "toolbar", "toggle", "expand", "collapse", "minimi[sz]e", "maximi[sz]e", "zoom", "actual size", "full screen", "fullscreen", "refresh", "sort", "filters?", "group by", "lists?", "grid", "tables?", "columns?", "rows?", "tabs?", "home", "inbox", "mailboxes", "drafts", "all", "today", "tomorrow", "yesterday", "days?", "weeks?", "months?", "years?", "calendars?", "events?", "reminders?", "dates?", "time", "play", "pause", "increase", "decrease", "increment", "decrement", "plus", "minus", "bold", "italic", "underline", "strikethrough", "align", "fonts?", "text", "headings?", "bullets?", "indent", "outdent", "format", "colou?rs?", "charts?", "shapes?", "media", "sheets?", "undo", "redo", "archive", "flag", "unflag", "mute", "unmute", "pin", "unpin", "star", "unstar", "mark (as|all as) (un)?read", "get (new )?mail", "check mail",
  "products?", "categor(y|ies)", "collections?", "brands?", "shop", "store", "cart", "basket", "bag", "wish ?list", "favou?rites?", "bookmarks?", "reading list", "history", "downloads?", "extensions?", "profiles?", "notifications?", "messages?", "contacts?", "reviews?", "ratings?", "photos?", "images?", "videos?", "specs", "specifications?", "description", "ingredients", "sizes?", "size guide", "quantity", "qty", "compare", "x*[sml]$", "xx?l$", "small", "medium", "large", "one size", "black", "white", "gr[ea]y", "red", "blue", "green", "yellow", "orange", "purple", "pink", "brown", "beige", "navy", "silver", "gold",
  "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december",
  "abbrechen", "schliessen", "zuruck", "weiter", "sichern", "speichern", "suchen", "bearbeiten", "neu", "hinzufugen", "annuler", "fermer", "retour", "suivant", "enregistrer", "rechercher", "modifier", "nouveau", "ajouter", "cancelar", "cerrar", "fechar", "siguiente", "proximo", "guardar", "salvar", "buscar", "editar", "nuevo", "novo", "anadir", "agregar", "adicionar", "annulla", "chiudi", "avanti", "salva", "cerca", "modifica", "nuovo", "aggiungi", "annuleren", "sluiten", "volgende", "bewaar", "zoeken", "toevoegen", "avbryt", "stang", "spara", "sok", "anuluj", "zamknij", "dalej", "zapisz", "szukaj", "dodaj", "iptal", "kapat", "ileri", "kaydet", "ara", "ekle",
];
const after = "(?![\\p{L}\\p{N}]|-\\p{L})";
const begins = (words) => new RegExp(`^(${words.join("|")})${after}`, "u");
const FINE = begins(FINE_WORDS), FIRST = begins(FINAL_START);
/** Numbers and signs: calculator keys, page numbers, days, + and −. An arrow may be Send. */
const SIGNS = /^[\p{N}\s.,:+\-−–×÷=%<>‹›«»✕✖*/()]+$/u;
/** Holds a word that asks, and isn't one: taken out before the rest is read, so it excuses only itself. */
const HARMLESS = /(?<![\p{L}])((?<!(cancel|close|place|submit) )order #?\d+|reload (this )?page|(?<!(cancel|close|place|submit) )order (history|by|number|details|status|date|summary|total)|sign in|call history|share price|start (date|time)|report (name|date|type)|clear (filters?|search(?! history)|formatting)|(go )?forward (one|a) page|stop (editing|time)|release notes|installation (guide|instructions)|add to (cart|bag|basket)|(cancel|close) (search|editing|preview|window|tab|sidebar|menu|panel|dialog|pop-?up|file|document)|save for later)(?![\p{L}])/gu;
/** A browser's own buttons, and a price on a button that only fills the cart. */
const ALONE = /^(forward|reload)$|^add to (cart|bag|basket)[^\p{L}]*$/u;
/** "Cancel my plan" and "Close account" end something; "Cancel" and "Close" alone end only the question. */
const ENDS = /^(cancel|close)\s+\p{L}/u;
const MONEY = /[$€£¥₹₩₽₺]\s*\d|\d\s*[$€£¥₹₩₽₺]|\d\s*(usd|eur|gbp|kr|zl|chf)(?![\p{L}])/u;

const starts = (words, list) => list.some((w) => new RegExp(`(^|[^\\p{L}])${w.replace(/^=/, "")}${w[0] === "=" ? after : ""}`, "u").test(words));

/** What's left of the words once the harmless phrases are out of them. */
const rest = (label) => plain(label).replace(HARMLESS, " ").replace(/\s+/g, " ").trim();
/** Do these words, on something you press, do what can't be taken back? No words at all: can't tell, so yes. */
function isFinalLabel(label) {
  const w = plain(label);
  if (SIGNS.test(w) || ALONE.test(w)) return false;
  if (!w || !/[\p{L}\p{N}]/u.test(w)) return true;
  if (/\p{L}/u.test(w.replace(/[a-z]/g, ""))) return true; // letters it can't read: not Latin
  return endsIt(label);
}
const endsIt = (label) => { const left = rest(label); return starts(left, FINAL) || FIRST.test(left) || ENDS.test(left); };
/** Is it plainly harmless, all of it? A word that asks when it comes first asks here wherever it comes: "Save & post". */
function isFine(label) {
  const w = plain(label), left = rest(label);
  return SIGNS.test(w) || ALONE.test(w) || !left || (FINE.test(left) && !starts(left, FINAL_START.map((x) => `=${x}`)));
}

const MODS = { cmd: "cmd", command: "cmd", meta: "cmd", ctrl: "ctrl", control: "ctrl", alt: "alt", option: "alt", opt: "alt", shift: "shift" };
/**
 * A shortcut as it's judged and as it's pressed, so the two can't differ: its modifiers in one order,
 * then exactly one key. "Return+Command" → "cmd+enter". Null for anything else.
 */
function chord(keys) {
  const parts = String(keys ?? "").toLowerCase().split("+").map((p) => p.trim());
  const mods = new Set(parts.filter((p) => MODS[p]).map((p) => MODS[p])), rest = parts.filter((p) => !MODS[p]);
  if (rest.length !== 1 || !/^[a-z0-9]+$/.test(rest[0])) return null;
  const key = rest[0] === "return" ? "enter" : rest[0] === "esc" ? "escape" : rest[0];
  return [...["cmd", "ctrl", "alt", "shift"].filter((m) => mods.has(m)), key].join("+");
}
/** Text that is only text: new lines and tabs, and no character an app takes for a key (U+0003 is Enter, U+F728 deletes). */
const isPlainText = (text) => !/[\p{Co}\p{Cs}\u2028\u2029]|(?![\n\r\t])\p{Cc}/u.test(text);

const EDITS = /^(up|down|left|right|home|end|pageup|pagedown|tab|escape)$/;
/** With cmd: saving, undoing, finding, formatting, a new or next tab. Everything else with cmd or ctrl is asked about. */
const CMD_FINE = /^(s|z|a|f|g|b|i|u|n|t|l|[0-9]|up|down|left|right)$/;

const no = (error, code = "blocked") => ({ no: error, code });
const CLIPBOARD = "Their clipboard is theirs: it may hold something private. Use fill or type instead.";
const quoted = (label, max = 60) => (shown(label, max) ? `“${shown(label, max)}”` : "a button with no name");

/** Boxes, lists and the like: pressing one only puts the typing or the choice there. */
const CALM = /^(text box|text area|search box|combo box|slider|stepper|date|color|tabs|table|outline|list|web page|sheet)$/;
/** Picks something rather than doing it: asked about only when its words say otherwise. */
const PICKS = /^(checkbox|switch|radio button|tab|disclosure|pop-up menu|text|heading)$/;

/** Pressing a thing (or space on it). */
function judgePress(about, { writing, familiar }) {
  const { role, name } = about, w = plain(name), ask = { ask: `press ${quoted(name)}` };
  if (/^=?paste/.test(w)) return no(CLIPBOARD);
  if (CALM.test(role)) return {};
  const count = w.split(" ").length;
  // a row is what a message or a file says; only a short one can be a command, or one about to move money
  if (/^(row|cell)$/.test(role)) return w && !SIGNS.test(w) && (count <= 4 ? endsIt(name) : MONEY.test(w) && (FIRST.test(w) || starts(w.split(" ")[0], FINAL))) ? ask : {};
  // a headline that can be pressed: its words are what it's about, except the first ones
  const said = /^(link|heading)$/.test(role) && count > 6 ? w.split(" ").slice(0, 4).join(" ") : name;
  if (PICKS.test(role)) return w && isFinalLabel(said) ? ask : {};
  if (isFinalLabel(said)) return ask;
  // a price on a button is what pressing it costs; on a link or a card it's what the thing costs
  if (/^(button|menu item|menu button)$/.test(role) && MONEY.test(rest(name)) && !ALONE.test(w)) return ask;
  // what Return presses in a dialog is what the dialog is for, whatever it's called ("Close" under "Close your account?")
  if (about.dialog && about.isDefault && w !== "cancel") return ask;
  if (isFine(said)) return {};
  // a whole card that can be pressed, with nothing in all its words that asks
  if (role === "other" && count > 8 && !starts(rest(said), FINAL_START.map((x) => `=${x}`))) return {};
  // links lead somewhere: headlines and places have any words. In a document, buttons change the document
  if (role === "link") return familiar || count > 4 ? {} : ask;
  return writing ? {} : ask;
}

/**
 * What to do about one step. `about` is what the helper read just now: for a press, the thing itself
 * ({ role, name, isDefault }); for keys and typing, what has the focus ({ role, name, editable, value }),
 * and either way whether a dialog or sheet is up (`dialog`) and what Return would press there (`main`).
 * `familiar`: this Mac's language is one the words above cover. Returns {} to go on, { ask, detail? } to
 * ask with those words, or { no } to refuse.
 */
function judge(step, about, { bundle, familiar = true }) {
  const writing = WRITING.has(bundle) && !about.dialog;
  if (step.op === "press") return judgePress(about, { writing, familiar });
  if (step.op === "menu") {
    const path = step.path.map(plain), last = path.at(-1);
    if (path.some((p) => /^(services|dienste|servicios|servizi|servicos|diensten|tjanster|uslugi|hizmetler)$/.test(p))) return no("That menu is your person's. Ask them to do it.");
    if (/^(copy|cut|paste)\b|pasteboard|clipboard/.test(last) || path.some((p) => /^(copy|paste)$/.test(p))) return no(CLIPBOARD);
    if (path.some((p, i) => isFinalLabel(p) && !(i === 0 && path.length > 1 && /^(share|store|order)$/.test(p))) || !familiar || (!writing && !isFine(last))) return { ask: `choose ${quoted(step.path.join(" › "), 90)}` };
    return {};
  }
  if (step.op === "type") {
    if (!about.editable) return no("Nothing there is ready for typing. Say which box (n), or press it first.", "bad");
    if (/[\r\n]/.test(step.text) && (!writing || about.main)) return no("Type one line at a time here, then press Enter with key: they may be asked about that.", "bad");
    return {};
  }
  if (step.op === "key") {
    const keys = chord(step.keys);
    if (!keys) return no("Write a shortcut as its modifiers and one key, for example cmd+shift+s.", "bad");
    const parts = keys.split("+"), key = parts.pop(), mods = new Set(parts);
    const cmd = mods.has("cmd"), ctrl = mods.has("ctrl"), alt = mods.has("alt");
    if ((cmd || ctrl) && /^[cxv]$/.test(key)) return no(CLIPBOARD);
    const detail = about.editable && about.value ? shown(about.value, 140) : undefined;
    // what it would do there, not just its name: "Return" alone says nothing about the button it presses
    const on = about.main ? `, which presses ${quoted(about.main)}` : !about.editable && about.name ? ` on ${quoted(about.name)}` : "";
    const ask = { ask: `press ${keys === "enter" ? "Return" : shown(keys, 40)}${key === "enter" || key === "space" ? on : ""}`, ...(detail ? { detail } : {}) };
    if (key === "enter") {
      if (!cmd && !ctrl && !alt && about.editable && !about.main && (writing || about.role === "search box")) return {};
      return ask;
    }
    if (EDITS.test(key) && !ctrl) return {};
    if (cmd && !ctrl && !alt && CMD_FINE.test(key) && (!mods.has("shift") || /^(z|g|up|down|left|right)$/.test(key))) return {};
    if (!cmd && !ctrl && !alt) {
      if (about.editable) return {}; // deleting or typing a character in a box
      if (key === "space" && about.role) return judgePress(about, { writing, familiar });
      // many apps act on single keys when no box has the focus: # deletes, e archives
    }
    return ask;
  }
  return {};
}

/** Languages whose words are listed above. */
const COVERED = /^(en|de|fr|es|pt|it|nl|sv|nb|nn|no|da|pl|tr)\b/i;
const familiarLanguage = (languages) => !languages?.length || COVERED.test(languages[0]);

module.exports = { judge, isFinalLabel, chord, isPlainText, shown, familiarLanguage, WRITING };
