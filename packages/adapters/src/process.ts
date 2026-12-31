import { execFile, spawn, type ChildProcess, type ChildProcessWithoutNullStreams, type ExecFileOptions, type SpawnOptions } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { findProgram } from "@bubble-ai/core/src/programs.ts";
import type { Launch, LaunchFile, RunInput } from "./types.ts";

/** The command an adapter runs, after the run's launcher (if any) has had its say. */
export async function launched(input: Pick<RunInput, "launch" | "cwd">, command: string, args: string[], env: Record<string, string> = {}, files: LaunchFile[] = []): Promise<Launch> {
  const l: Launch = { command, args, cwd: input.cwd, env, ...(files.length ? { files } : {}) };
  return input.launch ? input.launch(l) : l;
}

/**
 * Files one run needs on disk, in a folder only this user can read, gone when the run is over.
 * Anything with a token in it goes here rather than on the command line, where `ps` shows it.
 */
export class RunFiles {
  private dir: string | null = null;
  readonly list: LaunchFile[] = [];

  /** `at`: the folder to make it in, for an app that doesn't see the shared temp folder (LockedTo.temp) */
  constructor(private prefix: string, private at = os.tmpdir()) {}

  async add(name: string, content: string): Promise<LaunchFile> {
    this.dir ??= await fsp.mkdtemp(path.join(this.at, this.prefix));
    const file = { path: path.join(this.dir, name), content };
    await fsp.writeFile(file.path, content, { mode: 0o600 });
    this.list.push(file);
    return file;
  }

  async cleanup() {
    if (this.dir) await fsp.rm(this.dir, { recursive: true, force: true }).catch(() => undefined);
    this.dir = null;
  }
}

/** Write in a file of a run that's there already. An app may change the folder it's in, so not through a link put in its place. */
export async function rewriteRunFile(file: string, content: string): Promise<void> {
  // Windows has no O_NOFOLLOW, so look first there
  if (!fs.constants.O_NOFOLLOW && (await fsp.lstat(file)).isSymbolicLink()) throw new Error(`${path.basename(file)} is a link`);
  // emptied once it's open: Windows won't open a file to empty it (EINVAL) unless it may also make it
  const f = await fsp.open(file, fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    await f.truncate(0);
    await f.writeFile(content);
  } finally {
    await f.close();
  }
}

/** How long a cancelled harness gets to stop on SIGTERM before SIGKILL. */
const KILL_AFTER_MS = 5000;

type Stoppable = Pick<ChildProcess, "pid" | "exitCode" | "signalCode" | "kill">;

/** Which platform's rules to stop a process by, and how a Windows process tree is ended. Tests swap these. */
export interface KillOptions {
  platform?: NodeJS.Platform;
  /** Force-end a process and everything it started (taskkill /T /F); may resolve once that's done. */
  killTree?: (pid: number) => void | Promise<void>;
}

function exited(child: Stoppable) {
  return child.exitCode !== null || child.signalCode !== null;
}

/** taskkill /T /F, resolving once taskkill itself is done (or couldn't start, after the fallback). */
function taskkill(pid: number, fallback: () => void): Promise<void> {
  const root = process.env.SystemRoot ?? process.env.windir ?? "C:\\Windows";
  return new Promise((resolve) => {
    const tk = spawn(path.join(root, "System32", "taskkill.exe"), ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    tk.on("error", () => {
      fallback();
      resolve();
    });
    tk.on("exit", () => resolve());
  });
}

/**
 * End a process now, and on Windows everything it started too. A harness can start through cmd.exe
 * (see spawnCommand), or start itself again, and `child.kill()` there ends only the first: the agent
 * itself would keep running, and keep using the person's plan.
 */
export function killProcessTree(child: Stoppable, opts: KillOptions = {}): Promise<void> {
  if (exited(child)) return Promise.resolve();
  if ((opts.platform ?? process.platform) === "win32" && child.pid) {
    if (opts.killTree) return Promise.resolve(opts.killTree(child.pid));
    return taskkill(child.pid, () => child.kill());
  }
  child.kill("SIGKILL");
  return Promise.resolve();
}

/**
 * Ask a process to stop, and make it if it won't. Windows has no signal to ask with (`kill` there
 * is already TerminateProcess, of cmd.exe alone), so there the whole tree ends at once.
 */
export function stopProcess(child: Stoppable, killAfterMs = KILL_AFTER_MS, opts: KillOptions = {}): () => void {
  if ((opts.platform ?? process.platform) === "win32") {
    killProcessTree(child, opts);
    return () => {};
  }
  child.kill("SIGTERM");
  const timer = setTimeout(() => {
    if (!exited(child)) child.kill("SIGKILL");
  }, killAfterMs);
  timer.unref();
  return () => clearTimeout(timer);
}

/**
 * `execFile` that starts a harness the way `spawnCommand` does (so .cmd shims work on Windows, and a
 * space in the program's folder or in an argument survives) and, when it runs out of time, ends the
 * whole process tree rather than only its first process. A timeout fails with code "ETIMEDOUT".
 */
export function execFileTree(
  file: string,
  args: string[],
  opts: ExecFileOptions & { timeout?: number; kill?: KillOptions },
  done: (err: (Error & { code?: unknown }) | null, stdout: string, stderr: string) => void,
): void {
  const { timeout, kill, ...rest } = opts;
  let timedOut = false;
  const at = process.platform === "win32" ? windowsStart(file, args, rest.env ?? process.env) : { file, args, opts: {} };
  const child = execFile(at.file, at.args, { windowsHide: true, ...rest, ...at.opts }, (err, stdout, stderr) => {
    clearTimeout(timer);
    if (timedOut) done(Object.assign(new Error(`${file} took longer than ${timeout}ms`), { code: "ETIMEDOUT" }), String(stdout), String(stderr));
    else done(err, String(stdout), String(stderr));
  });
  const timer = setTimeout(() => {
    timedOut = true;
    killProcessTree(child, kill);
  }, timeout ?? 10_000);
  timer.unref();
}

const isScript = (file: string) => /\.(?:cmd|bat)$/i.test(file);

const textOf = (file: string) => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
};

