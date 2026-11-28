import { describe, expect, it, vi } from "vitest";

vi.mock("../../api.ts", () => ({ api: vi.fn(() => new Promise(() => {})), getToken: () => null, setToken: vi.fn() }));
vi.mock("../../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false, THEMES: [], useAppearance: () => ({}) }));
const { computersLine, notesLine } = await import("./home.tsx");
const { seenAfter } = await import("../../noteStatus.ts");

describe("the Profile's place tiles", () => {
  it("say how many computers are on and who is working", () => {
    expect(computersLine(2, ["Luna"])).toBe("2 on, Luna working");
    expect(computersLine(1, [])).toBe("1 on");
    expect(computersLine(0, [])).toBe("None on");
    expect(computersLine(3, ["Luna", "Larry"])).toBe("3 on, 2 working");
  });

  it("say how many notes Memory holds and how many are new", () => {
    expect(notesLine(148, 3)).toBe("148 notes, 3 new");
    expect(notesLine(1, 0)).toBe("1 note");
    expect(notesLine(null, 0)).toBe("");
  });

  it("count notes as new only after a first count, until Memory is opened", () => {
    expect(seenAfter(10, null, false)).toBe(10);
    expect(seenAfter(12, 10, false)).toBe(10);
    expect(seenAfter(12, 10, true)).toBe(12);
  });
});
