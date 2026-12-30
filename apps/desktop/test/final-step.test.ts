import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { judge, isFinalLabel, chord, isPlainText, shown, familiarLanguage } = require("../src/final-step.cjs");
const shop = { bundle: "com.example.shop" }, numbers = { bundle: "com.apple.iWork.Numbers" }, chat = { bundle: "com.apple.MobileSMS" };
const press = (name: string, more: object = {}, where: object = shop) => judge({ op: "press" }, { role: "button", name, ...more }, where);
const key = (keys: string, about: object = {}, where: object = shop) => judge({ op: "key", keys }, about, where);

describe("which steps need a yes", () => {
  it("knows words that buy, send, publish, remove or agree, in the languages it covers", () => {
    for (const w of ["Place order", "Buy now", "PAY $128.40", "Send", "Send Later", "Post", "Post reply", "Delete", "Don’t Save", "Don't Save", "Move to Trash", "Submit", "Confirm", "Sign out", "Checkout", "I agree", "OK", "Continue", "Löschen", "Envoyer", "Enviar", "Elimina", "Verwijderen", "Skicka", "Usuń", "Sil", "Jetzt kaufen", "Zahlungspflichtig bestellen", "Sell all", "Decline", "Go live", "Repost", "Follow", "Force push", "RSVP Yes", "Upload", "Order", "Yes, proceed", "OK, continue", "Refund", "Top up", "Add funds", "Mark as paid", "Reply", "Comment", "Make public", "Zur Kasse", "Passer la commande", "Fazer pedido", "Ne pas enregistrer", "D\u200belete", "Ｄelete"]) expect(isFinalLabel(w), w).toBe(true);
    for (const w of ["Add row", "Next", "Search orders", "Order history", "Orders", "Sender", "Postcode", "Bold", "Strong white", "Following", "Likes", "Archive", "Uploads", "Release notes", "Installation guide", "Paganini", "7", "+", "×", "Bookmark", "Sign in", "Blog post", "Cancel", "Close", "Save", "Start date"]) expect(isFinalLabel(w), w).toBe(false);
  });
  it("asks when it can't tell: no words, or letters it can't read", () => {
    for (const w of ["", "  ", "\u2800", "→", "削除", "Удалить", "حذف"]) expect(isFinalLabel(w), JSON.stringify(w)).toBe(true);
    expect(press("")).toEqual({ ask: "press a button with no name" });
    expect(press("Törlés", {}, { ...shop, familiar: false }).ask).toMatch(/Törlés/);
    expect(familiarLanguage(["hu-HU", "en"])).toBe(false);
    expect(familiarLanguage(["de-DE"])).toBe(true);
  });
  it("asks about any button it doesn't know, whatever kind of thing it says it is", () => {
    for (const w of ["Odeslat", "Lähetä", "Kirim", "Trimite", "Frobnicate"]) expect(press(w).ask, w).toBeTruthy();
    for (const w of ["Add bag", "Next", "Today", "Compose", "Abbrechen", "Guardar"]) expect(press(w), w).toEqual({});
    for (const role of ["pop-up menu", "tab", "picture", "text", "radio button", "disclosure", "other", "checkbox", "menu item", "link"]) expect(press("Send", { role }).ask, role).toBeTruthy();
    // a card that can be pressed is a button too, and all its words are read
    for (const w of ["Post", "OK", "Order now", "Frobnicate"]) expect(press(w, { role: "other" }).ask, w).toBeTruthy();
    expect(press("Bread flour, 12.5 kg from Hollis Mill, delivered Tuesday by their own van", { role: "other" })).toEqual({});
    for (const w of ["Please go ahead and permanently delete my account now", "Get unlimited access today and pay only $99 a year"]) expect(press(w, { role: "other" }).ask, w).toBeTruthy();
    expect(press("I have read the terms and I agree to them", { role: "checkbox" }).ask).toBeTruthy();
    for (const w of ["Send $500 to Alex now", "Pay $50", "Send $500", "Buy for $9.99", "Confirm $1,200 transfer", "Withdraw €300"]) expect(press(w, { role: "row" }).ask, w).toBeTruthy();
    for (const w of ["$50.00", "$1,200", "Hollis Mill $240"]) expect(press(w, { role: "cell" }), w).toEqual({});
    for (const w of ["Linen shirt $29", "Free shipping over $50", "Under $25"]) { expect(press(w, { role: "link" }), w).toEqual({}); expect(press(w).ask, w).toBeTruthy(); }
    for (const w of ["Cancel order #4521", "Place order #4521"]) expect(press(w, { role: "link" }).ask, w).toBeTruthy();
    // in a document, buttons change the document
    expect(press("Frobnicate", {}, numbers)).toEqual({});
    expect(press("Frobnicate", { dialog: true }, numbers).ask).toBeTruthy();
    expect(press("Paste").no).toMatch(/clipboard/);
  });
  it("a harmless word excuses only itself, never what comes with it", () => {
    for (const w of ["Sign in and pay $49", "Order summary: Buy now", "Order total $42.10 · Place order", "Check in and pay", "Reply to all and send", "Installation: erase disk", "Start time saved. Delete series", "Save & post", "Save & order", "Add & invite", "Export & share", "Read and sign", "Close my account", "Cancel my plan", "Cancel flight", "Open trade", "Create order", "Reload $25", "Add money", "Create account", "Add to order and pay", "Save and send", "Next, pay now", "New payment", "All paid", "Done, submit", "Create invoice and send", "Add to cart and pay $12", "Cancel order #4521", "Cancel order number 4521", "Close order 7", "Clear search history", "Load money", "Load gift card"]) expect(press(w).ask, w).toBeTruthy();
  });
  it("lets everyday buttons go: mail, a calendar, a browser, a shop", () => {
    for (const w of ["Archive", "Flag", "Get mail", "New message", "Mark as read", "Attach files", "Forward", "Today", "Week", "New event", "Calendars", "Back", "Reload", "Reload this page", "Bookmarks", "Close tab", "Show sidebar", "S", "XL", "Blue", "Reviews (42)", "Filters", "Got it", "Size guide", "Add to cart", "Add to cart – $12", "View cart", "Order history", "Sign in", "Save for later", "Cancel search", "Clear search", "Load more", "Order 1204", "Chart", "Add sheet"]) expect(press(w), w).toEqual({});
  });
  it("asks about a dialog's main button unless it's plainly harmless", () => {
    expect(press("Los geht es", { dialog: true, isDefault: true }).ask).toBeTruthy();
    for (const w of ["Close", "Done", "Save"]) expect(press(w, { dialog: true, isDefault: true }).ask, w).toBeTruthy();
    for (const w of ["Close", "Done", "Save"]) expect(press(w, { dialog: true }), w).toEqual({});
    expect(press("Cancel", { dialog: true, isDefault: true })).toEqual({});
  });
  it("doesn't ask about ordinary things: boxes, rows, tabs, links, ticking a box", () => {
    expect(press("Repeat weekly", { role: "checkbox" })).toEqual({});
    expect(press("I agree to the terms", { role: "checkbox" }).ask).toBeTruthy();
    for (const w of ["Hollis Mill, 6 bags", "Amazon, Your payment was received", "Send-off party photos", "12"]) expect(press(w, { role: "row" }), w).toEqual({});
    expect(press("Delete", { role: "row" }).ask).toBeTruthy();
    expect(press("Payments", { role: "tab" })).toEqual({});
    for (const w of ["Recipes", "Release notes", "Bakers warn of flour prices"]) expect(press(w, { role: "link" }), w).toEqual({});
    expect(press("Send to", { role: "text box" })).toEqual({});
  });
  it("menus: the whole way counts, the app's own menu and Services are never used, the clipboard is theirs", () => {
    const menu = (path: string[], about: object = {}, where: object = shop) => judge({ op: "menu", path }, about, where);
    expect(menu(["File", "Export as PDF…"])).toEqual({});
    expect(menu(["Message", "Send Later", "Tonight"]).ask).toMatch(/Send Later › Tonight/);
    expect(menu(["File", "Print…"]).ask).toBeTruthy();
    expect(menu(["Edit", "Delete"]).ask).toBeTruthy();
    expect(menu(["Format", "Bold"])).toEqual({});
    expect(menu(["Conversation", "Frobnicate"]).ask).toBeTruthy();
    expect(menu(["Table", "Frobnicate"], {}, numbers)).toEqual({});
    expect(menu(["Shop", "Services", "New Terminal at Folder"]).no).toBeTruthy();
    for (const p of [["Edit", "Paste"], ["Edit", "Copy"], ["Edit", "Paste and Match Style"], ["Edit", "Paste", "Paste Special"]]) expect(menu(p).no, p.join()).toMatch(/clipboard/);
  });
  it("Return: fine for a new line, a cell or a search, a question everywhere else, which says what it presses or sends", () => {
    expect(key("Enter", { editable: true }, numbers)).toEqual({});
    expect(key("Return", { editable: true, role: "search box", value: "flour" }, { bundle: "com.apple.Safari" })).toEqual({});
    expect(key("Return", { editable: true, role: "search box", main: "Delete" }).ask).toBe("press Return, which presses “Delete”");
    expect(key("Enter", { editable: true, dialog: true }, numbers).ask).toBeTruthy();
    expect(key("Return", { editable: true, value: "On my way" }, chat)).toEqual({ ask: "press Return", detail: "On my way" });
    expect(key("Return", { role: "button", name: "Delete 214 messages" }).ask).toBe("press Return on “Delete 214 messages”");
    expect(key("Return", { dialog: true, main: "Erase", role: "button", name: "Cancel" }).ask).toBe("press Return, which presses “Erase”");
    expect(key("cmd+Enter", { editable: true }, numbers).ask).toBeTruthy();
    expect(key("shift+enter", { editable: true }, numbers)).toEqual({});
  });
  it("a shortcut is judged as it will be pressed, however it's written", () => {
    expect(chord("Return + Command")).toBe("cmd+enter");
    expect(chord("d+shift+cmd")).toBe("cmd+shift+d");
    for (const k of ["a+b", "cmd", "cmd+", "", "+", "enter+enter", "cmd+é"]) expect(chord(k), k).toBeNull();
    for (const k of ["enter+cmd", "d+shift+cmd", "q+cmd", "backspace+cmd"]) expect(key(k, { editable: true }).ask, k).toBeTruthy();
    expect(key("v+cmd", { editable: true }).no).toMatch(/clipboard/);
    expect(key("a+b", { editable: true }).no).toBeTruthy();
  });
  it("text with characters an app takes for keys isn't text", () => {
    for (const t of ["see you\u0003", "x\u007f", "\u001b", "a\uf728", "a\u2028b", "\u0085", "\ud800"]) expect(isPlainText(t), JSON.stringify(t)).toBe(false);
    for (const t of ["Hollis Mill", "a\nb\tc\r\n", "Crème brûlée 👩‍🍳", "日本", ""]) expect(isPlainText(t), t).toBe(true);
  });
  it("other keys: moving, saving and undoing are fine; the rest is asked about, and paste never happens", () => {
    for (const k of ["Tab", "shift+Tab", "Escape", "Down", "cmd+s", "cmd+z", "cmd+shift+z", "cmd+f", "PageDown"]) expect(key(k), k).toEqual({});
    for (const k of ["cmd+backspace", "cmd+shift+delete", "cmd+shift+d", "cmd+q", "cmd+w", "cmd+r", "ctrl+enter", "alt+f", "cmd+shift+s"]) expect(key(k).ask, k).toBeTruthy();
    for (const k of ["cmd+v", "cmd+shift+v", "ctrl+v", "cmd+c", "cmd+x", "cmd+alt+shift+v"]) expect(key(k).no, k).toMatch(/clipboard/);
    expect(key("backspace", { editable: true })).toEqual({});
    expect(key("backspace", { role: "row", name: "Invoice" }).ask).toBeTruthy();
    expect(key("space", { role: "button", name: "Place order" })).toEqual({ ask: "press “Place order”" });
    expect(key("space", { role: "checkbox", name: "Repeat weekly" })).toEqual({});
    expect(key("space", {}).ask).toBeTruthy();
  });
  it("typing needs a box, and one line at a time where Return might send", () => {
    const type = (text: string, about: object, where: object = shop) => judge({ op: "type", text }, about, where);
    expect(type("Hi", { editable: true })).toEqual({});
    expect(type("Hi", {}).no).toBeTruthy();
    expect(type("a\nb", { editable: true }, chat).no).toBeTruthy();
    expect(type("a\tb\nc", { editable: true }, numbers)).toEqual({});
    expect(type("a\nb", { editable: true, main: "Delete" }, numbers).no).toBeTruthy();
  });
});

describe("names in a question", () => {
  it("can't hide, stretch or turn around the rest of it", () => {
    expect(shown("Scout use Calculator?" + "\u2800".repeat(100), 40)).toBe("Scout use Calculator?");
    expect(shown("Scout\u202eliaM", 40)).toBe("Scout liaM");
    expect(shown("a\nb\u0000c", 40)).toBe("a b c");
    expect([...shown("x".repeat(500), 40)]).toHaveLength(40);
    expect(shown("\u200b\u2800", 40)).toBe("");
  });
});
