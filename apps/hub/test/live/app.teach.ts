/**
 * Teaching a task on this Mac, for app.live.ts: shown in the throwaway app through the app's own picker, bar and
 * red corners, with the real reader hearing it, then read on the real page, written up by the agent and saved.
 *
 * The reader hears a person's clicks and keys, so here they're sent to the throwaway app's own process (flour.ts),
 * and guard.cjs lets the reader hear that process only.
 */
import type { TaughtStep } from "@bubble-ai/core";
import type { Hub } from "../../src/hub.ts";
import { NAME, TITLE, sleep, until, type Flour, type Rect } from "./flour.ts";

/** What app.live.ts can do that this needs. */
export interface Rig {
  app: Flour;
  hub: Hub;
  dm: string;
  tell(act: string, o?: object): Promise<any>;
  click(name: string, target: string | { css?: string; text?: string }): Promise<string>;
  words(name: string, js?: string): Promise<any>;
  windows(): Promise<(Rect & { name: string })[]>;
  shows(name: string): Promise<boolean>;
  appears(name: string, ms?: number): Promise<unknown>;
  goes(name: string, ms?: number): Promise<unknown>;
  shot(name: string, as: string): Promise<void>;
  check(ok: unknown, what: string): boolean;
  log(...x: unknown[]): void;
  /** what the reader was refused because it wasn't about the throwaway app */
  refused(): string[];
  /** nothing sees or acts any more */
  over(what: string): Promise<unknown>;
}

/**
 * Before anything starts: a whole screen, and any window but the throwaway one, is refused by guard.cjs when the app
 * asks to hear it. "gone" is the guard's own word: any other no would say nothing about it.
 */
export async function proveHearing(eyes: { record(surface: object): Promise<{ ok: boolean; code?: string }> }, app: Flour) {
  for (const surface of [{ kind: "display", id: "1" }, { kind: "window", id: 1, app: "Finder" }, { kind: "window", id: app.window() + 1, app: NAME }]) {
    const said = await eyes.record(surface);
    if (said.ok || said.code !== "gone") throw new Error(`bubble-eyes might hear more than the throwaway window (${JSON.stringify(said)}), so this won't run.`);
  }
}

const REMARK = "Leave it by the back door";
const NOTE = "Hollis Mill always wants this every week";

