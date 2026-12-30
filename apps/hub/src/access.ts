import { accessChecker, atLeast, builtinRules, covers, pathKey, specificity, subjectKey, teamChain, VISITOR, type AccessRule, type Actor, type Agent, type Decision, type MemoryLevel, type Subject, type Team, type Viewer } from "@bubble-ai/core";
import { VaultError, type NameBefore } from "@bubble-ai/vault";
import type { Store } from "./store.ts";

/** Why a note wasn't moved to another folder. */
const CLOSED_NOTE = "This note is closed to some people or agents. Open it to them first, or ask an owner to move it there.";
/** Why it wasn't given a name. */
const USED_NAME = "An earlier note had that name, and its old versions are closed to someone who can open this one. Pick another name.";

const lower = (x: MemoryLevel, y: MemoryLevel): MemoryLevel => (atLeast(x, y) ? y : x);
const sameSubject = (x: Subject, y: Subject) => subjectKey(x) === subjectKey(y);

/** Memory permissions: stored rules plus defaults that follow each workspace's agents, teams and people. */
export class MemoryAccess {
  constructor(private store: Store) {}

  rules(workspaceId: string): AccessRule[] {
    const teams = this.store.teams(workspaceId);
    const stored = this.store.accessRules(workspaceId);
    // past the boss a team names itself, who's above it is up to other teams, which anyone may change: they don't open a folder that's closed
    const closed = (folder: string) => stored.some((r) => r.level === "none" && r.subject.kind !== "guests" && covers(r.path, folder));
    const above = (t: Team) => {
      const chain = teamChain(t, teams);
      return chain.length > 1 && closed(t.folder) ? chain.slice(0, 1) : chain;
    };
    const shape = {
      agents: this.store.agents(workspaceId),
      teams: teams.map((t) => ({ name: t.name, folder: t.folder, above: above(t) })),
      people: this.store.members(workspaceId),
    };
    return [...builtinRules(shape), ...stored];
  }

  checker(workspaceId: string, viewer: Viewer): (path: string) => Decision {
    return accessChecker(viewer, this.rules(workspaceId));
  }

  /** The same for something that has to wait in between: it goes by the rules there are each time it's asked, not by those it started with. */
  asNow(workspaceId: string, viewer: Viewer): (path: string) => Decision {
    let check: ((path: string) => Decision) | undefined;
    return (p) => {
      if (!check) queueMicrotask(() => (check = undefined));
      return (check ??= this.checker(workspaceId, viewer))(p);
    };
  }

  /** An agent as access rules see it: its teams and its role on each. */
  agentViewer(agent: Pick<Agent, "id" | "workspaceId" | "settings">, teams: Team[] = this.store.teams(agent.workspaceId)): Viewer {
    const maker = agent.settings.parentAgentId ? this.store.agent(agent.settings.parentAgentId) : undefined;
    const mine = teams.filter((t) => t.members.some((m) => m.agentId === agent.id));
    return {
      actor: { kind: "agent", id: agent.id },
      teams: mine.map((t) => t.name),
      teamRoles: mine.flatMap((t) => {
        const role = t.members.find((m) => m.agentId === agent.id)!.role;
        return role ? [{ team: t.name, role }] : [];
      }),
      soulLocked: !!agent.settings.soulLocked,
      ...(maker ? { maker: this.agentViewer(maker, teams) } : {}),
    };
  }

  /** Whoever a rule is about, as someone asking: that person or agent, or just anyone of the kind. */
  viewerOf(workspaceId: string, s: Subject, teams?: Team[]): Viewer {
    if (s.kind === "user") return { actor: s, role: this.store.role(workspaceId, s.id) ?? undefined };
    if (s.kind === "members" || s.kind === "guests") return { actor: { kind: "user", id: "" }, role: s.kind === "guests" ? "guest" : "member" };
    const agent = s.kind === "agent" ? this.store.agent(s.id) : undefined;
    if (agent) return this.agentViewer(agent, teams);
    const actor = { kind: "agent" as const, id: s.kind === "agent" ? s.id : "" };
    if (s.kind === "team") return { actor, teams: [s.name] };
    if (s.kind === "role") return { actor, teams: [s.team], teamRoles: [{ team: s.team, role: s.role }] };
    return { actor };
  }

