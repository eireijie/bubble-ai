import crypto from "node:crypto";
import {
  AGENT_PACKAGE_FORMAT,
  AGENT_PACKAGE_MAX_BYTES,
  AGENT_SHARE_ALWAYS_LEFT_OUT,
  AgentPackage,
  BUILTIN_SKILL_SLUGS,
  HARNESS_IDS,
  agentSkillPath,
  catalogConnector,
  cleanLook,
  harnessLabel,
  parseCron,
  soulPath,
  soulTemplate,
  type Agent,
  type AgentImportPlan,
  type AgentShareReport,
  type ModPackage,
  type Routine,
} from "@bubble-ai/core";
import { agentDefaults } from "./agent-defaults.ts";
import type { Hub } from "./hub.ts";
import { Mods, modHash } from "./mods.ts";
import { agentPolicy } from "./policy.ts";
import { Scrubber, hiddenList, suspects } from "./share-scrub.ts";

/** A package nobody can use: what to say, and the status to say it with. */
export class ShareError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

export const packageHash = (pkg: AgentPackage) => crypto.createHash("sha256").update(JSON.stringify(pkg)).digest("hex");

const withoutFrontMatter = (s: string) => s.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "").trim();
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * One agent as a package, with what was hidden and what to check. `readable` is the caller's own
 * memory access: notes they can't read don't leave through this. `sees` is which of its routines they may
 * see: the others stay out, and nothing says they're there. `without` holds what the person
 * unticked ("soul", "instructions", "skill:<name>", "routine:<name>", "mod:<id>").
 */
export async function exportAgent(hub: Hub, agent: Agent & { instructions: string }, readable: (path: string) => boolean, sees: (r: Routine) => boolean, without = new Set<string>()): Promise<{ package: AgentPackage; report: AgentShareReport }> {
  const ws = agent.workspaceId;
  const scrub = new Scrubber(hub, ws);
  // a home folder in one part of it has its name taken out of the others too
  for (const t of [agent.instructions, agent.settings.roleNotes ?? "", ...hub.skills.forAgent(agent.id).map((s) => s.content)]) scrub.notice(t);
  const report: AgentShareReport = { leftOut: [...AGENT_SHARE_ALWAYS_LEFT_OUT], hidden: [], warnings: [] };
  /** Clean one piece of text, noting what was hidden in it and what still looks private. */
  const take = (where: string, text: string, max: number) => {
    const hidden = new Map<string, number>();
    const out = scrub.clean(text, hidden);
    report.hidden.push(...hiddenList(where, hidden));
    report.warnings.push(...suspects(out).map((why) => ({ where, why })));
    if (out.length > max) report.leftOut.push(`Part of ${where}: it's longer than a package holds`);
    return out.slice(0, max);
  };
  const vault = hub.vault(ws);
  const note = async (path: string) => {
    if (!readable(path)) return null;
    const found = await vault.read(path).catch(() => null);
    return found && readable(path) ? withoutFrontMatter(found.content) : null; // asked again now that it's read
  };

  const name = oneLine(take("the name", agent.name, 80)) || "Agent";
  const look = agent.settings.appearance ? (({ photo: _photo, glow: _glow, ...rest }) => rest)(cleanLook(agent.settings.appearance as unknown as Record<string, unknown>) as Record<string, unknown>) : undefined;
  if (agent.settings.appearance?.photo) report.leftOut.push("Its photo");

  let soul = "";
  if (!without.has("soul")) {
    const own = await note(soulPath(agent.id));
    if (own === null) report.leftOut.push("Its soul: it isn't there, or you can't read it");
    else {
      soul = take("its soul", own, 50_000);
      if (own !== withoutFrontMatter(soulTemplate(agent.name, agent.handle))) report.warnings.push({ where: "its soul", why: "has its own words, which the agent may have written about you; read it" });
    }
  }

  const skills: AgentPackage["skills"] = [];
  for (const s of hub.skills.forAgent(agent.id)) {
    if (BUILTIN_SKILL_SLUGS.includes(s.slug) || without.has(`skill:${s.name}`)) continue;
    if (skills.length >= 30 || !readable(agentSkillPath(agent.id, s.slug))) {
      report.leftOut.push(`The skill "${scrub.clean(s.name)}"`);
      continue;
    }
    const where = `the skill "${scrub.clean(s.name)}"`;
    let label = oneLine(take(where, s.name, 60)) || "Skill";
    while (skills.some((x) => x.name === label)) label = `${label.slice(0, 57)} 2`;
    skills.push({ name: label, description: take(where, s.description, 500), content: take(where, s.content, 100_000) || label, tags: s.tags.slice(0, 10).map((t) => scrub.clean(t).slice(0, 30)) });
    if (s.source === "learned") report.warnings.push({ where, why: "was written by the agent from its own work; read it for private details" });
  }

  const routines: AgentPackage["routines"] = [];
  for (const r of hub.store.routines(ws, agent.id)) {
    if (r.status !== "ready" || !sees(r) || without.has(`routine:${r.name}`)) continue;
    const where = `the routine "${scrub.clean(r.name)}"`;
    const steps = routines.length < 20 ? await note(r.notePath) : null;
    if (!steps) {
      report.leftOut.push(`The routine "${scrub.clean(r.name)}"`);
      continue;
    }
    routines.push({ name: oneLine(take(where, r.name, 80)) || "Routine", steps: take(where, steps, 50_000), schedule: r.schedule });
  }

  const apps = [
    ...new Set(
      hub.connectors
        .forAgent(agent.id)
        .map((c) => oneLine(take("an app's name", (c.catalogId && catalogConnector(c.catalogId)?.name) || c.name, 80)))
        .filter(Boolean),
    ),
  ].slice(0, 40);

  const mods: ModPackage[] = [];
  for (const m of new Mods(hub.store.db).list(ws)) {
    const p = m.package;
    if (!m.agentIds.includes(agent.id) || without.has(`mod:${p.id}`)) continue;
    // code that was edited here wouldn't be the code anyone reviewed, so a mod goes whole or not at all
    const private_ = [p.id, p.name, p.publisher, p.description, p.code].some((t) => scrub.clean(t) !== t);
    if (private_ || mods.length >= 5) {
      report.leftOut.push(`The mod "${scrub.clean(p.name)}"${private_ ? ": it holds something private (a name, address, path or key)" : ""}`);
      continue;
    }
    report.warnings.push(...suspects(p.code).map((why) => ({ where: `the mod "${p.name}"`, why })));
    mods.push(p);
  }

  const model = agent.model ? scrub.clean(agent.model) : null;
  const pkg = AgentPackage.parse({
    format: AGENT_PACKAGE_FORMAT,
    name,
    ...(look ? { look } : {}),
    role: oneLine(take("its role", agent.settings.role ?? "", 60)),
    roleNotes: take("its role notes", agent.settings.roleNotes ?? "", 2000),
    instructions: without.has("instructions") ? "" : take("its instructions", agent.instructions, 20_000),
    soul,
    app: { harness: scrub.clean(agent.harness).replace(/[^\w:.@\[\]-]/g, "-").slice(0, 80), model: model === agent.model ? model : null, effort: agent.settings.effort ?? null },
    skills,
    routines,
    apps,
    mods,
  });
  if (Buffer.byteLength(JSON.stringify(pkg)) > AGENT_PACKAGE_MAX_BYTES) throw new ShareError("This agent is too big to share (over 1 MB). Leave out some skills and try again.", 413);
  return { package: pkg, report };
}