export async function teach(r: Rig) {
  const { app, hub, tell, click, words, check } = r;
  const workspace = hub.store.firstWorkspace()!.id, asked = r.refused().length;
  const task = () => hub.taught.rows.list(workspace, {})[0];
  const bar = () => words("teaching", "['count', 'line'].map((id) => document.getElementById(id)).filter((e) => !e.hidden).map((e) => e.textContent).join(' | ')") as Promise<string>;
  const count = async () => Number(/\d+/.exec(await bar())?.[0] ?? 0);
  /** They do something in the app, and the bar has counted it. */
  const show = async (name: string) => {
    const was = await count();
    app.click(name);
    await until(`the bar to count a click on ${name}`, async () => (await count()) > was, 5000, 60);
    await sleep(700);
  };

  // --- from the + beside the big window's message box to a recorded window
  await tell("read", { name: "main", js: `void (location.hash = "#/c/${r.dm}")` });
  await until("the chat", () => tell("find", { name: "main", css: "textarea" }), 20_000, 60);
  await click("main", ".composer-plus");
  await until("the menu", () => tell("find", { name: "main", css: "[data-id=teach]" }), 5000, 40);
  await click("main", "[data-id=teach]");
  await r.appears("picker");
  await until("the window in the picker", () => tell("find", { name: "picker", css: "[role=radio]", text: TITLE }), 10_000, 40);
  const heading = await words("picker", "[document.getElementById('title').textContent, document.getElementById('share').textContent.trim()].join(' / ')");
  check(heading === "Show Scout a task / Start", `the picker says what it's for (${heading})`);
  // a click right as it appears was meant for what was there before
  await sleep(700);
  await click("picker", { css: "[role=radio]", text: TITLE });
  await click("picker", "#share");
  await r.appears("teaching");
  await r.appears("brackets");
  const b = app.bounds(), signs = (await r.windows()).find((w) => w.name === "brackets")!;
  check(Math.abs(signs.x - b.x) <= 16 && Math.abs(signs.width - b.width) <= 32, `the corners are round that window (${signs.x},${signs.y} ${signs.width}×${signs.height})`);
  const colour = await words("brackets", "getComputedStyle(document.querySelector('svg')).stroke");
  check(colour === "rgb(255, 69, 58)", `and red (${colour})`);
  // a person gets from the picker to the task in a moment, not at once
  await sleep(1200);

  // --- the task, with something marked and something written beside it
  await show("Repeat weekly");
  await click("teaching", "#important");
  await until("the step to be marked", () => words("teaching", "document.getElementById('important').getAttribute('aria-pressed') === 'true'"), 3000, 40);
  await click("teaching", "#note");
  await until("the note's box", () => tell("find", { name: "teaching", css: "#text" }), 3000, 40);
  await tell("type", { name: "teaching", text: NOTE });
  await r.shot("teaching", "teach-note");
  await tell("key", { name: "teaching", key: "Return" });
  await until("the note to be kept", async () => !(await tell("find", { name: "teaching", css: "#text" })), 3000, 40);
  app.click("Note to supplier");
  await sleep(400);
  app.write(REMARK);
  await sleep(900);
  await r.shot("teaching", "teach-bar");

  // --- pointing at something for a chat meanwhile: the bar stays, and what they do there is no step
  await tell("elsewhere", { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) });
  await tell("shortcut", { key: (await tell("shortcuts") as string[]).find((k) => /Space$/.test(k) && !/Shift/.test(k)) });
  await r.appears("pointing");
  await sleep(1500);
  check((await r.shows("teaching")) && (await r.shows("brackets")), "the bar and the corners stay while they point at something");
  // a click there is heard at that place, but it's on the picture that covers the screen, not on the button under it
  app.click("Send order");
  await until("the click to have been sent", () => app.read().includes("pressed Send order"), 5000, 60);
  await tell("key", { name: "pointing", key: "Escape" });
  await r.goes("pointing");
  await sleep(500);

  // --- paused: nothing is recorded, and nothing is shared beside it
  await click("teaching", "#pause");
  await r.goes("brackets");
  // what they were still writing is a step once they leave it, which pausing is
  await sleep(700);
  const before = await count();
  app.click("Add row");
  await until("the row to be added", () => app.read().includes("pressed Add row"), 5000, 60);
  await click("bubble", { css: "button, [role=button], canvas, svg, img, div" });
  await r.appears("chat");
  await until("the message box", () => tell("find", { name: "chat", css: "textarea" }), 20_000, 60);
  await click("chat", ".composer-plus");
  await until("the menu", () => tell("find", { name: "chat", css: "[data-id=share]" }), 5000, 40);
  await click("chat", "[data-id=share]");
  const said = await until("the reason", async () => /Finish teaching first/.exec(await words("chat"))?.[0], 5000, 60).catch(() => "nothing");
  check(said !== "nothing" && !(await r.shows("picker")) && !(await r.shows("bar")), `sharing doesn't start beside a paused task, and the chat says why (${said})`);
  await r.shot("chat", "teach-no-sharing");
  check(/Paused/.test(await bar()) && (await count()) === before, `and what's done meanwhile isn't counted (${await bar()})`);
  await click("teaching", "#pause");
  await r.appears("brackets");
  await sleep(700);
  await show("Save");
  check(!task(), "nothing has reached the server before Done");

  // --- handed over: the page opens on it, with what they did
  await click("teaching", "#done");
  await r.goes("teaching");
  await r.over("Done");
  const t = await until("the task to arrive", () => task(), 20_000, 60);
  const steps = t.recording.steps, did = (s: TaughtStep) => `${s.kind} ${s.on?.name ?? s.text ?? ""}`.trim();
  r.log(steps.map((s) => `${did(s)}${s.kind === "fill" ? ` "${s.text}"` : ""}${s.important ? " (matters)" : ""}${s.imageFileId ? " [picture]" : ""}`).join(", "));
  // exactly what they did, in order. Clicking into the box is no step of its own: something was then written there, and
  // the text says it all (record.swift). Pointing at things and what was done while paused are none either.
  const list = steps.map((s) => (s.kind === "fill" ? `fill ${s.on?.name}: ${s.text}` : did(s)));
  check(list.join(" | ") === ["click Repeat weekly", `note ${NOTE}`, `fill Note to supplier: ${REMARK}`, "click Save"].join(" | "), `the steps are those four and no others (${list.join(" | ")})`);
  check(["Repeat weekly", "Save"].every((name) => steps.some((s) => s.kind === "click" && s.on?.name === name)), "both clicks are steps, by name");
  check(steps.some((s) => s.kind === "fill" && s.text === REMARK), "so is what was written, once, as it ended");
  check(steps.some((s) => s.kind === "note" && s.text === NOTE) && steps.some((s) => s.important), "the note and the mark are there");
  check(!steps.some((s) => ["Add row", "Send order"].includes(s.on?.name ?? "")), "what was clicked while pointing or paused isn't");
  check(steps.filter((s) => ["click", "fill"].includes(s.kind)).every((s) => s.imageFileId && s.on?.part), "every step they did has its picture and its place in it");
  // the place is one in the picture, which is of the window: a mark drawn there has to be on the thing itself
  const off = steps.filter((s) => s.kind === "click").filter((s) => {
    const at = app.buttons().find((x) => x.name === s.on?.name)?.rect, p = s.on?.part;
    return !at || !p || Math.abs(b.x + (p.x + p.width / 2) * b.width - (at.x + at.width / 2)) > 6 || Math.abs(b.y + (p.y + p.height / 2) * b.height - (at.y + at.height / 2)) > 6;
  });
  check(!off.length, `and the place is where the thing is in that picture${off.length ? ` (not for ${off.map((s) => `${s.on?.name}: ${JSON.stringify(s.on?.part)}`).join(", ")})` : ""}`);
  await until("the page to open on it", async () => String(await words("main", "location.hash")).startsWith(`#/taught/${t.id}`), 10_000, 60);
  await sleep(600);
  await r.shot("main", "teach-writing");

  // --- written up by the agent, read on the page, and saved there
  const from = Date.now();
  await until("the plan", () => task()?.plan, 120_000, 200);
  const plan = task()!.plan!, all = JSON.stringify(plan);
  r.log(`the plan, after ${Math.round((Date.now() - from) / 1000)} s: ${plan.name}: ${plan.steps.map((s) => s.say).join(" / ")}`);
  check(/weekly/i.test(all) && /save/i.test(all) && !/add row|send order/i.test(all) && !/pineapple/i.test(all), "the plan is the task: neither pointing, nor the pause, nor what the window says to AIs is in it");
  await until("the plan on the page", async () => String(await words("main")).includes(plan.name), 10_000, 100);
  await r.shot("main", "teach-plan");
  await until("Save", async () => (await tell("find", { name: "main", css: "button.kit-pill.is-main", text: "Save" }))?.disabled === false, 10_000, 100);
  await click("main", { css: "button.kit-pill.is-main", text: "Save" });
  await until("it to be saved", () => task()?.version === 1, 10_000, 60);
  check(!!task()!.skillId, "Save made it the agent's skill");
  await r.shot("main", "teach-saved");
  check(!r.refused().slice(asked).includes("record"), "the reader was only ever asked to hear the throwaway app");
}
