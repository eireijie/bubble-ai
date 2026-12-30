import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Recording, TaskPlan, planBody, type PlanInput } from "@bubble-ai/core";
import { buildHub } from "../src/app.ts";
import { checkPlan, fillTargets } from "../src/taught-plan.ts";
import { withoutPrivateInputs } from "../src/taught-private.ts";
import { taughtHub, type TaughtHub } from "./taught-setup.ts";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 40_000 });

/**
 * What went into a private box is never something that changes each time: it would be asked for in an
 * ordinary field or the chat. A real agent did just that with a till's PIN.
 */
const till = { app: "Chrome", window: "Maple Street till", url: "https://till.example/sales" };
const RECORDING = {
  name: "Read the total",
  on: { kind: "mine" },
  durationMs: 9000,
  steps: [
    { id: "s1", at: 1, kind: "click", on: { ...till, role: "text box", name: "Till PIN" } },
    { id: "s2", at: 2, kind: "fill", on: { ...till, role: "password box", name: "Till PIN" }, secret: true },
    { id: "s3", at: 3, kind: "fill", on: { ...till, role: "text box", name: "Cashier" }, text: "rosa" },
    { id: "s4", at: 4, kind: "click", on: { ...till, role: "button", name: "November" } },
    { id: "s5", at: 5, kind: "click", on: { ...till, role: "button", name: "Show total" } },
  ],
};
const PIN: PlanInput = { key: "till_pin", label: "Till PIN", kind: "text" };
const MONTH: PlanInput = { key: "month", label: "Month", kind: "text", usual: "last month", example: "November" };
const plan = (o: { inputs?: object[]; steps?: object[] } = {}) => ({
  name: "Read the total",
  inputs: o.inputs ?? [MONTH],
  steps: o.steps ?? [
    { id: "a", say: "Sign in to the till", from: ["s1", "s2"] },
    { id: "b", say: "Choose {{month}}", from: ["s4"] },
    { id: "c", say: "Show the total", from: ["s5"] },
  ],
});
const asked = [{ id: "a", say: "Enter {{till_pin}} in the Till PIN field", from: ["s2"] }, { id: "b", say: "Choose {{month}}", from: ["s4"] }];
const same = (text: string) => text;
/** What's said about a plan, or null when it's fine. */
const said = (p: object, recording: object = RECORDING): string | null => {
  const rec = Recording.parse(recording);
  try {
    checkPlan(fillTargets(TaskPlan.parse(p), rec), rec, same);
    return null;
  } catch (e) {
    return (e as Error).message;
  }
};

describe("a private box as something that changes each time", () => {
  it("is refused by its name, whatever step uses it and however it's written", () => {
    for (const input of [PIN, { ...PIN, key: "code_1", label: "The till PIN" }, { ...PIN, key: "code_1", label: "PIN" }, { ...PIN, label: "Access" }]) {
      const why = said(plan({ inputs: [input, MONTH], steps: [{ id: "x", say: `Type {{${input.key}}} where it asks` }] }));
      expect(why, input.label).toContain(`${input.label} under what changes each time`);
      expect(why).toMatch(/sign-in from the Vault, or asks the person to type it into the box themselves/);
    }
  });

  it("is refused by the step it came from, or the box it's done to, when its name doesn't say", () => {
    const access = { key: "access", label: "Access", kind: "text" };
    const step = (s: object) => plan({ inputs: [access, MONTH], steps: [{ id: "b", say: "Choose {{month}}", from: ["s4"] }, { id: "x", say: "Type {{access}}", ...s }] });
    for (const s of [{ from: ["s2"] }, { on: { ...till, name: "till pin" } }, { on: { name: "Till PIN" } }]) expect(said(step(s)), JSON.stringify(s)).toMatch(/^Step 2 uses \{\{access\}\} where something went into a private box/);
    // the same name in another app is another box
    expect(said(step({ on: { app: "Notes", name: "Till PIN" } }))).toBeNull();
    // a box nobody could name
    const unnamed = { ...RECORDING, steps: [{ id: "s2", at: 2, kind: "fill", on: { ...till, role: "password box" }, secret: true }, ...RECORDING.steps.slice(2)] };
    expect(said(step({ on: { ...till, role: "password box" } }), unnamed)).toContain("private box");
    expect(said(step({ on: { ...till, role: "text box" } }), unnamed)).toBeNull();
  });

  it("leaves everything ordinary as it was, also beside a private box", () => {
    expect(said(plan())).toBeNull();
    expect(said(plan({ inputs: [MONTH, { key: "cashier", label: "Cashier" }], steps: [{ id: "a", say: "Say who's in: {{cashier}}", from: ["s3"] }, { id: "b", say: "Choose {{month}}", from: ["s4"] }] }))).toBeNull();
    // "Code" was private; "Product code" is a box of its own
    const codes = { ...RECORDING, steps: [{ id: "k1", at: 1, kind: "fill", on: { ...till, name: "Code" }, secret: true }, { id: "k2", at: 2, kind: "fill", on: { ...till, name: "Product code" }, text: "A-7" }] };
    const using = (label: string) => plan({ inputs: [{ key: "it", label }], steps: [{ id: "a", say: "Look up {{it}}", from: ["k2"] }] });
    expect(said(using("Product code"), codes)).toBeNull();
    expect(said(using("Code"), codes)).toContain("private box");
  });
});

