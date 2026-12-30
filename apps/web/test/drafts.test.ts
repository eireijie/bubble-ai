import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DRAFTS_KEY, draftKey, keepWords } from "../src/drafts.ts";

// Words typed on the bar or a call that couldn't be sent: they end up in the chat's draft, in every window.

let stored: Record<string, string>;
const heard = vi.fn();
beforeEach(() => {
  stored = {};
  vi.stubGlobal("localStorage", { getItem: (k: string) => stored[k] ?? null, setItem: (k: string, v: string) => { stored[k] = v; } });
  vi.stubGlobal("StorageEvent", class { constructor(readonly type: string, readonly init: object) {} });
  vi.stubGlobal("window", { dispatchEvent: heard });
});
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });
const drafts = () => JSON.parse(stored[DRAFTS_KEY] ?? "{}");

describe("keeping words that couldn't be sent", () => {
  it("puts them after what that chat's box has already, and leaves the rest of it and other chats alone", () => {
    const files = [{ id: "f1", name: "a.pdf" }];
    stored[DRAFTS_KEY] = JSON.stringify({ [draftKey("dm1")]: { text: "Half a", files, replyTo: null }, [draftKey("dm1", "t1")]: { text: "thread", files: [], replyTo: null } });
    expect(keepWords("dm1", "Why is this higher?")).toBe(true);
    expect(drafts()).toEqual({ [draftKey("dm1")]: { text: "Half a Why is this higher?", files, replyTo: null }, [draftKey("dm1", "t1")]: { text: "thread", files: [], replyTo: null } });
    // this window's own boxes are told; others hear of it from the browser
    expect(heard).toHaveBeenCalledWith(expect.objectContaining({ type: "storage", init: { key: DRAFTS_KEY } }));
    expect(keepWords("dm2", "New")).toBe(true);
    expect(drafts()[draftKey("dm2")]).toEqual({ text: "New", files: [], replyTo: null });
  });

  it("says when it kept nothing", () => {
    expect(keepWords("dm1", "  ")).toBe(false);
    vi.stubGlobal("localStorage", { getItem: () => { throw new Error("off"); } });
    expect(keepWords("dm1", "words")).toBe(false);
    expect(heard).not.toHaveBeenCalled();
  });
});
