// An agent working in the apps on this Mac, while its person is at it. What is allowed is decided
// here, in the Mac app, never by the page, the hub or the agent: each app is allowed by a click on this
// app's own question (work.cjs), for one step, until Stop, or always (work-allowed.cjs), and each step
// that can't be undone (final-step.cjs) takes a yes of its own, every time. Apps and windows they keep
// private are never read or touched. The bubble-hands helper (native/hands) does the work, says what is
// really there, and checks the allowed apps again on its side.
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
/** The app question's yeses: until Stop, this once, or always for this agent in this app. */
const LASTS = ["stop", "once", "always"];
/** How many looks' numbered things are remembered, for marks on them. */
const KEPT_LOOKS = 5;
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
const over = () => no("over", "Your person ended the work on their Mac.");
const withdrawn = () => no("withdrawn", "You were stopped, so that step was called off.");
const paused = () => no("paused", "They paused it, so nothing more happens on their Mac until they carry on. Don't try another way.");
/** Never read, and nothing is said of why. */
const hidden = () => no("private", "That's private on this Mac, so Bubble AI didn't read or touch it. Ask your person to do that part.");
const hiddenAfter = () => no("private", "It was done, but what's showing now is private on this Mac, so Bubble AI didn't read it. Ask your person before doing anything more there.");
/** Is this still what they were asked about: the very same thing, saying the same, with the same around it? */
const ASKED_ABOUT = ["token", "role", "name", "value", "mark", "editable", "dialog", "main"];
const same = (a, b) => ASKED_ABOUT.every((k) => a[k] === b[k]);

/**
 * @param {{
 *   helper: string | null,
 *   askPerson: (q: { agentName: string, appName: string, ask?: string, detail?: string, lasts?: true, bundle?: string, pid?: number }) => Promise<boolean | "stop" | "once" | "always" | null>,
 *   avoid?: () => string[], familiar?: () => boolean,
 *   onStep?: (step: { app: string, frame?: object, windowId?: number, at?: object } | null) => void,
 *   isPrivate?: (bundle: string, pid: number, windowId?: number) => Promise<boolean> | boolean,
 *   wordsOnly?: () => boolean,
 *   picture?: (windowId: number) => Promise<{ ok: boolean, image?: string, code?: string }>,
 *   yieldTo?: (target: { app: string, pid: number, windowId?: number }) => Promise<"free" | "waited" | "busy" | "cancelled">,
 *   aim?: (target: { app: string, bundle: string, windowId: number, frame?: object, at: object }) => Promise<unknown>,
 *   allowed?: { has: (agentId: string, app: { app: string, pid: number }) => Promise<boolean>, add: (agentId: string, agentName: string, app: { app: string, pid: number, name: string }) => Promise<boolean> },
 *   spawn?: typeof childProcess.spawn, now?: () => number, stepMs?: number, log?: (line: string) => void,
 * }} o  `askPerson`: true for Allow, false for Not now, null when nobody answered; with `ask`, about one step
 *   ("press “Place order”"), otherwise about the app, and with `lasts` also how long ("stop" the usual Allow).
 *   `avoid`: Bubble AI's own addresses, off limits in a browser. `familiar`: this Mac is set to a language
 *   whose words final-step.cjs knows. `isPrivate`: an app, or one window of it, that they keep private.
 *   `picture`: a window's picture, private things blanked (bubble-eyes; bubble-hands takes none). `yieldTo`:
 *   holds a step while they're using that window. `aim`: the agent's pointer goes to what's about to be pressed.
 */
