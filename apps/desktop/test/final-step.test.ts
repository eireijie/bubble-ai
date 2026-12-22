import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { judge, isFinalLabel, shown, familiarLanguage } = require("../src/final-step.cjs");
const shop = { bundle: "com.example.shop" }, numbers = { bundle: "com.apple.iWork.Numbers" }, chat = { bundle: "com.apple.MobileSMS" };
const press = (name: string, more: object = {}, where: object = shop) => judge({ op: "press" }, { role: "button", name, ...more }, where);
const key = (keys: string, about: object = {}, where: object = shop) => judge({ op: "key", keys }, about, where);

describe("which steps need a yes", () => {
  it("knows words that buy, send, publish, remove or agree, in the languages it covers", () => {
    for (const w of ["Place order", "Buy now", "PAY $128.40", "Send", "Send Later", "Post", "Post reply", "Delete", "Don’t Save", "Don't Save", "Move to Trash", "Submit", "Confirm", "Sign out", "Checkout", "I agree", "OK", "Continue", "Löschen", "Envoyer", "Enviar", "Elimina", "Verwijderen", "Skicka", "Usuń", "Sil", "Jetzt kaufen", "Zahlungspflichtig bestellen", "Sell all", "Decline", "Go live", "Repost", "Follow", "Force push", "RSVP Yes", "Upload", "Ne pas enregistrer", "D\u200belete", "Ｄelete"]) expect(isFinalLabel(w), w).toBe(true);
    for (const w of ["Add row", "Next", "Search orders", "Order history", "Orders", "Sender", "Postcode", "Bold", "Strong white", "Following", "Likes", "Archive", "Uploads", "Bookmark", "Sign in", "Blog post", "Cancel", "Close", "Save", "Start date"]) expect(isFinalLabel(w), w).toBe(false);
  });
  it("asks when it can't tell: no words, or letters it can't read", () => {
    for (const w of ["", "  ", "\u2800", "→", "削除", "Удалить", "حذف"]) expect(isFinalLabel(w), JSON.stringify(w)).toBe(true);
    expect(press("")).toEqual({ ask: "press a button with no name" });
    expect(press("Törlés", {}, { ...shop, familiar: false }).ask).toMatch(/Törlés/);
    expect(familiarLanguage(["hu-HU", "en"])).toBe(false);
    expect(familiarLanguage(["de-DE"])).toBe(true);
  });
  it("asks about a dialog's main button unless it's plainly harmless", () => {
    expect(press("Fortfahren", { dialog: true, isDefault: true }).ask).toBeTruthy();
    expect(press("Save", { dialog: true, isDefault: true })).toEqual({});
    expect(press("Fortfahren", { isDefault: true })).toEqual({});
  });
  it("doesn't ask about ordinary things: boxes, rows, tabs, ticking a box", () => {
    expect(press("Repeat weekly", { role: "checkbox" })).toEqual({});
    expect(press("I agree to the terms", { role: "checkbox" }).ask).toBeTruthy();
    expect(press("Hollis Mill, 6 bags", { role: "row" })).toEqual({});
    expect(press("Payments", { role: "tab" })).toEqual({});
  });
  it("menus: the whole way counts, the app's own menu and Services are never used, the clipboard is theirs", () => {
    const menu = (path: string[], about: object = {}, where: object = shop) => judge({ op: "menu", path }, about, where);
    expect(menu(["File", "Export as PDF…"])).toEqual({});
    expect(menu(["Message", "Send Later", "Tonight"]).ask).toMatch(/Send Later › Tonight/);
    expect(menu(["File", "Print…"]).ask).toBeTruthy();
    expect(menu(["Edit", "Delete"]).ask).toBeTruthy();
    expect(menu(["Format", "Bold"])).toEqual({});
    expect(menu(["Shop", "Settings…"], { appMenu: true }).no).toBeTruthy();
    expect(menu(["Shop", "Services", "New Terminal at Folder"]).no).toBeTruthy();
    for (const p of [["Edit", "Paste"], ["Edit", "Copy"], ["Edit", "Paste and Match Style"], ["Edit", "Paste", "Paste Special"]]) expect(menu(p).no, p.join()).toMatch(/clipboard/);
  });
  it("Return: fine for a new line or cell where you write, a question everywhere else, with what would go", () => {
    expect(key("Enter", { editable: true }, numbers)).toEqual({});
    expect(key("Enter", { editable: true, dialog: true }, numbers).ask).toBeTruthy();
    expect(key("Return", { editable: true, value: "On my way" }, chat)).toEqual({ ask: "press Return", detail: "On my way" });
    expect(key("Enter", {}, { bundle: "com.apple.Safari" }).ask).toBeTruthy();
    expect(key("cmd+Enter", { editable: true }, numbers).ask).toBeTruthy();
    expect(key("shift+enter", { editable: true }, numbers)).toEqual({});
  });
  it("other keys: moving, saving and undoing are fine; the rest is asked about, and paste never happens", () => {
    for (const k of ["Tab", "shift+Tab", "Escape", "Down", "cmd+s", "cmd+z", "cmd+shift+z", "cmd+f", "PageDown"]) expect(key(k), k).toEqual({});
    for (const k of ["cmd+backspace", "cmd+shift+delete", "cmd+shift+d", "cmd+q", "cmd+w", "cmd+r", "ctrl+enter", "alt+f", "cmd+shift+s"]) expect(key(k).ask, k).toBeTruthy();
    for (const k of ["cmd+v", "cmd+shift+v", "ctrl+v", "cmd+c", "cmd+x", "cmd+alt+shift+v"]) expect(key(k).no, k).toMatch(/clipboard/);
    expect(key("backspace", { editable: true })).toEqual({});
    expect(key("backspace", { role: "row", name: "Invoice" }).ask).toBeTruthy();
    expect(key("space", { role: "button", name: "Place order" })).toEqual({ ask: "press “Place order”" });
    expect(key("space", { role: "checkbox", name: "Repeat weekly" })).toEqual({});
  });
  it("typing needs a box, and one line at a time where Return might send", () => {
    const type = (text: string, about: object, where: object = shop) => judge({ op: "type", text }, about, where);
    expect(type("Hi", { editable: true })).toEqual({});
    expect(type("Hi", {}).no).toBeTruthy();
    expect(type("a\nb", { editable: true }, chat).no).toBeTruthy();
    expect(type("a\tb\nc", { editable: true }, numbers)).toEqual({});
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
