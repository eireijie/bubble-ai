// The pictures a recording keeps. A step's picture is of the screen just before it, but a step is told
// after it happened (a click waits for a second one, a box until it's left), so a few recent pictures are
// kept, each stamped with when it came back, and a step takes the newest one from before its own time.
// They're taken a little after bubble-eyes says something looks different (until then the last one still
// shows it as it is), at most one a second and one at a time, never on a timer of their own but for a few more
// tries at one that couldn't be made. A private box throws away everything held, and none is taken until that
// app shows another page or window. Under Words only none are kept.

/** A moment for the screen to settle after something happens. */
const SETTLE_MS = 400;
/** At most one a second. */
const GAP_MS = 1000;
/**
 * Windows moving about, or a busy app, can keep one from being made. Nothing held shows the screen as it is then, and
 * nothing may change to ask for another, so it's tried again soon, this many times in a row. Only for what may go
 * better in a moment ("again"): a private window, say, stays one.
 */
const RETRIES = 3;
/**
 * How many are held. Past it, one of those taken while something was going on goes first: the screen
 * as it was left alone for a while (before typing began, say) is what a step is likely to need, so
 * typing for minutes doesn't push it out. Never the first few after the last step, nor the newest two.
 */
const HELD = 24;
const FIRST = 3;
const PAUSE_MS = 2000;

/** A title as compared: the helper cuts and trims one differently from step to event. */
const title = (s) => (s ?? "").trim().slice(0, 200).trimEnd();

/**
 * @param {{ take: () => Promise<Uint8Array | "again" | null>, now?: () => number, timers?: { setTimeout: typeof setTimeout, clearTimeout: typeof clearTimeout }, held?: number }} o
 *   `take`: a picture of what's recorded; "again" when it couldn't be made just now; null when there's none to have
 */
function createShots({ take, now = Date.now, timers = globalThis, held: max = HELD }) {
  /** oldest first: { bytes, at } */
  let held = [];
  let on = false, words = false;
  /** the private page or window: { app, url, title } */
  let hidden = null;
  let timer = null, busy = false, again = false, asked = -Infinity, failed = 0;
  /** moves on when what's on its way back mustn't be kept */
  let epoch = 0;

  const open = () => on && !words && !hidden;

  function cancel() {
    if (timer) timers.clearTimeout(timer);
    timer = null;
    again = false;
  }

  function want(settle = SETTLE_MS) {
    if (!open()) return;
    if (busy) {
      again = true;
      return;
    }
    if (timer) return;
    const wait = Math.max(settle, asked + GAP_MS - now());
    // at once means now: asked for before anything sent after it
    if (wait <= 0) return void shoot();
    timer = timers.setTimeout(shoot, wait);
    timer?.unref?.();
  }

  async function shoot() {
    timer = null;
    if (!open()) return;
    busy = true;
    asked = now();
    const mine = epoch;
    let bytes = null, retry = true;
    try {
      const got = await take();
      retry = got === "again";
      if (!retry) bytes = got;
    } catch {}
    busy = false;
    if (bytes && mine === epoch && open()) keep({ bytes, at: now() });
    failed = retry ? failed + 1 : 0;
    if (retry && failed <= RETRIES && open()) {
      again = false;
      timer = timers.setTimeout(shoot, SETTLE_MS);
      timer?.unref?.();
    } else if (again) {
      again = false;
      want();
    }
  }

  /** `after`: how long until the next one was taken, kept even once that one is gone. */
  function keep(shot) {
    const last = held.at(-1);
    if (last) last.after = shot.at - last.at;
    held.push(shot);
    if (held.length <= max) return;
    const middle = held.map((p, i) => ({ i, p })).slice(FIRST, -2);
    const crowded = middle.filter(({ p }) => p.after < PAUSE_MS);
    // among crowded ones the closest to its neighbours; with none, the one the shortest pause followed
    const worth = crowded.length ? ({ i }) => held[i + 1].at - held[i - 1].at : ({ p }) => p.after;
    const [out] = (crowded.length ? crowded : middle).sort((a, b) => worth(a) - worth(b));
    held.splice(out.i, 1);
  }

  /** Lets everything held go, with whatever is on its way. */
  function drop() {
    held = [];
    epoch++;
    cancel();
  }

  return {
    /** Recording starts or carries on: what was held is from before, so it goes, and one is taken at once. */
    start() {
      held = [];
      on = true;
      failed = 0;
      want(0);
    },
    /** Paused or over. What's held stays for the box's step still on its way; nothing more is taken. */
    stop() {
      on = false;
      epoch++;
      cancel();
    },
    want() {
      failed = 0;
      want();
    },
    /** The newest from before `at`, or null. */
    before: (at) => held.findLast((p) => p.at < at) ?? null,
    /** No later step is from before `at`, so what only an earlier one could use goes. */
    past(at) {
      const i = held.findLastIndex((p) => p.at < at);
      if (i > 0) held.splice(0, i);
    },
    /** Something private was filled in on `page` ({ app, url, title }). */
    secret(page) {
      drop();
      hidden = page;
    },
    /** What an app shows now: the private page is behind them once that app shows another. */
    shows(page) {
      if (!hidden?.app || page.app !== hidden.app) return;
      // by address where both have one, else by the window's title
      const moved = hidden.url && page.url ? page.url !== hidden.url : page.title !== undefined && title(page.title) !== title(hidden.title);
      if (!moved) return;
      hidden = null;
      want();
    },
    hidden: () => !!hidden,
    /** Words only: nothing is held, taken or on its way. */
    wordsOnly(value) {
      if (value === words) return;
      words = value;
      if (value) drop();
      else want(0);
    },
    /** Over. */
    clear() {
      drop();
      hidden = null;
      on = false;
    },
  };
}

module.exports = { createShots, SETTLE_MS, GAP_MS, HELD };
