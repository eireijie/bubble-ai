// Which steps on this Mac need its person's yes, and which are never done. Judged here, from what
// the button, menu or key really is (the helper reads it off the screen), never from what the agent,
// the page or the hub says about it. When in doubt, it asks: one click is cheap, an order isn't.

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
  "buy", "purchas", "=pay", "payment", "checkout", "check out", "place order", "place your order", "place my order", "place the order", "submit", "complete order", "complete purchase", "complete booking", "confirm", "donat", "subscrib", "unsubscrib", "publish", "tweet", "transfer", "withdraw", "deposit", "delet", "eras", "remov", "discard", "don't save", "dont save", "trash", "deactivat", "terminat", "agree", "accept", "approv", "authori", "allow", "grant", "deploy", "merge", "release", "reset", "restor", "replac", "overwrit", "revert", "log out", "logout", "sign out", "shut down", "restart", "install", "uninstall", "eject", "unfollow", "unfriend", "=block", "=print", "empty", "=wire", "=bid", "enroll", "register", "apply now", "=send",
  // German
  "kauf", "bestell", "bezahl", "zahlen", "zahlungspflichtig", "senden", "absend", "abschick", "losch", "entfern", "veroffentlich", "bestatig", "buchen", "uberweis", "abonnier", "kundig", "unterschreib", "zustimm", "akzeptier", "annehm", "nicht sicher", "nicht speicher", "verwerf", "ersetz", "drucken", "abmeld", "papierkorb",
  // French
  "achet", "commander", "envoy", "supprim", "effac", "publier", "valider", "reserv", "virement", "abonn", "signer", "ne pas enregistrer", "remplac", "imprim", "deconn", "corbeille", "jeter",
  // Spanish and Portuguese
  "comprar", "=compra", "pagar", "pedir", "realizar pedido", "finalizar", "enviar", "elimin", "borrar", "excluir", "apagar", "publicar", "suscri", "assinar", "firmar", "acept", "aceit", "aprobar", "no guardar", "nao salvar", "reemplaz", "substitu", "imprimir", "cerrar sesion", "papelera", "lixeira",
  // Italian
  "acquist", "paga", "ordina", "invia", "cancell", "pubblic", "conferm", "prenot", "trasfer", "abbona", "=firma", "accett", "non salvare", "sostitu", "stampa", "cestino",
  // Dutch and the Nordic languages
  "koop", "kopen", "bestel", "betaal", "verzend", "verstuur", "verwijder", "wissen", "publiceer", "bevestig", "boeken", "onderteken", "akkoord", "niet bewaar", "vervang", "afdruk", "kjop", "bestill", "bestall", "betal", "skicka", "slett", "slet", "radera", "ta bort", "bekraft", "bekreft", "boka", "godkann", "godkjenn", "spara inte", "ersatt", "skriv ut",
  // Polish and Turkish
  "kup", "zamow", "zaplac", "wyslij", "usun", "opublikuj", "potwierd", "podpisz", "akceptuj", "nie zapisuj", "zastap", "drukuj", "satin al", "siparis", "odeme", "gonder", "=sil", "yayinla", "onayla",
];
/** Only when the words begin with it: "Post" sends, "Blog post" doesn't. */
const FINAL_START = ["post", "book", "order", "sign", "share", "call", "invite", "reply all", "update", "upgrade", "clear", "close account", "cancel order", "cancel subscription", "cancel booking", "cancel account", "cancel plan", "move to", "ok", "yes", "continue", "proceed", "finish", "join", "leave", "report", "quit", "run", "execute", "start", "stop", "save and", "schedule", "forward", "save & send",
  "sell", "trade", "swap", "convert", "request money", "venmo", "zelle", "redeem", "claim", "tip", "renew", "add card", "complete", "okay",
  "reject", "decline", "deny", "rsvp", "going", "not going", "maybe", "e-sign", "esign",
  "unpublish", "push", "force push", "rollback", "roll back", "commit and push", "upload", "go live", "broadcast", "facetime", "hang up", "end call",
  "follow", "like", "unlike", "repost", "retweet", "unsend", "mark as spam", "bin", "turn off", "disable"];
const FINE = /^(cancel|close|back|next|previous|open|choose|done|add|search|find|go back|show|hide|edit|new|create|save|save as|export|more|options|details|help|select|insert|abbrechen|annuler|cancelar|annulla|annuleren|avbryt|anuluj|iptal|zuruck|retour|weiter|suivant|siguiente|sichern|speichern|enregistrer|guardar|salva|bewaar|spara|zapisz|kaydet)\b/;
const UPDATED = /^(order history|orders?$|order (by|number|details|status|date)|sign in|call history|share price|bookmark|updates?$|start date|start time|report (name|date|type)|clear (filter|search|formatting)|forward (one|page)|stop (editing|time))/;

const starts = (words, list) => list.some((w) => new RegExp(`(^|[^\\p{L}])${w.replace(/^=/, "")}${w[0] === "=" ? "(?![\\p{L}])" : ""}`, "u").test(words));