/** What's in every .cmd npm makes (npm 6 and later), besides the line that starts the package. */
const NPM_LINES = new Set([
  "@ECHO off", "GOTO start", ":find_dp0", "SET dp0=%~dp0", "EXIT /b", ":start", "SETLOCAL", "CALL :find_dp0",
  'IF EXIST "%dp0%\\node.exe" (', 'SET "_prog=%dp0%\\node.exe"', ") ELSE (", 'SET "_prog=node"', "SET PATHEXT=%PATHEXT:;.JS;=;%", ")",
  "ENDLOCAL", "EXIT /b %errorlevel%",
]);

/**
 * What a .cmd made by npm runs, by full path: the package's own program, or its script with Node (which
 * is beside the .cmd or else `node`). Null for one npm didn't make, or that does anything more.
 * Exported for tests.
 */
export function npmCommand(file: string, text: string, node: () => string | null): string[] | null {
  const rest = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !NPM_LINES.has(l));
  const m = rest.length === 1 ? /^(?:endLocal & goto #_undefined_# 2>NUL \|\| title %COMSPEC% & )?(?:"%_prog%" +([^"%]*))?"%dp0%\\([^"%]+)" +%\*$/.exec(rest[0]) : null;
  if (!m) return null;
  const here = (name: string) => path.win32.join(path.win32.dirname(file), name);
  if (m[1] === undefined) return /\.exe$/i.test(m[2]) ? [here(m[2])] : null;
  const program = findProgram(here("node.exe")) ?? node();
  return program && !isScript(program) ? [program, ...m[1].split(" ").filter(Boolean), here(m[2])] : null;
}