function createHands({ helper, askPerson, avoid = () => [], familiar = () => true, onStep = () => {}, isPrivate = async () => false, wordsOnly = () => false, picture = null, yieldTo = null, aim = null, allowed = null, spawn = childProcess.spawn, now = Date.now, stepMs = STEP_MS, log = () => {} }) {
  let child = null;
  let buffered = "";
  let lastId = 0;
  const waiting = new Map();
  /**
   * `turn` moves on at every pause: a step asked for before one is never done after it.
   * @type {{ id: number, agentName: string, agentId: string | null, allowed: Set<string>, denied: Map<string, number>, asked: number[], used: Map<string, string>,
   *   apps: Map<string, string>, queue: Promise<unknown>, held: boolean, turn: number, once: string | null, windows: Map<string, { id?: number, frame?: object }>,
   *   looks: Map<number, object> } | null}
   */
  let work = null;
  let works = 0;

  function drop(why, code = "failed") {
    const c = child;
    child = null;
    buffered = "";
    // a new helper starts its numbering afresh
    work?.looks.clear();
    for (const [, w] of waiting) { clearTimeout(w.timer); w.resolve(no(code, why)); }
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

  /** After any wait: is this step (`run`: when it was asked for, and whether it's been called off) still wanted? */
  const cut = (w, run) => (work !== w ? over() : run.withdrawn ? withdrawn() : w.held || w.turn !== run.turn ? paused() : null);

  /** Ask, unless it was just answered, or there have been too many questions. What they said, or what to tell the agent. */
  async function permit(w, run, key, forMs, question, refused) {
    const said = w.denied.get(key);
    if (said !== undefined && now() - said < forMs) return { refusal: no("denied", refused) };
    w.asked = w.asked.filter((t) => now() - t < 120_000);
    if (w.asked.length >= MAX_QUESTIONS) return { refusal: no("too-many", "They've been asked a lot just now. Stop, and talk it through with them first.") };
    w.asked.push(now());
    const answer = await askPerson({ agentName: w.agentName, ...question });
    if (cut(w, run)) return { refusal: cut(w, run) };
    if (answer === null) return { refusal: no("no-answer", "They haven't answered the question on their Mac. Ask them out loud, then try again.") };
    if (answer !== true && !(question.lasts && LASTS.includes(answer))) {
      w.denied.set(key, now());
      return { refusal: no("denied", refused) };
    }
    w.denied.delete(key);
    return { said: answer };
  }

  /** Their yes to this app. Null to go on, else what to tell the agent. */
  async function allow(w, run, request, app, which, appName) {
    if (w.allowed.has(which)) return null;
    // an "always" is checked against the running app each time, so taking it back holds at once
    if (w.agentId && allowed) {
      const always = await allowed.has(w.agentId, { app: app.app, pid: app.pid });
      if (cut(w, run)) return cut(w, run);
      if (always) return null;
    }
    const question = { appName, ...(w.agentId && allowed ? { lasts: true, bundle: app.app, pid: app.pid } : {}) };
    const { said, refusal } = await permit(w, run, which, DENIED_MS, question, `They said not now to ${appName}. Carry on without it, and don't ask again unless they bring it up.`);
    if (refusal) return refusal;
    if (said === "once") {
      // this step, and the look that shows how it went
      if (request.op !== "look") w.once = which;
      return null;
    }
    if (said === "always") {
      const kept = await allowed.add(w.agentId, w.agentName, { app: app.app, pid: app.pid, name: appName });
      if (cut(w, run)) return cut(w, run);
      if (kept) return null;
    }
    // until Stop, also where "always" couldn't be kept (an app nobody signed)
    w.allowed.add(which);
    return null;
  }

  /** The agent's pointer goes to the very thing first, so they see what's about to be pressed. */
  async function glide(w, run, app, window, about, look) {
    if (!aim || !about.at || window?.id === undefined) return null;
    await aim({ app: app.name, bundle: app.app, windowId: window.id, frame: window.frame, at: about.at });
    if (cut(w, run)) return cut(w, run);
    const after = await look();
    if (cut(w, run)) return cut(w, run);
    if (!after.ok) return after;
    return same(after, about) ? null : no("stale", "That changed before it could be pressed. Look again.");
  }

  /** A look's picture comes from bubble-eyes, by the window's number, so private things are blanked. */
  async function addPicture(w, run, request, answer, windowId) {
    if (wordsOnly()) {
      answer.wordsOnly = true;
      return null;
    }
    if (!request.picture || !picture || windowId === undefined) return null;
    const taken = await picture(windowId);
    if (cut(w, run)) return cut(w, run);
    if (taken?.code === "private") return hidden();
    if (taken?.code === "words-only") answer.wordsOnly = true;
    else if (taken?.ok && taken.image) answer.image = taken.image;
    return null;
  }

  /** What a look numbered, for marks on those things later. */
  function remember(w, answer, app, windowId) {
    if (!Number.isInteger(answer.look)) return;
    w.looks.set(answer.look, { pid: app.pid, windowId, elements: (answer.elements ?? []).map(({ n, role, name, frame }) => ({ n, role, name, frame })) });
    if (w.looks.size > KEPT_LOOKS) w.looks.delete(w.looks.keys().next().value);
  }

  async function step(w, run, request) {
    if (cut(w, run)) return cut(w, run);
    // "once" lasts for the very next step, and only if that looks at the same app
    const once = w.once;
    w.once = null;
    const { app, problem } = await find(request.app);
    if (problem) return problem;
    if (cut(w, run)) return cut(w, run);
    // this very app, not another that carries the same id; opened again, it's asked about again
    const which = `${app.app}#${app.pid}`;
    const appName = shown(app.name, 60) || app.app;
    // what they keep private is refused before anyone is asked
    if (await isPrivate(app.app, app.pid)) return hidden();
    if (cut(w, run)) return cut(w, run);
    if (!(once === which && request.op === "look")) {
      const refusal = await allow(w, run, request, app, which, appName);
      if (refusal) return refusal;
    }
    w.apps.set(app.app, appName);
    const at = { app: app.app, pid: app.pid, allowed: [app.app], avoid: avoid() };
    // a step that changes something waits while they're using the very window it would change
    let waited = false;
    if (yieldTo && request.op !== "look") {
      const went = await yieldTo({ app: app.app, pid: app.pid, windowId: w.windows.get(which)?.id });
      if (cut(w, run)) return cut(w, run);
      if (went === "busy") return no("busy", "They're using that window, so nothing was done. Try again in a moment, or ask them.");
      waited = went === "waited";
      // while it waited they may have brought a private window to the front: nothing of it is read
      if (waited && (await isPrivate(app.app, app.pid))) return hidden();
      if (cut(w, run)) return cut(w, run);
    }
    let expect = {};
    if (!["look", "scroll", "fill"].includes(request.op)) {
      const look = () => tell({ ...at, op: "about", ...(request.n ? { look: request.look, n: request.n } : {}) });
      const about = await look();
      if (!about.ok) return about;
      if (cut(w, run)) return cut(w, run);
      const editable = about.editable ?? (!!request.n && /text box|text area|search box|combo box/.test(about.role));
      const verdict = judge(request, { ...about, editable }, { bundle: app.app, familiar: familiar() });
      if (verdict.no) return no(verdict.code, verdict.no);
      // the helper looks once more, right as it does it
      if (request.op === "press" || request.op === "key") expect = { ...(about.token !== undefined ? { token: about.token } : {}), ...(request.op === "press" ? { expect: about.name } : {}) };
      if (verdict.ask) {
        const { refusal } = await permit(w, run, `${which}:${verdict.ask}`, STEP_DENIED_MS, { appName, ask: verdict.ask, detail: verdict.detail }, `They said not now to that (${verdict.ask}). Don't look for another way to do it; ask what they'd like instead.`);
        if (refusal) return refusal;
        // their yes was to what was there when they were asked
        const after = await look();
        if (cut(w, run)) return cut(w, run);
        if (!after.ok) return after;
        if (!same(after, about)) return no("stale", "That changed while they were deciding. Look again.");
      }
      if (request.op === "press") {
        const changed = await glide(w, run, { app: app.app, name: appName }, w.windows.get(which), about, look);
        if (changed) return changed;
      }
    }
    // anything may have changed while it waited for them: nothing is done in a private window
    if (request.op !== "look" && (await isPrivate(app.app, app.pid))) return hidden();
    if (cut(w, run)) return cut(w, run);
    // the helper takes no picture: it can't blank what's private
    const answer = await tell({ ...request, ...(request.op === "look" ? { picture: false } : {}), ...at, ...expect });
    if (cut(w, run)) return cut(w, run);
    if (!answer.ok) return answer;
    const windowId = Number.isInteger(answer.window?.id) ? answer.window.id : undefined;
    // the window it was really in may be private by now: none of its words go back
    if (await isPrivate(app.app, app.pid, windowId)) return request.op === "look" ? hidden() : hiddenAfter();
    if (cut(w, run)) return cut(w, run);
    if (request.op === "look") {
      const refused = await addPicture(w, run, request, answer, windowId);
      if (refused) return refused;
      remember(w, answer, app, windowId);
    }
    if (answer.window) w.windows.set(which, { id: windowId, frame: answer.window.frame });
    w.used.set(app.app, appName);
    onStep({ app: appName, frame: answer.window?.frame, windowId: answer.window?.id, at: answer.at });
    return waited ? { ...answer, code: "waited" } : answer;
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
    /**
     * Begin. One at a time: starting again ends the one before, and every app is asked about afresh.
     * Without an `agentId` there's no "always": each yes is for this work.
     */
    start({ agentName, agentId }) {
      if (!helper) return null;
      this.stop();
      work = {
        id: ++works, agentName: shown(agentName, 40) || "your agent", agentId: typeof agentId === "string" && agentId ? agentId.slice(0, 200) : null,
        allowed: new Set(), denied: new Map(), asked: [], used: new Map(), apps: new Map(), queue: Promise.resolve(), held: false, turn: 0, once: null, windows: new Map(), looks: new Map(), now: null,
      };
      return { id: work.id };
    },
    current: () => work?.id ?? null,
    /**
     * One step, after the ones before it. Always answers; a refusal says why. `run`: the caller's hold on it,
     * for withdraw().
     */
    act(id, raw, run = {}) {
      const w = work;
      if (!w || w.id !== id) return Promise.resolve(over());
      if (w.held) return Promise.resolve(paused());
      const request = cleanStep(raw);
      if (!request) return Promise.resolve(no("bad", "Bubble AI doesn't know that step."));
      run.turn = w.turn;
      const done = w.queue
        .then(() => {
          w.now = run;
          return step(w, run, request);
        })
        .catch((e) => { log(`hands: ${e.message}`); return no("failed", "Something went wrong on this Mac."); })
        .finally(() => { if (w.now === run) w.now = null; });
      w.queue = done;
      return done;
    },
    /** The agent was stopped: this one step isn't done, whether it's waiting its turn or under way. True when it was under way. */
    withdraw(run) {
      run.withdrawn = true;
      if (!work || work.now !== run) return false;
      drop("The agent was stopped.", "withdrawn");
      return true;
    },
    /** Whether the step under way is still to be done, for a question that's about to be asked for it. */
    wanted: () => !work?.now || !cut(work, work.now),
    /** Paused, or carrying on. Pausing cuts off what's under way; the apps they allowed stay allowed. */
    hold(on) {
      if (!work || work.held === !!on) return;
      work.held = !!on;
      if (!on) return;
      work.turn++;
      work.once = null;
      drop("They paused it.", "paused");
    },
    /**
     * A thing a recent look numbered: its window, and which it is (`nth` of those with the same role and
     * name, counting from 0), for a mark to find again. `frame` is the thing's own place, only when the
     * helper said it. Null when that look is forgotten.
     */
    thing(look, n) {
      const seen = work?.looks.get(look);
      const found = seen?.elements.find((e) => e.n === n);
      if (!found) return null;
      const nth = seen.elements.filter((e) => e.n < found.n && e.role === found.role && e.name === found.name).length;
      return { pid: seen.pid, windowId: seen.windowId, role: found.role, name: found.name, nth, ...(found.frame ? { frame: found.frame } : {}) };
    },
    /** They asked it to forget what it saw: what the looks numbered goes too. */
    forget: () => work?.looks.clear(),
    /** The apps they've let it into during this work, for the bar's list of what it sees. */
    apps: () => [...(work?.apps ?? [])].map(([id, name]) => ({ id, name })),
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