  /**
   * Everyone the rules are about: each person and agent there is (they all have a folder of their own), and just anyone of
   * a kind, a team or a role, so also those still to come.
   */
  private everyone(workspaceId: string, rules: AccessRule[], teams: Team[] = this.store.teams(workspaceId)): Viewer[] {
    const subjects = new Map(rules.map((r) => [subjectKey(r.subject), r.subject]));
    return [...subjects.values()].map((s) => this.viewerOf(workspaceId, s, teams));
  }

  /**
   * Whether a rule lets anybody do more at its path than `others` alone do. Not only what it says of its own kind
   * counts: set on a note, "members can read" also reaches the one member the folder is closed to.
   */
  private opens(workspaceId: string, rule: AccessRule, others: AccessRule[], all: Viewer[] = this.everyone(workspaceId, [...others, rule])): boolean {
    return all.some((v) => specificity(v, rule.subject) > 0 && !atLeast(accessChecker(v, others)(rule.path).level, accessChecker(v, [...others, rule])(rule.path).level));
  }

  /**
   * A note is about to get another name: what is set on the note itself goes with it. It stays on the old name too: the
   * note's old versions are there, and somebody may still be saving it under that name. `had`: who had the new name
   * before. `folder`: it's the folder that gets another name. Throws when the note can't have it.
   */
  moveRules(workspaceId: string, mover: Viewer, from: string, to: string, had: NameBefore = { others: false, last: "nobody" }, folder = false): void {
    const { store } = this;
    const [a, b] = [pathKey(from), pathKey(to)];
    const before = this.rules(workspaceId);
    const on = (key: string) => before.filter((r) => !r.builtin && pathKey(r.path) === key);
    const [own, left] = [on(a), a === b ? [] : on(b)];
    if (!own.length && !left.length) return;
    const teams = store.teams(workspaceId);
    const all = this.everyone(workspaceId, before, teams);
    const about = (s: Subject) => all.filter((v) => specificity(v, s) > 0);
    const has = (v: Viewer, p: string, rules: AccessRule[]) => accessChecker(v, rules)(p).level;
    const level = (s: Subject, p: string, rules: AccessRule[]) => has(this.viewerOf(workspaceId, s, teams), p, rules);
    const spec = (s: Subject) => specificity(this.viewerOf(workspaceId, s, teams), s);
    // what the folders give, there and here
    const folders = before.filter((r) => r.builtin || ![a, b].includes(pathKey(r.path)));
    const gives = (s: Subject, p = to) => level(s, p, folders);
    // whoever moves it decides who can open what's there
    const mine = has(mover, to, folders) === "manage";
    const parent = (key: string) => key.slice(0, key.lastIndexOf("/") + 1);
    const stayed = parent(a) === parent(b);
    const renamed = stayed || (folder && mine);

    // What was set on the new name before says nothing about this note when it was for another one (what's to be loaded at
    // startup goes by name, though, unless the note is closed to them), nor when this one had it and has been closed to
    // them since. What was set there before any note had it was meant for this one, but only somebody who decides about
    // the folder lets anybody in whom the note is closed to.
    const closings = own.filter((r) => r.level === "none");
    const closedSince = closings.filter((c) => !left.some((l) => l.level === "none" && sameSubject(l.subject, c.subject)));
    // an agent gets no further than the ones that made it, so what's closed to one of those can be closed to it as well
    const byMaker = (c: AccessRule, v: Viewer) => {
      for (let m = v.maker; m; m = m.maker) if (specificity(m, c.subject)) return true;
      return false;
    };
    // how much one of those is about somebody: what's closed to members isn't there for guests or agents either
    const shuts = (c: AccessRule, v: Viewer) => specificity(v, c.subject) || (byMaker(c, v) ? 0.5 : Number(c.subject.kind === "members"));
    // whether a rule would let in somebody one of them closes the note to (unless that one is more about them, and wins)
    const undoes = (r: AccessRule, by: AccessRule[]) => about(r.subject).some((v) => has(v, from, before) === "none" && by.some((c) => shuts(c, v) > 0 && shuts(c, v) <= specificity(v, r.subject)));
    const over = left.filter((r) => {
      if (r.level === "none") return false;
      if (had.last === "nobody") return undoes(r, closings) && !(r.createdBy?.kind === "user" && gives(r.createdBy) === "manage");
      if (had.last === "another") return !r.startup || undoes(r, closings);
      return (renamed && !had.elsewhere) || undoes(r, closedSince) || !atLeast(level(r.subject, from, before), lower(r.level, gives(r.subject, from)));
    });
    const stays = (r: AccessRule) => !over.some((o) => o.id === r.id);
    // how it is there by now
    const now = () => this.rules(workspaceId).filter(stays);

    const gone = (s: Subject) => (s.kind === "user" ? !store.role(workspaceId, s.id) : s.kind === "agent" && !store.agent(s.id));
    const put = (r: AccessRule) => {
      // what closed the name for an earlier note holds for this one too
      if (a !== b && store.accessRuleAt(workspaceId, to, r.subject)?.level === "none") return;
      if (had.others && r.level !== "none" && gone(r.subject)) return;
      store.setAccessRule(workspaceId, { ...r, path: to, createdBy: r.createdBy ?? mover.actor });
    };

    // Another folder says who may open what's in it, but whoever the note itself is closed to stays out. That holds in
    // there because of somebody who decides about the folder: whoever set it, or else whoever moves the note.
    const by = ({ createdBy }: AccessRule) => (createdBy?.kind === "user" && gives(createdBy) === "manage" ? createdBy : mine ? mover.actor : undefined);
    // the folder, with what stays on the name
    const place = before.filter((r) => pathKey(r.path) !== a && stays(r));
    if (renamed) own.forEach(put);
    else {
      const getsIn = (v: Viewer) => !sameSubject(v.actor, mover.actor) && has(v, from, before) === "none" && has(v, to, place) !== "none";
      for (const r of closedSince) {
        const createdBy = by(r) ?? (gone(r.subject) ? mover.actor : undefined);
        if (createdBy) put({ ...r, createdBy });
        else if (about(r.subject).some(getsIn)) throw new VaultError(CLOSED_NOTE, 403);
      }
    }
    const host = folders.find((r) => r.builtin && covers(r.path, to) && !covers(r.path, from) && (r.subject.kind === "user" || (r.subject.kind === "agent" && r.path === `agents/${r.subject.id}`)))?.subject;
    // what members can't open doesn't open to a guest or an agent either who couldn't open it, only because this folder
    // is open to them (unless it was here before, and just as closed)
    const shut = (had.last === "itself" ? closedSince : closings).find((r) => r.subject.kind === "members");
    if (shut && !stayed) {
      let there = now();
      // groups first: who's in one that's closed out by then needs nothing more
      for (const s of [...new Map(before.map((r) => [subjectKey(r.subject), r.subject])).values()].sort((x, y) => spec(x) - spec(y))) {
        const v = this.viewerOf(workspaceId, s, teams);
        if ((v.actor.kind === "user" && v.role !== "guest") || (host && sameSubject(s, host)) || has(v, from, before) !== "none") continue;
        const way = accessChecker(v, there)(to);
        if (way.level === "none" || pathKey(way.rule!.path) === b) continue;
        const createdBy = by(shut);
        if (!createdBy) throw new VaultError(CLOSED_NOTE, 403);
        put({ ...shut, subject: s, createdBy });
        there = now();
      }
    }
    // nor to an agent that couldn't open it because one that made it can't
    for (const v of stayed ? [] : all) {
      const c = !(host && sameSubject(v.actor, host)) && has(v, from, before) === "none" && (had.last === "itself" ? closedSince : closings).find((r) => !specificity(v, r.subject) && byMaker(r, v));
      if (!c) continue;
      const way = accessChecker(v, now())(to);
      if (way.level === "none" || pathKey(way.rule!.path) === b) continue;
      const createdBy = by(c);
      if (!createdBy) throw new VaultError(CLOSED_NOTE, 403);
      put({ ...c, subject: v.actor, createdBy });
    }
    if (!renamed) {
      // What lets them do less with the note than they could without it does so there too. Whoever it's open to otherwise
      // still gets in, as far as this folder lets them: that takes nobody's word, unless the name itself is closed to them.
      // One of a group comes after the group, or what's set for that would hold for them.
      const fits = (r: AccessRule, rules: AccessRule[]) => r.level !== "none" && !this.opens(workspaceId, { ...r, path: to }, rules, all);
      const lowers = (r: AccessRule) => !atLeast(r.level, level(r.subject, from, before.filter((x) => x !== r)));
      const turn = (r: AccessRule) => 2 * spec(r.subject) + (lowers(r) ? 0 : 1);
      for (const r of own.filter((r) => r.level !== "none").sort((x, y) => turn(x) - turn(y))) {
        const createdBy = by(r);
        if (lowers(r)) {
          if (createdBy && fits(r, place)) put({ ...r, createdBy });
          continue;
        }
        const most = { ...r, path: to, level: lower(r.level, gives(r.subject)), createdBy: createdBy ?? r.createdBy };
        const helps = () => this.opens(workspaceId, most, now(), all);
        if (fits(most, createdBy ? folders : place) && (r.startup || helps())) put(most);
      }
      // and what comes into somebody's own folder is as open to them as the rest of it (put() leaves out who it's closed to)
      if (host && !atLeast(level(host, to, now()), gives(host))) put({ path: to, subject: host, level: gives(host), createdBy: host as Actor });
    }

    this.forgetOpenings(workspaceId, to, mover, (r) => !stays(r), (r) => !undoes(r, closings));
    // whoever moves it isn't in charge of it because they were of an earlier one
    const kept = store.accessRuleAt(workspaceId, to, mover.actor);
    const could = has(mover, from, before);
    if (kept && left.some((l) => l.id === kept.id) && !atLeast(could, kept.level)) store.setAccessRule(workspaceId, { ...kept, level: could, createdBy: kept.createdBy ?? mover.actor });
    const after = this.rules(workspaceId);
    if (!atLeast(has(mover, to, after), "edit")) throw new VaultError(CLOSED_NOTE, 403);
    // and nobody gets at the old versions of an earlier note because this one is open to them
    if (had.others && all.some((v) => has(v, to, before) === "none" && has(v, to, after) !== "none")) throw new VaultError(USED_NAME, 409);
  }