/** A package from outside, checked against its shape and limits. */
export function readPackage(input: unknown): AgentPackage {
  if (Buffer.byteLength(JSON.stringify(input ?? null)) > AGENT_PACKAGE_MAX_BYTES) throw new ShareError("That file is too big to be an agent (over 1 MB).", 413);
  const r = AgentPackage.safeParse(input);
  if (!r.success) {
    const issue = r.error.issues[0];
    throw new ShareError(`That isn't an agent Bubble AI can read (${issue.path.join(".") || "file"}: ${issue.message}).`);
  }
  const unique = (list: string[]) => new Set(list).size === list.length;
  if (!unique(r.data.skills.map((s) => s.name)) || !unique(r.data.mods.map((m) => m.id))) throw new ShareError("That file lists the same skill or mod twice.");
  return r.data;
}

/** A handle nobody here has yet, from the name. */
export function freeHandle(hub: Hub, workspaceId: string, name: string): string {
  let handle = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 28) || "agent";
  if (!/^[a-z]/.test(handle)) handle = `a-${handle}`.slice(0, 28);
  const base = handle.replace(/-+$/, "");
  for (let n = 2, next = base; ; n++) {
    if (!hub.store.agentByHandle(workspaceId, next)) return next;
    next = `${base}-${n}`;
  }
}

/**
 * The package's AI app and model where a device here offers that app; else the workspace's default
 * app and its default model. With no device yet, the package's own app, to run once one joins.
 */
export function appFor(hub: Hub, workspaceId: string, app: AgentPackage["app"]) {
  const known = HARNESS_IDS.includes(app.harness as never);
  const offered = known && hub.store.nodes(workspaceId).some((n) => hub.store.nodeCatalog(n.id).some((h) => h.harness === app.harness));
  const harness = offered ? app.harness : (agentDefaults(hub.store, workspaceId).harness ?? (known ? app.harness : null));
  return { keep: harness === app.harness, harness };
}

