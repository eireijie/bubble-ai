import { describe, expect, it } from "vitest";
import { href, parseRoute } from "../../router.ts";
import { Writing, WRITING_MS } from "./activity.ts";
import { agentPath, crumbs, folderSize, freeName, inOrder, kindOf, parentOf, parseCsv, placeOf, resolveIn, rootName, rootOf, sizeLabel, whenLabel, type Who } from "./paths.ts";

const who: Who = {
  meId: "usr_me",
  members: [
    { id: "usr_me", name: "Maya Fields" },
    { id: "usr_sam", name: "Sam Baker" },
  ],
  agents: [
    { id: "agt_atlas", name: "Atlas", handle: "atlas" },
    { id: "agt_scout", name: "Scout", handle: "scout" },
  ],
  teams: [{ id: "team_1", name: "bakery-ops" }],
};

describe("the address", () => {
  it.each(["shared", "shared/Suppliers/Supplier list.md", "agents/agt_1/50% off #2?.md", "trash", "storage/s1/a b", "computer/c1"])("holds %s and gives it back", (path) => {
    const route = parseRoute(href({ view: "files", path }));
    expect(route).toEqual({ view: "files", path });
  });

  it("says which place it is", () => {
    expect(placeOf(null)).toEqual({ kind: "drive", path: "" });
    expect(placeOf("shared/a")).toEqual({ kind: "drive", path: "shared/a" });
    expect(placeOf("trash")).toEqual({ kind: "trash" });
    expect(placeOf("storage/s1")).toEqual({ kind: "storage", id: "s1", path: "/" });
    expect(placeOf("storage/s1/a/b")).toEqual({ kind: "storage", id: "s1", path: "/a/b" });
    expect(placeOf("computer/c1")).toEqual({ kind: "computer", id: "c1" });
  });
});

describe("names", () => {
  it("calls top folders what the board does", () => {
    expect(["shared", "people/usr_me", "people/usr_sam", "agents/agt_scout", "teams/team_1"].map((r) => rootName(r, who))).toEqual(["Shared", "Only you", "Sam Baker's files", "Scout's files", "bakery-ops"]);
  });

  it("makes a trail without .md handling folders", () => {
    expect(rootOf("people/usr_me/a/b")).toBe("people/usr_me");
    expect(parentOf("shared/a/b")).toBe("shared/a");
    expect(parentOf("shared")).toBe("");
    expect(crumbs("shared/Suppliers/x.md", who).map((c) => c.name)).toEqual(["Shared", "Suppliers", "x.md"]);
  });

  it("writes a path the way an agent's file tools take it", () => {
    expect(agentPath("shared/a.md", "agt_atlas", who)).toBe("shared/a.md");
    expect(agentPath("people/usr_me/a.md", "agt_atlas", who)).toBe("person/a.md");
    expect(agentPath("agents/agt_atlas/a.md", "agt_atlas", who)).toBe("me/a.md");
    expect(agentPath("agents/agt_scout/a.md", "agt_atlas", who)).toBe("agents/scout/a.md");
    expect(agentPath("teams/team_1/a.md", "agt_atlas", who)).toBe("teams/bakery-ops/a.md");
  });

  it("finds a free name, and what a doc's picture points at", () => {
    expect(freeName("Menu.md", ["menu.md", "Menu (2).md"])).toBe("Menu (3).md");
    expect(resolveIn("shared/a/doc.md", "pic%20one.png")).toBe("shared/a/pic one.png");
    expect(resolveIn("shared/a/doc.md", "../b/p.png")).toBe("shared/b/p.png");
    expect(resolveIn("shared/a/doc.md", "/shared/p.png")).toBe("shared/p.png");
    for (const outside of ["https://x.test/p.png", "//x.test/p.png", "data:image/png;base64,AA", "../../../etc/passwd"]) expect(resolveIn("shared/a/doc.md", outside)).toBeNull();
  });
});

describe("the list", () => {
  it("says dates and sizes like the board", () => {
    const now = new Date(2026, 11, 21, 20, 0);
    const at = (...d: [number, number, number, number?, number?]) => whenLabel(new Date(...d).toISOString(), now);
    expect(whenLabel(new Date(now.getTime() - 20_000).toISOString(), now)).toBe("Now");
    expect(at(2026, 11, 21, 19, 52)).toBe("Today, 7:52 PM");
    expect(at(2026, 11, 20, 9)).toBe("Yesterday");
    expect(at(2026, 11, 18, 9)).toBe("Friday");
    expect(at(2026, 11, 12, 9)).toBe("Dec 12");
    expect(at(2025, 11, 12, 9)).toBe("Dec 12, 2025");
    expect([sizeLabel(4200), sizeLabel(212_000), sizeLabel(1_100_000), sizeLabel(362), sizeLabel(null)]).toEqual(["4 KB", "212 KB", "1.1 MB", "362 B", ""]);
    expect([folderSize({ items: 18, folders: 0 }), folderSize({ items: 1, folders: 0 }), folderSize({ items: 3, folders: 1 }), folderSize({})]).toEqual(["18 files", "1 file", "3 items", ""]);
  });

  it("puts folders first, then the newest", () => {
    const e = (name: string, kind: string, updatedAt: string) => ({ name, kind, updatedAt });
    expect(inOrder([e("old", "file", "2026-01-01"), e("b", "folder", "2026-01-01"), e("new", "file", "2026-12-01"), e("a", "folder", "2025-01-01")]).map((x) => x.name)).toEqual(["a", "b", "new", "old"]);
  });

  it("knows how each kind opens", () => {
    const kind = (name: string) => kindOf({ kind: "file", name });
    expect(["a.md", "a.pdf", "a.PNG", "a.svg", "a.mp3", "a.mov", "a.csv", "a.ts", "a.zip"].map(kind)).toEqual(["doc", "pdf", "image", "image", "audio", "video", "csv", "text", "other"]);
  });

  it("reads CSV with quotes, and stops at a long one", () => {
    expect(parseCsv('a,b\r\n"x, y","say ""hi"""\n').rows).toEqual([["a", "b"], ["x, y", 'say "hi"']]);
    expect(parseCsv("1\n2\n3\n", ",", 2)).toEqual({ rows: [["1"], ["2"]], cut: true });
  });
});

describe("“is writing”", () => {
  const now = Date.parse("2026-12-21T20:00:00Z");
  const file = (version: number, kind: "agent" | "user", ago: number) => ({ id: "f", path: "shared/a", name: "a", kind: "file" as const, size: 1, mime: null, version, createdAt: null, updatedAt: new Date(now - ago).toISOString(), updatedBy: { kind, id: "x" }, access: "edit" as const });

  it("is only said about an agent's change from the last few seconds", () => {
    expect(new Writing().see([file(1, "agent", 3000)], now).get("f")).toBe("x");
    expect(new Writing().see([file(1, "agent", 60_000)], now).size).toBe(0);
    expect(new Writing().see([file(1, "user", 3000)], now).size).toBe(0);
  });

  it("starts when an agent saves a new version, and ends by itself", () => {
    const w = new Writing();
    w.see([file(1, "user", 90_000)], now);
    expect(w.see([file(2, "agent", 0)], now + 1000).get("f")).toBe("x");
    expect(w.next(now + 1000)).toBe(now + 1000 + WRITING_MS);
    expect(w.see([file(2, "agent", 0)], now + 1000 + WRITING_MS + 1).size).toBe(0);
  });

  it("stops at once when a person saves over it", () => {
    const w = new Writing();
    w.see([file(1, "agent", 0)], now);
    expect(w.see([file(2, "user", 0)], now + 500).size).toBe(0);
  });
});
