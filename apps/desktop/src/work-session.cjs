// One sharing of this Mac with one agent, and every way it changes. Going further is only ever a click on the
// Mac app's own bar; anything may take it down. Each step is judged here against the way that's on, whatever
// the hub thinks, and an answer that comes after stop, pause, a lower way, another thing shared or another
// sharing is dropped as refused. An older page's "work on this Mac" is the same thing, with nothing shared.
// The Mac's own sound goes with what's shared only when the bar says so (sound.cjs), and never by itself.
const { MAC_MODES, allows, rank, refusal } = require("./work-modes.cjs");
const { words, face, places, placeName, named, liveNow, stepNote } = require("./work-words.cjs");
const { shown } = require("./final-step.cjs");

/** After Stop, an older page's start is this app's own question for a while: any click in the page would do otherwise. */
const STOPPED_MS = 10 * 60_000;
/** The bar says how it ended this long, then goes. */
const OVER_MS = 6000;
/** A quiet line on the bar is said once, for this long. */
const NOTE_MS = 6000;
/** The bar is back within this long of the app being hidden, or the work pauses. */
const BACK_MS = 1000;
/** "<id>.<key>", as the hub makes them. */
const WORK_KEY = /^[A-Za-z0-9_-]{1,100}\.[A-Za-z0-9_-]{8,200}$/;
const MODES = new Set([...MAC_MODES, "own"]);

const no = (code, error) => ({ ok: false, code, error });
const OVER = no("over", "Your person ended the work on their Mac.");
const PAUSED = no("paused", "They paused it, so nothing more happens on their Mac until they carry on. Don't try another way.");
const CHANGED = no("changed", "What they share changed while this was under way, so it was dropped. Look again before doing anything more.");
const WITHDRAWN = no("withdrawn", "You were stopped, so that step was called off.");
const POINTING = no("pointing", "They're pointing at something right now, so nothing is done in their apps. Wait for what they say.");
/** What an agent may still do while they point: none of it touches their apps. */
const SIGHT = new Set(["see", "mark", "clear"]);
const BAD = no("bad", "Bubble AI doesn't know that step.");

/**
 * @param {{
 *   hands: any, see: any, marks: any, layer: any, signs: any, shared: any, acting: any, bar: any, asking: any, picker: any,
 *   surfaces: any, yielding: any, others: any, sound: any,
 *   send: { state: (now: object | null) => void, over: (o: object) => void, command: (c: object) => void },
 *   desktop: { hideMain: () => boolean, showMain: () => void, openChat: (who: object) => void, openPane: (name: string) => void, changed: () => void },
 *   log?: (line: string) => void, now?: () => number,
 * }} d
 */
