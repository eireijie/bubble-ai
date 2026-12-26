import { execFile, spawn, type ChildProcess, type ChildProcessWithoutNullStreams, type ExecFileOptions, type SpawnOptions } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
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
 * End a process now, and on Windows everything it started too. An npm-installed harness starts
 * through cmd.exe (see spawnCommand), and `child.kill()` there ends only cmd.exe: the agent itself
 * would keep running, and keep using the person's plan.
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
 * `execFile` that goes through the shell on Windows (so .cmd shims work) and, when it runs out of
 * time, ends the whole process tree rather than only the shell. A timeout fails with code "ETIMEDOUT".
 */
export function execFileTree(
  file: string,
  args: string[],
  opts: ExecFileOptions & { timeout?: number; kill?: KillOptions },
  done: (err: (Error & { code?: unknown }) | null, stdout: string, stderr: string) => void,
): void {
  const { timeout, kill, ...rest } = opts;
  let timedOut = false;
  const child = execFile(file, args, { windowsHide: true, ...rest, shell: process.platform === "win32" }, (err, stdout, stderr) => {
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

/** On Windows, a harness installed with npm is a `claude.cmd` shim; only cmd.exe can start those. */
function windowsScript(command: string, env: NodeJS.ProcessEnv): string | null {
  if (process.platform !== "win32" || path.extname(command)) return null;
  const dirs = command.includes("\\") || command.includes("/") ? [""] : (env.PATH ?? env.Path ?? "").split(path.delimiter);
  const exts = (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";");
  for (const dir of dirs) {
    for (const ext of exts) {
      const file = path.join(dir, command + ext);
      if (!fs.existsSync(file)) continue;
      return /\.(cmd|bat)$/i.test(ext) ? file : null;
    }
  }
  return null;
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
 * Start a harness (or any command) the same way on every platform. On Windows an npm-installed
 * harness is a .cmd shim, which `spawn` can't start by itself; it goes through cmd.exe with every
 * argument quoted, so JSON and spaces in arguments survive.
 */
export function spawnCommand(command: string, args: string[], opts: SpawnOptions & { env?: NodeJS.ProcessEnv }): ChildProcessWithoutNullStreams {
  const script = windowsScript(command, opts.env ?? process.env);
  if (!script) return spawn(command, args, opts) as ChildProcessWithoutNullStreams;
  const line = [script, ...args].map(escapeForCmd).join(" ");
  return spawn(process.env.comspec || "cmd.exe", ["/d", "/s", "/c", `"${line}"`], { ...opts, windowsVerbatimArguments: true }) as ChildProcessWithoutNullStreams;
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

/** Run a command with simple arguments (no quoting needed) and get its stdout. On Windows it goes through the shell so .cmd shims work. */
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
