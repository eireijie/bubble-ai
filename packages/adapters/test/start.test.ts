import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execCommand, spawnCommand } from "../src/index.ts";
import { acpEnv } from "../src/acp.ts";
import { npmCommand } from "../src/process.ts";

// starting programs is slow on a busy Windows
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const crlf = (...lines: string[]) => lines.join("\r\n") + "\r\n";
const HEAD = ["@ECHO off", "GOTO start", ":find_dp0", "SET dp0=%~dp0", "EXIT /b", ":start", "SETLOCAL", "CALL :find_dp0"];
const PROG = ["", 'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ") ELSE (", '  SET "_prog=node"', "  SET PATHEXT=%PATHEXT:;.JS;=;%", ")", ""];
const RUN = "endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & ";
/** A command as npm installs it on Windows (npm 7 and later). */
const npmCmd = (script: string, nodeArgs = "") => crlf(...HEAD, ...PROG, `${RUN}"%_prog%" ${nodeArgs} "%dp0%\\${script}" %*`);

describe("what npm's .cmd files run", () => {
  const node = () => "C:\\Program Files\\nodejs\\node.exe";
  const at = (text: string, found: () => string | null = node) => npmCommand("C:\\Users\\Ana Lee\\npm\\codex.cmd", text, found);

  it("is the package's script, with Node", () => {
    const codex = "node_modules\\@openai\\codex\\bin\\codex.js";
    expect(at(npmCmd(codex))).toEqual(["C:\\Program Files\\nodejs\\node.exe", `C:\\Users\\Ana Lee\\npm\\${codex}`]);
    expect(at(npmCmd(codex, "--no-warnings --max-old-space-size=8192"))).toEqual(["C:\\Program Files\\nodejs\\node.exe", "--no-warnings", "--max-old-space-size=8192", `C:\\Users\\Ana Lee\\npm\\${codex}`]);
    // npm 6
    expect(at(crlf("@ECHO off", "SETLOCAL", "CALL :find_dp0", ...PROG, `"%_prog%"  "%dp0%\\${codex}" %*`, "ENDLOCAL", "EXIT /b %errorlevel%", ":find_dp0", "SET dp0=%~dp0", "EXIT /b"))).toEqual(["C:\\Program Files\\nodejs\\node.exe", `C:\\Users\\Ana Lee\\npm\\${codex}`]);
  });

  it("is the package's own program, when it has one", () => {
    expect(at(crlf(...HEAD, '"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*'))).toEqual(["C:\\Users\\Ana Lee\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"]);
  });

  it("is for cmd.exe when the file does anything else, or Node isn't a program here", () => {
    const script = "node_modules\\x\\x.js";
    expect(at(npmCmd(script).replace("CALL :find_dp0", "CALL :find_dp0\r\n@SET NODE_OPTIONS=--use-system-ca"))).toBeNull();
    expect(at(npmCmd(script).replace("SETLOCAL", "SETLOCAL\r\nset HTTPS_PROXY=http://proxy:8080"))).toBeNull();
    expect(at(npmCmd(script) + "exit /b 0\r\n")).toBeNull();
    expect(at(npmCmd(script).replace('"_prog=node"', '"_prog=python"'))).toBeNull();
    expect(at(npmCmd(script).replace(" %*", ' --profile "my work" %*'))).toBeNull();
    expect(at(crlf(...HEAD, '"%dp0%\\node_modules\\x\\x.sh"   %*'))).toBeNull();
    expect(at('@"C:\\tools\\claude\\claude.exe" %*\r\n')).toBeNull();
    expect(at("")).toBeNull();
    expect(at(npmCmd(script), () => null)).toBeNull();
    expect(at(npmCmd(script), () => "C:\\shims\\node.cmd")).toBeNull();
  });
});

it("Pi's bridge is told where Pi is on Windows, unless somebody has already", () => {
  const isFile = (f: string) => f === "C:\\npm\\pi.cmd";
  const on = (platform: NodeJS.Platform, env = {}) => ({ platform, isFile, env: { PATH: "C:\\none;C:\\npm", ...env } });
  expect(acpEnv("pi", on("win32"))).toEqual({ PI_ACP_PI_COMMAND: "C:\\npm\\pi.cmd" });
  expect(acpEnv("pi", on("win32", { PI_ACP_PI_COMMAND: "D:\\my\\pi.cmd" }))).toEqual({});
  expect(acpEnv("pi", on("win32", { PATH: "C:\\none" }))).toEqual({});
  expect(acpEnv("gemini", on("win32"))).toEqual({});
  expect(acpEnv("pi", on("darwin"))).toEqual({});
});

const tmp = (name: string) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), name)));
/** What a started program printed, and how it ended. */
const ended = (child: ReturnType<typeof spawnCommand>) =>
  new Promise<{ out: string; code: number | null; error?: NodeJS.ErrnoException }>((resolve) => {
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stdin.end();
    child.on("error", (error) => resolve({ out, code: null, error }));
    child.on("close", (code) => resolve({ out: out.trim(), code }));
  });

it("a program that isn't there is an error, not a throw", async () => {
  const { error } = await ended(spawnCommand("no-such-harness", ["--version"], { cwd: os.tmpdir(), stdio: ["pipe", "pipe", "pipe"] }));
  expect(error).toMatchObject({ code: "ENOENT", message: "spawn no-such-harness ENOENT" });
});