/** An imported agent starts where the workspace's agents start, and never with full access. */
export function importAccess(hub: Hub, workspaceId: string): "read-only" | "edit" {
  return agentPolicy(hub, workspaceId).defaultAccess === "read-only" ? "read-only" : "edit";
}

export function validSchedule(cron: string | null): string | null {
  if (!cron) return null;
  try {
    parseCron(cron);
    return cron;
  } catch {
    return null;
  }
}

/** Everything importing `pkg` would add, in plain words. Nothing is made and no code runs. */
export function planImport(hub: Hub, workspaceId: string, owner: boolean, pkg: AgentPackage): AgentImportPlan {
  const handle = freeHandle(hub, workspaceId, pkg.name);
  const { keep, harness } = appFor(hub, workspaceId, pkg.app);
  const access = importAccess(hub, workspaceId);
  const installed = new Mods(hub.store.db);
  const mods = pkg.mods.map((m) => {
    const have = installed.get(workspaceId, m.id);
    return { id: m.id, name: m.name, version: m.version, publisher: m.publisher, description: m.description, capabilities: m.capabilities, code: m.code, status: !have ? ("new" as const) : have.hash === modHash(m) ? ("installed" as const) : ("different-code-installed" as const) };
  });
  const connected = new Set(hub.connectors.list(workspaceId).flatMap((c) => [c.name, (c.catalogId && catalogConnector(c.catalogId)?.name) || c.name].map((n) => n.toLowerCase())));
  const apps = pkg.apps.map((name) => ({ name, connected: connected.has(name.toLowerCase()) }));

  const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
  const summary = [
    `A new agent, ${pkg.name} (@${handle})${pkg.role ? `, ${pkg.role}` : ""}. It starts with no memory, chats or keys, and answers only you.`,
    access === "read-only" ? "It can read, but not change files." : "It can change files in its working folder, like other new agents here.",
    pkg.instructions || pkg.soul ? "It follows the instructions and personality below. Read them before you add it." : "It has no instructions of its own.",
    keep ? `Runs on ${harnessLabel(pkg.app.harness)}${pkg.app.model ? ` with ${pkg.app.model}` : ""}.` : `Made for ${harnessLabel(pkg.app.harness)}, which isn't on your devices, so it ${harness ? `runs on ${harnessLabel(harness)}` : "can't be added until one is"}.`,
    pkg.skills.length ? `${count(pkg.skills.length, "skill")}: added only if you pick them.` : "",
    pkg.routines.length ? `${count(pkg.routines.length, "routine")}, switched off until you turn them on.` : "",
    mods.length ? `${count(mods.length, "mod")} (code that runs in a sandbox): ${owner ? "added only if you pick them, with no access to memory" : "only an owner can add them"}.` : "",
    mods.some((m) => m.status === "installed") ? "A mod that's already installed keeps the access it has here." : "",
    apps.length ? `Expects these apps: ${pkg.apps.join(", ")}. No sign-ins come with it.` : "",
  ].filter(Boolean);

  const texts: [string, string][] = [
    ["its instructions", pkg.instructions],
    ["its personality", `${pkg.soul}\n${pkg.roleNotes}`],
    ...pkg.skills.map((s): [string, string] => [`the skill "${s.name}"`, s.content]),
    ...pkg.routines.map((r): [string, string] => [`the routine "${r.name}"`, r.steps]),
    ...pkg.mods.map((m): [string, string] => [`the mod "${m.name}"`, m.code]),
  ];
  const warnings = texts.flatMap(([where, text]) => suspects(text).map((why) => `${where[0].toUpperCase()}${where.slice(1)} ${why}.`));
  const hosts = [...new Set(texts.flatMap(([, t]) => [...t.matchAll(/\bhttps?:\/\/([\w.-]+)/g)].map((m) => m[1])))];
  if (hosts.length) warnings.push(`It names these web addresses: ${hosts.slice(0, 12).join(", ")}. Only add it if you trust them.`);
  for (const r of pkg.routines) if (r.schedule && !validSchedule(r.schedule)) warnings.push(`The routine "${r.name}" has a schedule Bubble AI can't read; it arrives without one.`);

  return {
    hash: packageHash(pkg),
    agent: { name: pkg.name, handle, role: pkg.role, instructions: pkg.instructions, soul: pkg.soul, harness, model: keep ? pkg.app.model : null, access },
    summary,
    skills: pkg.skills.map(({ name, description, content }) => ({ name, description, content })),
    routines: pkg.routines,
    apps,
    mods,
    canAddMods: owner,
    warnings,
  };
}
