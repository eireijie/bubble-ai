// The marks an agent draws to show where to click: kept where their things are, out of sight while something
// is over them, taken down when those things go, and, for one that waits, answered once they've done it.
// work-targets.cjs says where each may be drawn, work-wait.cjs what ends a wait; the layer
// (work-marks-layer.cjs) draws.
const { createFollow } = require("./work-follow.cjs");
const { cutTo } = require("./work-plain.cjs");
const { cleanRequest } = require("./work-request.cjs");
const { isRect } = require("./work-screen.cjs");
const { createTargets } = require("./work-targets.cjs");
const { createWait } = require("./work-wait.cjs");

/** Marks nobody waits on go by themselves. */
const GOES_MS = 2 * 60_000;
/** Covered or private without an event saying so: checked this often while any are drawn. */
const TICK_MS = 1000;
/** After events, one look for all of them. */
const SOON_MS = 150;
/** With nothing shared nothing says what changed, so everything is looked at this often even while they're away. */
const IDLE_MS = 5000;

const refused = (code, error) => ({ ok: false, code, error });
const keyOf = (s) => (s ? `${s.kind}:${s.id}` : "");

function createMarks({ eyes = null, screen = null, layer = null, place, thing, pick, shared, keepOut = () => [], now = Date.now, log = () => {}, changed = () => {} }) {
  const targets = createTargets({ eyes, screen, place, thing, pick, shared, keepOut });
  const follow = createFollow({ targets, keepOut });
  /** what's up: { agent, step, marks, wait, answer, expiry } */
  let current = null;
  /** requests, counted, so one found late never replaces a newer one or comes back after it all ended */
  let asked = 0;
  let committed = 0;
  let ended = { upTo: 0, answer: null };
  let hidden = false;
  let tick = null;
  let soon = null;
  let fresh = false;
  let refreshing = false;
  let drawn = "";
  /** the windows eyes was last told to hear the wheel over */
  let followed = "[]";
  /** when everything was last looked at */
  let lookedAt = 0;
  let told = JSON.stringify({ step: null, next: false });

  const live = (up) => up.marks.filter((m) => !m.gone);
  const waiting = () => ({ step: current?.step ?? null, next: !!current?.wait });
  function notify() {
    const state = JSON.stringify(waiting());
    if (state === told) return;
    told = state;
    changed();
  }

  /** Draws what may be drawn now, when that's another picture than what's there. */
  function draw() {
    const marks = !current || hidden ? [] : live(current).filter((m) => !m.to.held && !m.from?.held)
      .map((m) => ({ id: m.id, kind: m.kind, rect: m.to.rect, ...(m.from ? { from: m.from.rect } : {}), ...(m.label ? { label: m.label } : {}) }));
    const next = marks.length ? JSON.stringify([current.agent, current.step, marks]) : "";
    if (next === drawn) return;
    drawn = next;
    if (marks.length) layer.draw({ agent: current.agent, step: current.step, marks });
    else layer.clear();
  }

  /**
   * The wheel is heard only over windows with a mark on something picked, and not at all when there's none. While a
   * question hides them, only for the ones that couldn't be found again after.
   */
  function follows() {
    const targets = current ? live(current).flatMap((m) => [m.to, m.from]) : [];
    const ids = [...new Set(targets.filter((t) => t?.pick && t.windowId != null && (!hidden || t.loose)).map((t) => t.windowId))].sort((a, b) => a - b);
    const next = JSON.stringify(ids);
    if (next === followed) return;
    followed = next;
    void eyes.follow(ids);
  }

  /** The once-a-second check. With nothing shared eyes watches nothing: what they did since the last look, or time, says to look. */
  async function check() {
    if (soon) return;
    if (shared()?.kind === "none") {
      const since = now() - lookedAt;
      const person = since < IDLE_MS ? await eyes.person() : null;
      if (!person || (person.ok && person.idle * 1000 < since)) fresh = true;
    }
    await refresh();
  }

  /** The once-a-second check runs only while something is up to check. */
  function ticking() {
    follows();
    const on = !!current && !hidden && live(current).length > 0;
    if (on) tick ||= setInterval(() => void check(), TICK_MS);
    else {
      clearInterval(tick);
      clearTimeout(soon);
      tick = soon = null;
    }
  }

  function takeDown() {
    clearTimeout(current?.expiry);
    current = null;
    draw();
    ticking();
    notify();
  }

  /** After marks went: nothing left and nobody waiting means it's over. */
  function after() {
    draw();
    ticking();
    if (current && !current.wait && !live(current).length) takeDown();
    else notify();
  }

  /** `full`: what's there may have changed, so everything is looked up again, not just moved along. */
  function look(full, delay = SOON_MS) {
    fresh ||= full;
    if (!current || !live(current).length || hidden || soon || refreshing) return;
    soon = setTimeout(() => {
      soon = null;
      void refresh();
    }, delay);
  }

  async function refresh() {
    const up = current;
    if (!up || hidden || refreshing) return;
    const full = fresh;
    fresh = false;
    if (full) lookedAt = now();
    refreshing = true;
    let missed = false;
    try {
      missed = !(await update(up, full));
    } catch (e) {
      log(`work: marks: ${e.message}`);
    } finally {
      refreshing = false;
    }
    // what's still moving is looked at again soon
    const moving = !!current && live(current).some((m) => [m.to, m.from].some((t) => t?.settling && !t.away && !t.missed));
    if (fresh) look(true);
    else {
      // the helper was busy: the next check looks again
      fresh = missed && full;
      if (moving) look(false);
    }
  }

  /** False when something couldn't be looked at. */
  async function update(up, full) {
    const list = await eyes.windows();
    if (current !== up || hidden) return true;
    if (!list.ok) return false;
    let looked = true;
    for (const m of live(up)) {
      const version = m.version;
      const to = await follow.again(m.at, m.to, list.windows, full);
      const from = to && m.from ? await follow.again(m.fromAt, m.from, list.windows, full) : null;
      if (current !== up || hidden) return true;
      // its window moved while it was looked up: once more
      if (m.version !== version) fresh = true;
      else if (!to || (m.from && !from)) m.gone = true;
      else {
        looked &&= !to.missed && !from?.missed;
        Object.assign(m, { to, from });
      }
    }
    after();
    return looked;
  }

  /** One window moved: what's on it comes along at once, and the rest is checked soon. */
  function moved(e) {
    if (!current || hidden || !isRect(e?.frame)) return;
    const surface = shared();
    const screenBounds = surface?.kind === "display" ? screen.getAllDisplays().find((d) => String(d.id) === surface.id)?.bounds : null;
    const { slid, resized } = follow.moved(live(current), e, screenBounds ?? e.frame);
    if (slid) draw();
    if (slid || resized) look(resized);
  }

  /** Their wheel turned over a window with a mark on something picked: it goes out of sight, and is looked for again. */
  function scrolled(e) {
    if (!current) return;
    let any = false;
    for (const m of live(current)) {
      for (const target of [m.to, m.from]) {
        if (!target?.pick || target.windowId !== e.window) continue;
        // nothing in there tells where it went: not to be drawn where it only may be
        if (target.loose) m.gone = true;
        else follow.scrolled(target);
        m.version++;
        any = true;
      }
    }
    if (!any) return;
    after();
    look(true);
  }

  function gone(e) {
    if (!current || !e) return;
    for (const m of live(current)) if (e.window === undefined || [m.to, m.from].some((t) => t?.windowId === e.window)) m.gone = true;
    current.wait?.change(null);
    after();
  }

  /** Whether what they clicked is a thing that's marked, by its name: of two that differ, either. */
  const onMark = (on) => !!on?.name && live(current).some((m) => [m.to, m.kind === "differ" ? m.from : null].some((t) => t?.named?.name === on.name && t.named.role === on.role));

  /** Something on what's shared changed. `key` names the thing, when it's known. */
  function saw(e, key = null) {
    if (!current || hidden) return;
    look(true);
    if (!e?.private) void current.wait?.change(key);
  }

  /** Once the app is up (Electron has no screen before): the layer makes its windows anew when a screen changes, so what's up is drawn again. */
  function ready() {
    for (const change of ["display-added", "display-removed", "display-metrics-changed"]) screen?.on?.(change, () => {
      drawn = "";
      look(true);
    });
  }

  for (const [event, handler] of Object.entries({
    changed: (e) => saw(e, e?.on ? `${e.window?.id}|${e.on.role}|${e.on.name}` : null),
    window: saw,
    front: saw,
    restarted: () => look(true),
    pressed: (e) => { if (!hidden) current?.wait?.pressed(onMark(e?.on)); },
    moved,
    scrolled,
    gone,
  })) eyes?.on?.(event, handler);

  function wait(up) {
    return new Promise((resolve) => {
      up.answer = resolve;
      up.wait = createWait({
        eyes,
        now,
        done(answer) {
          up.wait = null;
          up.answer(answer);
          if (current !== up) return;
          // the marks stay, so the pointer goes on from them to what's marked next
          up.expiry = setTimeout(takeDown, GOES_MS);
          after();
        },
      });
      notify();
    });
  }

  /** Replaces what's up. All of the marks, or none: one that can't be drawn refuses the lot. */
  async function mark(request, agent) {
    const spec = cleanRequest(request);
    if (!spec) return refused("bad", "Those aren't marks Bubble AI can draw.");
    if (!layer || !eyes?.available?.()) return refused("none", "Bubble AI can't draw on this computer's screen.");
    const surface = shared();
    if (!surface) return refused("nothing", "Nothing on their screen is shared to draw on.");
    const mine = ++asked;
    let marks;
    try {
      marks = await targets.findAll(spec.marks);
    } catch (e) {
      log(`work: marks: ${e.message}`);
      return refused("failed", "Something went wrong on this Mac. Try again.");
    }
    if (mine <= ended.upTo) return ended.answer;
    if (mine < committed) return refused("replaced", "A newer mark replaced this one.");
    if (keyOf(shared()) !== keyOf(surface)) return refused("changed", "What they share changed meanwhile. See again.");
    const bad = marks.findIndex((m) => m.no);
    if (bad >= 0) return refused(marks[bad].no.code, cutTo(`Mark ${bad + 1} (${marks[bad].kind}): ${marks[bad].no.error} Nothing was drawn.`, 1500));

    committed = mine;
    lookedAt = now();
    const was = current;
    const up = { agent, step: spec.step, marks: marks.map((m, i) => ({ ...m, id: `${mine}.${i}` })), wait: null, answer: null, expiry: null };
    current = up;
    clearTimeout(was?.expiry);
    was?.wait?.finish(refused("replaced", "A newer mark replaced this one."));
    draw();
    ticking();
    // kinds only a newer app knows were left out: the agent says those in words
    const left = spec.skipped ? { skipped: spec.skipped } : {};
    if (spec.wait) return wait(up).then((answer) => (answer.ok ? { ...answer, ...left } : answer));
    up.expiry = setTimeout(takeDown, GOES_MS);
    notify();
    return { ok: true, ...left };
  }

  /** Takes everything down; a wait, and whatever is still being found, ends with `answer`. */
  function end(answer = refused("over", "The marks were taken down.")) {
    ended = { upTo: asked, answer };
    const was = current;
    takeDown();
    was?.wait?.finish(answer);
  }

  return {
    ready,
    mark,
    clear: () => end(refused("cleared", "The marks were taken down.")),
    end,
    /** They pressed Next on the bar. */
    next: () => current?.wait?.finish({ ok: true, after: "next" }),
    /** A question is up: nothing is drawn over it. Afterwards, what's still true comes back. */
    hide(on) {
      if (hidden === !!on) return;
      hidden = !!on;
      if (hidden) draw();
      else look(true, 0);
      ticking();
    },
    waiting,
  };
}

module.exports = { createMarks };
