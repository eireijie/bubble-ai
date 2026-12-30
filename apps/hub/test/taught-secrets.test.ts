import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import type { TaughtTaskView } from "@bubble-ai/core";
import { plan, taughtHub, type TaughtHub } from "./taught-setup.ts";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 40_000 });

/**
 * A password typed while teaching, and everywhere a recording could carry it on to: it never reaches
 * the database, memory or its history, what the agent reads, the skill, or an answer to anyone.
 */
let t: TaughtHub;
beforeAll(async () => void (t = await taughtHub()));
afterAll(async () => t.close());

// obviously fake, and unlike anything else in these files
const PW = "Zq7-fake-password-Lm2!";

const files = async (dir: string): Promise<string[]> => {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  const found = await Promise.all(entries.map((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : Promise.resolve([path.join(dir, e.name)]))));
  return found.flat();
};

/** Every place the hub keeps or hands out anything. */
async function everywhere(answers: unknown[], prompts: string[]) {
  const places: [string, string][] = [["answers", JSON.stringify(answers)], ["prompts", prompts.join("\n")]];
  for (const f of await files(t.dir)) places.push([path.relative(t.dir, f), (await fs.readFile(f)).toString("latin1")]);
  places.push(["git history", execFileSync("git", ["-C", path.join(t.dir, "vault"), "log", "--all", "-p"], { encoding: "latin1", maxBuffer: 50_000_000 })]);
  return places.filter(([, text]) => text.includes(PW) || text.includes(encodeURIComponent(PW))).map(([where]) => where);
}

const oldRecording = () => ({
  agentId: t.scout.id,
  name: "Sign in and export",
  computerId: null,
  durationMs: 9000,
  narration: `Then it's ${PW} again.`,
  screen: { width: 1280, height: 800 },
  steps: [
    { at: 100, kind: "click", x: 10, y: 10, element: { url: `https://books.example.com/login?pw=${PW}#${PW}`, title: `Books ${PW}`, role: "textbox", name: "Password", selector: "#password", value: PW, path: ["Login", PW], can: ["edit", PW], rect: { x: 1, y: 1, width: 2, height: 2 }, secret: true } },
    { at: 200, kind: "type", text: PW, secret: true },
    { at: 300, kind: "key", keys: PW },
    { at: 400, kind: "click", x: 20, y: 20, element: { url: `https://books.example.com/${PW}`, title: PW, role: "button", name: PW, selector: `#${PW}`, path: [PW] } },
    { at: 500, kind: "note", text: `I typed ${PW}` },
    // an older app that flags nothing: the box's name says it
    { at: 600, kind: "click", x: 30, y: 30, element: { url: "https://books.example.com/again", role: "textbox", name: "Password", selector: "#pw" } },
    { at: 700, kind: "type", text: PW },
    { at: 800, kind: "scroll", x: 1, y: 1, direction: "down", element: { url: "https://books.example.com/again", role: "region", name: PW } },
    { at: 900, kind: "drag", x: 1, y: 1, toX: 5, toY: 5, element: { url: "https://books.example.com/again", role: "row", name: PW } },
  ],
});

const newRecording = () => {
  const on = { app: `App ${PW}`, window: `Window ${PW}`, url: `https://books.example.com/${PW}?k=${PW}`, role: `role ${PW}`.slice(0, 60), name: `Box ${PW}`, path: [`Group ${PW}`], selector: `#${PW}` };
  return {
    name: "Export books",
    on: { kind: "mine", device: `Tess's Mac ${PW}` },
    durationMs: 9000,
    steps: [
      { id: "a", at: 1, kind: "fill", on: { role: "textbox", name: "Password" }, text: PW, secret: true, keys: PW, before: PW, after: PW },
      { id: "b", at: 2, kind: "fill", on: { role: "textbox", name: "Passcode" }, text: PW },
      { id: "c", at: 3, kind: "click", on, to: on, text: PW, keys: PW, before: `Before ${PW}`, after: `After ${PW}` },
      { id: "d", at: 4, kind: "drag", on, to: { window: PW } },
      { id: "e", at: 5, kind: "say", text: `it's ${PW}` },
      { id: "f", at: 6, kind: "note", text: `use ${PW}` },
      { id: "g", at: 7, kind: "open", text: `https://books.example.com/${PW}` },
    ],
  };
};

describe("a password shown while teaching", () => {
  it("goes nowhere, from an old recording or a new one", async () => {
    const answers: unknown[] = [];
    const prompts: string[] = [];
    for (const send of [
      () => t.teacher.api.request("POST", "/api/routines/teach", oldRecording()),
      () => t.teacher.api.request("POST", "/api/taught", { agentId: t.scout.id, recording: newRecording() }),
    ]) {
      t.clearGuard();
      const s = await send();
      answers.push(s);
      const taskId = s.taskId ?? s.task.id;
      const run = t.running(t.scout, s.messageId);
      prompts.push(await t.prompt(run.id));
      answers.push(await run.api.request("GET", `/api/taught/${taskId}`));
      await run.api.request("POST", `/api/taught/${taskId}/plan`, { plan: plan({ name: `Task ${answers.length}`, inputs: [], steps: [{ id: "p1", say: "Sign in", from: ["s1", "a"].filter((x) => (s.task?.recording.steps ?? [{ id: "s1" }]).some((st: { id: string }) => st.id === x)) }] as never }) });
      t.finish(run.id);
      answers.push(await t.teacher.api.request("POST", `/api/taught/${taskId}/save`));
      answers.push(await t.teacher.api.request("GET", `/api/taught/${taskId}/versions`));
      const task = await t.teacher.api.request<TaughtTaskView>("GET", `/api/taught/${taskId}`);
      answers.push(task, await t.teacher.api.request("GET", `/api/channels/${s.channelId}/messages`), await t.teacher.api.request("GET", "/api/skills"), await t.owner.api.request("GET", "/api/approvals"));
      expect(task.recording.steps.length).toBeGreaterThan(3);
      expect(JSON.stringify(task.recording)).toContain("(private)");
    }
    expect(await everywhere(answers, prompts)).toEqual([]);
  });

  it("is refused in a name, and in a plan when the Vault knows it", async () => {
    t.clearGuard();
    await expect(t.teacher.api.request("POST", "/api/routines/teach", { ...oldRecording(), name: `Use ${PW}` })).rejects.toThrow(/The name holds something/);
    await t.owner.api.request("POST", "/api/vault/items", { type: "login", name: "Books", site: "books.example.com", username: "tess", password: PW });
    await expect(t.teacher.api.request("POST", "/api/taught", { agentId: t.scout.id, recording: { ...newRecording(), name: PW } })).rejects.toThrow(/The name holds something/);
    const s = await t.teacher.api.request<{ task: TaughtTaskView }>("POST", "/api/taught", { agentId: t.scout.id, recording: { ...newRecording(), steps: [{ id: "a", at: 1, kind: "note", text: `the word is ${PW}` }] } });
    expect(JSON.stringify(s.task)).not.toContain(PW);
    await expect(t.teacher.api.request("PUT", `/api/taught/${s.task.id}/plan`, { plan: plan({ steps: [{ id: "p1", say: `Type ${PW}` }] as never, inputs: [] }) })).rejects.toThrow(/Step 1 holds something/);
  });
});
