import { afterEach, describe, expect, it, vi } from "vitest";
import { canRefresh, refreshPick } from "./pickStore.ts";
import type { DraftPick, PickedDraft } from "./pickText.ts";

vi.mock("../../theme.ts", () => ({ useIsDark: () => false }));

const pick = (kind: DraftPick["kind"], over: Partial<DraftPick> = {}): DraftPick => ({
  id: "p1",
  n: 1,
  name: "Prices",
  kind,
  on: { kind: "mine" },
  rect: { x: 0, y: 0, width: 1, height: 1 },
  part: { x: 0, y: 0, width: 1, height: 1 },
  sure: 1,
  at: "2026-12-24T12:00:00Z",
  ...over,
});
const NUMBERS = { name: "Numbers", id: "com.apple.Numbers" };

afterEach(() => vi.unstubAllGlobals());

describe("taking a pick again", () => {
  it("is offered for a whole app with an id and for selected text with its app, and no other without one place", () => {
    vi.stubGlobal("window", { wispDesktop: { point: { refresh: vi.fn() } } });
    expect(canRefresh(pick("app", { app: NUMBERS }))).toBe(true);
    expect(canRefresh(pick("app", { app: { name: "Numbers" } }))).toBe(false);
    expect(canRefresh(pick("text", { app: { name: "Numbers" } }))).toBe(true);
    expect(canRefresh(pick("text"))).toBe(false);
    expect(canRefresh(pick("element"))).toBe(true);
    expect(canRefresh(pick("app", { app: NUMBERS, on: { kind: "computer", computerId: "c" } }))).toBe(false);
    vi.stubGlobal("window", {});
    expect(canRefresh(pick("app", { app: NUMBERS }))).toBe(false);
  });

  it("says what isn't there any more, in words for what it was", async () => {
    vi.stubGlobal("window", { wispDesktop: { point: { refresh: async () => null } } });
    let draft: PickedDraft = { text: "", error: null };
    const said = async (p: DraftPick) => {
      await refreshPick(p, (change) => (draft = { ...draft, ...change(draft) }));
      return draft.error;
    };
    expect(await said(pick("text", { app: { name: "Safari" } }))).toBe("Nothing is selected in Safari any more.");
    expect(await said(pick("app", { app: NUMBERS }))).toBe("Numbers isn't on the screen any more.");
    expect(await said(pick("element"))).toBe("Prices isn't where it was. Point at it again.");
  });
});
