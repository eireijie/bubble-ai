import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { findProgram, programPath } from "../src/programs.ts";

/** A made-up Windows: these files, and nothing else. `asked` is every place that was looked at. */
function windows(...files: string[]) {
  const there = new Set(files.map((f) => f.toLowerCase()));
  const asked: string[] = [];
  const isFile = vi.fn((f: string) => (asked.push(f), there.has(f.toLowerCase())));
  return { asked, there, isFile, find: (name: string, PATH: string, more = {}) => findProgram(name, { env: { PATH }, isFile, ...more }) };
}

describe("a program's full path on Windows", () => {
  it("is in the first folder on PATH that has it", () => {
    const pc = windows("C:\\Program Files\\Git\\cmd\\git.exe", "D:\\later\\git.exe");
    expect(pc.find("git", "C:\\Windows\\system32;C:\\Program Files\\Git\\cmd;D:\\later")).toBe("C:\\Program Files\\Git\\cmd\\git.exe");
    expect(pc.asked[0]).toBe("C:\\Windows\\system32\\git.com");
  });

  it("only comes from folders PATH names in full", () => {
    // every one of these depends on the folder a program is started in
    const PATH = [".", "", "tools", ".\\tools", "..\\tools", "C:tools", "C:", "\\tools", "/tools", "%USERPROFILE%\\tools", '"tools"'].join(";");
    const pc = windows();
    pc.isFile.mockImplementation((f) => (pc.asked.push(f), true));
    expect(pc.find("git", PATH)).toBeNull();
    expect(pc.asked).toEqual([]);
    expect(pc.find("git", `${PATH};E:\\Git\\cmd`)).toBe("E:\\Git\\cmd\\git.com");
    expect(pc.find("git", "\\\\server\\tools")).toBe("\\\\server\\tools\\git.com");
  });

  it("reads PATH the way Windows does", () => {
    const pc = windows("C:\\a;b\\git.exe", "C:\\slashes\\git.exe");
    expect(pc.find("git", 'C:\\none;"C:\\a;b";C:\\slashes')).toBe("C:\\a;b\\git.exe");
    expect(pc.find("git", "C:/slashes/")).toBe("C:\\slashes\\git.exe");
    // one quote too many doesn't hide what comes after it
    expect(pc.find("git", '"C:\\none;C:\\slashes')).toBe("C:\\slashes\\git.exe");
    // a copy of the environment keeps the name as it was written, and of two Node hands on the first in order
    for (const env of [{ Path: "C:\\slashes" }, { path: "C:\\slashes" }, { path: "C:\\none", Path: "C:\\slashes" }, { Path: "C:\\none", PATH: "C:\\slashes" }]) expect(findProgram("git", { env, isFile: pc.isFile })).toBe("C:\\slashes\\git.exe");
    expect(findProgram("git", { env: {}, isFile: pc.isFile })).toBeNull();
  });

  it("is a script only when scripts will do", () => {
    const pc = windows("C:\\npm\\claude", "C:\\npm\\claude.cmd", "C:\\bin\\claude.exe");
    expect(pc.find("claude", "C:\\npm;C:\\bin")).toBe("C:\\bin\\claude.exe");
    expect(pc.find("claude", "C:\\npm;C:\\bin", { scripts: true })).toBe("C:\\npm\\claude.cmd");
  });

  it("takes a name with its ending, and a path as it is", () => {
    const pc = windows("C:\\Windows\\system32\\where.exe", "C:\\tools\\claude.cmd", "tools\\claude.exe");
    expect(pc.find("where.exe", "C:\\Windows\\system32")).toBe("C:\\Windows\\system32\\where.exe");
    expect(pc.find("C:\\tools\\claude", "", { scripts: true })).toBe("C:\\tools\\claude.cmd");
    expect(pc.find("C:/tools/claude.cmd", "")).toBe("C:\\tools\\claude.cmd");
    for (const partly of ["tools\\claude", ".\\tools\\claude.exe", "tools/claude"]) expect(pc.find(partly, "C:\\")).toBeNull();
  });

  it("is looked up once, and again when it has gone or PATH has changed", () => {
    const pc = windows("C:\\old\\git.exe", "C:\\new\\git.exe");
    const PATH = "C:\\none;C:\\old;C:\\new";
    expect(pc.find("git", PATH)).toBe("C:\\old\\git.exe");
    pc.asked.length = 0;
    expect(pc.find("git", PATH)).toBe("C:\\old\\git.exe");
    expect(pc.asked).toEqual(["C:\\old\\git.exe"]);
    pc.there.delete("c:\\old\\git.exe");
    expect(pc.find("git", PATH)).toBe("C:\\new\\git.exe");
    expect(pc.find("git", "C:\\none")).toBeNull();
  });

  it("is the person's own newer copy of an app from the next start", () => {
    const pc = windows("C:\\bubble\\codex.cmd");
    const PATH = "C:\\npm;C:\\bubble";
    expect(pc.find("codex", PATH, { scripts: true })).toBe("C:\\bubble\\codex.cmd");
    pc.there.add("c:\\npm\\codex.cmd");
    expect(pc.find("codex", PATH, { scripts: true })).toBe("C:\\npm\\codex.cmd");
  });

  it("is found as soon as it's installed", () => {
    const pc = windows();
    expect(pc.find("git", "C:\\Git\\cmd")).toBeNull();
    pc.there.add("c:\\git\\cmd\\git.exe");
    expect(pc.find("git", "C:\\Git\\cmd")).toBe("C:\\Git\\cmd\\git.exe");
  });
});

