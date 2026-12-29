import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { safeName, uniquePath, saveFile, toBuffer, handleDownloads } = require("../src/downloads.cjs");

const dirs: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "bubble-downloads-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("safeName", () => {
  it("keeps ordinary names", () => {
    expect(safeName("Q4 report.md")).toBe("Q4 report.md");
    expect(safeName("Contract draft.docx")).toBe("Contract draft.docx");
  });
  it("never leaves the folder or hides the file", () => {
    expect(safeName("../../etc/passwd")).toBe("passwd");
    expect(safeName("a\\b\\..\\evil.sh")).toBe("evil.sh");
    expect(safeName(".bashrc")).toBe("bashrc");
    expect(safeName("bad:name?.txt")).toBe("bad_name_.txt");
    expect(safeName("")).toBe("download");
    expect(safeName("..")).toBe("download");
    expect(safeName(undefined)).toBe("download");
  });
});

describe("uniquePath", () => {
  it("numbers the name when it's taken, before the extension", () => {
    const taken = new Set(["site files.zip", "site files (1).zip"].map((f) => path.join("/d", f)));
    expect(uniquePath("/d", "site files.zip", (f: string) => taken.has(f))).toBe(path.join("/d", "site files (2).zip"));
    expect(uniquePath("/d", "README", (f: string) => f === path.join("/d", "README"))).toBe(path.join("/d", "README (1)"));
  });
});

describe("saveFile", () => {
  it("writes the exact bytes and never overwrites", async () => {
    const dir = tmp();
    const a = await saveFile(dir, "site files.zip", Buffer.from("first"));
    const b = await saveFile(dir, "site files.zip", Buffer.from("second"));
    expect(path.basename(a)).toBe("site files.zip");
    expect(path.basename(b)).toBe("site files (1).zip");
    expect(fs.readFileSync(a, "utf8")).toBe("first");
    expect(fs.readFileSync(b, "utf8")).toBe("second");
  });
});

describe("toBuffer", () => {
  it("takes bytes and refuses anything else", () => {
    expect(toBuffer(new Uint8Array([1, 2, 3]).buffer)).toEqual(Buffer.from([1, 2, 3]));
    expect(toBuffer(new Uint8Array([0, 1, 2, 3]).subarray(1))).toEqual(Buffer.from([1, 2, 3]));
    expect(toBuffer("not bytes")).toBeNull();
    expect(toBuffer({ length: 3 })).toBeNull();
  });
});

describe("handleDownloads", () => {
  it("saves a page's download straight into Downloads under a free name, no panel", () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, "Q4 report.md"), "old");
    const session = new EventEmitter();
    const done = vi.fn();
    handleDownloads(session, () => dir, done);
    const item = Object.assign(new EventEmitter(), { getFilename: () => "Q4 report.md", setSavePath: vi.fn() });
    session.emit("will-download", {}, item);
    const target = path.join(dir, "Q4 report (1).md");
    expect(item.setSavePath).toHaveBeenCalledWith(target);
    item.emit("done", {}, "completed");
    expect(done).toHaveBeenCalledWith(target, true);
    const failed = Object.assign(new EventEmitter(), { getFilename: () => "x.zip", setSavePath: vi.fn() });
    session.emit("will-download", {}, failed);
    failed.emit("done", {}, "interrupted");
    expect(done).toHaveBeenLastCalledWith(path.join(dir, "x.zip"), false);
  });
});
