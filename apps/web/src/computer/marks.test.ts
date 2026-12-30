import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ComputerMarks } from "@bubble-ai/core";
import { api } from "../api.ts";
import { askMarks, marksHeard, screenKey, takeDown, useMarks } from "./marks.ts";

vi.mock("../api.ts", () => ({ api: vi.fn(), uploadFile: vi.fn(), getToken: () => "token", ApiError: class extends Error {} }));

let ids = 0;
/** A set as the hub sends it: a new id each time, its marks m1, m2. */
const set = (computerId: string, screen: string | null, over: Partial<ComputerMarks> = {}): ComputerMarks => ({ id: `set-${++ids}`, computerId, screen, agentId: screen ?? "scout", marks: [{ id: "m1", kind: "box", at: { x: 0.1, y: 0.1, width: 0.2, height: 0.1 }, label: "here" }, { id: "m2", kind: "circle", at: { x: 0.5, y: 0.5, width: 0.2, height: 0.1 } }], ...over });
const heard = (marks: ComputerMarks | null, computerId = marks!.computerId, screen = marks!.screen) => marksHeard({ computerId, screen, marks });
const on = (computerId: string, screen: string | null) => useMarks.getState().sets[screenKey(computerId, screen)];
const posts = () => vi.mocked(api).mock.calls.filter(([method]) => method === "POST");

beforeEach(() => {
  vi.mocked(api).mockReset().mockResolvedValue({});
  useMarks.setState({ sets: {} });
});

describe("whose screen marks are on", () => {
  it("never shows another computer's or another agent's screen's marks", () => {
    const desk = set("desk", "scout"), pip = set("desk", "pip"), shared = set("desk", null), mini = set("mini", "scout");
    for (const s of [desk, pip, shared, mini]) heard(s);
    expect(on("desk", "scout")?.id).toBe(desk.id);
    expect(on("desk", "pip")?.id).toBe(pip.id);
    expect(on("desk", null)?.id).toBe(shared.id);
    expect(on("mini", "scout")?.id).toBe(mini.id);
    expect(on("mini", null)).toBeUndefined();
    heard(null, "desk", "scout");
    expect(on("desk", "scout")).toBeUndefined();
    expect(on("mini", "scout")?.id).toBe(mini.id);
  });

  it("keeps nothing that says it's another screen's than the one it came for", () => {
    heard(set("mini", "scout"), "desk", "scout");
    heard(set("desk", "pip"), "desk", "scout");
    expect(useMarks.getState().sets).toEqual({});
  });

  it("asks for one screen, and keeps only that screen's answer", async () => {
    const marks = set("desk", "scout");
    vi.mocked(api).mockResolvedValue({ marks });
    await askMarks("desk", "scout");
    expect(api).toHaveBeenLastCalledWith("GET", "/api/computers/desk/marks?agent=scout");
    expect(on("desk", "scout")?.id).toBe(marks.id);
    await askMarks("desk", null);
    expect(api).toHaveBeenLastCalledWith("GET", "/api/computers/desk/marks");
    expect(on("desk", null)).toBeUndefined();
  });

  it("drops an answer that was asked before something newer was heard", async () => {
    let answer!: (r: unknown) => void;
    vi.mocked(api).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const asked = askMarks("desk", "scout");
    heard(null, "desk", "scout");
    answer({ marks: set("desk", "scout") });
    await asked;
    expect(on("desk", "scout")).toBeUndefined();
  });
});

describe("taking marks down", () => {
  it("is at once, told to the hub once, and not undone by what's still on its way", () => {
    const marks = set("desk", "scout");
    heard(marks);
    takeDown("desk", "scout", marks.id, ["m1"]);
    takeDown("desk", "scout", marks.id, ["m1"]);
    expect(on("desk", "scout")?.marks.map((m) => m.id)).toEqual(["m2"]);
    expect(posts()).toEqual([["POST", "/api/computers/desk/marks/clear", { set: marks.id, marks: ["m1"], agent: "scout" }]]);
    heard(marks);
    expect(on("desk", "scout")?.marks.map((m) => m.id)).toEqual(["m2"]);
    // the agent draws again: a new set, whose first mark is another one
    heard(set("desk", "scout"));
    expect(on("desk", "scout")?.marks).toHaveLength(2);
  });

  it("clears only the set that was on screen", () => {
    const old = set("desk", null), now = set("desk", null);
    heard(old);
    heard(now);
    takeDown("desk", null, old.id);
    expect(on("desk", null)?.marks).toHaveLength(2);
    expect(posts()).toEqual([]);
    takeDown("desk", null, now.id);
    expect(on("desk", null)).toBeUndefined();
    expect(posts()).toEqual([["POST", "/api/computers/desk/marks/clear", { set: now.id }]]);
  });
});
