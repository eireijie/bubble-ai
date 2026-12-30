// The picker's own page: whose eyes it's for is said before anything is chosen, and nothing they were typing
// when it opened can share anything.
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const src = (name: string) => readFileSync(new URL(`../src/${name}`, import.meta.url), "utf8");
const html = src("share-picker.html");

/** The few DOM pieces the page uses; nothing here parses markup. */
class Node {
  hidden = false;
  disabled = false;
  title = "";
  textContent = "";
  tabIndex = -1;
  attrs: Record<string, string> = {};
  kids: unknown[] = [];
  listeners: Record<string, ((e: any) => void)[]> = {};
  focus = vi.fn();
  constructor(readonly id = "") {}
  setAttribute(name: string, value: string) { this.attrs[name] = String(value); }
  addEventListener(type: string, fn: (e: any) => void) { (this.listeners[type] ??= []).push(fn); }
  replaceChildren(...kids: unknown[]) { this.kids = kids; }
  append(...kids: unknown[]) { this.kids.push(...kids); }
  querySelector() { return this; }
  fire(type: string, event: object = {}) {
    for (const fn of this.listeners[type] ?? []) fn({ isTrusted: true, preventDefault: vi.fn(), target: this, ...event });
  }
}

const LIST = { agentName: "Scout", displays: [{ key: "display:1", name: "Built-in" }], windows: [{ key: "window:7", app: "Mail", title: "Inbox", icon: null }], never: [] };

async function load(list: object = LIST) {
  const nodes = new Map([...html.matchAll(/ id="([^"]+)"/g)].map((m) => [m[1]!, new Node(m[1]!)]));
  nodes.get("share")!.disabled = true;
  const doc = new Node("document");
  let now = 0;
  const desk = { init: async () => list, choose: vi.fn(), cancel: vi.fn(), onPicture: vi.fn() };
  const el = (_tag: string, _class?: string, ...kids: unknown[]) => Object.assign(new Node(), { kids });
  runInNewContext(src("share-picker.js"), {
    window: { Look: { el, icon: () => new Node() }, wispSharePicker: desk },
    document: Object.assign(doc, { getElementById: (id: string) => nodes.get(id) }),
    performance: { now: () => now },
  });
  await new Promise((r) => setImmediate(r));
  const $ = (id: string) => nodes.get(id)!;
  const key = (k: string, target: Node = doc) => doc.fire("keydown", { key: k, target });
  return { $, desk, key, tiles: $("grid").kids as Node[], later: (ms: number) => { now += ms; } };
}

describe("the picker's page", () => {
  it("names the agent in its heading, or says what else it's for", async () => {
    const f = await load();
    expect(f.$("title").textContent).toBe("Share my screen with Scout");
    expect(f.$("dialog").attrs["aria-label"]).toBe("Share my screen with Scout");
    const g = await load({ ...LIST, title: "What will you show Scout?", action: "Record" });
    expect(g.$("title").textContent).toBe("What will you show Scout?");
    expect(g.$("share").textContent).toBe("Record");
  });

  it("the rest of a sentence and its Return share nothing, whatever they shared last time", async () => {
    const f = await load({ ...LIST, selected: "display:1" });
    f.later(5000);
    for (const k of ["w", "h", "y", " ", "?", "Enter"]) f.key(k);
    expect(f.desk.choose).not.toHaveBeenCalled();
    expect(f.$("share").disabled).toBe(true);
    // none of them has the keyboard, so a space can't press one either
    for (const t of f.tiles) expect(t.focus).not.toHaveBeenCalled();
  });

  it("the arrows begin at last time's choice, and Return then shares what's chosen", async () => {
    const f = await load({ ...LIST, selected: "window:7" });
    expect(f.tiles.map((t) => t.tabIndex)).toEqual([-1, 0]);
    f.later(5000);
    f.key("ArrowRight");
    expect(f.tiles[1]!.attrs["aria-checked"]).toBe("true");
    f.key("Enter", f.tiles[1]!);
    expect(f.desk.choose).toHaveBeenCalledWith("window:7");
    // with nothing chosen before, at the first one
    const g = await load();
    g.later(5000);
    g.key("ArrowDown");
    g.key("Enter");
    expect(g.desk.choose).toHaveBeenCalledWith("display:1");
  });
});