describe.runIf(process.platform === "win32")("starting a harness on Windows", () => {
  let root: string, project: string, bin: string;
  const hostname = path.join(process.env.SystemRoot ?? "", "System32", "hostname.exe");
  /** prints its arguments, its folder, and whether what it starts by name keeps to PATH */
  const SAY = "console.log(JSON.stringify([process.argv.slice(2), process.cwd(), process.env.NoDefaultCurrentDirectoryInExePath ?? null]))";
  const args = ["--say", 'a "b" & c', "100%", "", "C:\\x y\\"];
  const start = (command: string, PATH = `${bin};${process.env.PATH}`) => ended(spawnCommand(command, args, { cwd: project, env: { ...process.env, PATH }, stdio: ["pipe", "pipe", "pipe"] }));
  beforeEach(() => {
    root = tmp("bubble-start-");
    project = path.join(root, "a project");
    bin = path.join(root, "my programs");
    for (const d of [project, bin]) fs.mkdirSync(d);
    // a project that has programs by these names of its own
    for (const name of ["node.exe", "node.com", "tool.exe", "tool.com"]) fs.copyFileSync(hostname, path.join(project, name));
    for (const name of ["node.cmd", "node.bat", "tool.cmd"]) fs.writeFileSync(path.join(project, name), "@echo the project's own\r\n");
    fs.mkdirSync(path.join(bin, "node_modules"));
    fs.writeFileSync(path.join(bin, "node_modules", "say.cjs"), SAY);
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

  it("takes one npm installed from PATH, with Node from PATH", async () => {
    fs.writeFileSync(path.join(bin, "tool.cmd"), npmCmd("node_modules\\say.cjs"));
    const { out, code } = await start("tool");
    expect(JSON.parse(out)).toEqual([args, project, "1"]);
    expect(code).toBe(0);
  });

  it("takes any other .cmd from PATH, and what it starts too, whatever its folder is called", async () => {
    const args = ["--say", "a b", 'x={"a":"b c"}', "100%", "C:\\x\\y"];
    for (const name of ["plain", "Program Files (x86)", "R&D, 50% José's [new] tools; v1!", "^caret `tick` =x+y", "吉野家 𠮷 🙂"]) {
      const folder = path.join(root, name);
      fs.mkdirSync(folder);
      fs.writeFileSync(path.join(folder, "say.cjs"), SAY);
      fs.writeFileSync(path.join(folder, "tool.cmd"), '@node "%~dp0say.cjs" %*\r\n');
      const { out } = await ended(spawnCommand("tool", args, { cwd: project, env: { ...process.env, PATH: `"${folder}";${process.env.PATH}` }, stdio: ["pipe", "pipe", "pipe"] }));
      expect(JSON.parse(out), name).toEqual([args, project, "1"]);
    }
  });

  it("takes a program from PATH", async () => {
    fs.copyFileSync(process.execPath, path.join(bin, "tool.exe"));
    const say = path.join(bin, "node_modules", "say.cjs");
    const { out } = await ended(spawnCommand("tool", [say, ...args], { cwd: project, env: { ...process.env, PATH: bin }, stdio: ["pipe", "pipe", "pipe"] }));
    expect(JSON.parse(out)).toEqual([args, project, "1"]);
    // the same for what it starts itself
    fs.writeFileSync(path.join(bin, "tool-2.cmd"), "@echo from PATH\r\n");
    fs.writeFileSync(path.join(project, "tool-2.cmd"), "@echo the project's own\r\n");
    const start = "console.log(require('child_process').execSync('tool-2', { encoding: 'utf8' }).trim())";
    expect((await ended(spawnCommand("tool", ["-e", start], { cwd: project, env: { ...process.env, PATH: bin }, stdio: ["pipe", "pipe", "pipe"] }))).out).toBe("from PATH");
  });

  it("isn't there when only the project has it", async () => {
    expect((await start("tool")).error).toMatchObject({ code: "ENOENT", message: "spawn tool ENOENT" });
    expect((await start("tool", `.;;${process.env.PATH}`)).error).toMatchObject({ code: "ENOENT" });
    // nor started in another folder when Windows would find it after all: it takes the dot off, Node doesn't
    fs.copyFileSync(process.execPath, path.join(bin, "tool.exe"));
    expect((await start("tool", `${bin}.;${process.env.PATH}`)).error).toMatchObject({ code: "ENOENT" });
  });

  it("asks one that's given by its full path, wherever that is, and hears why it failed", async () => {
    const say = "console.log(JSON.stringify(process.argv.slice(2))); process.exitCode = process.argv.includes('--fail') ? 3 : 0";
    fs.writeFileSync(path.join(bin, "node_modules", "say.cjs"), say);
    for (const [name, text] of [["npms", npmCmd("node_modules\\say.cjs")], ["other", '@node "%~dp0node_modules\\say.cjs" %*\r\n']]) {
      fs.writeFileSync(path.join(bin, `${name}.cmd`), text);
      for (const command of [path.join(bin, name), path.join(bin, `${name}.cmd`)]) {
        expect(JSON.parse(await execCommand(command, ["--say", "a b", "x&y"])), command).toEqual(["--say", "a b", "x&y"]);
        await expect(execCommand(command, ["--fail"]), command).rejects.toMatchObject({ code: 3 });
      }
    }
    await expect(execCommand(path.join(bin, "gone"), ["--version"])).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("runs what npm really installs", async () => {
    execFileSync("npm", ["install", "--global", "--prefix", `"${bin}"`, "--no-audit", "--no-fund", "semver@7.7.2"], { shell: true, stdio: "pipe" });
    const child = spawnCommand("semver", ["1.2.3", "-i", "minor"], { cwd: project, env: { ...process.env, PATH: `${bin};${process.env.PATH}` }, stdio: ["pipe", "pipe", "pipe"] });
    expect(child.spawnfile).toMatch(/node\.exe$/i);
    expect(await ended(child)).toEqual({ out: "1.3.0", code: 0 });
  });
});
