/** Two windows on one note: both people's words stay, and nothing loops. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../../api.ts";
import { draftKeyFor } from "../files/doc/drafts.ts";
import { followCaret, moveCaret, moveNote, noteSaver, openNotes } from "./noteSaver.ts";

const server = vi.hoisted(() => ({ content: "", version: 1, saves: 0, gone: false, token: "" }));
vi.mock("../../api.ts", () => ({
  getToken: () => server.token,
  api: vi.fn(async (method: string, _url: string, body?: { content: string; version?: number }) => {
    if (server.gone) throw Object.assign(new Error("Note not found"), { status: 404 });
    if (method === "GET") return { content: server.content, version: server.version };
    if (body!.version !== server.version) throw Object.assign(new Error("changed"), { status: 409 });
    server.content = body!.content;
    server.saves++;
    return { version: ++server.version };
  }),
}));

const kept = new Map<string, string>();
beforeEach(() => {
  vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
  Object.assign(server, { content: "Monday\n\nFriday\n", version: 1, saves: 0, gone: false, token: "acme" });
  kept.clear();
});
afterEach(() => vi.unstubAllGlobals());

const window_ = (workspace = "acme", person = "me") => {
  const shown = { text: server.content, state: "saved" };
  const saver = noteSaver(workspace, "shared/Plans.md", person, { content: server.content, version: server.version }, { read: () => {}, wrote: () => {}, apply: (t) => (shown.text = t), state: (s) => (shown.state = s) });
  return { saver, shown };
};

describe("renaming a note that's being written", () => {
  it("saves what was just typed first", async () => {
    const { saver } = window_();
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

describe("what's kept on this device", () => {
  it("comes back only for the same person in the same workspace", async () => {
    const { saver } = window_();
    saver.edit("Monday soup\n\nFriday\n");
    // one from before it said which workspace
    kept.set(draftKeyFor("me", "note:shared/Plans.md"), JSON.stringify({ text: "another workspace's", base: server.content, version: 1 }));
    for (const other of [window_("globex"), window_("acme", "someone else")]) {
      expect([other.saver.text, other.saver.dirty]).toEqual([server.content, false]);
      await other.saver.close();
    }
    expect(server.saves).toBe(0);
    const again = window_();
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
    const { saver } = window_();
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
    const a = window_();
    const b = window_();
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
    const a = window_();
    const b = window_();
    a.saver.edit("Monday soup\n\nFriday\n");
    await a.saver.flush();
    b.saver.edit("Monday stew\n\nFriday\n");
    await b.saver.close();
    expect(server.content).toBe("Monday soup\n\nFriday\n");
    expect(b.shown.state).toBe("conflict");
    const again = window_();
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
