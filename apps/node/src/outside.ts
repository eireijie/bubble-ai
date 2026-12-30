import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawnCommand, TOOLS_AT } from "@bubble-ai/adapters";
import type { McpServerSpec } from "@bubble-ai/adapters";

/**
 * An app held to its own folder (write-lock.ts) starts its MCP servers itself, so they'd be held too:
 * a connector that keeps its data elsewhere, or the browser tools that go through the VM engine,
 * wouldn't work. Those run out here instead, started by the device with exactly the command it was
 * given, and the app gets a stand-in that only passes words to and from it over a local socket.
 */
const STAND_IN = `const s=require("node:net").connect(process.argv[1]);process.stdin.pipe(s);s.pipe(process.stdout);s.on("error",()=>process.exit(1));s.on("close",()=>process.exit(0))`;

export class OutsideTools {
  /** this run's own: the sockets, and the app's scratch folder; a short path, as sockets need */
  readonly dir = fs.mkdtempSync(path.join(os.tmpdir(), TOOLS_AT));
  readonly scratch = path.join(this.dir, "t");
  private servers: net.Server[] = [];
  private running = new Set<ReturnType<typeof spawnCommand>>();
  private made = new Map<string, McpServerSpec>();
  /** who uses these: the run that made them, and an app kept open after it (live-sessions.ts) */
  private users = 1;

  constructor(readonly cwd: string) {
    fs.mkdirSync(this.scratch);
  }

  /** Use them too. Each user closes them once; the last one ends them. */
  hold(): this {
    this.users++;
    return this;
  }

  /** What the app starts instead of `spec`: the same for the same one, so an app kept open still fits. */
  async standIn(spec: McpServerSpec): Promise<McpServerSpec> {
    const key = JSON.stringify([spec.command, spec.args, spec.env]);
    const before = this.made.get(key);
    if (before) return before;
    const socket = path.join(this.dir, String(this.servers.length));
    const server = net.createServer((conn) => {
      const child = spawnCommand(spec.command, spec.args, { cwd: this.cwd, env: { ...process.env, ...spec.env }, stdio: ["pipe", "pipe", "pipe"] });
      this.running.add(child);
      child.stderr.resume();
      conn.pipe(child.stdin);
      child.stdout.pipe(conn);
      child.stdin.on("error", () => {});
      conn.on("error", () => {});
      const over = () => {
        this.running.delete(child);
        conn.destroy();
      };
      child.on("error", over);
      child.on("exit", over);
      conn.on("close", () => void child.kill());
    });
    this.servers.push(server);
    await new Promise<void>((resolve, reject) => server.once("error", reject).listen(socket, resolve));
    fs.chmodSync(socket, 0o600);
    const made = { command: process.execPath, args: ["-e", STAND_IN, socket], env: (process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}) as Record<string, string> };
    this.made.set(key, made);
    return made;
  }

  close() {
    if (--this.users > 0) return;
    for (const s of this.servers) s.close();
    for (const c of this.running) c.kill();
    fs.rmSync(this.dir, { recursive: true, force: true });
  }
}
