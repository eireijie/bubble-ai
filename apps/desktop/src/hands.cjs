// An agent working in the apps on this Mac, while its person is at it. What is allowed is decided
// here, in the Mac app, never by the page, the hub or the agent: each app, and each step that can't be
// undone (final-step.cjs), is allowed by a click on this app's own question (work.cjs), for this one
// piece of work only. The bubble-hands helper (native/hands) does the work, says what is really
// there, and checks the allowed apps again on its side.
const childProcess = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { chord, isPlainText, judge, shown } = require("./final-step.cjs");

/** Where the helper is, or null when this build or computer has none (then only the agent's own computer is offered). */
function handsPath({ platform = process.platform, resourcesPath = process.resourcesPath, packaged = false, exists = fs.existsSync } = {}) {
  if (platform !== "darwin") return null;
  const file = packaged && resourcesPath ? path.join(resourcesPath, "hands", "bubble-hands") : path.join(__dirname, "..", "build", "hands", "bubble-hands");
  return exists(file) ? file : null;
}

/** An app that hangs is given up on, and the helper started afresh. */
const STEP_MS = 20_000;
/** After "Not now", the same app isn't asked about again for this long. */
const DENIED_MS = 10 * 60_000;
/** After "Not now" to one step, the same one isn't asked about again right away. */
const STEP_DENIED_MS = 60_000;
/** Question after question wears people down until they click yes: more than this many in two minutes, and it stops asking. */
const MAX_QUESTIONS = 12;
const MAX_TEXT = 20_000;

const str = (v, max) => (typeof v === "string" && v.trim() && v.length <= max ? v : undefined);
const int = (v) => (Number.isInteger(v) && v >= 1 && v <= 1e9 ? v : undefined);

/** Only these steps, only these parts of them. Anything else from the page is dropped here. */
function cleanStep(r) {
  if (!r || typeof r !== "object") return null;
  const app = str(r.app, 200), look = int(r.look), n = int(r.n);
  const at = { ...(look ? { look } : {}), ...(n ? { n } : {}) };
  switch (r.op) {
    case "look": return app ? { op: "look", app, picture: r.picture === true } : null;
    case "press": return app && look && n ? { op: "press", app, ...at } : null;
    case "fill": return app && look && n && typeof r.text === "string" && r.text.length <= MAX_TEXT && isPlainText(r.text) ? { op: "fill", app, ...at, text: r.text } : null;
    case "type": return app && typeof r.text === "string" && r.text && r.text.length <= MAX_TEXT && isPlainText(r.text) ? { op: "type", app, ...at, text: r.text } : null;
    case "key": return app && chord(str(r.keys, 40)) ? { op: "key", app, keys: chord(r.keys) } : null;
    case "menu": return app && Array.isArray(r.path) && r.path.length >= 1 && r.path.length <= 5 && r.path.every((p) => str(p, 200)) ? { op: "menu", app, path: r.path } : null;
    case "scroll": return app && ["up", "down", "left", "right"].includes(r.direction) ? { op: "scroll", app, ...at, direction: r.direction, pages: typeof r.pages === "number" && r.pages > 0 ? Math.min(20, r.pages) : 1 } : null;
    default: return null;
  }
}

const no = (code, error) => ({ ok: false, code, error });
/** Is this still what they were asked about: the very same thing, saying the same, with the same around it? */
const ASKED_ABOUT = ["token", "role", "name", "value", "mark", "editable", "dialog", "main"];
const same = (a, b) => ASKED_ABOUT.every((k) => a[k] === b[k]);

/**
 * @param {{
 *   helper: string | null,
 *   askPerson: (q: { agentName: string, appName: string, ask?: string, detail?: string }) => Promise<boolean | null>,
 *   avoid?: () => string[], familiar?: () => boolean,
 *   onStep?: (step: { app: string, frame?: object, windowId?: number, at?: object } | null) => void,
 *   spawn?: typeof childProcess.spawn, now?: () => number, stepMs?: number, log?: (line: string) => void,
 * }} o  `askPerson`: true for Allow, false for Not now, null when nobody answered; with `ask`, about one step
 *   ("press “Place order”"), otherwise about the app. `avoid`: Bubble AI's own addresses, off limits in a browser.
 *   `familiar`: this Mac is set to a language whose words final-step.cjs knows.
 */
