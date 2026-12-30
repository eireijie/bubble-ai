import { describe, expect, it } from "vitest";
import { href, parseRoute } from "../../router.ts";
import type { DriveEntry } from "@bubble-ai/core/src/drive.ts";
import { Writing, WRITING_MS } from "./activity.ts";
import { firstLines } from "./previews.ts";
import { sheetCells, sheetHead } from "./sheet.ts";
import { agentPath, crumbs, folderSize, freeName, inOrder, kindOf, parentOf, parseCsv, placeOf, resolveIn, rootName, rootOf, sizeLabel, sorted, whenLabel, whenWord, type Who } from "./paths.ts";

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
  it.each(["shared", "shared/Suppliers/Supplier list.md", "agents/agt_1/50% off #2?.md", "trash", "recent", "storage/s1/a b", "computer/c1"])("holds %s and gives it back", (path) => {
    const route = parseRoute(href({ view: "files", path }));
    expect(route).toEqual({ view: "files", path });
  });

  it("says which place it is", () => {
    expect(placeOf(null)).toEqual({ kind: "drive", path: "" });
    expect(placeOf("shared/a")).toEqual({ kind: "drive", path: "shared/a" });
    expect(placeOf("trash")).toEqual({ kind: "trash" });
    expect(placeOf("recent")).toEqual({ kind: "recent" });
    expect(placeOf("storage/s1")).toEqual({ kind: "storage", id: "s1", path: "/" });
    expect(placeOf("storage/s1/a/b")).toEqual({ kind: "storage", id: "s1", path: "/a/b" });
    expect(placeOf("computer/c1")).toEqual({ kind: "computer", id: "c1" });
  });
});