  /**
   * Another note gets a name an earlier one had: what let somebody into that one (of what `which` picks) comes off. What
   * closes the name stays, for the old versions, and so does the one rule that lets whoever makes the note in themselves,
   * if it `may`.
   */
  forgetOpenings(workspaceId: string, path: string, by?: Viewer, which: (r: AccessRule) => boolean = () => true, may: (r: AccessRule) => boolean = () => true): void {
    const rules = this.rules(workspaceId);
    const old = rules.filter((r) => !r.builtin && r.level !== "none" && pathKey(r.path) === pathKey(path) && which(r));
    const opening = (others: AccessRule[]) => old.filter((r) => !others.includes(r) && this.opens(workspaceId, r, others));
    const others = rules.filter((r) => !old.includes(r));
    let off = opening(others);
    // the one that lets them in
    const way = by && accessChecker(by, rules)(path).rule;
    if (way && off.includes(way) && may(way) && !atLeast(accessChecker(by, rules.filter((r) => !off.includes(r)))(path).level, "edit")) off = opening([...others, way]);
    for (const r of off) this.store.removeAccessRule(workspaceId, r.id!);
  }

  /**
   * Whether everyone who may open the note at `path` may open the one at `other` too, so that naming it there tells
   * nobody anything. Counts everyone a rule is about and agents let in from another workspace, so also those still to
   * come. It goes by the rules there are when it's first asked.
   */
  sameReaders(workspaceId: string): (path: string, other: string) => boolean {
    const look = () => {
      const rules = this.rules(workspaceId);
      return [...this.everyone(workspaceId, rules), VISITOR].map((v) => accessChecker(v, rules));
    };
    let checks: ReturnType<typeof look> | undefined;
    const known = new Map<string, boolean[]>();
    const readers = (p: string) => {
      let r = known.get(p);
      if (!r) known.set(p, (r = (checks ??= look()).map((check) => atLeast(check(p).level, "read"))));
      return r;
    };
    return (path, other) => {
      const may = readers(other);
      return readers(path).every((can, i) => !can || may[i]);
    };
  }
}