function createHands({ helper, askPerson, avoid = () => [], familiar = () => true, onStep = () => {}, spawn = childProcess.spawn, now = Date.now, stepMs = STEP_MS, log = () => {} }) {
  let child = null;
  let buffered = "";
  let lastId = 0;
  const waiting = new Map();
  /** @type {{ id: number, agentName: string, allowed: Set<string>, denied: Map<string, number>, asked: number[], used: Map<string, string>, queue: Promise<unknown> } | null} */
  let work = null;
  let works = 0;

  function drop(why) {
    const c = child;
    child = null;
    buffered = "";
    for (const [, w] of waiting) { clearTimeout(w.timer); w.resolve(no("failed", why)); }
    waiting.clear();
    if (c) { try { c.stdin.end(); } catch {} try { c.kill("SIGKILL"); } catch {} }
  }
  function running() {
    if (child) return child;
    const c = spawn(helper, [], { stdio: ["pipe", "pipe", "pipe"] });
    child = c;
    c.stdout.setEncoding?.("utf8");
    c.stdout.on("data", (data) => {
      if (child !== c) return;
      buffered += data;
      for (let end; (end = buffered.indexOf("\n")) >= 0; ) {
        const line = buffered.slice(0, end);
        buffered = buffered.slice(end + 1);
        let m;
        try { m = JSON.parse(line); } catch { continue; }
        const w = waiting.get(m?.id);
        if (!w) continue;
        waiting.delete(m.id);
        clearTimeout(w.timer);
        delete m.id;
        w.resolve(m);
      }
    });
    c.stderr?.on("data", (d) => log(`hands: ${String(d).trim().slice(0, 500)}`));
    c.stdin.on("error", () => {});
    const gone = () => { if (child === c) drop("This Mac's helper stopped. Try that again."); };
    c.on("error", (e) => { log(`hands: ${e.message}`); gone(); });
    c.on("exit", gone);
    return c;
  }
  /** One request to the helper. */
  function tell(request) {
    if (!helper) return Promise.resolve(no("none", "This version of Bubble AI can't work in this Mac's apps."));
    return new Promise((resolve) => {
      let c;
      try { c = running(); } catch (e) { log(`hands: ${e.message}`); return resolve(no("failed", "This Mac's helper couldn't start.")); }
      const id = ++lastId;
      const timer = setTimeout(() => drop("The app didn't answer in time. It may be busy; look again in a moment."), stepMs);
      timer.unref?.();
      waiting.set(id, { resolve, timer });
      c.stdin.write(`${JSON.stringify({ ...request, id })}\n`);
    });
  }

  const over = () => no("over", "Your person ended the work on their Mac.");

  /** The open app they mean, by name or bundle id. */
  async function find(name) {
    const list = await tell({ op: "apps" });
    if (!list.ok) return { problem: list };
    const want = name.trim().toLowerCase().replace(/\.app$/, "");
    let app = list.apps.find((a) => a.app.toLowerCase() === want) ?? list.apps.find((a) => a.name.toLowerCase() === want);
    if (!app && want.length >= 3) {
      // "Excel" is Microsoft Excel, when only one open app can be meant; the question names it in full
      const like = list.apps.filter((a) => a.name.toLowerCase().split(/[\s\-_]+/).join(" ").includes(want) || ` ${want} `.includes(` ${a.name.toLowerCase()} `));
      if (like.length > 1) return { problem: no("not-open", `More than one open app could be "${shown(name, 60)}". Ask your person for its full name.`) };
      app = like[0];
    }
    // which others are open is theirs to say
    if (!app) return { problem: no("not-open", `${shown(name, 60)} isn't open, or goes by another name. Ask your person; don't use another app instead.`) };
    if (app.blocked) return { problem: no("blocked", `${app.name} is off limits for agents. Ask your person to do that part.`) };
    return { app };
  }

  /** Ask, unless it was just answered, or there have been too many questions. Returns null for yes, else what to tell the agent. */
  async function permit(w, key, forMs, question, refused) {
    const said = w.denied.get(key);
    if (said !== undefined && now() - said < forMs) return no("denied", refused);
    w.asked = w.asked.filter((t) => now() - t < 120_000);
    if (w.asked.length >= MAX_QUESTIONS) return no("too-many", "They've been asked a lot just now. Stop, and talk it through with them first.");
    w.asked.push(now());
    const yes = await askPerson({ agentName: w.agentName, ...question });
    if (work !== w) return over();
    if (yes === null) return no("no-answer", "They haven't answered the question on their Mac. Ask them out loud, then try again.");
    if (!yes) { w.denied.set(key, now()); return no("denied", refused); }
    w.denied.delete(key);
    return null;
  }

  async function step(w, request) {
    if (work !== w) return over();
    const { app, problem } = await find(request.app);
    if (problem) return problem;
    if (work !== w) return over();
    // this very app, not another that carries the same id; opened again, it's asked about again
    const which = `${app.app}#${app.pid}`;
    const appName = shown(app.name, 60) || app.app;
    if (!w.allowed.has(which)) {
      const refusal = await permit(w, which, DENIED_MS, { appName }, `They said not now to ${appName}. Carry on without it, and don't ask again unless they bring it up.`);
      if (refusal) return refusal;
      w.allowed.add(which);
    }
    const at = { app: app.app, pid: app.pid, allowed: [app.app], avoid: avoid() };
    let expect = {};
    if (!["look", "scroll", "fill"].includes(request.op)) {
      const look = () => tell({ ...at, op: "about", ...(request.n ? { look: request.look, n: request.n } : {}) });
      const about = await look();
      if (!about.ok) return about;
      if (work !== w) return over();
      const editable = about.editable ?? (!!request.n && /text box|text area|search box|combo box/.test(about.role));
      const verdict = judge(request, { ...about, editable }, { bundle: app.app, familiar: familiar() });
      if (verdict.no) return no(verdict.code, verdict.no);
      // the helper looks once more, right as it does it
      if (request.op === "press" || request.op === "key") expect = { ...(about.token !== undefined ? { token: about.token } : {}), ...(request.op === "press" ? { expect: about.name } : {}) };
      if (verdict.ask) {
        const refusal = await permit(w, `${which}:${verdict.ask}`, STEP_DENIED_MS, { appName, ask: verdict.ask, detail: verdict.detail }, `They said not now to that (${verdict.ask}). Don't look for another way to do it; ask what they'd like instead.`);
        if (refusal) return refusal;
        // their yes was to what was there when they were asked
        const after = await look();
        if (work !== w) return over();
        if (!after.ok) return after;
        if (!same(after, about)) return no("stale", "That changed while they were deciding. Look again.");
      }
    }
    const answer = await tell({ ...request, ...at, ...expect });
    if (work !== w) return over();
    if (answer.ok) {
      w.used.set(app.app, appName);
      onStep({ app: appName, frame: answer.window?.frame, windowId: answer.window?.id, at: answer.at });
    }
    return answer;
  }

  return {
    available: () => !!helper,
    /** Has macOS let Bubble AI do this? `accessibility` is needed; `screen` only adds pictures. */
    status: async () => {
      const s = await tell({ op: "status" });
      return { accessibility: !!s.accessibility, screen: !!s.screen };
    },
    /** macOS's own question, with its button to System Settings. */
    requestAccess: async () => !!(await tell({ op: "ask" })).accessibility,
    /** Begin. One at a time: starting again ends the one before, and every app is asked about afresh. */
    start({ agentName }) {
      if (!helper) return null;
      this.stop();
      work = { id: ++works, agentName: shown(agentName, 40) || "your agent", allowed: new Set(), denied: new Map(), asked: [], used: new Map(), queue: Promise.resolve() };
      return { id: work.id };
    },
    current: () => work?.id ?? null,
    /** One step, after the ones before it. Always answers; a refusal says why. */
    act(id, raw) {
      const w = work;
      if (!w || w.id !== id) return Promise.resolve(over());
      const request = cleanStep(raw);
      if (!request) return Promise.resolve(no("bad", "Bubble AI doesn't know that step."));
      const done = w.queue.then(() => step(w, request)).catch((e) => { log(`hands: ${e.message}`); return no("failed", "Something went wrong on this Mac."); });
      w.queue = done;
      return done;
    },
    /** Over: nothing more happens on this Mac, whatever was under way. Returns the apps it worked in. */
    stop(id) {
      if (!work || (id !== undefined && work.id !== id)) return { apps: [] };
      const apps = [...work.used.values()];
      work = null;
      onStep(null);
      drop("Your person ended the work on their Mac.");
      return { apps };
    },
  };
}

module.exports = { createHands, handsPath, cleanStep, STEP_MS, DENIED_MS };
