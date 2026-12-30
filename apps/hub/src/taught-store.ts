import crypto from "node:crypto";
import type { PlanInput, Recording, TaskPlan } from "@bubble-ai/core";
import { id } from "./auth.ts";
import type { Db } from "./db.ts";

/** A taught task as it's kept: core's TaughtTask with where it was asked and who looked it over. */
export interface TaskRow {
  id: string;
  workspaceId: string;
  agentId: string;
  createdBy: string;
  status: "draft" | "review" | "saved";
  recording: Recording;
  plan: TaskPlan | null;
  skillId: string | null;
  version: number;
  writeRunId: string | null;
  channelId: string | null;
  threadId: string | null;
  /** the message that last asked for the plan, until it's handed in or its person takes over */
  askedMessageId: string | null;
  planRev: number;
  askedRev: number;
  /** shown from an app with no page for plans: each one that passes its checks is saved, until someone works on it from its page */
  savesItself: boolean;
  reviewed: { version: number; at: string; by: string } | null;
  createdAt: string;
  updatedAt: string;
}

export interface StepResult {
  id: string;
  ok: boolean;
  why?: string;
}

export interface TryRow {
  id: string;
  taskId: string;
  version: number;
  planHash: string;
  /** the plan as it was tried */
  plan: TaskPlan;
  stepId: string | null;
  inputs: Record<string, string>;
  status: "waiting" | "running" | "worked" | "failed";
  steps: StepResult[];
  note: string | null;
  runId: string | null;
  messageId: string | null;
  channelId: string | null;
  askedBy: string;
  /** a task on the person's own computer: the sentence that starts it */
  say: string | null;
  createdAt: string;
  endedAt: string | null;
}

export interface VersionRow {
  version: number;
  plan: TaskPlan;
  skillMd: string;
  byKind: "user" | "agent";
  byId: string;
  createdAt: string;
}

const now = () => new Date().toISOString();

/** What runs, so a try counts for the plan it was tried on and nothing else: renaming it or what you'd say doesn't change that. */
export function behaviourHash(plan: TaskPlan): string {
  const { inputs, steps, runs, result, needs, logins } = plan;
  return crypto.createHash("sha256").update(stable({ inputs, steps: steps.map(({ from: _from, ...s }) => s), runs, result, needs, logins })).digest("hex");
}

/** The whole plan as a person sees it (which recorded steps it came from isn't part of that). */
export function samePlan(a: TaskPlan, b: TaskPlan): boolean {
  const view = (p: TaskPlan) => stable({ ...p, steps: p.steps.map(({ from: _from, ...s }) => s) });
  return view(a) === view(b);
}

