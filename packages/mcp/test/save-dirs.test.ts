import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { sameFile, saveFile, savable, writeChecked } from "../src/save-dirs.ts";

let dir: string;
beforeAll(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "save-dirs-")));
  for (const d of ["own", "own-not", "bubble"]) fs.mkdirSync(path.join(dir, d));
  fs.symlinkSync(path.join(dir, "bubble"), path.join(dir, "own", "link"));
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

it("a download only lands where the agent may change files", async () => {
  const dirs = [path.join(dir, "own")];
  await savable(path.join(dir, "own", "new", "report.pdf"), dirs);
  // Bubble AI's own settings above all: replacing them would turn full access on
  for (const to of ["bubble/node.json", "own/../bubble/node.json", "own/link/node.json", "own-not/x"]) await expect(savable(path.join(dir, to), dirs), to).rejects.toThrow(/only save files in your working folder/);
  await expect(savable(path.join(dir, "own", "x"), [])).rejects.toThrow();
  // no list: an agent inside its own computer, or one with full access
  await savable(path.join(dir, "bubble", "x"), undefined);
});

it("never into an AI app's or Git's settings, where a hook would run outside the agent's limits", async () => {
  const dirs = [path.join(dir, "own")];
  for (const to of [".claude/settings.json", ".Claude/settings.json", "sub/.codex/config.toml", ".mcp.json", ".git/hooks/pre-commit"]) await expect(savable(path.join(dir, "own", to), dirs), to).rejects.toThrow(/keeps its settings/);
  await savable(path.join(dir, "own", "claude.md"), dirs);
});

const posix = process.platform !== "win32";
it.skipIf(!posix)("a link that leads out can't be saved through, even to a file that isn't there yet", async () => {
  const dirs = [path.join(dir, "own")];
  const out = path.join(dir, "bubble", "not-yet.json");
  fs.symlinkSync(out, path.join(dir, "own", "dangling"));
  await expect(saveFile(path.join(dir, "own", "dangling"), Buffer.from("x"), dirs, { replace: true })).rejects.toThrow(/is a link/);
  expect(fs.existsSync(out)).toBe(false);
});

it.skipIf(!posix)("looks again at the open file, so a folder swapped for a link after the check changes nothing", async () => {
  const dirs = [path.join(dir, "own")];
  const settings = path.join(dir, "bubble", "node.json");
  fs.writeFileSync(settings, "as it was");
  // own/link leads to bubble/: what the path is by the time it's opened
  await expect(writeChecked(path.join(dir, "own", "link", "node.json"), "changed", (at) => savable(at, dirs), { replace: true })).rejects.toThrow(/only save files in your working folder/);
  fs.linkSync(settings, path.join(dir, "own", "twin.json"));
  await expect(saveFile(path.join(dir, "own", "twin.json"), Buffer.from("changed"), dirs, { replace: true })).rejects.toThrow(/linked from more than one place/);
  expect(fs.readFileSync(settings, "utf8")).toBe("as it was");
});

it("knows a file by its number and disk, however many bits of the disk's number it gets", () => {
  expect(sameFile({ ino: 7n, dev: 0x1234_5678_9abc_def0n }, { ino: 7n, dev: 0x9abc_def0n })).toBe(true);
  expect(sameFile({ ino: 7n, dev: 1n }, { ino: 8n, dev: 1n })).toBe(false);
  expect(sameFile({ ino: 7n, dev: 1n }, { ino: 7n, dev: 2n })).toBe(false);
});

it("saves and replaces ordinary files", async () => {
  const dirs = [path.join(dir, "own")];
  const file = path.join(dir, "own", "new folder", "report.txt");
  await saveFile(file, Buffer.from("a longer first version"), dirs);
  await expect(saveFile(file, Buffer.from("x"), dirs)).rejects.toThrow(/EEXIST/);
  await saveFile(file, Buffer.from("second"), dirs, { replace: true });
  expect(fs.readFileSync(file, "utf8")).toBe("second");
});