describe("what to start", () => {
  it("stays the name on Mac and Linux, without looking for it", () => {
    const isFile = vi.fn(() => true);
    for (const platform of ["darwin", "linux"] as const) expect(programPath("git", { platform, isFile })).toBe("git");
    expect(isFile).not.toHaveBeenCalled();
  });

  it("says a program isn't there the way starting it would", () => {
    const missing = () => programPath("git", { platform: "win32", env: { PATH: "C:\\none" }, isFile: () => false });
    expect(missing).toThrow("spawn git ENOENT");
    expect(missing).toThrow(expect.objectContaining({ code: "ENOENT", path: "git" }));
  });

  it("is what this computer starts", () => {
    expect(execFileSync(programPath("git"), ["--version"], { encoding: "utf8" })).toMatch(/^git version /);
    expect(() => programPath("no-such-program", { platform: "win32" })).toThrow(/ENOENT/);
  });
});

describe.runIf(process.platform === "win32")("on this Windows", () => {
  const made: string[] = [];
  afterEach(() => made.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 })));

  it("starts the program on PATH, whatever the folder it starts in holds", () => {
    const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "bubble-programs-")));
    made.push(folder);
    for (const name of ["git.exe", "git.com", "git.cmd"]) fs.copyFileSync(path.join(process.env.SystemRoot!, "System32", "hostname.exe"), path.join(folder, name));
    const version = (file: string, env = process.env) => execFileSync(file, ["--version"], { cwd: folder, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    expect(version(programPath("git"))).toMatch(/^git version /);
    const env = { ...process.env, PATH: `.;;${process.env.PATH}` };
    expect(version(programPath("git", { env }), env)).toMatch(/^git version /);
  });

  it("finds what the Store installs, which Node can't look behind", () => {
    const apps = path.join(process.env.LOCALAPPDATA ?? "", "Microsoft", "WindowsApps");
    const app = (fs.existsSync(apps) ? fs.readdirSync(apps) : []).find((f) => /\.exe$/i.test(f) && !fs.existsSync(path.join(apps, f)));
    if (app) expect(findProgram(app, { env: { PATH: apps } })).toBe(path.join(apps, app));
  });
});

it("Git and Windows' own programs are started with programPath everywhere", () => {
  const repo = fileURLToPath(new URL("../../../", import.meta.url));
  // not the desktop app, which starts Windows' own from the Windows folder (main.cjs), and never Git
  const folders = [...["apps", "packages"].flatMap((d) => fs.readdirSync(path.join(repo, d)).filter((p) => p !== "desktop").map((p) => path.join(repo, d, p, "src"))), path.join(repo, "bin")];
  const bare = folders
    .filter((d) => fs.existsSync(d))
    .flatMap((d) => (fs.readdirSync(d, { recursive: true }) as string[]).map((f) => path.join(d, f)))
    .filter((f) => /(?<!\.test)\.(?:ts|tsx|mjs|cjs|js)$/.test(f))
    .flatMap((f) => [...fs.readFileSync(f, "utf8").matchAll(/\b(?:(?:exec|run)\(\s*["'`]git|(?:execFile|execFileSync|spawn|spawnSync)\(\s*["'`](?:git|powershell|pwsh|cmd|where|winget|sc|docker|podman|npm|node))(?:\.exe|\.cmd)?["'`]/g)].map((m) => `${path.relative(repo, f)}: ${m[0]}`));
  expect(bare).toEqual([]);
});