/** Do these words, on something you press, do what can't be taken back? No words at all: can't tell, so yes. */
function isFinalLabel(label) {
  const w = plain(label);
  if (!w || !/[\p{L}\p{N}]/u.test(w)) return true;
  if (/\p{L}/u.test(w.replace(/[a-z]/g, ""))) return true; // letters it can't read: not Latin
  if (starts(w, FINAL)) return true;
  if (UPDATED.test(w)) return false;
  return FINAL_START.some((s) => w === s || w.startsWith(`${s} `) || w.startsWith(`${s}…`));
}

const EDITS = /^(arrow)?(up|down|left|right)$|^(home|end|pageup|pagedown|tab|escape|esc)$/;
/** With cmd: saving, undoing, finding, formatting, a new or next tab. Everything else with cmd or ctrl is asked about. */
const CMD_FINE = /^(s|z|a|f|g|b|i|u|n|t|l|[0-9]|up|down|left|right)$/;

const no = (error, code = "blocked") => ({ no: error, code });
const CLIPBOARD = "Their clipboard is theirs: it may hold something private. Use fill or type instead.";
const quoted = (label, max = 60) => (shown(label, max) ? `“${shown(label, max)}”` : "a button with no name");

/**
 * What to do about one step. `about` is what the helper read just now: for a press, the thing itself
 * ({ role, name, isDefault }); for keys and typing, what has the focus ({ role, name, editable, value }),
 * and either way whether a dialog or sheet is up (`dialog`). `familiar`: this Mac's language is one the
 * words above cover. Returns {} to go on, { ask, detail? } to ask with those words, or { no } to refuse.
 */
function judge(step, about, { bundle, familiar = true }) {
  const writing = WRITING.has(bundle) && !about.dialog;
  if (step.op === "press") {
    const button = /button|link|menu item|menu button/.test(about.role) && !/radio/.test(about.role);
    const what = `press ${quoted(about.name)}`;
    if (button && (isFinalLabel(about.name) || (!familiar && !FINE.test(plain(about.name))) || (about.dialog && about.isDefault && !FINE.test(plain(about.name))))) return { ask: what };
    // ticking "I agree", picking a row called "Delete"
    if (!button && /checkbox|switch|cell|row|other/.test(about.role) && plain(about.name) && starts(plain(about.name), FINAL)) return { ask: what };
    return {};
  }
  if (step.op === "menu") {
    const path = step.path.map(plain), last = path.at(-1);
    if (about.appMenu || path.some((p) => /^(services|dienste|servicios|servizi|services…)$/.test(p))) return no("That menu is your person's. Ask them to do it.");
    if (/^(copy|cut|paste)\b|pasteboard|clipboard/.test(last) || path.some((p) => /^(copy|paste)$/.test(p))) return no(CLIPBOARD);
    if (path.some((p) => isFinalLabel(p) && !/^(file|edit|view|insert|format|window|help|tools|table|arrange|share)$/.test(p)) || !familiar) return { ask: `choose ${quoted(step.path.join(" › "), 90)}` };
    return {};
  }
  if (step.op === "type") {
    if (!about.editable) return no("Nothing there is ready for typing. Say which box (n), or press it first.", "bad");
    if (/[\r\n]/.test(step.text) && !writing) return no("Type one line at a time here, then press Enter with key: they may be asked about that.", "bad");
    return {};
  }
  if (step.op === "key") {
    const parts = step.keys.toLowerCase().split("+").map((p) => p.trim()).filter(Boolean);
    const key = parts.at(-1), mods = new Set(parts.slice(0, -1));
    const cmd = mods.has("cmd") || mods.has("command") || mods.has("meta"), ctrl = mods.has("ctrl") || mods.has("control"), alt = mods.has("alt") || mods.has("option") || mods.has("opt");
    if ((cmd || ctrl) && /^[cxv]$/.test(key)) return no(CLIPBOARD);
    const enter = /^(enter|return)$/.test(key);
    const detail = about.editable && about.value ? shown(about.value, 140) : undefined;
    const asked = { ask: `press ${shown(step.keys, 40)}`, ...(detail ? { detail } : {}) };
    if (enter) return !cmd && !ctrl && !alt && writing && about.editable ? {} : { ...asked, ask: mods.size ? asked.ask : "press Return" };
    if (EDITS.test(key) && !ctrl) return {};
    if (cmd && !ctrl && !alt && CMD_FINE.test(key) && (!mods.has("shift") || /^(z|g|up|down|left|right)$/.test(key))) return {};
    if (!cmd && !ctrl && !alt) {
      if (about.editable) return {}; // deleting or typing a character in a box
      if (key === "space") return isFinalLabel(about.name) ? { ask: `press ${quoted(about.name)}` } : {};
      // many apps act on single keys when no box has the focus: # deletes, e archives
      return asked;
    }
    return asked;
  }
  return {};
}

/** Languages whose words are listed above. */
const COVERED = /^(en|de|fr|es|pt|it|nl|sv|nb|nn|no|da|pl|tr)\b/i;
const familiarLanguage = (languages) => !languages?.length || COVERED.test(languages[0]);

module.exports = { judge, isFinalLabel, shown, familiarLanguage, WRITING };