describe("names", () => {
  it("calls top folders what the board does", () => {
    expect(["shared", "people/usr_me", "people/usr_sam", "agents/agt_scout", "teams/team_1"].map((r) => rootName(r, who))).toEqual(["Shared", "Only you", "Sam Baker", "Scout", "bakery-ops"]);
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

  it("says when after who, the way it's said", () => {
    const now = new Date(2026, 11, 21, 20, 0);
    const at = (...d: [number, number, number, number?, number?]) => whenWord(new Date(...d).toISOString(), now);
    expect([at(2026, 11, 21, 0, 48), at(2026, 11, 20, 9), at(2026, 11, 19, 9), at(2026, 11, 3, 9)]).toEqual(["12:48 AM", "yesterday", "Saturday", "Dec 3"]);
  });

  it("sorts by a column either way, folders always first", () => {
    const e = (name: string, size: number | null, updatedAt: string, items?: number) => ({ name, size, updatedAt, kind: size === null ? "folder" : "file", items }) as DriveEntry;
    const all = [e("b.txt", 5, "2026-01-01"), e("Z", null, "2026-01-01", 1), e("a.txt", 900, "2026-05-01"), e("A", null, "2026-02-01", 9), e("a10.txt", 1, "2026-09-01"), e("a9.txt", 2, "2026-08-01")];
    const names = (by: "name" | "changed" | "size", down = false) => sorted(all, { by, down }).map((x) => x.name);
    expect(names("name")).toEqual(["A", "Z", "a.txt", "a9.txt", "a10.txt", "b.txt"]);
    expect(names("name", true)).toEqual(["Z", "A", "b.txt", "a10.txt", "a9.txt", "a.txt"]);
    expect(names("changed")).toEqual(["A", "Z", "a10.txt", "a9.txt", "a.txt", "b.txt"]);
    expect(names("size")).toEqual(["A", "Z", "a.txt", "b.txt", "a9.txt", "a10.txt"]);
    expect(sorted(all, null).map((x) => x.name)).toEqual(inOrder(all).map((x) => x.name));
  });

  it("puts folders first, then the newest", () => {
    const e = (name: string, kind: string, updatedAt: string) => ({ name, kind, updatedAt });
    expect(inOrder([e("old", "file", "2026-01-01"), e("b", "folder", "2026-01-01"), e("new", "file", "2026-12-01"), e("a", "folder", "2025-01-01")]).map((x) => x.name)).toEqual(["a", "b", "new", "old"]);
  });

  it("knows how each kind opens", () => {
    const kind = (name: string) => kindOf({ kind: "file", name });
    expect(["a.md", "a.pdf", "a.PNG", "a.svg", "a.mp3", "a.mov", "a.csv", "a.xlsx", "a.ts", "a.zip"].map(kind)).toEqual(["doc", "pdf", "image", "image", "audio", "video", "csv", "sheet", "text", "other"]);
  });

  it("reads CSV with quotes, and stops at a long one", () => {
    expect(parseCsv('a,b\r\n"x, y","say ""hi"""\n').rows).toEqual([["a", "b"], ["x, y", 'say "hi"']]);
    expect(parseCsv("1\n2\n3\n", ",", 2)).toEqual({ rows: [["1"], ["2"]], cut: true });
  });
});

describe("the picture on a card", () => {
  it("draws a doc's first lines as plain words", () => {
    const lines = firstLines("---\ntitle: x\n---\n# December orders\n\n| Item | Bags |\n|---|---|\n| Rye, 8 kg | 1 |\n- [ ] **Call** [the mill](https://x.test)\nSee [[Hollis Mill|the mill]]\n", true);
    expect(lines).toEqual([{ text: "December orders", head: true }, { text: "Item   Bags" }, { text: "Rye, 8 kg   1" }, { text: "• Call the mill" }, { text: "See the mill" }]);
    // never as anything that could run
    expect(firstLines("<script>alert(1)</script>", true)).toEqual([{ text: "<script>alert(1)</script>" }]);
  });

  it("keeps a text file's own lines, and stops early in a long one", () => {
    expect(firstLines("\n\nif a:\n  b\n\nc", false).map((l) => l.text)).toEqual(["if a:", "  b", "", "c"]);
    expect(firstLines("x\n".repeat(500), false)).toHaveLength(16);
    expect(firstLines("y".repeat(5000), true)[0]!.text).toHaveLength(160);
  });

  it("reads a spreadsheet's first rows: words, numbers, gaps", () => {
    const xml = '<sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>Q&amp;A</t></is></c></row><row r="2"/><row r="3"><c r="A3"><v>12.5</v></c><c r="B3"><f>SUM(A1:A2)</f><v>7</v></c><c r="ZZ3"><v>9</v></c></row></sheetData>';
    expect(sheetCells(xml, ["Item"], 7, 4)).toEqual([["Item", "", "Q&A"], [], ["12.5", "7"]]);
    expect(sheetCells(xml, ["Item"], 1, 4)).toHaveLength(1);
  });

  it("opens the zip itself, and shrugs at one that isn't", async () => {
    // a real, tiny .xlsx: sheet1 deflated, shared strings stored
    const { deflateRawSync } = await import("node:zlib");
    const enc = new TextEncoder();
    const files = [
      { name: "xl/worksheets/sheet1.xml", text: '<row r="1"><c r="A1" t="s"><v>1</v></c><c r="B1"><v>3</v></c></row>', pack: true },
      { name: "xl/sharedStrings.xml", text: "<sst><si><t>no</t></si><si><r><t>Fl</t></r><r><t>our</t></r></si></sst>", pack: false },
    ];
    const chunks: Uint8Array[] = [];
    const list: Uint8Array[] = [];
    let at = 0;
    for (const f of files) {
      const raw = enc.encode(f.text);
      const data = f.pack ? new Uint8Array(deflateRawSync(raw)) : raw;
      const name = enc.encode(f.name);
      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true), local.setUint16(8, f.pack ? 8 : 0, true), local.setUint32(18, data.length, true), local.setUint16(26, name.length, true);
      const central = new DataView(new ArrayBuffer(46));
      central.setUint32(0, 0x02014b50, true), central.setUint16(10, f.pack ? 8 : 0, true), central.setUint32(20, data.length, true), central.setUint16(28, name.length, true), central.setUint32(42, at, true);
      chunks.push(new Uint8Array(local.buffer), name, data);
      list.push(new Uint8Array(central.buffer), name);
      at += 30 + name.length + data.length;
    }
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true), end.setUint16(10, files.length, true), end.setUint32(16, at, true);
    const zip = new Uint8Array(await new Blob([...chunks, ...list, new Uint8Array(end.buffer)] as BlobPart[]).arrayBuffer());
    expect(await sheetHead(zip)).toEqual([["Flour", "3"]]);
    expect(await sheetHead(enc.encode("not a zip at all, just words"))).toEqual([]);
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
