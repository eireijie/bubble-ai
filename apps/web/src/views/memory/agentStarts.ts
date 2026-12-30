import { accessChecker, atLeast, builtinRules, covers, soulPath, startupRules, type AccessRule, type MemoryLevel, type Role, type Subject, type Viewer } from "@bubble-ai/core";

/**
 * What an agent starts every chat with, and what it can open when it needs to, worked out from the
 * same rules the server goes by (core's accessChecker and startupRules). No React in it.
 */

/** The note every agent starts with. */
export const AGENTS_NOTE = "shared/AGENTS.md";
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
export const isAgentsNote = (path: string) => same(path, AGENTS_NOTE);
/** skills are listed in an agent's instructions by name; they aren't notes it reads */
export const isSkill = (path: string) => /(^|\/)skills\/[^/]+\/SKILL\.md$/i.test(path);

/** The rules about one agent as somebody the checker can ask for: the server sends only rules that name it, a team it's on or its role. */
export function viewerOf(agentId: string, rules: AccessRule[]): Viewer {
  return {
    actor: { kind: "agent", id: agentId },
    teams: rules.flatMap((r) => (r.subject.kind === "team" ? [r.subject.name] : [])),
    teamRoles: rules.flatMap((r) => (r.subject.kind === "role" ? [{ team: r.subject.team, role: r.subject.role }] : [])),
  };
}

export interface Start {
  path: string;
  /** why it starts with it: everyone does, its team does, it's the agent's own, or just this note was added */
  why: "everyone" | "own" | "added" | { group: string };
  /** the rule on this very note for this very agent, when that's the one: it can be taken back */
  rule: AccessRule | null;
}
export interface AgentReads {
  /** every note it can open */
  reads: Set<string>;
  starts: Start[];
  /** how many it can open and doesn't start with */
  later: number;
}

export function agentReads(agentId: string, rules: AccessRule[], paths: string[]): AgentReads {
  const viewer = viewerOf(agentId, rules);
  const check = accessChecker(viewer, rules);
  const reads = new Set(paths.filter((p) => atLeast(check(p).level, "read")));
  const loading = startupRules(viewer, rules);
  const soul = soulPath(agentId);
  const starts: Start[] = [];
  for (const path of reads) {
    if (same(path, soul)) {
      starts.push({ path, why: "own", rule: null });
      continue;
    }
    const by = loading.filter((r) => covers(r.path, path));
    if (!by.length) continue;
    // the one rule that loads it is on this very note: taking it back stops it (a folder's would still load it)
    const direct = by.length === 1 && same(by[0]!.path, path) ? by[0]! : null;
    const group = by.find((r) => r.subject.kind !== "agent");
    // taking its own rule back changes nothing while everyone's (or its team's) still loads the note
    if (group) starts.push({ path, why: group.subject.kind === "all_agents" ? "everyone" : { group: group.subject.kind === "team" ? group.subject.name : group.subject.kind === "role" ? group.subject.role : "" }, rule: null });
    else starts.push({ path, why: "added", rule: direct });
  }
  // AGENTS.md, then its own SOUL.md, then the rest by name
  const rank = (s: Start) => (isAgentsNote(s.path) ? 0 : s.why === "own" ? 1 : 2);
  starts.sort((a, b) => rank(a) - rank(b) || a.path.localeCompare(b.path));
  const first = new Set(starts.map((s) => s.path));
  return { reads, starts, later: [...reads].filter((p) => !first.has(p) && !isSkill(p)).length };
}

type Change = { method: "PUT" | "DELETE"; path: string; body?: { path: string; subject: Subject; level: MemoryLevel; startup: boolean } };

/** Start every chat with a note: what the agent may do with it stays as it is. */
export function startWith(agentId: string, rules: AccessRule[], path: string): Change {
  const level = accessChecker(viewerOf(agentId, rules), rules)(path).level;
  return { method: "PUT", path: "/api/access", body: { path, subject: { kind: "agent", id: agentId }, level: atLeast(level, "read") ? level : "read", startup: true } };
}

/** Stop starting with one: the rule goes, unless it's also what lets the agent open the note (or keeps it from changing it). */
export function stopStarting(agentId: string, rules: AccessRule[], rule: AccessRule): Change {
  const without = rules.filter((r) => r !== rule);
  const after = accessChecker(viewerOf(agentId, without), without)(rule.path).level;
  // adding a note wrote down the level it had: when that's what it would have anyway, nothing is lost with the rule
  if (after === rule.level && rule.id) return { method: "DELETE", path: `/api/access/${rule.id}` };
  return { method: "PUT", path: "/api/access", body: { path: rule.path, subject: rule.subject, level: rule.level, startup: false } };
}

/** Does every agent start with AGENTS.md? (`rules` are the ones people set; defaults never load a note.) */
export const everyoneStarts = (rules: AccessRule[]) => rules.some((r) => !!r.startup && !r.builtin && r.level !== "none" && r.subject.kind === "all_agents" && covers(r.path, AGENTS_NOTE));

/**
 * The rule that makes every agent start with AGENTS.md, and only read it: people write it. An agent
 * that could change it (one a web page fooled, say) could tell every other agent what to do.
 */
export const startEveryone = (): Change => ({ method: "PUT", path: "/api/access", body: { path: AGENTS_NOTE, subject: { kind: "all_agents" }, level: "read", startup: true } });

/** May this person change who can open what (and so what an agent starts with) here? */
export function canManage(me: { id: string; role: Role }, rules: AccessRule[]): (path: string) => boolean {
  const all = [...builtinRules({ agents: [], people: [{ id: me.id }] }), ...rules.filter((r) => !r.builtin)];
  const check = accessChecker({ actor: { kind: "user", id: me.id }, role: me.role }, all);
  return (path) => check(path).level === "manage";
}
