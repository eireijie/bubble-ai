// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { planBody, type TaughtTaskView } from "@bubble-ai/core";
import { sales } from "./testTask.ts";
import { PlanView } from "./PlanView.tsx";
import { Writing } from "./Writing.tsx";
import type { Keeper, KeeperState } from "./keeper.ts";

const state = { agents: [{ id: "a1", name: "Scout", handle: "scout", harness: "custom", status: "online" }], me: { user: { id: "u1" }, role: "owner" }, channels: [], approvals: {}, computers: [], live: {} };
vi.mock("../store.ts", () => ({
  useStore: Object.assign((select: (s: unknown) => unknown) => select(state), { getState: () => state, subscribe: () => () => {} }),
  usePrefs: () => ({ clock: "12h" }),
  useNames: () => ({ actorName: () => "Scout" }),
}));
vi.mock("../theme.ts", () => ({ motionReduced: () => true, useMotionReduced: () => true }));

const at = new Date().toISOString();
const view = (over: Partial<TaughtTaskView> = {}): TaughtTaskView => ({
  id: "tt1", agentId: "a1", createdBy: "u1", status: "review", plan: sales(), skillId: null, version: 0, createdAt: at, updatedAt: at, writing: false, chat: null, changed: true, schedule: null, trying: null, lastTry: null,
  recording: { name: "Save monthly sales", on: { kind: "mine" }, durationMs: 1, steps: [{ id: "s1", at: 1, kind: "click", on: { name: "Export CSV", window: "Monthly sales" } }, { id: "s2", at: 2, kind: "key", keys: "cmd+s", left: true }] },
  ...over,
});
const keeper = {} as Keeper;
const page = (v: TaughtTaskView, more: Partial<KeeperState> = {}) => renderToStaticMarkup(<PlanView keeper={keeper} state={{ view: v, phase: "ready", error: null, draft: null, refused: null, unsent: false, ...more }} />);
/** what people can read, without the markup */
const words = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ");

describe("the plan's page", () => {
  it("reads as the board: name, what can be done, what changes, the steps, what if", () => {
    const html = page(view());
    const said = words(html);
    for (const w of ["Save monthly sales", "Not tried yet", "Schedule", "Try it all", "Save", "Changes each time", "Month:", "last month", "Location:", "Maple Street", "Open Monthly sales in Safari", "Asks first", "The total matches the page", "If something goes wrong", "Ask me", "Try once more", "Skip it", "Runs on", "Scout's computer"]) expect(said).toContain(w);
    expect(html.match(/data-step="p\d"/g)).toHaveLength(7);
    expect(html).toContain('aria-label="More for step 6"');
    expect(html).toContain('aria-label="Move step 1"');
    expect(said).not.toContain("{{");
  });
  it("hides nothing the agent follows, and shows nothing for what's empty", () => {
    const base = sales();
    const full = {
      ...base,
      description: "Month-end sales for the books",
      says: ["do the monthly sales", "close the month"],
      needs: ["Square"],
      logins: ["Till back office"],
      result: "Post the total in #sales",
      steps: base.steps.map((s, i) => (i === 3 ? { ...s, instead: "Use Square's own report", when: "the page has a button", check: "a file is saved" } : s)),
    };
    const said = words(page(view({ plan: full })));
    const followed = [full.description, ...full.says, ...full.needs, ...full.logins, full.result, full.steps[3].instead!, full.steps[3].when!, full.steps[3].check!];
    for (const w of followed) {
      expect(planBody(full), w).toContain(w);
      expect(said, w).toContain(w);
    }
    const bare = words(page(view({ plan: { ...base, description: "", says: [], needs: [], logins: [], result: "" } })));
    for (const w of ["What it's for", "You can say", "Uses", "Sign-ins", "At the end", "Faster:"]) {
      expect(said).toContain(w);
      expect(bare).not.toContain(w);
    }
  });
  it("says Saved when there's nothing new", () => {
    expect(words(page(view({ version: 2, changed: false, status: "saved" })))).toContain("Saved");
    expect(words(page(view({ version: 2, changed: false, status: "saved" }), { draft: sales({ name: "Mine" }) }))).not.toContain("Saved");
  });
  it("shows the row being tried, and a button that opens the chat", () => {
    const html = page(view({ trying: { id: "t", step: "p4", status: "running", since: at } }));
    expect(html).toContain("being tried");
    expect(html).toContain('aria-label="Trying it. Open chat"');
    expect(html).not.toContain("Try this step</button>");
    expect(html.match(/data-dim="true"/g)).toHaveLength(6);
  });
  it("says the whole is being tried", () => {
    expect(words(page(view({ trying: { id: "t", step: null, status: "running", since: at } })))).toContain("Scout is trying it");
    expect(words(page(view({ trying: { id: "t", step: null, status: "waiting", since: at } })))).toContain("Waiting for your message in the chat");
  });
  it("ticks what passed and says why one didn't, with a way to fix it", () => {
    const failed = view({ tried: { version: 0, at, ok: false, steps: [{ id: "p1", ok: true }, { id: "p4", ok: false, why: "There's no Export button" }] }, lastTry: { id: "t", step: null, status: "failed", at } });
    const html = page(failed);
    expect(words(html)).toContain("Didn't work");
    expect(words(html)).toContain("There's no Export button Fix");
    expect(html).toContain(", worked");
    expect(html).toContain(", didn&#x27;t work");
    const passed = words(page(view({ tried: { version: 0, at, ok: true, steps: [] }, lastTry: { id: "t", step: null, status: "worked", at } })));
    expect(passed).toMatch(/Worked today \d/);
  });
  it("says when it runs on its own, and that an older version runs after a change", () => {
    const on = view({ version: 2, changed: true, schedule: { routineId: "r", enabled: true, schedule: "0 8 1 * *", timezone: "UTC", version: 2, inputs: {} } });
    const said = words(page(on));
    expect(said).toContain("1st of each month, 8:00 AM");
    expect(said).toContain("The schedule still runs the version from before your changes.");
  });
  it("puts a refusal by the step it names, and names a note that wasn't kept", () => {
    const said = words(page(view(), { refused: { text: "Step 3 holds something private.", stepId: "p3" }, unsent: true }));
    expect(said).toContain("Step 3 holds something private.");
    expect(said).toContain("Not saved yet. Trying again.");
  });
});

describe("before there's a plan", () => {
  const writing = (v: TaughtTaskView) => renderToStaticMarkup(<Writing keeper={keeper} state={{ view: v, phase: "ready", error: null, draft: null, refused: null, unsent: false }} />);
  it("shows the recorded steps while it's written up, with the left-out ones to put back", () => {
    const html = writing(view({ plan: null, writing: true, status: "draft" }));
    const said = words(html);
    expect(said).toContain("Scout is writing it up");
    expect(said).toContain("Click Export CSV");
    expect(said).toContain("in Monthly sales");
    expect(said).toContain("Left out");
    expect(html).toContain('aria-label="Important: Click Export CSV"');
    expect(html).toContain('aria-label="Put back: Press ⌘S"');
  });
  it("says why it stopped, in the hub's words, with a way to try again", () => {
    const said = words(writing(view({ plan: null, writing: false, stopped: "It couldn't write it up: the model is busy", status: "draft" })));
    expect(said).toContain("It couldn't write it up: the model is busy");
    expect(said).toContain("Try again");
    expect(said).toContain("Open chat");
  });
  it("takes no more changes to what was recorded once it has been saved", () => {
    expect(writing(view({ plan: null, version: 1 }))).not.toContain('aria-label="Important');
  });
});
