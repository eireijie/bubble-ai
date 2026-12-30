import { ModPackage, type Agent, type Approval, type ModCapability, type ModOutput, type ModProposal } from "@bubble-ai/core";
import { holdsKey } from "./connectors.ts";
import type { Hub } from "./hub.ts";
import { ModError, Mods, evaluateMod, higherVersion, modHash } from "./mods.ts";

/**
 * Agents writing mods. An agent can check its code in the real sandbox and ask for it to be added;
 * only an owner's yes installs anything, and it installs exactly the code on the card.
 */

export interface ModSample {
  event?: string;
  fields?: Record<string, string>;
  state?: unknown;
  /** results for the mod's first requests; made-up ones are used when left out */
  results?: unknown[];
}

export type ModCheck =
  | { ok: true; hash: string; output: ModOutput; requests: ModOutput["requests"]; notes: string[] }
  | { ok: false; error: string };

/** What a made-up memory answer looks like, shaped like the real one. */
const sampleData = (r: ModOutput["requests"][number]) =>
  r.method === "memory.search"
    ? [{ path: "shared/example.md", title: "Example", snippet: "An example note about the query." }]
    : r.method === "memory.read"
      ? { path: r.path, title: "Example", content: "# Example\n\nSample note text.", frontmatter: {} }
      : { path: r.path };

/** Validate a package and run it on sample input, with made-up memory: nothing real is read or written. */
export async function checkMod(input: unknown, sample: ModSample = {}): Promise<ModCheck> {
  const parsed = ModPackage.safeParse(input);
  if (!parsed.success) return { ok: false, error: `The package isn't valid: ${parsed.error.issues.slice(0, 6).map((i) => `${i.path.join(".") || "package"}: ${i.message}`).join("; ")}` };
  const pkg = parsed.data;
  if (Object.keys(sample.fields ?? {}).length > 8) return { ok: false, error: "At most 8 fields are passed to a mod." };
  // code escaped once too often still runs, but shows "\\n" and strips every r and n a person types
  const twice = /\\\\[nrtsdw]/.exec(pkg.code);
  if (twice) return { ok: false, error: `The code has ${twice[0]} (two backslashes) near "${pkg.code.slice(Math.max(0, twice.index - 25), twice.index + 15).trim()}". It was escaped twice: it would show or match a backslash and a letter, not a new line, tab or space. Send the code with one backslash there. For a real backslash use String.fromCharCode(92).` };
  const first = await runRounds(pkg, sample);
  if (!first.ok || !first.requests.some((r) => r.method === "memory.read")) return first;
  // the other way a read can come back: there's no such note yet
  const missing = await runRounds(pkg, sample, true);
  return missing.ok ? first : { ok: false, error: `When a note it reads doesn't exist (its result's data is null): ${missing.error}` };
}

async function runRounds(pkg: ModPackage, sample: ModSample, noNotes = false): Promise<ModCheck> {
  const fields = sample.fields ?? {};
  const asked: ModOutput["requests"] = [];
  let results = sample.results ?? [];
  for (let round = 0; round < 4; round++) {
    let output: ModOutput;
    try {
      output = await evaluateMod(pkg.code, { event: sample.event ?? "open", fields, state: sample.state ?? null, results });
    } catch (e) {
      const detail = e instanceof ModError ? e.detail : (e as Error).message;
      return { ok: false, error: `${round ? `On the round after its memory requests, i.results = ${JSON.stringify(results).slice(0, 300)}: ` : ""}${detail}` };
    }
    if (!output.requests.length) {
      if (JSON.stringify(output.state ?? null).length > 32_000) return { ok: false, error: "The state is over 32,000 characters." };
      const notes = output.text || output.fields.length || output.actions.length ? [] : ["The output shows nothing: give it text, fields or actions."];
      return { ok: true, hash: modHash(pkg), output, requests: asked, notes };
    }
    if (round === 3) break;
    for (const r of output.requests) {
      if (!pkg.capabilities.includes(r.method)) return { ok: false, error: `It requests ${r.method}, but "capabilities" doesn't list it.` };
      if (r.method !== "memory.search" && !r.path) return { ok: false, error: `The ${r.method} request "${r.id}" needs a path.` };
      if (r.method === "memory.write" && r.content === undefined) return { ok: false, error: `The memory.write request "${r.id}" needs content.` };
    }
    asked.push(...output.requests);
    results = output.requests.map((r) => ({ id: r.id, data: noNotes && r.method === "memory.read" ? null : sampleData(r) }));
  }
  return { ok: false, error: "It asks for memory again and again. Once i.results has what was asked for, return the view without requests (at most 3 rounds)." };
}

export class ProposalError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

const REACH: Record<ModCapability, string> = {
  "memory.search": "Search the notes of whoever runs it",
  "memory.read": "Read notes that whoever runs it can read",
  "memory.write": "Create and change notes that whoever runs it can edit",
};

export interface ModAsk {
  package: unknown;
  /** handles; left out: the agents that have it now, else the one asking */
  agents?: string[];
  /** memory access to give; left out: all the package declares */
  grants?: ModCapability[];
  why?: string;
  sample?: ModSample;
}

