// What an agent sees of what its person shares: one window or one whole screen, read by bubble-eyes and
// nothing else, so only what's shared is ever in an answer. It keeps the numbers of the last few answers,
// so a mark can find a numbered thing again, and makes the few words that go with a message
// (work-glance.cjs). Sharing something else, pausing, forgetting or stopping drops all of it, and whatever
// is still on its way. While they share the Mac's sound too, the words of it go with both (sound.cjs).
const { createGlance } = require("./work-glance.cjs");
const { listed, sayings } = require("./work-lines.cjs");
const { clean, cutTo } = require("./work-plain.cjs");
const { createPlaces, stale } = require("./work-place.cjs");
const { pointedAt, inParticular, selectedOn } = require("./work-pointer.cjs");
const { readOne, readWindow, readDisplay, photo, PRIVATE, HIDDEN, GONE } = require("./work-read.cjs");
const { inside, intersect, coveredShare, inFront, cleanPart } = require("./work-screen.cjs");

const MAX_WORDS = 12_000;
/** What a window says, for a glance: this many of its texts, this long at most. */
const SAYS = 10, SAYS_LONG = 80;
/** A look waits no longer than this for them: a message goes soon (work-glance.cjs), and the rest of it matters more. */
const SAYS_MS = 150;
/** The same for the words of their Mac's sound, and which of them a message takes: the last few of the past minute. */
const SOUND_MS = 350, SOUND_LINES = 3, SOUND_S = 60;
/** What's shared changed while something was waited for. */
const STALE = Symbol("stale");

const refused = (code, error) => ({ ok: false, code, error });
/** `job`'s answer if it comes within `ms`, else null: whatever it finds, or fails with, after that is dropped. */
function inTime(job, ms) {
  let timer;
  return Promise.race([job, new Promise((resolve) => (timer = setTimeout(resolve, ms, null)))]).finally(() => clearTimeout(timer));
}
const surfaceOf = (s) => ((s?.kind === "window" && Number.isInteger(s.id)) || (s?.kind === "display" && typeof s.id === "string" && s.id) ? s : null);
const keyOf = (s) => (s ? `${s.kind}:${s.id}` : "");

/** Windows whose doings aren't told: private ones, and on a shared screen those nothing of which shows. */
const hiddenNow = (windows, display, displays) =>
  new Set(windows.filter((w) => w.private || (display && (!intersect(w.frame, display.bounds) || coveredShare(w.frame, inFront(windows, w, displays)) > 0.95))).map((w) => w.id));

/**
 * `screen`: Electron's. `own()`: where Bubble AI's own windows are showing, so they're never taken for theirs.
 * `sound`: the Mac's own sound (sound.cjs); `onSound()`: words of it went into an answer or a message.
 */