/** JSON with its keys in order, so two equal plans read the same. */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => `${JSON.stringify(k)}:${stable(x)}`).join(",")}}`;
  return JSON.stringify(v);
}

type Raw = Record<string, any>;

const task = (r: Raw): TaskRow => ({
  id: r.id,
  workspaceId: r.workspace_id,
  agentId: r.agent_id,
  createdBy: r.created_by,
  status: r.status,
  recording: JSON.parse(r.recording_json),
  plan: r.plan_json ? JSON.parse(r.plan_json) : null,
  skillId: r.skill_id,
  version: r.version,
  writeRunId: r.write_run_id,
  channelId: r.channel_id,
  threadId: r.thread_id,
  askedMessageId: r.asked_message_id,
  planRev: r.plan_rev,
  askedRev: r.asked_rev,
  savesItself: !!r.saves_itself,
  reviewed: r.reviewed_version ? { version: r.reviewed_version, at: r.reviewed_at, by: r.reviewed_by } : null,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const taughtTry = (r: Raw): TryRow => ({
  id: r.id,
  taskId: r.task_id,
  version: r.version,
  planHash: r.plan_hash,
  plan: JSON.parse(r.plan_json),
  stepId: r.step_id,
  inputs: JSON.parse(r.inputs_json),
  status: r.status,
  steps: JSON.parse(r.steps_json),
  note: r.note,
  runId: r.run_id,
  messageId: r.message_id,
  channelId: r.channel_id,
  askedBy: r.asked_by,
  say: r.say,
  createdAt: r.created_at,
  endedAt: r.ended_at,
});

const version = (r: Raw): VersionRow => ({ version: r.version, plan: JSON.parse(r.plan_json), skillMd: r.skill_md, byKind: r.by_kind, byId: r.by_id, createdAt: r.created_at });

/** The three taught tables. */
export class TaughtStore {
  constructor(private db: Db) {}

  get(taskId: string): TaskRow | undefined {
    const r = this.db.prepare("SELECT * FROM taught_tasks WHERE id = ?").get(taskId) as Raw | undefined;
    return r && task(r);
  }

  list(workspaceId: string, o: { agentId?: string; createdBy?: string } = {}): TaskRow[] {
    const rows = this.db
      .prepare("SELECT * FROM taught_tasks WHERE workspace_id = ? AND (? IS NULL OR agent_id = ?) AND (? IS NULL OR created_by = ?) ORDER BY created_at DESC, rowid DESC LIMIT 500")
      .all(workspaceId, o.agentId ?? null, o.agentId ?? null, o.createdBy ?? null, o.createdBy ?? null) as Raw[];
    return rows.map(task);
  }

  /** Does this agent have any? Asked with every request, so it's one indexed look. */
  any(agentId: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM taught_tasks WHERE agent_id = ? LIMIT 1").get(agentId);
  }

  ofAgent(agentId: string): TaskRow[] {
    return (this.db.prepare("SELECT * FROM taught_tasks WHERE agent_id = ? ORDER BY created_at, rowid").all(agentId) as Raw[]).map(task);
  }

  inThread(agentId: string, threadId: string): TaskRow | undefined {
    const r = this.db.prepare("SELECT * FROM taught_tasks WHERE agent_id = ? AND thread_id = ?").get(agentId, threadId) as Raw | undefined;
    return r && task(r);
  }

  bySkill(skillId: string): TaskRow | undefined {
    const r = this.db.prepare("SELECT * FROM taught_tasks WHERE skill_id = ?").get(skillId) as Raw | undefined;
    return r && task(r);
  }

  /** Is this picture in a recording this person made of their own screen? */
  ofOwnScreen(fileId: string, userId: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM taught_tasks WHERE created_by = ? AND json_extract(recording_json, '$.on.kind') = 'mine' AND instr(recording_json, ?) > 0 LIMIT 1").get(userId, JSON.stringify(fileId));
  }

  create(t: { workspaceId: string; agentId: string; createdBy: string; recording: Recording; savesItself?: boolean }): TaskRow {
    const taskId = id("tt");
    const at = now();
    this.db
      .prepare("INSERT INTO taught_tasks (id, workspace_id, agent_id, created_by, status, recording_json, saves_itself, created_at, updated_at) VALUES (?, ?, ?, ?, 'draft', ?, ?, ?, ?)")
      .run(taskId, t.workspaceId, t.agentId, t.createdBy, JSON.stringify(t.recording), t.savesItself ? 1 : 0, at, at);
    // kept with each picture too (store.ownScreenFiles), for when the task is deleted and a message still has one
    if (t.recording.on.kind === "mine") {
      const mark = this.db.prepare("UPDATE files SET own_screen = 1 WHERE id = ? AND uploader_kind = 'user' AND uploader_id = ?");
      for (const s of t.recording.steps) if (s.imageFileId) mark.run(s.imageFileId, t.createdBy);
    }
    return this.get(taskId)!;
  }

  update(taskId: string, patch: Partial<Omit<TaskRow, "id" | "workspaceId" | "agentId" | "createdBy" | "createdAt" | "updatedAt">>): TaskRow {
    const cur = this.get(taskId)!;
    const v = { ...cur, ...patch };
    this.db
      .prepare("UPDATE taught_tasks SET status = ?, recording_json = ?, plan_json = ?, skill_id = ?, version = ?, write_run_id = ?, channel_id = ?, thread_id = ?, asked_message_id = ?, plan_rev = ?, asked_rev = ?, saves_itself = ?, reviewed_version = ?, reviewed_at = ?, reviewed_by = ?, updated_at = ? WHERE id = ?")
      .run(v.status, JSON.stringify(v.recording), v.plan ? JSON.stringify(v.plan) : null, v.skillId, v.version, v.writeRunId, v.channelId, v.threadId, v.askedMessageId, v.planRev, v.askedRev, v.savesItself ? 1 : 0, v.reviewed?.version ?? null, v.reviewed?.at ?? null, v.reviewed?.by ?? null, now(), taskId);
    return this.get(taskId)!;
  }

  remove(taskId: string) {
    this.db.prepare("DELETE FROM taught_tasks WHERE id = ?").run(taskId);
  }

  versions(taskId: string): VersionRow[] {
    return (this.db.prepare("SELECT * FROM skill_versions WHERE task_id = ? ORDER BY version DESC").all(taskId) as Raw[]).map(version);
  }

  version(taskId: string, n: number): VersionRow | undefined {
    const r = this.db.prepare("SELECT * FROM skill_versions WHERE task_id = ? AND version = ?").get(taskId, n) as Raw | undefined;
    return r && version(r);
  }

  addVersion(taskId: string, v: Omit<VersionRow, "createdAt">) {
    this.db.prepare("INSERT OR REPLACE INTO skill_versions (task_id, version, plan_json, skill_md, by_kind, by_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(taskId, v.version, JSON.stringify(v.plan), v.skillMd, v.byKind, v.byId, now());
  }

  /** Tasks where something went into a private box. */
  withPrivateBoxes(): TaskRow[] {
    return (this.db.prepare("SELECT * FROM taught_tasks WHERE instr(recording_json, '\"secret\":true') > 0").all() as Raw[]).map(task);
  }

  /**
   * For a repair as the server starts: every plan kept for a task (now, its versions, its tries) as `fix`
   * makes it, with nothing left of what it took out. Says what was taken out of any of them.
   */
  rewritePlans(taskId: string, fix: (plan: TaskPlan) => { plan: TaskPlan; gone: PlanInput[] }, text: (skillMd: string, gone: PlanInput[]) => string): PlanInput[] {
    const all = new Map<string, PlanInput>();
    this.db.transaction(() => {
      const fixed = (json: string) => {
        const old = JSON.parse(json) as TaskPlan;
        const f = fix(old);
        for (const i of f.gone) all.set(i.key, i);
        return f.plan === old ? null : f;
      };
      const row = this.db.prepare("SELECT plan_json FROM taught_tasks WHERE id = ?").get(taskId) as Raw | undefined;
      const current = row?.plan_json ? fixed(row.plan_json) : null;
      if (current) this.db.prepare("UPDATE taught_tasks SET plan_json = ? WHERE id = ?").run(JSON.stringify(current.plan), taskId);
      for (const v of this.db.prepare("SELECT version, plan_json, skill_md FROM skill_versions WHERE task_id = ?").all(taskId) as Raw[]) {
        const f = fixed(v.plan_json);
        if (f) this.db.prepare("UPDATE skill_versions SET plan_json = ?, skill_md = ? WHERE task_id = ? AND version = ?").run(JSON.stringify(f.plan), text(v.skill_md, f.gone), taskId, v.version);
      }
      for (const t of this.db.prepare("SELECT id, plan_json, inputs_json FROM taught_tries WHERE task_id = ?").all(taskId) as Raw[]) {
        const f = fixed(t.plan_json);
        if (!f) continue;
        const inputs = Object.fromEntries(Object.entries(JSON.parse(t.inputs_json) as Record<string, string>).filter(([key]) => !f.gone.some((i) => i.key === key)));
        this.db.prepare("UPDATE taught_tries SET plan_json = ?, plan_hash = ?, inputs_json = ? WHERE id = ?").run(JSON.stringify(f.plan), behaviourHash(f.plan), JSON.stringify(inputs), t.id);
      }
    })();
    return [...all.values()];
  }

  tries(taskId: string): TryRow[] {
    return (this.db.prepare("SELECT * FROM taught_tries WHERE task_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 100").all(taskId) as Raw[]).map(taughtTry);
  }

  getTry(tryId: string): TryRow | undefined {
    const r = this.db.prepare("SELECT * FROM taught_tries WHERE id = ?").get(tryId) as Raw | undefined;
    return r && taughtTry(r);
  }

  /** Tries of this agent's tasks that haven't ended. */
  openTries(agentId: string): TryRow[] {
    return (this.db.prepare("SELECT t.* FROM taught_tries t JOIN taught_tasks k ON k.id = t.task_id WHERE k.agent_id = ? AND t.status IN ('waiting','running') ORDER BY t.created_at, t.rowid").all(agentId) as Raw[]).map(taughtTry);
  }

  addTry(t: Omit<TryRow, "id" | "createdAt" | "endedAt" | "steps" | "note">): TryRow {
    const tryId = id("try");
    this.db
      .prepare("INSERT INTO taught_tries (id, task_id, version, plan_hash, plan_json, step_id, inputs_json, status, run_id, message_id, channel_id, asked_by, say, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(tryId, t.taskId, t.version, t.planHash, JSON.stringify(t.plan), t.stepId, JSON.stringify(t.inputs), t.status, t.runId, t.messageId, t.channelId, t.askedBy, t.say, now());
    return this.getTry(tryId)!;
  }

  updateTry(tryId: string, patch: Partial<Pick<TryRow, "status" | "steps" | "note" | "runId" | "messageId" | "channelId" | "endedAt">>): TryRow {
    const cur = this.getTry(tryId)!;
    const v = { ...cur, ...patch };
    this.db.prepare("UPDATE taught_tries SET status = ?, steps_json = ?, note = ?, run_id = ?, message_id = ?, channel_id = ?, ended_at = ? WHERE id = ?").run(v.status, JSON.stringify(v.steps), v.note, v.runId, v.messageId, v.channelId, v.endedAt, tryId);
    return this.getTry(tryId)!;
  }
}
