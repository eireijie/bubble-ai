/** Two windows on one note: both people's words stay, and nothing loops. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { draftKeyFor } from "../files/doc/drafts.ts";
import { followCaret, moveCaret, noteSaver } from "./noteSaver.ts";

const server = vi.hoisted(() => ({ content: "", version: 1, saves: 0, gone: false, token: "token-a", auths: [] as (string | undefined)[] }));
vi.mock("../../api.ts", () => ({
  getToken: () => server.token,
  api: vi.fn(async (method: string, _url: string, body?: { content: string; version?: number }, init?: { headers?: Record<string, string> }) => {
    server.auths.push(init?.headers?.authorization);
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
  Object.assign(server, { content: "Monday\n\nFriday\n", version: 1, saves: 0, gone: false, token: "token-a", auths: [] });
  kept.clear();
});
afterEach(() => vi.unstubAllGlobals());

const window_ = (workspaceId = "org-a", userId = "me") => {
  const shown = { text: server.content, state: "saved" };
  const saver = noteSaver(workspaceId, "shared/Plans.md", userId, { content: server.content, version: server.version }, { read: () => {}, wrote: () => {}, apply: (t) => (shown.text = t), state: (s) => (shown.state = s) });
  return { saver, shown };
};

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

describe("note drafts", () => {
  it("restores only for the same workspace and person, ignoring unscoped legacy drafts", async () => {
    vi.useFakeTimers();
    try {
      const original = window_();
      original.saver.edit("Monday soup\n\nFriday\n");
      kept.set(draftKeyFor("me", "note:shared/Plans.md"), JSON.stringify({ text: "legacy secret", base: server.content, version: 1 }));
      const otherOrg = window_("org-b");
      const otherUser = window_("org-a", "someone-else");
      expect(otherOrg.saver.text).toBe(server.content);
      expect(otherUser.saver.text).toBe(server.content);
      await otherOrg.saver.flush();
      await otherUser.saver.flush();
      expect(server.saves).toBe(0);
      const restored = window_();
      expect(restored.saver.text).toBe("Monday soup\n\nFriday\n");
      expect(restored.saver.dirty).toBe(true);
      await restored.saver.close();
      await original.saver.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports failed persistence without hiding save state, and reports recovery", async () => {
    const persisted = vi.fn();
    const state = vi.fn();
    const setItem = vi.fn<() => void>(() => { throw new Error("quota exceeded"); });
    vi.stubGlobal("localStorage", { getItem: () => null, setItem, removeItem: () => {} });
    const saver = noteSaver("org-a", "shared/Plans.md", "me", { content: server.content, version: 1 }, { read: () => {}, wrote: () => {}, apply: () => {}, state, persisted });
    saver.edit("unsaved text");
    expect(persisted).toHaveBeenLastCalledWith(false);
    expect(state).toHaveBeenLastCalledWith("saving", undefined);
    expect(saver.dirty).toBe(true);
    setItem.mockImplementation(() => {});
    saver.edit("more unsaved text");
    expect(persisted).toHaveBeenLastCalledWith(true);
    await saver.close();
    expect(server.content).toBe("more unsaved text");
    expect(saver.status).toBe("saved");
  });
});

describe("a note's saver and the page", () => {
  it("waits for a half-typed word before their text goes in", async () => {
    let done = () => {};
    const shown: string[] = [];
    const saver = noteSaver("org-a", "shared/Plans.md", "me", { content: server.content, version: 1 }, { read: () => {}, wrote: () => {}, apply: (t) => shown.push(t), state: () => {}, settled: () => new Promise<void>((r) => (done = r)) });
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
    const saver = noteSaver("org-a", "shared/Plans.md", "me", { content: server.content, version: 1 }, { read: () => {}, wrote: () => {}, apply: () => {}, state: () => {}, gone });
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
});

describe("note saves after switching organizations", () => {
  it("saves with the sign-in the note was opened with, even after switching organizations", async () => {
    const a = window_();
    server.token = "token-b";
    a.saver.edit("Monday soup\n\nFriday\n");
    await a.saver.flush();
    expect(server.auths.filter(Boolean).every((h) => h === "Bearer token-a")).toBe(true);
    expect(server.auths.some((h) => h === "Bearer token-a")).toBe(true);
  });
});
