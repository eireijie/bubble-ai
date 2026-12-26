import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { savable } from "../src/save-dirs.ts";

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
