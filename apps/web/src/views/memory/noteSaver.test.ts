/** Two windows on one note: both people's words stay, and nothing loops. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../../api.ts";
import { draftKeyFor } from "../files/doc/drafts.ts";
import { asItWas, followCaret, followKept, keptFor, keptNow, moveCaret, moveNote, noteSaver, openNotes } from "./noteSaver.ts";

const server = vi.hoisted(() => ({ content: "", version: 1, saves: 0, gone: false, token: "", away: false, name: "shared/Plans.md", asked: 0, slow: 0 }));
vi.mock("../../api.ts", () => ({
  getToken: () => server.token,
  api: vi.fn(async (method: string, url: string, body?: { path: string; content: string; version?: number }) => {
    if (server.away) throw new TypeError("Failed to fetch");
    const path = body?.path ?? new URL(url, "http://x").searchParams.get("path");
    if (url.startsWith("/api/vault/moved")) {
      server.asked++;
      return { path: server.gone || path !== "shared/Plans.md" || path === server.name ? null : server.name, here: !server.gone && (path === server.name || path === "shared/Here.md") };
    }
    if (server.gone || path !== server.name) throw Object.assign(new Error("Note not found"), { status: 404 });
    if (method === "GET") return { content: server.content, version: server.version };
    if (server.slow) await new Promise((r) => setTimeout(r, server.slow));
    if (body!.version !== server.version) throw Object.assign(new Error("changed"), { status: 409 });
    server.content = body!.content;
    server.saves++;
    return { version: ++server.version };
  }),
}));

const kept = new Map<string, string>();
beforeEach(() => {
  // (its keys are its own properties, as in a browser)
  vi.stubGlobal("localStorage", new Proxy({ getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) }, { ownKeys: () => [...kept.keys()], getOwnPropertyDescriptor: (_t, k) => (kept.has(String(k)) ? { value: kept.get(String(k)), enumerable: true, configurable: true } : undefined) }));
  Object.assign(server, { content: "Monday\n\nFriday\n", version: 1, saves: 0, gone: false, token: "acme", away: false, name: "shared/Plans.md", asked: 0, slow: 0 });
  kept.clear();
});
afterEach(() => vi.unstubAllGlobals());

const window_ = async (workspace = "acme", person = "me") => {
  const shown = { text: server.content, state: "saved" };
  const saver = noteSaver(workspace, "shared/Plans.md", person, { content: server.content, version: server.version }, { read: () => {}, wrote: () => {}, apply: (t) => (shown.text = t), state: (s) => (shown.state = s) }, await keptFor(workspace, person, "shared/Plans.md"));
  return { saver, shown };
};

describe("renaming a note that's being written", () => {
  it("saves what was just typed first", async () => {
    const { saver } = await window_();
    openNotes.add(saver);
    saver.edit("Monday soup\n\nFriday\n");
    vi.mocked(api).mockClear();
    vi.mocked(api).mockImplementationOnce(async () => ({ version: ++server.version }));
    vi.mocked(api).mockImplementationOnce(async () => ({}));
    await moveNote("shared/Plans.md", "shared/Meals.md");
    expect(vi.mocked(api).mock.calls.map((c) => c.slice(0, 2))).toEqual([["PUT", "/api/vault/note"], ["POST", "/api/vault/move"]]);
    openNotes.delete(saver);
  });
});

describe("a note somebody else moves while it's being written", () => {
  const open = async (path = "shared/Plans.md") => {
    const moved = vi.fn();
    const shown = { text: server.content, state: "saved", message: "" };
    const saver = noteSaver("acme", path, "me", { content: server.content, version: server.version, updatedAt: 1_766_000_000_000 }, { read: () => {}, wrote: () => {}, apply: (t) => (shown.text = t), state: (s, m) => Object.assign(shown, { state: s, message: m ?? "" }), moved }, await keptFor("acme", "me", path));
    return { saver, shown, moved };
  };

  it("takes what's typed along, and what's typed after that", async () => {
    const { saver, shown, moved } = await open();
    server.name = "shared/Meals.md";
    // its own words changed with it
    Object.assign(server, { content: "Monday\n\nFriday, see [[Meals]]\n", version: 2 });
    saver.edit("Monday soup\n\nFriday\n");
    await saver.flush();
    expect(server.content).toBe("Monday soup\n\nFriday, see [[Meals]]\n");
    expect(moved.mock.calls).toEqual([["shared/Meals.md"]]);
    saver.edit(server.content + "Sunday\n");
    await saver.flush();
    expect([server.content, shown.state, kept.size]).toEqual(["Monday soup\n\nFriday, see [[Meals]]\nSunday\n", "saved", 0]);
    await saver.close();
  });

  it("finds words again that were typed offline, by the note's new name", async () => {
    const { saver } = await open();
    server.away = true;
    saver.edit("Monday soup\n\nFriday\n");
    await saver.close();
    Object.assign(server, { away: false, name: "shared/food/Meals.md" });
    // neither another workspace's words, nor somebody else's, nor a note's that's still there
    const others = [["globex", "me", "shared/Plans.md"], ["acme", "you", "shared/Plans.md"], ["acme", "me", "shared/Here.md"]] as const;
    for (const [w, u, p] of others) kept.set(draftKeyFor(u, `note:${JSON.stringify([w, p])}`), JSON.stringify({ text: "t", base: "b", version: 1 }));
    // opened by its new name, wherever they come from
    await followKept("acme", "me", "shared/food/Meals.md");
    for (const [w, u, p] of others) expect((await keptFor(w, u, p))?.text).toBe("t");
    expect(await keptFor("acme", "me", "shared/Plans.md")).toBeNull();
    const again = await open("shared/food/Meals.md");
    expect(again.saver.text).toBe("Monday soup\n\nFriday\n");
    await again.saver.flush();
    expect(server.content).toBe("Monday soup\n\nFriday\n");
    await again.saver.close();
  });

  it("leaves words to the window that still has them in hand", async () => {
    const { saver, shown } = await open();
    openNotes.add(saver);
    saver.edit("Monday soup\n\nFriday\n");
    // the same person's other window, where the note is only read
    vi.resetModules();
    const other = await import("./noteSaver.ts");
    expect(await other.keptFor("acme", "me", "shared/Plans.md")).toBeNull();
    const reading = other.noteSaver("acme", "shared/Plans.md", "me", { content: server.content, version: 1 }, { read: () => {}, wrote: () => {}, apply: () => {}, state: () => {} });
    server.name = "shared/Meals.md";
    await reading.remote();
    expect(await other.follow("acme", "me", "shared/Plans.md")).toBe("shared/Meals.md");
    await other.followKept("acme", "me", "shared/Meals.md");
    expect([...kept.keys()]).toEqual([draftKeyFor("me", 'note:["acme","shared/Plans.md"]')]);
    await saver.flush();
    expect([server.content, server.saves, shown.state, kept.size]).toEqual(["Monday soup\n\nFriday\n", 1, "saved", 0]);
    // once it's closed, they're anybody's again
    server.away = true;
    saver.edit("Monday bread\n\nFriday\n");
    await saver.flush();
    openNotes.delete(saver);
    expect((await other.keptFor("acme", "me", "shared/Meals.md"))?.text).toBe("Monday bread\n\nFriday\n");
    await Promise.all([saver.close(), reading.close()]);
  });

  it("keeps the words and says so when it was deleted", async () => {
    const { saver, shown, moved } = await open();
    server.gone = true;
    saver.edit("Monday soup\n\nFriday\n");
    await saver.flush();
    expect([shown.state, shown.message]).toEqual(["error", "This note was moved or deleted. Your text is still here: copy it before you leave."]);
    expect(moved).not.toHaveBeenCalled();
    // (asked about once: opening other notes doesn't wait for it again)
    for (let i = 0; i < 3; i++) await followKept("acme", "me", "shared/Other.md");
    expect(server.asked).toBe(2);
    // and again after a while: it can be back, or theirs to read again
    const later = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 6 * 60_000);
    await followKept("acme", "me", "shared/Other.md");
    later.mockRestore();
    expect(server.asked).toBe(3);
    await saver.close();
    // opened again, there's nothing to choose between: only her words, and what happened
    const words = (await keptFor("acme", "me", "shared/Plans.md"))!;
    expect(words).toMatchObject({ text: "Monday soup\n\nFriday\n", saved: 1_766_000_000_000, sent: [expect.anything()] });
    const again = { state: "", message: "" };
    const back = noteSaver("acme", "shared/Plans.md", "me", asItWas(words), { read: () => {}, wrote: () => {}, apply: () => {}, state: (s, m) => Object.assign(again, { state: s, message: m ?? "" }) }, words);
    await back.flush();
    expect([back.text, again.state, again.message]).toEqual(["Monday soup\n\nFriday\n", "error", shown.message]);
    await back.close();
  });
});

describe("coming back to a note", () => {
  it.each([["gets there while the note is read", false], ["is done by the time the note is here", true]])("goes on where it was left, though the last save %s", async (_when, done) => {
    const { saver } = await window_();
    server.slow = 100;
    saver.edit("Monday\n\nFriday\n\nfirst\n");
    const leaving = saver.close();
    // as the server has it, a moment before that save gets there
    const asRead = { content: server.content, version: server.version };
    const before = keptNow("acme", "me", "shared/Plans.md");
    if (done) await leaving;
    const words = await keptFor("acme", "me", "shared/Plans.md", before);
    await leaving;
    server.slow = 0;
    const shown = { state: "" };
    const again = noteSaver("acme", "shared/Plans.md", "me", asRead, { read: () => {}, wrote: () => {}, apply: () => {}, state: (s) => (shown.state = s) }, words);
    expect(again.text).toContain("first");
    again.edit(`${again.text}second\n`);
    await again.flush();
    expect([server.content, shown.state, kept.size]).toEqual(["Monday\n\nFriday\n\nfirst\nsecond\n", "saved", 0]);
    await again.close();
  });
});

describe("what's kept on this device", () => {
  it("comes back only for the same person in the same workspace", async () => {
    const { saver } = await window_();
    saver.edit("Monday soup\n\nFriday\n");
    // one from before it said which workspace
    kept.set(draftKeyFor("me", "note:shared/Plans.md"), JSON.stringify({ text: "another workspace's", base: server.content, version: 1 }));
    for (const other of [await window_("globex"), await window_("acme", "someone else")]) {
      expect([other.saver.text, other.saver.dirty]).toEqual([server.content, false]);
      await other.saver.close();
    }
    expect(server.saves).toBe(0);
    const again = await window_();
    expect([again.saver.text, again.saver.dirty]).toEqual(["Monday soup\n\nFriday\n", true]);
    await Promise.all([again.saver.close(), saver.close()]);
  });

  it("says when there's no room for it, and when there is again", async () => {
    const persisted = vi.fn();
    const setItem = vi.fn<() => void>(() => {
      throw new Error("quota exceeded");
    });
    vi.stubGlobal("localStorage", { getItem: () => null, setItem, removeItem: () => {} });
    const saver = noteSaver("acme", "shared/Plans.md", "me", { content: server.content, version: 1 }, { read: () => {}, wrote: () => {}, apply: () => {}, state: () => {}, persisted });
    saver.edit("Monday soup\n");
    expect(persisted).toHaveBeenLastCalledWith(false);
    setItem.mockImplementation(() => {});
    saver.edit("Monday soup\n\nFriday\n");
    expect(persisted).toHaveBeenLastCalledWith(true);
    await saver.close();
    expect(server.content).toBe("Monday soup\n\nFriday\n");
  });
});

describe("leaving for another workspace", () => {
  it("never saves the note there", async () => {
    const { saver } = await window_();
    vi.mocked(api).mockClear();
    server.token = "globex";
    saver.edit("Monday soup\n\nFriday\n");
    await saver.flush();
    await saver.remote();
    expect(vi.mocked(api).mock.calls.map((c) => [c[0], c[3]?.headers])).toEqual([
      ["PUT", { authorization: "Bearer acme" }],
      ["GET", { authorization: "Bearer acme" }],
    ]);
  });
});

describe("a note open twice", () => {
  it("joins changes in different places", async () => {
    const a = await window_();
    const b = await window_();
    a.saver.edit("Monday soup\n\nFriday\n");
    await a.saver.flush();
    b.saver.edit("Monday\n\nFriday fish\n");
    await b.saver.flush();
    expect(server.content).toBe("Monday soup\n\nFriday fish\n");
    expect(b.shown.text).toBe(server.content);
    // the first window hears of it, shows it and sends nothing back
    await a.saver.remote();
    expect(a.shown.text).toBe(server.content);
    expect(server.saves).toBe(2);
  });

  it("asks when the same place changed, and keeps what was typed even after closing", async () => {
    const a = await window_();
    const b = await window_();
    a.saver.edit("Monday soup\n\nFriday\n");
    await a.saver.flush();
    b.saver.edit("Monday stew\n\nFriday\n");
    await b.saver.close();
    expect(server.content).toBe("Monday soup\n\nFriday\n");
    expect(b.shown.state).toBe("conflict");
    const again = await window_();
    expect([again.saver.status, again.saver.text]).toEqual(["conflict", "Monday stew\n\nFriday\n"]);
    await again.saver.resolve("both");
    expect(server.content).toBe("Monday soup\n\nMonday stew\n\nFriday\n");
  });
});

describe("a note's saver and the page", () => {
  it("waits for a half-typed word before their text goes in", async () => {
    let done = () => {};
    const shown: string[] = [];
    const saver = noteSaver("acme", "shared/Plans.md", "me", { content: server.content, version: 1 }, { read: () => {}, wrote: () => {}, apply: (t) => shown.push(t), state: () => {}, settled: () => new Promise<void>((r) => (done = r)) });
    Object.assign(server, { content: "Monday soup\n\nFriday\n", version: 2 });
    const heard = saver.remote();
    await new Promise((r) => setTimeout(r, 0));
    expect(shown).toEqual([]);
    done();
    await heard;
    expect(shown).toEqual([server.content]);
  });

  it("says when the note is gone", async () => {
    const gone = vi.fn();
    const saver = noteSaver("acme", "shared/Plans.md", "me", { content: server.content, version: 1 }, { read: () => {}, wrote: () => {}, apply: () => {}, state: () => {}, gone });
    server.gone = true;
    await saver.remote();
    expect(gone).toHaveBeenCalled();
  });
});

describe("the cursor", () => {
  it("moves from where the last update left it, not from where the keyboard did", () => {
    const box = { text: "top\n\nmine", at: [9, 9] as [number, number] };
    for (const more of ["A", "B", "C"]) followCaret(box, box.text.replace("\n\n", `${more.repeat(9)}\n\n`));
    expect(box.at).toEqual([box.text.length, box.text.length]);
  });

  const moved = (before: string, after: string, word: string) => after.slice(moveCaret(before, after, before.indexOf(word)));
  it("stays by its words when text arrives above, below or both", () => {
    expect(moved("one\n\nmine here\n", "one\n\ntwo\n\nmine here\n", "here")).toBe("here\n");
    expect(moved("mine here\n\nend\n", "mine here\n\nend\n\nmore\n", "here")).toMatch(/^here/);
    expect(moved("a\n\nmine here\n\nz\n", "A!\n\nmine here\n\nZ!\n", "here")).toMatch(/^here/);
  });

  it("stays on its own line among others like it", () => {
    const list = (updated: number, more = "") => `---\nupdated: ${updated}\n---\n\n- [ ] first thing\n\nmine:\n\n- [ ] \n\nend\n${more}`;
    const at = list(1).lastIndexOf("- [ ] ") + 6;
    expect(list(22, "\nadded\n").slice(0, moveCaret(list(1), list(22, "\nadded\n"), at))).toMatch(/mine:\n\n- \[ \] $/);
    const week = (end: string) => `# Week\n\ntop ${end}\n\nMonday\n\nnotes:\n\nTuesday\n\nnotes:\n\nbottom ${end}\n`;
    expect(week("new").slice(0, moveCaret(week("line"), week("new"), week("line").lastIndexOf("notes:") + 6))).toMatch(/Tuesday\n\nnotes:$/);
  });

  it("stays near its line when that one changed too", () => {
    const text = (n: number) => `top ${n}\n\nkept\n\nthe budget is ${n}\n\nend ${n}\n`;
    expect(text(2).slice(moveCaret(text(1), text(2), text(1).indexOf("budget")))).toMatch(/^budget/);
    expect(moveCaret("a\nb\nc", "x", 3)).toBeLessThanOrEqual(1);
  });
});