function createSession({ hands, see, marks, layer, signs, shared, acting, bar, asking, picker, surfaces, yielding, others, sound, send, desktop, log = () => {}, now = Date.now }) {
  /**
   * `epoch` moves on whenever answers still on their way stop counting.
   * @type {any}
   */
  let session = null;
  let ids = 0;
  /** moves on at every end: a choice or a yes asked for before it no longer counts */
  let turn = 0;
  let stoppedAt = -Infinity;
  /** what our page last said the call looks like */
  let page = null;
  /** the agent's questions that are up, in the app's own window */
  let questions = 0;
  /** macOS's own dialogs that are up: what they ask isn't the agent's to see drawn on */
  let dialogs = 0;
  let overTimer = null;
  let noteTimer = null;
  let unhidden = null;
  /** they're pointing at something, under a still picture of their screen */
  let pointed = false;
  let published = "null";
  const endings = new Set();
  /** the agent's steps not answered yet, by the hub's name for each */
  const steps = new Map();

  const agentOf = (s) => {
    const { color, color2 } = words(page);
    return { name: s.agentName, color, color2 };
  };
  const watching = (s) => !!s && !s.paused && s.mode !== "own" && s.surface.kind !== "none";
  const acts = (s) => !!s && !s.paused && s.mode === "together";
  const how = (s) => (s.kind === "work" ? "Work together" : s.voice ? "Live session" : "Share my screen");
  const note = (s, kind, what, app = "") => others.privacy.note({ agent: s.agentName, kind, app, what, how: how(s) });
  /** Each on its own: one part that fails mustn't leave the others seeing, drawing or running. */
  const attempt = (...steps) => {
    for (const step of steps) {
      try {
        step();
      } catch (e) {
        log(`work: ${e.message}`);
      }
    }
  };

  // --- what's shown ---------------------------------------------------------------------------
  /** The bar's "Share sound" row: only in a live session with something shared. */
  function soundRow(s) {
    if (s.kind !== "live" || s.surface.kind === "none") return null;
    const why = sound.why();
    // on, and a browser is left out: the row keeps saying so, the bar only once (soundChanged)
    return { on: sound.isOn(), why: why?.why ?? sound.note(), fix: !!why?.fix, blocked: !!why && !why.again };
  }
  function barState(s) {
    const waiting = marks.waiting();
    const seen = watching(s);
    const said = words(page);
    // a call can also be started from the bar of a screen shared without one
    const voice = s.voice || said.voice;
    return {
      ...said,
      name: s.agentName,
      voice,
      face: face(page, { needs: questions > 0, working: !s.paused && acting.up(), watching: seen, paused: s.paused, own: s.mode === "own", voice }),
      mode: s.mode,
      paused: s.paused,
      using: s.paused ? "" : s.using,
      sees: seen ? placeName(s.surface) : null,
      sound: soundRow(s),
      // the sign for as long as the sound can be heard; "and hear" only while an app is
      ear: sound.isOn() && !s.paused,
      hears: sound.hears(),
      step: waiting?.step ?? null,
      next: !!waiting?.next,
      places: s.kind === "live" ? places({ ...s, apps: [...s.apps.values()] }) : [],
      note: s.note,
      over: false,
    };
  }
  /** Our pages hear of every change; an older page's work isn't told. */
  function publish() {
    const state = liveNow(session);
    const text = JSON.stringify(state);
    if (text === published) return;
    published = text;
    send.state(state);
  }
  function tell() {
    if (!session) return;
    if (bar.isOpen()) bar.tell(barState(session));
    publish();
  }
  const signal = () => others.companion.setSignal({ watching: watching(session), acting: acts(session), sessionPaused: !!session?.paused });
  /** After any change: the menu bar, the bubble's signs and the bar. */
  function moved() {
    desktop.changed();
    signal();
    tell();
  }
  /** One quiet line on the bar. */
  function say(s, text) {
    clearTimeout(noteTimer);
    s.note = shown(text, 200);
    if (s.note)
      noteTimer = setTimeout(() => {
        if (session !== s) return;
        s.note = "";
        tell();
      }, NOTE_MS);
  }

  // --- beginning and ending -------------------------------------------------------------------
  /** `choice`: what to share ({ surface, bundle }); an older page's work ("work") shares nothing. */
  function begin({ kind, agentId = null, agentName, channelId = null, mention = false, voice = true, choice = null }) {
    end();
    clearTimeout(overTimer);
    const name = shown(agentName, 40) || "Your agent";
    let work = null;
    if (kind === "work") {
      work = hands.start({ agentName: name })?.id ?? null;
      if (work === null) return null;
    }
    const s = (session = {
      kind, id: ++ids, agentId, agentName: name, channelId, mention, voice, mode: kind === "work" ? "together" : "watch", paused: false,
      surface: { kind: "none" }, bundle: null, last: null, hands: work, work: null, epoch: 0, chosen: 0, choosing: 0, using: "", note: "", apps: new Map(), used: [], hid: false,
      // the apps whose sound has been written in the list
      listened: new Set(),
      // what the bar last said isn't heard
      unheard: "",
    });
    bar.open();
    // a call takes the screen over from Bubble AI's window; typing carries on in it
    if (voice) s.hid = desktop.hideMain();
    if (kind === "live") {
      setSurface(s, choice);
      note(s, "saw", `Shared ${placeName(s.surface)} with ${s.agentName}`, s.surface.app);
    } else note(s, "did", "Started working in apps on this Mac");
    moved();
    return s.id;
  }

  function setSurface(s, choice) {
    // another thing shared, or nothing: the sound stops with the old one, and is asked for again on the bar
    attempt(() => sound.off());
    s.listened.clear();
    s.unheard = "";
    s.surface = choice?.surface ?? { kind: "none" };
    s.bundle = choice?.bundle ?? null;
    if (s.surface.kind !== "none") s.last = choice;
    shared.set(choice, { agent: agentOf(s), paused: s.paused });
  }

  /** The bar stays a little while, saying why; there's nothing left to press but close. */
  function showOver(s, why) {
    bar.tell({ ...barState(s), face: "idle", paused: false, using: "", sees: null, sound: null, ear: false, hears: false, step: null, next: false, places: [], ask: null, note: "", over: true, line: shown(why, 300) });
    overTimer = setTimeout(closeOver, OVER_MS);
  }
  function closeOver() {
    clearTimeout(overTimer);
    if (!session) bar.close();
  }

  /**
   * Over: everything this sharing did on this Mac stops at once, and nothing still under way counts.
   * `by`: "them" when it was their own Stop, "away" when nobody they know may be there (a lock, sleep,
   * another user), else someone or something else.
   */
  function end(why, by) {
    turn++;
    picker.cancel();
    asking.cancel();
    yielding.cancel();
    const s = session;
    if (!s) return { apps: [] };
    session = null;
    const apps = [...new Set([...s.used, ...(s.hands === null ? [] : hands.stop().apps)])];
    // and the places of what they pointed at can't be marked any more
    attempt(() => sound.off(), () => see.stop(), () => marks.end(OVER), () => others.point.forget(), () => shared.set(null), () => acting.hide(), () => signs.close(), () => layer.close());
    clearTimeout(noteTimer);
    attempt(() => (why && s.kind === "live" && bar.isOpen() ? showOver(s, why) : bar.close()));
    page = null;
    // Bubble AI's window comes back where it was, but never takes the keyboard from the app they're in
    if (s.hid && by !== "away") desktop.showMain({ focus: s.hid === "focused" && by === "them" });
    send.over({ id: s.id, apps, ...(why ? { why } : {}) });
    desktop.changed();
    signal();
    publish();
    return { apps };
  }

  /** Stop, however it came. What else is pointing or recording here ends with it, shared or not. */
  function stop(why, by) {
    const done = end(why, by);
    attempt(...[...endings].map((fn) => () => fn({ theirs: by === "them" })));
    return done;
  }
  /** Their own Stop, on the bar, in the menu bar or with their keys: the call hears it too. */
  function personStop() {
    stoppedAt = now();
    const was = !!session;
    stop(undefined, "them");
    if (was) send.command({ type: "stop" });
  }

  /** The agent's question goes, when it's the one that's up. One of the app's own (work.question) isn't the agent's to take away. */
  const dropQuestion = () => { if (questions) asking.cancel(); };

  // --- pause ----------------------------------------------------------------------------------
  /** Seeing and acting both stop, and their signs with them; `why` is said on the bar. */
  function pause(why) {
    const s = session;
    if (!s) return;
    if (!s.paused) {
      s.paused = true;
      s.epoch++;
      picker.cancel();
      dropQuestion();
      yielding.cancel();
      if (s.hands !== null) hands.hold(true);
      attempt(() => sound.pause(true), () => see.pause(true), () => marks.end(PAUSED), () => shared.pause(true), () => acting.hide());
      s.using = "";
    }
    say(s, why);
    moved();
  }
  function resume() {
    const s = session;
    if (!s?.paused) return;
    s.paused = false;
    say(s, "");
    if (s.hands !== null) hands.hold(s.mode !== "together" || pointed);
    see.pause(false);
    shared.pause(false);
    sound.pause(false);
    moved();
  }

  /**
   * They began or stopped pointing at something. A still picture covers their screen meanwhile, so nothing is
   * done in their apps where they can't see it, and the bar (with its Stop) and the signs go over that picture.
   */
  function pointing(on) {
    const s = session;
    // the bar last: of windows at one level, the one raised last is on top, and nothing may cover Stop
    attempt(() => signs.raise(on), () => bar.raise(on));
    if (pointed === on) return;
    pointed = on;
    if (!s) return;
    if (on) {
      dropQuestion();
      yielding.cancel();
    }
    if (s.hands !== null) hands.hold(on || s.paused || s.mode !== "together");
  }

  /**
   * macOS hid the app, and the bar with it: it's brought back without Bubble AI's other windows, which is what
   * they wanted out of the way. If it can't be, nothing goes on unseen.
   */
  function hidden() {
    const s = session;
    if (!s || !desktop.unhide()) return;
    clearTimeout(unhidden);
    unhidden = setTimeout(() => { if (session === s && !bar.isVisible()) pause("Paused, since the bar was hidden"); }, BACK_MS);
  }

  // --- the four ways --------------------------------------------------------------------------
  /** Why it can't work in apps here, or null when it can. */
  async function cantWork() {
    if (!hands.available()) return "This Mac can't work in apps";
    const access = await hands.status();
    if (access.accessibility) return null;
    // macOS's own question, with its button to System Settings: it also puts Bubble AI in that list
    void hands.requestAccess();
    return "To work together, turn on Accessibility";
  }

  /** Only the bar's own click gets here (work.cjs); it's the one way up. */
  async function choose(mode) {
    const s = session;
    if (!s || !MODES.has(mode)) return;
    const mine = ++s.chosen;
    if (mode === s.mode) return;
    if (mode === "together") {
      const why = await cantWork();
      if (session !== s || s.chosen !== mine) return;
      if (why) {
        say(s, why);
        return tell();
      }
    }
    const from = s.mode;
    s.mode = mode;
    if (rank(mode) < rank(from)) {
      s.epoch++;
      if (from === "together" && s.hands !== null) hands.hold(true);
      dropQuestion();
      yielding.cancel();
      attempt(() => marks.end(refusal(mode)));
      if (from === "together") {
        attempt(() => acting.hide());
        s.using = "";
      }
    }
    if (mode === "own") {
      own(s);
      // the page takes it from here: it sends the agent off to its own computer
      send.command({ type: "own" });
    } else if (from === "own") void shareAgain(s);
    if (mode === "together") {
      if (s.hands === null) s.hands = hands.start({ agentName: s.agentName, agentId: s.agentId })?.id ?? null;
      if (s.hands !== null) hands.hold(s.paused || pointed);
    }
    say(s, "");
    moved();
  }

  /** On its own computer: it sees and touches nothing here any more, and the apps they allowed are forgotten. */
  function own(s) {
    picker.cancel();
    // said when it all ends, with the rest
    if (s.hands !== null) s.used.push(...hands.stop().apps);
    s.hands = null;
    s.apps.clear();
    setSurface(s, null);
    acting.hide();
    s.using = "";
  }

  /** Back from its own computer: what was shared before, if it's still there, never something else. */
  async function shareAgain(s) {
    const last = s.last;
    if (!last) return;
    const epoch = s.epoch;
    const still = await surfaces.still(last);
    if (session !== s || s.epoch !== epoch || s.mode === "own" || s.surface.kind !== "none") return;
    if (still) setSurface(s, still);
    else say(s, `${placeName(last.surface)} isn't open any more`);
    moved();
  }

  /** The bar's list: this Mac, an app they've let it into, another window, or its own computer. */
  async function place(key) {
    const s = session;
    if (!s || s.kind !== "live") return;
    if (key === "own") return choose("own");
    const mine = ++s.choosing;
    const epoch = s.epoch;
    let choice = null;
    if (key === "mac") choice = surfaces.here(bar.bounds?.());
    else if (key === "other") choice = await surfaces.pick({ agentId: s.agentId, agentName: s.agentName });
    else if (key.startsWith("app:")) choice = await surfaces.ofApp(key.slice(4));
    if (session !== s || s.choosing !== mine || s.epoch !== epoch) return;
    if (!choice) {
      if (key.startsWith("app:")) say(s, `${s.apps.get(key.slice(4))?.name ?? "That app"} has no window to show`);
      return tell();
    }
    s.epoch++;
    marks.end(CHANGED);
    // choosing something to see from its own computer is sharing again, at watch
    if (s.mode === "own") s.mode = "watch";
    setSurface(s, choice);
    surfaces.remember(s.agentId, choice);
    note(s, "saw", `Shared ${placeName(s.surface)} with ${s.agentName}`, s.surface.app);
    say(s, "");
    moved();
  }

  /** The shared window closed or turned private: nothing is shared, and nothing takes its place. */
  function lost(why) {
    const s = session;
    if (!s || s.surface.kind === "none") return;
    const name = placeName(s.surface);
    s.epoch++;
    s.last = null;
    marks.end(CHANGED);
    setSurface(s, null);
    say(s, why === "private" ? `${name} turned private, so it isn't shared any more` : why === "stopped" ? `Sharing ${name} stopped` : `${name} was closed`);
    moved();
  }

  // --- what the agent asks --------------------------------------------------------------------
  /** The apps they let it into show on the bar, with their icons as they're read. */
  function collect(s) {
    for (const { id, name } of hands.apps()) {
      if (s.apps.has(id)) continue;
      s.apps.set(id, { id, name });
      void surfaces.iconOfApp(id).then((icon) => {
        if (!icon || session !== s || !s.apps.has(id)) return;
        s.apps.set(id, { id, name, icon });
        tell();
      });
    }
  }

  function noteStep(s, op, answer) {
    const app = answer.app ?? (op === "see" || op === "mark" ? placeName(s.surface) : s.using);
    const what = stepNote(op, app, answer.window?.title);
    if (what) note(s, op === "see" || op === "look" ? "saw" : "did", what, app);
  }

  /** Why what came back can't be passed on, if it can't. */
  const dropped = (s, op, step) => (session !== s ? OVER : step?.withdrawn ? WITHDRAWN : s.paused ? PAUSED : allows(s.mode, op) ? CHANGED : refusal(s.mode));

  /**
   * One request of the agent's, judged here against the way that's on, whatever the hub thinks.
   * `requestId`: the hub's name for it, by which it may still be called off.
   */
  async function act(id, request, requestId) {
    const step = { op: request?.op };
    const known = typeof requestId === "string" && requestId.length <= 100 && !steps.has(requestId);
    if (known) steps.set(requestId, step);
    try {
      return await take(id, request, step);
    } finally {
      if (known) steps.delete(requestId);
    }
  }
  async function take(id, request, step) {
    const s = session;
    if (!s || s.id !== id) return OVER;
    const { op } = step;
    if (typeof op !== "string") return BAD;
    if (s.paused) return PAUSED;
    if (!allows(s.mode, op)) return refusal(s.mode);
    if (pointed && !SIGHT.has(op)) return POINTING;
    // a window that has turned private is let go of before anything reads it
    if (op === "see" || op === "mark") {
      await shared.check();
      if (session !== s || s.paused || step.withdrawn || !allows(s.mode, op)) return dropped(s, op, step);
    }
    const epoch = s.epoch;
    let answer;
    if (op === "see") {
      if (request.forget === true) {
        hands.forget();
        sound.forget();
      }
      answer = await see.see({ picture: request.picture === true, part: request.part, forget: request.forget === true });
    } else if (op === "mark") answer = await marks.mark(request, agentOf(s));
    else if (op === "clear") {
      marks.clear();
      answer = { ok: true };
    } else {
      if (s.hands === null) s.hands = hands.start({ agentName: s.agentName, agentId: s.agentId })?.id ?? null;
      answer = await hands.act(s.hands, request, step);
      // held for the pointing, not by them
      if (answer?.code === "paused" && !s.paused) answer = POINTING;
    }
    if (session !== s || s.epoch !== epoch || step.withdrawn) return dropped(s, op, step);
    collect(s);
    // forgetting is neither a sight nor a step
    if (answer?.ok && !(op === "see" && request.forget === true)) noteStep(s, op, answer);
    tell();
    return answer;
  }
  /**
   * The agent was stopped while this step was still waiting here (its turn, a question, their hands on that
   * window): it isn't done afterwards. Only that step goes; what's shared and allowed stays as it is.
   */
  function withdraw(id, requestId) {
    const step = steps.get(requestId);
    // heard again on a new connection: once is enough, and ending marks twice would take a newer one too
    if (!step || step.withdrawn || session?.id !== id) return;
    step.withdrawn = true;
    if (step.op === "mark") return marks.end(WITHDRAWN);
    // the one under way: the wait or the question it's at ends too
    if (!hands.withdraw(step)) return;
    yielding.cancel();
    dropQuestion();
    acting.hide();
    session.using = "";
    tell();
  }

  /** A few words about what's shared, for the message about to go to that chat; null when nothing is shared there. */
  async function glance(channelId) {
    const s = session;
    if (!s || s.kind !== "live" || channelId !== s.channelId || !watching(s)) return null;
    await shared.check();
    if (session !== s || !watching(s)) return null;
    const epoch = s.epoch;
    const text = await see.glance();
    if (session !== s || s.epoch !== epoch || !text) return null;
    note(s, "saw", `Sent a few words of what's on ${placeName(s.surface)} with your message`, s.surface.app);
    return { text };
  }
  function speaking(on) {
    if (session?.kind === "live" && watching(session)) see.speaking(on === true);
  }

  // --- the Mac's own sound ----------------------------------------------------------------------
  /** Only the bar's own click gets here: with something shared, in a live session, and never anyone else's say. */
  function share(s, on) {
    if (s.kind !== "live" || s.surface.kind === "none") return;
    s.listened.clear();
    s.unheard = "";
    if (on) sound.on(s.surface, { paused: s.paused });
    else sound.off();
    tell();
  }

  /** The sound did something by itself: what's newly heard goes in the list, and why it stopped on the bar. */
  function soundChanged() {
    const s = session;
    if (!s) return;
    const why = sound.why();
    const unheard = sound.note();
    if (!sound.isOn() && why) say(s, why.why);
    else if (unheard && unheard !== s.unheard) say(s, unheard);
    s.unheard = unheard;
    const fresh = sound.names().filter((name) => !s.listened.has(name));
    for (const name of fresh) s.listened.add(name);
    if (fresh.length) note(s, "saw", `Listened to the sound of ${named(fresh)}`, fresh.length === 1 ? fresh[0] : "");
    tell();
  }

  /** Words of what was heard are on their way to the agent. */
  function soundSent() {
    const from = sound.from();
    if (session && from.length) note(session, "saw", `Heard ${named(from)}`, from.length === 1 ? from[0] : "");
  }

  // --- the bar --------------------------------------------------------------------------------
  /** What the bar asked for (work-bar.cjs lets only these shapes through, from its own page). */
  function command(c) {
    const s = session;
    if (!s) return c.type === "stop" ? closeOver() : undefined;
    if (c.type === "stop") return personStop();
    if (c.type === "pause") return pause("");
    if (c.type === "resume") return resume();
    if (c.type === "mode") {
      if (c.mode !== "own" || s.kind === "live") return void choose(c.mode);
      // an older page's work ends there
      stoppedAt = now();
      stop();
      return send.command({ type: "own" });
    }
    if (c.type === "place") return void place(c.key);
    if (c.type === "next") return marks.next();
    // neither is any page's business
    if (c.type === "sound") return share(s, c.on);
    if (c.type === "sound-fix") {
      const pane = sound.fix();
      if (pane) desktop.openPane(pane);
      return tell();
    }
    if (c.type === "point") return void others.point.start({ channelId: s.channelId, agentId: s.agentId });
    if (c.type === "open") {
      if (s.kind === "live") desktop.openChat({ agentId: s.agentId, channelId: s.channelId });
      else {
        s.hid = false;
        desktop.showMain();
      }
    }
    send.command(c);
  }

  // --- what the other parts ask ----------------------------------------------------------------
  /** A step was done in an app (bubble-hands): the frame and the pointer go there. */
  function onStep(step) {
    if (!step) return acting.hide();
    const s = session;
    if (!s) return;
    s.using = step.app;
    acting.show(step, agentOf(s));
    tell();
  }

  /** This app's own question. Marks come down while it's up. */
  async function askPerson({ pid, bundle, ...question }) {
    const s = session, epoch = s?.epoch;
    const icon = pid ? await surfaces.iconOfPid(pid) : null;
    // stopped, paused, lowered or called off while the icon was found: nothing is asked
    if (!s || session !== s || s.epoch !== epoch || !hands.wanted()) return null;
    questions++;
    marks.hide(true);
    tell();
    try {
      return await asking.ask({ ...question, ...(icon ? { icon } : {}) });
    } finally {
      questions--;
      marks.hide(questions + dialogs > 0);
      tell();
    }
  }

  /** A dialog of macOS's, which marks would lie over, comes up: they're out of sight until what this answers is called. */
  function dialogUp() {
    dialogs++;
    marks.hide(true);
    let up = true;
    return () => {
      if (!up) return;
      up = false;
      dialogs--;
      marks.hide(questions + dialogs > 0);
    };
  }

  return {
    begin,
    end,
    stop,
    personStop,
    pause,
    act,
    withdraw,
    glance,
    speaking,
    command,
    lost,
    soundChanged,
    soundSent,
    pointing,
    hidden,
    onStep,
    askPerson,
    dialogUp,
    aim: (target) => (session ? acting.aim(target, agentOf(session)) : Promise.resolve()),
    tell,
    /** One quiet line on the bar, for what's been asked of it that it can't do. */
    remark(text) {
      if (!session) return;
      say(session, text);
      tell();
    },
    /** Our page's words for the bar (the call's). */
    words(state) {
      page = state;
      tell();
    },
    /** The main window's page: the hub's name for this work and its key, for our own pages only. */
    attach(id, work) {
      const s = session;
      if (!s || s.kind !== "live" || s.id !== id || typeof work !== "string" || !WORK_KEY.test(work)) return;
      s.work = work;
      publish();
    },
    state: () => liveNow(session),
    surface: () => session?.surface ?? { kind: "none" },
    kind: () => session?.kind ?? null,
    id: () => session?.id ?? null,
    name: () => session?.agentName ?? null,
    seeing: () => watching(session),
    turn: () => turn,
    recentlyStopped: () => now() - stoppedAt < STOPPED_MS,
    forgiveStop() {
      stoppedAt = -Infinity;
    },
    /** `fn({ theirs })` hears every ending; `theirs`: their own Stop, not a lock, sleep or a page going away. */
    onEnd(fn) {
      endings.add(fn);
      return () => void endings.delete(fn);
    },
  };
}

module.exports = { createSession, STOPPED_MS };
