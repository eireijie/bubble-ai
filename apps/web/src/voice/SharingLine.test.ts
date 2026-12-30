import { afterEach, describe, expect, it, vi } from "vitest";
import { mount, words, type Mounted } from "../views/testHooks.ts";
import type { LiveNow } from "./macWork.ts";
import { SharingLine, sharingWords } from "./SharingLine.tsx";

// The small chat's own word on what its agent sees, for when the bar is on another screen.

vi.mock("react", async (original) => (await import("../views/testHooks.ts")).hookMocks(await original()));
let page: Mounted | null = null;
afterEach(() => { page?.dispose(); vi.unstubAllGlobals(); });

const now = (over: Partial<LiveNow> = {}): LiveNow => ({ id: 1, agentId: "a1", agentName: "Scout", channelId: "dm1", mention: false, voice: false, mode: "watch", surface: { kind: "window", id: 7, app: "Numbers" }, paused: false, ...over });
const flush = () => new Promise((r) => setTimeout(r, 0));

function open(first: LiveNow | null, channelId = "dm1") {
  let say!: (s: LiveNow | null) => void;
  const off = vi.fn();
  vi.stubGlobal("window", { wispDesktop: { live: { state: async () => first, onState: (fn: typeof say) => { say = fn; return off; } } } });
  page = mount(() => SharingLine({ channelId }));
  const text = () => words(page!.render()) || null;
  return { text, say: (s: LiveNow | null) => say(s), off };
}

describe("the small chat's sharing line", () => {
  it("says what the agent sees and where it works", () => {
    expect(sharingWords(now())).toBe("Sees Numbers");
    expect(sharingWords(now({ mode: "guide", surface: { kind: "display", id: "1" } }))).toBe("Sees your screen");
    expect(sharingWords(now({ mode: "together" }))).toBe("Sees Numbers and works on this Mac");
    expect(sharingWords(now({ paused: true, mode: "together" }))).toBe("Paused, so it can't see your screen");
    expect(sharingWords(now({ mode: "own" }))).toBe("On its own computer");
    expect(sharingWords(now({ surface: { kind: "none" } }))).toBe("Can't see your screen right now");
  });

  it("follows the Mac app, for this window's chat only, and goes when the sharing ends", async () => {
    const f = open(now());
    expect(f.text()).toBeNull();
    await flush();
    expect(f.text()).toBe("Sees Numbers");
    f.say(now({ paused: true }));
    expect(f.text()).toBe("Paused, so it can't see your screen");
    f.say(now({ channelId: "team" }));
    expect(f.text()).toBeNull();
    f.say(null);
    expect(f.text()).toBeNull();
    page!.dispose();
    expect(f.off).toHaveBeenCalledOnce();
  });

  it("is nothing where the app can't share", () => {
    vi.stubGlobal("window", {});
    page = mount(() => SharingLine({ channelId: "dm1" }));
    expect(page.tree).toBeNull();
  });
});
