import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
// @ts-expect-error plain ES module without types
import { isAppleStub, withBundledGit } from "../../../bin/bundled-git.mjs";

// bin/bundled-git.mjs puts the desktop app's own Git on PATH. It finds that Git beside itself, so the
// end-to-end tests copy it into a throwaway "app" with a stand-in git there.
const script = fileURLToPath(new URL("../../../bin/bundled-git.mjs", import.meta.url));
const temporary: string[] = [];
afterEach(() => temporary.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

function tmp() {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bubble-bundled-git-")));
  temporary.push(d);
  return d;
}

function fakeGit(dir: string) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "git"), "#!/bin/sh\necho git version 0\n", { mode: 0o755 });
  return dir;
}

const unix = process.platform !== "win32";

describe.skipIf(!unix)("the app's own Git on PATH", () => {
  const notStub = () => false;
  const stub = () => true;

  it("fills the gap when this computer has no Git", () => {
    const root = tmp();
    const bundled = fakeGit(path.join(root, "app", "git", "bin"));
    const own = path.join(root, "own");
    fs.mkdirSync(own);
    expect(withBundledGit(own, bundled, { stub: notStub }).split(path.delimiter)).toEqual([own, bundled]);
  });

  it("comes after the person's own Git", () => {
    const root = tmp();
    const bundled = fakeGit(path.join(root, "app", "git", "bin"));
    const own = fakeGit(path.join(root, "own"));
    expect(withBundledGit(own, bundled, { stub: notStub }).split(path.delimiter)).toEqual([own, bundled]);
  });

  it("comes first when the first git on PATH is Apple's stand-in", () => {
    const root = tmp();
    const bundled = fakeGit(path.join(root, "app", "git", "bin"));
    const own = fakeGit(path.join(root, "own"));
    const later = fakeGit(path.join(root, "later"));
    expect(withBundledGit([own, later].join(path.delimiter), bundled, { stub: (d: string) => d === own }).split(path.delimiter)).toEqual([bundled, own, later]);
  });

  it("isn't added twice", () => {
    const root = tmp();
    const bundled = fakeGit(path.join(root, "app", "git", "bin"));
    expect(withBundledGit(bundled, bundled, { stub })).toBe(bundled);
  });

  it("asks only about the first git: a working one ahead of the stand-in wins", () => {
    const root = tmp();
    const bundled = fakeGit(path.join(root, "app", "git", "bin"));
    const brew = fakeGit(path.join(root, "brew"));
    const asked: string[] = [];
    const out = withBundledGit([brew, "/usr/bin"].join(path.delimiter), bundled, { stub: (d: string) => (asked.push(d), false) });
    expect(asked).toEqual([brew]);
    expect(out.split(path.delimiter).at(-1)).toBe(bundled);
  });
});

// only a Mac asks: the paths are a Mac's
describe.skipIf(!unix)("Apple's stand-in git", () => {
  it("is /usr/bin/git on a Mac with no developer folder", () => {
    expect(isAppleStub("/usr/bin", "darwin", () => null)).toBe(true);
  });
  it("is /usr/bin/git when the developer folder has no git (tools removed)", () => {
    expect(isAppleStub("/usr/bin", "darwin", () => tmp())).toBe(true);
  });
  it("works when the command line tools are there", () => {
    const dev = tmp();
    fakeGit(path.join(dev, "usr", "bin"));
    expect(isAppleStub("/usr/bin", "darwin", () => dev)).toBe(false);
  });
  it("is never a git outside /usr/bin, or on Linux", () => {
    expect(isAppleStub("/opt/homebrew/bin", "darwin", () => null)).toBe(false);
    expect(isAppleStub("/usr/bin", "linux", () => null)).toBe(false);
  });
  it.runIf(process.platform === "darwin")("matches what this Mac's xcode-select says", () => {
    let dev: string | null = null;
    try {
      dev = execFileSync("/usr/bin/xcode-select", ["-p"], { encoding: "utf8" }).trim();
    } catch {}
    expect(isAppleStub("/usr/bin")).toBe(!dev || !fs.existsSync(path.join(dev, "usr", "bin", "git")));
  });
});

describe.skipIf(!unix)("loading bundled-git.mjs", () => {
  /** The PATH a process gets after loading bundled-git.mjs from an app that carries Git (or doesn't). */
  function pathAfter(PATH: string, opts: { bundled?: boolean } = {}) {
    const root = tmp();
    fs.mkdirSync(path.join(root, "bin"));
    fs.copyFileSync(script, path.join(root, "bin", "bundled-git.mjs"));
    const bundled = path.join(root, "git", "bin");
    if (opts.bundled !== false) fakeGit(bundled);
    const out = execFileSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(path.join(root, "bin", "bundled-git.mjs"))}); process.stdout.write(process.env.PATH)`], { encoding: "utf8", env: { PATH } });
    return { parts: out.split(path.delimiter), bundled };
  }

  it("adds the app's Git when it carries one", () => {
    const own = tmp();
    const { parts, bundled } = pathAfter(own);
    expect(parts).toEqual([own, bundled]);
  });
  it("leaves PATH alone when the app carries no Git (running from source)", () => {
    const own = tmp();
    expect(pathAfter(own, { bundled: false }).parts).toEqual([own]);
  });
  it.runIf(process.platform === "darwin")("puts it ahead of /usr/bin when this Mac has only the stand-in", () => {
    const { parts, bundled } = pathAfter("/usr/bin:/bin");
    expect(parts.indexOf(bundled) < parts.indexOf("/usr/bin")).toBe(isAppleStub("/usr/bin"));
  });
});
