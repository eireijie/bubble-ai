import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// bin/bundled-node.mjs puts the desktop app's own Node.js on PATH. It finds that Node.js beside
// itself, so each test copies it into a throwaway "app" with a stand-in node there.
const script = fileURLToPath(new URL("../../../bin/bundled-node.mjs", import.meta.url));
const temporary: string[] = [];
afterEach(() => temporary.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

function fakeNode(dir: string, version: string) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "node"), `#!/bin/sh\necho ${version}\n`, { mode: 0o755 });
}

/** The PATH a process gets after loading bundled-node.mjs from an app that carries Node.js (or doesn't). */
function pathAfter(theirs: string | null, opts: { bundled?: boolean } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bubble-bundled-node-")));
  temporary.push(root);
  fs.mkdirSync(path.join(root, "bin"));
  fs.copyFileSync(script, path.join(root, "bin", "bundled-node.mjs"));
  const bundled = path.join(root, "node", "bin");
  if (opts.bundled !== false) fakeNode(bundled, "v24.22.3");
  const own = path.join(root, "own");
  fs.mkdirSync(own);
  if (theirs) fakeNode(own, theirs);
  const PATH = own;
  const out = execFileSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(path.join(root, "bin", "bundled-node.mjs"))}); process.stdout.write(process.env.PATH)`], { encoding: "utf8", env: { PATH } });
  return { parts: out.split(path.delimiter), bundled, own };
}

describe.skipIf(process.platform === "win32")("the app's own Node.js", () => {
  it("fills the gap when this computer has no Node.js", () => {
    const { parts, bundled } = pathAfter(null);
    expect(parts.at(-1)).toBe(bundled);
  });
  it("comes after the person's own Node.js when theirs is new enough", () => {
    const { parts, bundled, own } = pathAfter("v22.4.0");
    expect(parts[0]).toBe(own);
    expect(parts.at(-1)).toBe(bundled);
  });
  it("comes first when the person's own Node.js is too old for the harnesses", () => {
    const { parts, bundled } = pathAfter("v16.20.0");
    expect(parts[0]).toBe(bundled);
  });
  it("leaves PATH alone when the app carries no Node.js (running from source)", () => {
    const { parts, own } = pathAfter(null, { bundled: false });
    expect(parts).toEqual([own]);
  });
});
