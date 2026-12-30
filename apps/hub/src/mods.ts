import { getQuickJS } from "quickjs-emscripten";
import { ModOutput, ModPackage, type InstalledMod, type ModCapability } from "@bubble-ai/core";
import { createHash } from "node:crypto";
import type { Db } from "./db.ts";

export function modHash(pkg: ModPackage): string { return createHash("sha256").update(JSON.stringify(pkg)).digest("hex"); }

/** A mod that failed: the message people see, with `detail` saying what to fix (for whoever wrote it). */
export class ModError extends Error {
  constructor(message: string, readonly detail: string) {
    super(message);
  }
}
const FAILED = "This mod couldn't complete. Check its code, time and memory limits.";

/** Why the sandbox stopped, in words an author can act on. */
function why(dumped: unknown): string {
  const e = (dumped && typeof dumped === "object" ? dumped : { message: String(dumped) }) as { name?: string; message?: string; stack?: string };
  if (e.message === "interrupted") return "It ran longer than 100 ms. Look for a loop that never ends, or do less work.";
  if (e.message === "out of memory") return "It used more than 16 MB of memory.";
  if (e.message === "stack overflow") return "It recursed too deeply (512 KB of stack).";
  const line = /:(\d+)/.exec(e.stack ?? "")?.[1];
  return `${e.name ?? "Error"}: ${e.message ?? "unknown"}${line ? ` (line ${line} of the code)` : ""}`;
}

/** No Node/browser/OS globals or module loader are exposed to community code. */
export async function evaluateMod(code: string, input: unknown): Promise<ModOutput> {
  const engine = await getQuickJS();
  const runtime = engine.newRuntime();
  runtime.setMemoryLimit(16 * 1024 * 1024);
  runtime.setMaxStackSize(512 * 1024);
  const deadline = Date.now() + 100;
  runtime.setInterruptHandler(() => Date.now() > deadline);
  const vm = runtime.newContext();
  try {
    // a promise or nothing at all would turn into an empty view: say so instead
    const result = vm.evalCode(`((r) => { if (r && typeof r.then === "function") throw new Error("the function must return its output directly, not a promise (no async)"); if (!r || typeof r !== "object") throw new Error("the function must return an object like {text}"); return JSON.stringify(r); })((${code})(${JSON.stringify(input)}))`);
    if (result.error) {
      let detail = "It failed.";
      try { detail = why(vm.dump(result.error)); } catch {}
      result.error.dispose();
      throw new ModError(FAILED, detail);
    }
    try {
      const text = vm.getString(result.value);
      if (text.length > 64_000) throw new ModError("Mod output is too large", "The output is over 64,000 characters.");
      const parsed = ModOutput.safeParse(JSON.parse(text));
      if (!parsed.success) throw new ModError(FAILED, `The output isn't allowed: ${parsed.error.issues.slice(0, 4).map((i) => `${i.path.join(".") || "output"}: ${i.message}`).join("; ")}`);
      return parsed.data;
    } finally { result.value.dispose(); }
  } finally { vm.dispose(); runtime.dispose(); }
}

/** Whether version `next` is above `old` ("1.2.0" above "1.1.9"). */
export function higherVersion(next: string, old: string): boolean {
  const a = old.split(".").map(Number), b = next.split(".").map(Number);
  const first = b.findIndex((v, i) => v !== a[i]);
  return first >= 0 && b[first] > a[first];
}

type Row = { package_json: string; hash: string; grants_json: string; agents_json: string; published: number; installed_at: string };
export class Mods {
  constructor(readonly db: Db) {}
  list(workspaceId: string): InstalledMod[] {
    return (this.db.prepare("SELECT * FROM community_mods WHERE workspace_id = ? ORDER BY id").all(workspaceId) as Row[]).map(r => ({ package: JSON.parse(r.package_json), hash: r.hash, grants: JSON.parse(r.grants_json), agentIds: JSON.parse(r.agents_json), published: !!r.published, installedAt: r.installed_at }));
  }
  get(ws: string, id: string) { return this.list(ws).find(m => m.package.id === id); }
  install(ws: string, pkg: ModPackage, grants: ModCapability[], agentIds: string[]) {
    const old = this.get(ws, pkg.id);
    if (old && old.hash !== modHash(pkg) && !higherVersion(pkg.version, old.package.version)) throw new Error("To change a mod, give it a higher version number first. What it saved is kept.");
    if (grants.some(g => !pkg.capabilities.includes(g))) throw new Error("A grant must be declared by the package");
    this.db.prepare("INSERT INTO community_mods (workspace_id,id,package_json,hash,grants_json,agents_json,published,installed_at) VALUES (?,?,?,?,?,?,0,?) ON CONFLICT(workspace_id,id) DO UPDATE SET package_json=excluded.package_json,hash=excluded.hash,grants_json=excluded.grants_json,agents_json=excluded.agents_json,published=CASE WHEN community_mods.hash=excluded.hash THEN community_mods.published ELSE 0 END").run(ws, pkg.id, JSON.stringify(pkg), modHash(pkg), JSON.stringify([...new Set(grants)]), JSON.stringify([...new Set(agentIds)]), new Date().toISOString());
    return this.get(ws, pkg.id)!;
  }
  state(ws: string, id: string, actor: string): unknown {
    const r = this.db.prepare("SELECT state_json FROM community_mod_state WHERE workspace_id=? AND mod_id=? AND actor=?").get(ws, id, actor) as { state_json: string } | undefined;
    return r ? JSON.parse(r.state_json) : null;
  }
  saveState(ws: string, id: string, actor: string, state: unknown) {
    const json = JSON.stringify(state ?? null);
    if (json.length > 32_000) throw new Error("Mod state is too large");
    this.db.prepare("INSERT OR REPLACE INTO community_mod_state (workspace_id,mod_id,actor,state_json) VALUES (?,?,?,?)").run(ws, id, actor, json);
  }
  remove(ws: string, id: string) { this.db.prepare("DELETE FROM community_mods WHERE workspace_id=? AND id=?").run(ws, id); }
}