/** Quote one argument for cmd.exe so it reaches the program unchanged (the rule cross-spawn uses). */
export function escapeForCmd(arg: string): string {
  // the C runtime's rules: double backslashes before a quote, escape the quote
  let s = arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1");
  s = `"${s}"`;
  // then cmd's own metacharacters
  return s.replace(/[()%!^"<>&|]/g, "^$&");
}

/**
 * What starts on Windows for a command. It's found by its full path, and what it starts by name comes
 * from PATH too, as Claude Code sees to for itself: a script in the project needs its folder there
 * (.\build.bat). An npm-installed harness is a .cmd shim, which `spawn` can't start by itself: what
 * npm's own run is started instead, and any other goes through cmd.exe with every argument quoted, so
 * JSON and spaces in arguments survive.
 */
function windowsStart(command: string, args: string[], given: NodeJS.ProcessEnv): { file: string; args: string[]; opts: Pick<SpawnOptions, "cwd" | "env" | "windowsVerbatimArguments"> } {
  const env = { ...given, NoDefaultCurrentDirectoryInExePath: "1" };
  const file = findProgram(command, { env, scripts: true });
  // nowhere on PATH: Node says so itself, with no PATH and in its own folder
  if (!file) return { file: command, args, opts: { cwd: path.dirname(process.execPath), env: { PATH: "" } } };
  if (!isScript(file)) return { file, args, opts: { env } };
  const npm = npmCommand(file, textOf(file), () => findProgram("node", { env, scripts: true }));
  if (npm) return { file: npm[0], args: [...npm.slice(1), ...args], opts: { env } };
  // the script's own path is escaped without quotes: inside escaped ones, a space would end it
  const line = [file.replace(/[^\w:\\.-]/gu, "^$&"), ...args.map(escapeForCmd)].join(" ");
  return { file: process.env.comspec || path.join(process.env.SystemRoot || "C:\\Windows", "System32", "cmd.exe"), args: ["/d", "/s", "/c", `"${line}"`], opts: { env, windowsVerbatimArguments: true } };
}

/** Start a harness (or any command) the same way on every platform (see windowsStart). */
export function spawnCommand(command: string, args: string[], opts: SpawnOptions & { env?: NodeJS.ProcessEnv }): ChildProcessWithoutNullStreams {
  const at = process.platform === "win32" ? windowsStart(command, args, opts.env ?? process.env) : { file: command, args, opts: {} };
  return spawn(at.file, at.args, { ...opts, ...at.opts }) as ChildProcessWithoutNullStreams;
}

export interface JsonlProcess {
  exitCode: number | null;
  stderr: string;
}

/** Spawn a process, feed each stdout JSON line to `onLine`, resolve when it exits. */
export function runJsonl(
  command: string,
  args: string[],
  opts: {
    cwd: string;
    env?: Record<string, string>;
    stdin?: string;
    signal?: AbortSignal;
    killAfterMs?: number;
    kill?: KillOptions;
    /** keep stdin open and talk to the process (JSON lines both ways) instead of sending `stdin` and closing it */
    talk?: (io: { send(obj: unknown): void; end(): void; stop(): void }) => void;
    /** it wrote something, whatever it was (RunInput.heard) */
    heard?: () => void;
  },
  onLine: (obj: any) => void,
): Promise<JsonlProcess> {
  // cancelled while it was being set up: a listener added now would never hear of it
  if (opts.signal?.aborted) return Promise.reject(new Error("cancelled"));
  return new Promise((resolve, reject) => {
    const child = spawnCommand(command, args, { cwd: opts.cwd, env: { ...process.env, ...opts.env }, stdio: ["pipe", "pipe", "pipe"] });
    let buf = "";
    let stderr = "";
    // a cancel asks nicely first, then insists: a harness stuck in a tool call would otherwise live on
    let forget = () => {};
    const onAbort = () => (forget = stopProcess(child, opts.killAfterMs, opts.kill));
    opts.signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      opts.heard?.();
      buf += chunk;
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        try {
          onLine(JSON.parse(line));
        } catch {
          // not JSON (banner, warning) - ignore
        }
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (c: string) => {
      opts.heard?.();
      stderr = (stderr + c).slice(-8000);
    });
    child.on("error", (err) => {
      opts.signal?.removeEventListener("abort", onAbort);
      forget();
      reject(err);
    });
    child.on("close", (code) => {
      opts.signal?.removeEventListener("abort", onAbort);
      forget();
      if (buf.trim()) {
        try {
          onLine(JSON.parse(buf.trim()));
        } catch {}
      }
      resolve({ exitCode: code, stderr });
    });
    if (opts.talk) {
      // a write after the process is gone is dropped, not thrown
      child.stdin.on("error", () => {});
      opts.talk({
        send: (obj) => void (child.stdin.writable && child.stdin.write(JSON.stringify(obj) + "\n")),
        end: () => child.stdin.end(),
        stop: () => void (forget = stopProcess(child, opts.killAfterMs, opts.kill)),
      });
    } else if (opts.stdin !== undefined) child.stdin.end(opts.stdin);
    else child.stdin.end();
  });
}

/** Run a command and get its stdout. */
export function execCommand(binary: string, args: string[], opts: { timeout?: number; maxBuffer?: number; kill?: KillOptions } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    execFileTree(binary, args, { timeout: opts.timeout ?? 10_000, maxBuffer: opts.maxBuffer, kill: opts.kill }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
}

/**
 * The version a harness prints, as one short line: its first line, without the build details some
 * add after a " · " (Hermes: "Hermes Agent v0.21.5 (2026.9.24) · upstream d71a6574 · local …").
 */
export function versionLine(out: string): string | null {
  return out.trim().split("\n")[0].split(" · ")[0].trim() || null;
}

/** First line of `<binary> --version`, or null when it isn't installed. */
export function commandVersion(binary: string): Promise<string | null> {
  return execCommand(binary, ["--version"]).then(versionLine, () => null);
}