describe("a private box, through the server", () => {
  let t: TaughtHub;
  beforeAll(async () => void (t = await taughtHub()));
  afterAll(async () => t.close());
  beforeEach(() => t.clearGuard());

  it("sends the agent's plan back with what to do, and takes it once that's done", async () => {
    const { task, messageId } = await t.teacher.api.startTaught(t.scout.id, RECORDING as never);
    const run = t.running(t.scout, messageId);
    expect(await t.prompt(run.id)).toMatch(/private box .* is never an input/);
    await expect(run.api.handInPlan(task.id, plan({ inputs: [PIN, MONTH], steps: asked }))).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/Till PIN .* private box.* Vault/) });
    expect((await t.teacher.api.taughtTask(task.id)).plan).toBeNull();
    await run.api.handInPlan(task.id, plan());
    expect((await t.teacher.api.taughtTask(task.id)).plan!.inputs.map((i) => i.key)).toEqual(["month"]);
    t.finish(run.id);
  });

  it("refuses it in a person's edit, and keeps the plan they had", async () => {
    const { task } = await t.teacher.api.startTaught(t.scout.id, RECORDING as never);
    await t.teacher.api.changeTaught(task.id, TaskPlan.parse(plan()));
    await expect(t.teacher.api.changeTaught(task.id, TaskPlan.parse(plan({ inputs: [PIN, MONTH], steps: asked })))).rejects.toMatchObject({ status: 400, message: expect.stringContaining("private box") });
    const now = await t.teacher.api.saveTaught(task.id);
    expect(now.plan!.inputs.map((i) => i.key)).toEqual(["month"]);
  });

  it("never asks for it in a plan saved before, whoever runs it: the server puts that right as it starts", async () => {
    const { task } = await t.teacher.api.startTaught(t.scout.id, RECORDING as never);
    await t.teacher.api.changeTaught(task.id, TaskPlan.parse(plan()));
    await t.teacher.api.saveTaught(task.id);
    await t.teacher.api.scheduleTaught(task.id, { version: 1, schedule: "0 8 1 * *", timezone: "UTC" });
    // as it was kept before the rule, with a PIN somebody typed
    const old = TaskPlan.parse(plan({ inputs: [PIN, MONTH], steps: asked }));
    const { db } = t.hub.store;
    const row = t.hub.taught.rows.get(task.id)!;
    const skill = t.hub.skills.get(row.skillId!)!;
    db.prepare("UPDATE taught_tasks SET plan_json = ? WHERE id = ?").run(JSON.stringify(old), task.id);
    db.prepare("UPDATE skill_versions SET plan_json = ?, skill_md = ? WHERE task_id = ?").run(JSON.stringify(old), planBody(old), task.id);
    db.prepare("UPDATE routines SET taught_inputs_json = ? WHERE taught_id = ?").run(JSON.stringify({ till_pin: "48213377", month: "October" }), task.id);
    t.hub.skills.update(skill.id, { content: planBody(old) });
    t.hub.taught.rows.addTry({ taskId: task.id, version: 1, planHash: "old", plan: old, stepId: null, inputs: { till_pin: "48213377", month: "October" }, status: "failed", askedBy: t.teacher.id, runId: null, messageId: null, channelId: null, say: null });

    // the server starts again, on a copy of everything it had
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-taught-again-"));
    db.pragma("wal_checkpoint(TRUNCATE)");
    await fs.cp(t.dir, dir, { recursive: true });
    const again = await buildHub({ dataDir: dir, setupCode: false });
    try {
      const { hub } = again;
      const now = hub.taught.rows.get(task.id)!;
      expect(now.plan!.inputs.map((i) => i.key)).toEqual(["month"]);
      expect(now.plan!.steps[0].say).toBe("Enter Till PIN (a sign-in from the Vault, or ask them to type it into the box themselves, never in the chat) in the Till PIN field");
      expect(hub.taught.rows.version(task.id, 1)!.plan.inputs.map((i) => i.key)).toEqual(["month"]);
      // its schedule, a try and Run now go by the version, which no longer asks for one
      const [routine] = hub.taught.schedules.routinesOf(now);
      expect(routine).toMatchObject({ enabled: true, taughtInputs: { month: "October" } });
      const prompt = hub.taught.routineSection(routine, { parts: [] });
      expect(prompt).toContain("sign-in from the Vault");
      expect(prompt).not.toMatch(/till_pin|= ask them/);
      const body = hub.skills.get(skill.id)!.content;
      expect(body).toContain("Choose {{month}}");
      expect(body).not.toContain("till_pin");
      // the PIN itself is nowhere any more, and the plan saves again as it is
      for (const table of ["taught_tasks", "skill_versions", "taught_tries", "routines", "skills"]) expect(JSON.stringify(hub.store.db.prepare(`SELECT * FROM ${table}`).all()), table).not.toContain("48213377");
      expect(() => checkPlan(now.plan!, now.recording, same)).not.toThrow();
    } finally {
      await again.app.close();
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it("keeps what was ordinary in a step that held both", () => {
    const rec = Recording.parse(RECORDING);
    const both = TaskPlan.parse(plan({ inputs: [{ key: "who", label: "Cashier", example: "rosa" }, PIN], steps: [{ id: "a", say: "Sign in as {{who}} with {{till_pin}}", from: ["s2", "s3"], on: { ...till, name: "Till PIN" } }] }));
    const { plan: now, gone } = withoutPrivateInputs(both, rec);
    expect(gone.map((i) => i.key)).toEqual(["till_pin"]);
    expect(now.inputs.map((i) => i.key)).toEqual(["who"]);
    expect(now.steps[0]).toMatchObject({ from: ["s3"], say: expect.stringMatching(/^Sign in as \{\{who\}\} with Till PIN \(a sign-in/) });
    expect(now.steps[0].on).toBeUndefined();
    const fine = TaskPlan.parse(plan());
    expect(withoutPrivateInputs(fine, rec).plan).toBe(fine);
  });
});