/** Put a card in front of the owner: what the mod does, what it can reach, and its code. */
export async function proposeMod(hub: Hub, agent: Agent, requestedBy: string | null, ask: ModAsk): Promise<{ approval: Approval; message: string }> {
  const { store } = hub;
  const ws = agent.workspaceId;
  if (store.approvals(ws, "pending").some((a) => a.agentId === agent.id && a.mod)) throw new ProposalError("You already asked to add a mod. Wait for the answer before asking again.", 409);
  const check = await checkMod(ask.package, ask.sample);
  if (!check.ok) throw new ProposalError(`It didn't pass mod_check. ${check.error}`);
  const pkg = ModPackage.parse(ask.package);
  const redactor = hub.vaultItems.redactor(ws);
  // the card must show the code exactly as it'd be installed, so it can't be hidden there: refuse instead
  if ([pkg.name, pkg.publisher, pkg.description, pkg.code].some((t) => redactor.has(t) || holdsKey(t))) throw new ProposalError("The package holds a password or key. Take it out: mods can't keep secrets.");

  const mods = new Mods(store.db);
  const previous = mods.get(ws, pkg.id);
  const hash = modHash(pkg);
  if (previous && previous.hash !== hash && !higherVersion(pkg.version, previous.package.version)) throw new ProposalError(`"${pkg.id}" is installed at ${previous.package.version}. Give your update a higher version.`, 409);
  const grants = [...new Set(ask.grants ?? pkg.capabilities)];
  if (grants.some((g) => !pkg.capabilities.includes(g))) throw new ProposalError("You can only ask for access the package lists in capabilities.");
  const agents = ask.agents?.length
    ? ask.agents.map((h) => {
        const a = store.agentByHandle(ws, h.replace(/^@/, ""));
        if (!a) throw new ProposalError(`There's no agent ${h} here.`);
        return a;
      })
    : previous
      ? previous.agentIds.flatMap((id) => store.agent(id) ?? [])
      : [agent];
  const agentIds = [...new Set(agents.map((a) => a.id))];
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
  if (previous?.hash === hash && same(previous.agentIds, agentIds) && same(previous.grants, grants)) throw new ProposalError("That mod is already installed just like this.", 409);

  const where = hub.whereIs(agent.id);
  if (!where) throw new ProposalError("Nobody to ask: this workspace has no owner.", 409);
  const handles = (ids: string[]) => ids.map((id) => `@${store.agent(id)?.handle}`).join(", ") || "no agents";
  const removed = previous ? previous.agentIds.filter((id) => !agentIds.includes(id) && store.agent(id)) : [];
  const denied = pkg.capabilities.filter((c) => !grants.includes(c));
  const details = [
    `What it does: ${redactor.redact(pkg.description) || pkg.name}`,
    ask.why?.trim() ? `Why: ${redactor.redact(ask.why.trim())}` : "",
    "What it can reach: nothing outside its sandbox (no internet, files, devices or apps).",
    ...grants.map((g) => `- ${REACH[g]}`),
    denied.length ? `Asked for but not given: ${denied.join(", ")}` : "",
    grants.length ? "" : "- No memory access: only what it saves for itself",
    grants.includes("memory.write") && grants.length > 1 ? "With both, it could copy notes you can read into notes others can see, this agent included. Say yes only if the code is what you expect." : "",
    `Agents that can run it: ${handles(agentIds)}${removed.length ? ` (takes it away from ${handles(removed)})` : ""}. People in the workspace (not guests) can open it too, with their own access.`,
    previous ? `Replaces version ${previous.package.version} with ${pkg.version}.` : `New, version ${pkg.version}.`,
    `Code (${pkg.id}, fingerprint ${hash.slice(0, 16)}):`,
    pkg.code,
  ]
    .filter(Boolean)
    .join("\n");
  const mod: ModProposal = { id: pkg.id, name: pkg.name, version: pkg.version, hash, agentIds, grants, previousHash: previous?.hash ?? null, requestedBy };
  const summary = previous ? `Update the mod "${pkg.name}" to ${pkg.version}` : `Add the mod "${pkg.name}"`;
  const approval = store.createApproval({ workspaceId: ws, agentId: agent.id, ...where, summary, details, mod: { ...mod, package: pkg } });
  hub.postMessage({ ...where, author: { kind: "agent", id: agent.id }, body: `Can I ${previous ? "update" : "add"} the mod "${pkg.name}"?`, parts: [{ type: "approval", approvalId: approval.id }], route: false, onBehalfOf: requestedBy });
  hub.broadcast(ws, { type: "approval", approval }, hub.audience(approval.channelId));
  return { approval, message: "Asked the owner. Nothing changes until they say yes; end your turn now, you'll get a message with the answer." };
}

/** The owner said yes: install exactly what was on the card, or explain why it can't be. */
export function installProposal(hub: Hub, approval: Approval): string {
  const ask = approval.mod!;
  const stale = "Choose Not now and ask the agent to propose it again.";
  const parsed = ModPackage.safeParse(hub.store.approvalModPackage(approval.id));
  if (!parsed.success || modHash(parsed.data) !== ask.hash) throw new ProposalError(`The code no longer matches what was asked. ${stale}`, 409);
  const mods = new Mods(hub.store.db);
  if ((mods.get(approval.workspaceId, ask.id)?.hash ?? null) !== ask.previousHash) throw new ProposalError(`This mod changed since it was asked. ${stale}`, 409);
  const agentIds = ask.agentIds.filter((id) => hub.store.agent(id)?.workspaceId === approval.workspaceId);
  try {
    mods.install(approval.workspaceId, parsed.data, ask.grants, agentIds);
  } catch (e) {
    throw new ProposalError((e as Error).message, 409);
  }
  return `Added: the mod "${ask.name}" (${ask.id} ${ask.version}) is installed. Agents it was given to find it with mod_list and run it with mod_run.`;
}
