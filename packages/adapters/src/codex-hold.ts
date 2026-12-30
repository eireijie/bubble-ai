import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import readline from "node:readline";

/**
 * Codex can be asked something before it's certain the person has finished saying it (CodexLiveSession,
 * early). Until it is, none of its tools may do anything. Codex runs a hook before each use of any tool,
 * and this one waits for as long as the session's hold file is there.
 *
 * Codex runs only hooks it's told to trust, by their fingerprint. It says what that is when asked, so
 * it's asked once per Codex. Never with its "trust every hook" switch: a project's folder can bring hooks
 * of its own. A session where this one turns out not to be trusted never starts early.
 */
const COMMAND = `/bin/sh -c 'while [ -n "$BUBBLE_HOLD" ] && [ -e "$BUBBLE_HOLD" ]; do sleep 0.03; done'`;
/** Past this Codex gives up on the hook and lets the tool go, so an early start must be over well before. */
const HOOK_S = 60;
export const HOLD_ENV = "BUBBLE_HOLD";

interface Trust { key: string; hash: string }
const known = new Map<string, Trust>();
const hook = ["-c", `hooks.PreToolUse=[{matcher="*",hooks=[{type="command",command=${JSON.stringify(COMMAND)},timeout=${HOOK_S}}]}]`];

/** Start-up settings with the hook in it; none where this Codex hasn't been asked, or can't. */
export function codexHoldArgs(binary: string): string[] {
  const t = known.get(binary);
  return t ? [...hook, "-c", `hooks.state={${JSON.stringify(t.key)}={trusted_hash=${JSON.stringify(t.hash)},enabled=true}}`] : [];
}

interface Listed { key?: string; command?: string; currentHash?: string; trustStatus?: string; enabled?: boolean; eventName?: string }
const all = (list: any): Listed[] => (list?.data ?? []).flatMap((d: any) => d?.hooks ?? []);
const isOurs = (h: Listed) => h.command === COMMAND && h.eventName === "preToolUse";
const ours = (list: unknown) => all(list).find(isOurs);
const runs = (h: Listed | undefined) => (h?.trustStatus === "trusted" || h?.trustStatus === "managed") && h.enabled !== false;
/**
 * Does Codex say it will run it? (`hooks/list` of the session itself; empty when hooks are switched off.)
 * Not when the person or their company has hooks too: some run as soon as something is asked, and
 * nothing may happen before it's certain.
 */
export const codexHolds = (list: unknown): boolean => runs(ours(list)) && !all(list).some((h) => !isOurs(h) && runs(h));

/** Ask this Codex what it calls the hook, once. False where it can't hold its tools: no early starts there. */
export async function learnCodexHold(binary: string, timeoutMs = 10_000): Promise<boolean> {
  // the hook is a line of shell
  if (process.platform === "win32") return false;
  if (known.has(binary)) return true;
  const child = spawn(binary, ["app-server", ...hook], { cwd: os.tmpdir(), stdio: ["pipe", "pipe", "ignore"] });
  const send = (id: number, method: string, params: unknown) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  const list = await new Promise<unknown>((resolve) => {
    const timer = setTimeout(() => resolve(null), timeoutMs);
    timer.unref?.();
    child.on("error", () => resolve(null));
    child.on("exit", () => resolve(null));
    child.stdin.on("error", () => {});
    readline.createInterface({ input: child.stdout }).on("line", (l) => {
      let m: any;
      try { m = JSON.parse(l); } catch { return; }
      if (m.id === 1) send(2, "hooks/list", { cwds: [fs.realpathSync(os.tmpdir())] });
      if (m.id === 2) { clearTimeout(timer); resolve(m.result ?? null); }
    });
    send(1, "initialize", { clientInfo: { name: "bubble-ai", title: "Bubble AI", version: "1" }, capabilities: { experimentalApi: true } });
  });
  child.kill();
  const h = ours(list);
  if (!h?.key || !h.currentHash) return false;
  known.set(binary, { key: h.key, hash: h.currentHash });
  return true;
}
/** For tests: as if no Codex had been asked. */
export const forgetCodexHold = () => known.clear();
