import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";

it("a restart after an update doesn't turn full access back on: the flag counts for the first start only", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "keeper-"));
  const seen = path.join(dir, "seen.txt");
  const entry = path.join(dir, "entry.mjs");
  // exits as an update does the first time, then for good
  fs.writeFileSync(entry, `import fs from "node:fs"; const f = ${JSON.stringify(seen)}; const first = !fs.existsSync(f); fs.appendFileSync(f, process.argv.slice(2).join(" ") + "\\n"); process.exit(first ? 75 : 0);`);
  const keeper = pathToFileURL(path.resolve(import.meta.dirname, "../../../bin/keeper.mjs")).href;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", `const { keep } = await import(${JSON.stringify(keeper)}); keep(new URL(${JSON.stringify(pathToFileURL(entry).href)}), ["node", "start", "--allow-full-access", "--name", "desk"]);`], { encoding: "utf8", timeout: 30_000 });
  expect(r.status, r.stderr).toBe(0);
  expect(fs.readFileSync(seen, "utf8").trim().split("\n")).toEqual(["node start --allow-full-access --name desk", "node start --name desk"]);
  fs.rmSync(dir, { recursive: true, force: true });
}, 40_000);