function createSee({ eyes = null, screen = null, wordsOnly = () => false, own = () => [], timeline = null, sound = null, onSound = () => {}, now = Date.now, log = () => {} }) {
  let surface = null;
  let agentName = "";
  let paused = false;
  let generation = 0;
  const places = createPlaces({ eyes });

  const available = () => !!eyes?.available?.();
  const displays = () => screen?.getAllDisplays?.() ?? [];
  const screenNamed = (id) => displays().find((d) => String(d.id) === id) ?? null;
  const onOwn = (p) => (own() ?? []).some((r) => r && inside(r, p));
  const glance = createGlance({ read: look, bare, lately: (skip) => timeline?.lately(skip) ?? [], heard: heardLately, onSound, open: () => available() && !paused && !!surface, now, log });

  async function heardLately() {
    if (!sound?.isOn()) return [];
    const said = (await inTime(sound.heard(), SOUND_MS)) ?? [];
    return said.filter((l) => l.ago <= SOUND_S).slice(-SOUND_LINES);
  }

  /** Forgets all that was seen: numbers, glance, timeline, and whatever is still on its way. */
  function drop() {
    generation++;
    places.drop();
    glance.reset();
    timeline?.clear();
  }

  /** Work on what's shared now. `after(job)` waits for an answer, and throws it away if that changed. */
  function turn() {
    const mine = generation;
    return {
      surface,
      async after(job) {
        const value = await job;
        if (mine !== generation) throw STALE;
        return value;
      },
    };
  }

  function closed() {
    if (!available()) return refused("none", "Bubble AI can't see this computer's screen.");
    if (paused) return refused("paused", "They paused it: nothing on their screen is seen until they resume.");
    if (!surface) return refused("nothing", "Nothing on their screen is shared now.");
    return null;
  }

  async function see({ picture, part, forget } = {}) {
    if (forget === true) {
      drop();
      return { ok: true };
    }
    const no = closed();
    if (no) return no;
    const wanted = part === undefined ? null : cleanPart(part);
    if (part !== undefined && !wanted) return refused("bad", "That isn't a part of what they share: give x, y, width and height from 0 to 1.");
    try {
      return await seen(turn(), wanted, picture === true);
    } catch (e) {
      if (e === STALE) return closed() ?? refused("changed", "What they share changed while it was read, so nothing of it is given. See again.");
      if (e === PRIVATE) return HIDDEN;
      log(`work: see: ${e.message}`);
      return refused("failed", "Something went wrong reading their screen. Try again.");
    }
  }

  async function seen(t, part, picture) {
    const { kind, id } = t.surface;
    const whole = kind === "display";
    const display = whole ? screenNamed(id) : null;
    if (whole && !display) return refused("gone", "The screen they shared isn't there any more.");
    const read = whole ? await readDisplay(t, eyes, display.bounds, part, displays()) : await readWindow(t, eyes, id, part, displays());
    if (read.refusal) return read.refusal;
    const shot = { [whole ? "display" : "window"]: id, ...(part ? { part } : {}) };
    const pictured = picture ? await photo(t, eyes, shot, wordsOnly) : {};
    const point = screen?.getCursorScreenPoint?.();
    const hit = point && !onOwn(point) ? await t.after(eyes.at(point)) : null;
    // the last word on what may be told: a window may have gone or turned private while it was read
    const list = await t.after(eyes.windows());
    if (!list.ok) return list;
    const open = new Map(list.windows.filter((w) => !w.private).map((w) => [w.id, w]));
    const sections = read.sections.filter((s) => open.has(s.window.id));
    if (!whole && !sections.length) return list.windows.some((w) => w.id === id) ? HIDDEN : GONE;

    // turned private while a picture was made: it may show what's private now
    const turned = list.windows.some((w) => w.private && !read.windows.some((r) => r.id === w.id && r.private));
    const { elements, items, cut } = listed(sections, whole);
    const number = places.remember(t.surface, read, pictured.rect ?? read.area, items);
    const thing = hit && pointedAt({ surface: t.surface, display, point, hit, windows: list.windows, displays: displays() });
    if (thing && inParticular(thing)) glance.seen(thing);
    const words = whole ? sections.filter((s) => s.words).map((s) => `${clean(s.window.name, 80)}:\n${s.words}`).join("\n") : sections[0].words;
    const lately = timeline?.lately(hiddenNow(list.windows, display, displays())) ?? [];
    const target = whole ? null : open.get(id);
    const title = target && [cutTo(target.title ?? "", 250), sections[0].covered ? "(partly covered by another window)" : ""].filter(Boolean).join(" ");
    // asked for last: it looks again itself, so only what may still be heard is in it
    const heard = sound?.isOn() ? await t.after(sound.heard()) : null;
    if (heard?.length) onSound();
    return {
      ok: true,
      see: number,
      ...(target ? { app: cutTo(target.name ?? "", 200), window: { title } } : {}),
      ...(elements.length ? { elements } : {}),
      ...(cut || read.cut ? { cut: true } : {}),
      ...(words ? { words: cutTo(words, MAX_WORDS) } : {}),
      ...(lately.length ? { lately } : {}),
      // there and empty: their sound is shared, and nothing was said
      ...(heard ? { heard } : {}),
      ...(thing ? { cursor: { role: cutTo(thing.role, 60), name: cutTo(thing.name, 300), ...(thing.app ? { app: cutTo(thing.app, 200) } : {}) } } : {}),
      ...(pictured.image && !turned && !wordsOnly() ? { image: pictured.image } : {}),
      ...(wordsOnly() ? { wordsOnly: true } : {}),
    };
  }

  /** Where a number, or a place in the picture, of an earlier see is now. */
  async function place(at) {
    const no = closed();
    if (no) return { no };
    try {
      return await places.find(turn(), at);
    } catch (e) {
      if (e === STALE) return stale();
      log(`work: see: ${e.message}`);
      return { no: refused("failed", "Something went wrong on this Mac. Try again.") };
    }
  }

  /**
   * A few words of the window they share (or, on a whole screen, of the one `under` their pointer, else the one in
   * front), for a message sent with the pointer on nothing there: "what is this?" typed in a chat is about that
   * window. Not from a picture: too slow.
   */
  async function saying(t, windows, display, under) {
    const meant = display
      ? (w) => (under ? w.id === under.windowId : !w.private && w.layer === 0) && intersect(w.frame, display.bounds)
      : (w) => w.id === t.surface.id;
    const window = windows.find(meant);
    if (!window) return null;
    const read = await readOne(t, eyes, window, display ? intersect(window.frame, display.bounds) : window.frame, inFront(windows, window, displays()), () => false);
    const words = sayings(read.shown, window.title, SAYS, SAYS_LONG);
    return words.length ? { app: window.name ?? "", title: window.title ?? "", words } : null;
  }

  /** One look for the glance. Two questions side by side, never more. */
  async function look() {
    if (!surface || paused) return null;
    const t = turn();
    try {
      const display = t.surface.kind === "display" ? screenNamed(t.surface.id) : null;
      const point = screen?.getCursorScreenPoint?.();
      const mine = !!point && onOwn(point);
      // eyes.at looks under Bubble AI's own windows: on one of them, what's there isn't what they mean
      const [hit, answer] = await t.after(Promise.all([point && !mine ? eyes.at(point) : null, eyes.text()]));
      const list = await t.after(eyes.windows());
      if (!list.ok) return null;
      const shared = t.surface.kind === "window" ? list.windows.find((w) => w.id === t.surface.id) : null;
      if (t.surface.kind === "window" ? !shared || shared.private : !display) return { at: now(), blocked: true };
      const at = hit && pointedAt({ surface: t.surface, display, point, hit, windows: list.windows, displays: displays() });
      const thing = at && inParticular(at) ? at : null;
      // on a whole screen, an empty part of a window still says which one they mean
      const under = display && !thing ? at : null;
      const selection = selectedOn({ surface: t.surface, display, answer, windows: list.windows });
      const says = thing || selection ? null : await inTime(saying(t, list.windows, display, under), SAYS_MS);
      return { at: now(), whole: !!display, app: shared?.name ?? "", title: shared?.title ?? "", own: mine, thing, under, selection, says, skip: hiddenNow(list.windows, display, displays()) };
    } catch (e) {
      if (e === STALE) return null;
      if (e === PRIVATE) return { at: now(), blocked: true };
      throw e;
    }
  }

  /** What's known without looking: only what they chose to share. */
  function bare() {
    const win = surface?.kind === "window";
    return { at: now(), whole: !win, app: win ? surface.app : "", title: win ? surface.name ?? "" : "", own: false, thing: null, selection: "" };
  }

  return {
    /** What's shared now. Something else, or another agent, starts from nothing. */
    share(next, { agent } = {}) {
      const to = surfaceOf(next);
      const who = String(agent?.name ?? "");
      const same = keyOf(to) === keyOf(surface) && who === agentName;
      surface = to;
      agentName = who;
      if (!same) drop();
      timeline?.share(to);
    },
    see,
    place,
    glance: () => glance.glance(),
    speaking: (on) => glance.speaking(!!on),
    forget: drop,
    pause(on) {
      paused = !!on;
      if (paused) drop();
      timeline?.pause(paused);
    },
    stop() {
      surface = null;
      agentName = "";
      paused = false;
      drop();
      timeline?.pause(false);
      timeline?.share(null);
    },
  };
}

module.exports = { createSee };
