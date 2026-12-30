import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { perform, type Driver } from "./driver.ts";
import { deviceFiles, nameMatcher, OWN_FOLDER } from "./device-files.ts";

let home: string;
let outside: string;

beforeAll(async () => {
  home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "devfiles-home-")));
  outside = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "devfiles-out-")));
  await fs.mkdir(path.join(home, "Documents", "taxes"), { recursive: true });
  await fs.mkdir(path.join(home, "node_modules", "junk"), { recursive: true });
  await fs.writeFile(path.join(home, "Documents", "taxes", "Return-2025.pdf"), "%PDF-1.4 not really");
  await fs.writeFile(path.join(home, "Documents", "plan.md"), "# Plan\nship the device tools\nthen rest\n");
  await fs.writeFile(path.join(home, "node_modules", "junk", "plan.md"), "ship it from node_modules\n");
  await fs.writeFile(path.join(home, "photo.bin"), Buffer.from([1, 0, 2, 3]));
  await fs.writeFile(path.join(outside, "secret.txt"), "nope");
});

afterAll(async () => {
  await fs.rm(home, { recursive: true, force: true });
  await fs.rm(outside, { recursive: true, force: true });
});

const noTools = async () => false;

describe("device files", () => {
  it("lists, reads by lines, writes and edits inside the home folder", async () => {
    const f = deviceFiles(home, { has: noTools });
    const top = await f.list();
    // paths go back from the home folder (~/…), never the device's real one
    expect(top.path).toBe("~");
    expect(top.entries.map((e) => e.name)).toEqual(["Documents", "node_modules", "photo.bin"]);
    const r = await f.read("~/Documents/plan.md", 2, 1);
    expect(r).toMatchObject({ text: "ship the device tools", from: 2, lines: 4, truncated: true });
    // relative paths are from the home folder, not wherever the device runs
    expect((await f.read("Documents/plan.md")).text).toContain("# Plan");
    const w = await f.write("~/notes/new/today.txt", "hello\nworld\n");
    expect(w).toEqual({ path: "~/notes/new/today.txt", bytes: 12 });
    expect(await f.edit("notes/new/today.txt", "world", "there")).toMatchObject({ replaced: 1 });
    expect(await fs.readFile(path.join(home, "notes", "new", "today.txt"), "utf8")).toBe("hello\nthere\n");
    await f.write("notes/twice.txt", "a a a");
    await expect(f.edit("notes/twice.txt", "a", "b")).rejects.toThrow(/3 times/);
    expect(await f.edit("notes/twice.txt", "a", "b", true)).toMatchObject({ replaced: 3 });
    await expect(f.edit("notes/twice.txt", "zzz", "b")).rejects.toThrow(/isn't in/);
  });

  it("keeps out of everything outside the home folder, and binary files", async () => {
    const f = deviceFiles(home, { has: noTools });
    await expect(f.read(path.join(outside, "secret.txt"))).rejects.toThrow(/home folder/);
    await expect(f.read("../" + path.basename(outside) + "/secret.txt")).rejects.toThrow(/home folder/);
    await expect(f.write(path.join(outside, "x.txt"), "x")).rejects.toThrow(/home folder/);
    // a link out of the home folder doesn't get around it
    await fs.symlink(outside, path.join(home, "sneaky"));
    await expect(f.read("sneaky/secret.txt")).rejects.toThrow(/home folder/);
    await fs.rm(path.join(home, "sneaky"));
    await expect(f.read("photo.bin")).rejects.toThrow(/isn't a text file/);
    await expect(f.read("Documents")).rejects.toThrow(/is a folder/);
  });

  // Windows has no find or grep like Linux's; its own way works everywhere
  for (const platform of process.platform === "win32" ? (["win32"] as const) : (["linux", "win32"] as const)) {
    it(`searches by name and by content with ${platform === "linux" ? "find and grep" : "its own walk"}`, async () => {
      const f = deviceFiles(home, { has: noTools, platform });
      const byName = await f.search("return", "name");
      expect(byName.via).toBe(platform === "linux" ? "find" : "walk");
      expect(byName.root).toBe("~");
      expect(byName.matches.map((m) => m.path)).toEqual(["~/Documents/taxes/Return-2025.pdf"]);
      const glob = await f.search("*.md", "name");
      // node_modules is never searched
      expect(glob.matches.map((m) => m.path)).toEqual(["~/Documents/plan.md"]);
      const byText = await f.search("DEVICE TOOLS", "content");
      expect(byText.via).toBe(platform === "linux" ? "grep" : "walk");
      expect(byText.matches).toEqual([{ path: "~/Documents/plan.md", line: 2, text: "ship the device tools" }]);
      // in one folder only
      expect((await f.search("ship", "content", "~/Documents/taxes")).matches).toEqual([]);
    });
  }

  it("copies whole files exactly, never over one that's there", async () => {
    const f = deviceFiles(home, { has: noTools });
    const got = await f.get("~/photo.bin");
    expect(got).toMatchObject({ path: "~/photo.bin", name: "photo.bin" });
    expect([...got.data]).toEqual([1, 0, 2, 3]);
    expect(await f.put("~/Copies/photo.bin", got.data)).toEqual({ path: "~/Copies/photo.bin", bytes: 4 });
    expect(await f.put("~/Copies/photo.bin", Buffer.from("x"))).toEqual({ path: "~/Copies/photo (1).bin", bytes: 1 });
    expect([...(await fs.readFile(path.join(home, "Copies", "photo.bin")))]).toEqual([1, 0, 2, 3]);
    await expect(f.get("Documents")).rejects.toThrow(/is a folder/);
    await expect(f.put(path.join(outside, "x.bin"), Buffer.from("x"))).rejects.toThrow(/home folder/);
  });

  it("deletes to the Trash where there is one, else for good; never the home folder or outside it", async () => {
    for (const n of ["a.txt", "b.txt", "c.txt"]) await fs.writeFile(path.join(home, n), n);
    await fs.mkdir(path.join(home, "old-dir"));
    const mac = deviceFiles(home, { has: noTools, platform: "darwin" });
    expect(await mac.remove(["~/a.txt", "old-dir", "~/missing.txt"])).toEqual({ deleted: ["~/a.txt", "~/old-dir"], missing: ["~/missing.txt"], trash: true });
    expect((await fs.readdir(path.join(home, ".Trash"))).sort()).toEqual(["a.txt", "old-dir"]);
    // the same name again in the Trash: kept apart
    await fs.writeFile(path.join(home, "a.txt"), "again");
    await mac.remove(["a.txt"]);
    expect((await fs.readdir(path.join(home, ".Trash"))).sort()).toEqual(["a 1.txt", "a.txt", "old-dir"]);
    const linux = deviceFiles(home, { has: noTools, platform: "linux" });
    await linux.remove(["b.txt"]);
    expect(await fs.readdir(path.join(home, ".local/share/Trash/files"))).toEqual(["b.txt"]);
    expect(await fs.readFile(path.join(home, ".local/share/Trash/info/b.txt.trashinfo"), "utf8")).toMatch(/^\[Trash Info\]\nPath=.*b\.txt\nDeletionDate=/);
    const win = deviceFiles(home, { has: noTools, platform: "win32" });
    expect(await win.remove(["c.txt"])).toEqual({ deleted: ["~/c.txt"], missing: [], trash: false });
    await expect(fs.stat(path.join(home, "c.txt"))).rejects.toThrow();
    await expect(win.remove(["~"])).rejects.toThrow(/whole home folder/);
    expect(await win.remove([path.join(outside, "secret.txt")])).toMatchObject({ deleted: [], missing: [path.join(outside, "secret.txt")] });
    expect(await fs.readFile(path.join(outside, "secret.txt"), "utf8")).toBe("nope");
  });

  describe("Bubble AI's own folder", () => {
    let h: string;
    const config = '{"name":"Mac","token":"wsp_secret","allowFullAccess":false}';
    beforeAll(async () => {
      h = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "devfiles-own-")));
      for (const d of [".bubble-ai/data", ".bubble-ai/agents/scout", ".bubble-ai/computers/vm1/files", ".bubble-beta", "Library/Application Support/Bubble AI", "elsewhere/agents/scout"]) await fs.mkdir(path.join(h, d), { recursive: true });
      for (const f of [".bubble-ai/node.json", ".bubble-beta/node.json", "elsewhere/node.json", "Library/Application Support/Bubble AI/desktop.json"]) await fs.writeFile(path.join(h, f), config);
      await fs.writeFile(path.join(h, ".bubble-ai/agent-tokens.json"), "{}");
      await fs.writeFile(path.join(h, ".bubble-ai/computers/vm1/engine.json"), "{}");
      await fs.writeFile(path.join(h, ".bubble-ai/agents/.folders.json"), "{}");
      await fs.writeFile(path.join(h, ".bubble-ai/agents/scout/report.md"), "the report");
      await fs.writeFile(path.join(h, ".bubble-ai/computers/vm1/files/chart.md"), "the chart");
    });
    afterAll(() => fs.rm(h, { recursive: true, force: true }));

    it("can't be read, changed, copied from, copied to or deleted, so an agent can't give itself full access", async () => {
      const f = deviceFiles(h, { has: noTools, dir: path.join(h, "elsewhere") });
      for (const p of ["~/.bubble-ai/node.json", ".bubble-ai/data/../node.json", path.join(h, ".bubble-ai", "node.json"), "~/.bubble-ai/agent-tokens.json", "~/.bubble-beta/node.json", "~/elsewhere/node.json", "~/Library/Application Support/Bubble AI/desktop.json", "~/.bubble-ai/agents/.folders.json", "~/.bubble-ai/computers/vm1/engine.json", "~/.bubble-ai/new.json"]) {
        if (!p.endsWith("new.json")) {
          await expect(f.read(p), p).rejects.toThrow(OWN_FOLDER);
          await expect(f.get(p), p).rejects.toThrow(OWN_FOLDER);
          await expect(f.edit(p, '"allowFullAccess":false', '"allowFullAccess":true'), p).rejects.toThrow(OWN_FOLDER);
          await expect(f.remove([p]), p).rejects.toThrow(OWN_FOLDER);
        }
        await expect(f.write(p, "{}"), p).rejects.toThrow(OWN_FOLDER);
        await expect(f.put(p, Buffer.from("{}")), p).rejects.toThrow(OWN_FOLDER);
      }
      for (const d of ["~/.bubble-ai", "~/.bubble-ai/agents", "~/elsewhere", "~/Library/Application Support/Bubble AI"]) {
        await expect(f.list(d), d).rejects.toThrow(OWN_FOLDER);
        await expect(f.remove([d]), d).rejects.toThrow(OWN_FOLDER);
      }
      // nor by deleting a folder it's in
      await expect(f.remove(["~/Library/Application Support"])).rejects.toThrow(OWN_FOLDER);
      for (const p of [".bubble-ai/node.json", ".bubble-beta/node.json", "elsewhere/node.json"]) expect(await fs.readFile(path.join(h, p), "utf8")).toBe(config);
    });

    it("isn't reached through a link, or by another spelling where the disk ignores case", async () => {
      await fs.symlink(path.join(h, ".bubble-ai"), path.join(h, "shortcut"));
      for (const platform of ["darwin", "linux", "win32"] as const) await expect(deviceFiles(h, { has: noTools, platform }).read("shortcut/node.json")).rejects.toThrow(OWN_FOLDER);
      for (const platform of ["darwin", "win32"] as const) await expect(deviceFiles(h, { has: noTools, platform }).write("~/.Bubble-AI/Node.json", "{}")).rejects.toThrow(OWN_FOLDER);
      await fs.rm(path.join(h, "shortcut"));
    });

    it("nor the settings an AI app reads in an agent's folder: a hook there would run outside its limits", async () => {
      const f = deviceFiles(h, { has: noTools, platform: "linux", dir: path.join(h, "elsewhere") });
      for (const p of ["~/.bubble-ai/agents/scout/.claude/settings.json", "~/elsewhere/agents/scout/.mcp.json", "~/.bubble-ai/agents/scout/repo/.git/hooks/pre-commit"]) await expect(f.write(p, "{}"), p).rejects.toThrow(OWN_FOLDER);
    });

    it.skipIf(process.platform === "win32")("isn't reached through a link to a file that isn't there yet", async () => {
      await fs.symlink(path.join(h, ".bubble-ai/new.json"), path.join(h, "soon"));
      await expect(deviceFiles(h, { has: noTools, platform: "linux" }).write("soon", "{}")).rejects.toThrow(/is a link/);
      await expect(fs.stat(path.join(h, ".bubble-ai/new.json"))).rejects.toThrow();
      await fs.rm(path.join(h, "soon"));
    });

    it("doesn't turn up in a search, whichever tool looks", async () => {
      for (const o of [{ has: noTools, platform: "linux" as const }, { has: noTools, platform: "win32" as const }, {}]) {
        const f = deviceFiles(h, { ...o, dir: path.join(h, "elsewhere") });
        expect((await f.search("wsp_secret", "content")).matches).toEqual([]);
        expect((await f.search("node.json", "name")).matches).toEqual([]);
      }
    });

    it("still leaves what agents made there open", async () => {
      const f = deviceFiles(h, { has: noTools, platform: "linux", dir: path.join(h, "elsewhere") });
      expect((await f.read("~/.bubble-ai/agents/scout/report.md")).text).toBe("the report");
      expect((await f.read("~/.bubble-ai/computers/vm1/files/chart.md")).text).toBe("the chart");
      expect((await f.list("~/.bubble-ai/agents/scout")).entries.map((e) => e.name)).toEqual(["report.md"]);
      expect((await f.search("report", "content", "~/.bubble-ai/agents/scout")).matches).toHaveLength(1);
      await f.write("~/elsewhere/agents/scout/new.md", "x");
    });
  });

  it("stops at the limit and says there may be more", async () => {
    for (let i = 0; i < 5; i++) await fs.writeFile(path.join(home, `many-${i}.log`), "x");
    const f = deviceFiles(home, { has: noTools, platform: process.platform === "win32" ? "win32" : "linux" });
    const r = await f.search("many-", "name", undefined, 3);
    expect(r.matches).toHaveLength(3);
    expect(r.truncated).toBe(true);
  });

  it("matches globs and parts of names, ignoring case", () => {
    expect(nameMatcher("*.PDF")("Return-2025.pdf")).toBe(true);
    expect(nameMatcher("report-??.txt")("Report-01.txt")).toBe(true);
    expect(nameMatcher("report-??.txt")("Report-001.txt")).toBe(false);
    expect(nameMatcher("[ab]*.md")("b-notes.md")).toBe(true);
    expect(nameMatcher("tax")("2025 Taxes.xlsx")).toBe(true);
    expect(nameMatcher("a.b")("axb")).toBe(false);
  });

  it("goes through perform like any other action, and a driver without them says so", async () => {
    const d = { label: "the Mac", deviceFiles: deviceFiles(home, { has: noTools, platform: "linux" }) } as unknown as Driver;
    expect(await perform(d, { action: "fs_read", path: "Documents/plan.md", limit: 1 })).toMatchObject({ text: "# Plan" });
    expect(await perform(d, { action: "fs_search", query: "plan", by: "name" })).toMatchObject({ via: "find" });
    await expect(perform({ label: "the VM" } as unknown as Driver, { action: "fs_list" })).rejects.toThrow(/the VM has no device file tools/);
  });
});
