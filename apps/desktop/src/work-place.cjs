// The numbers of the last few sees, and finding one of them again (or a place in a see's picture) where it
// is now: the window may have moved, grown, scrolled or turned into something else since. When that can't
// be told for sure, it's "stale" and the agent looks again.
const { findAgain } = require("./work-find.cjs");
const { center, inside, move, sameSize, cleanPart, fromPart } = require("./work-screen.cjs");
const { allPrivate, HIDDEN } = require("./work-read.cjs");

/** Above any number of bubble-hands' looks, so a see's number copied into a press is only ever "stale". */
const FIRST_SEE = 1000;
/** Sees whose numbers can still be marked. */
const KEPT = 6;

const refused = (code, error) => ({ ok: false, code, error });
const stale = (why = "What that see numbered has changed or was forgotten. See again.") => ({ no: refused("stale", why) });

function createPlaces({ eyes }) {
  let count = FIRST_SEE;
  const kept = [];
  const flying = new Map();

  /** The same question asked again while it's being answered gets that answer. */
  function once(key, ask) {
    let job = flying.get(key);
    if (!job) {
      job = Promise.resolve(ask()).finally(() => { if (flying.get(key) === job) flying.delete(key); });
      flying.set(key, job);
    }
    return job;
  }

  /**
   * Keeps what finds each number again, and each window as it was. `shown` is what the see's picture (or
   * words) covers, in screen points. Returns the see's number.
   */
  function remember(surface, read, shown, items) {
    const areas = new Map(read.sections.map((s) => [s.window.id, s.area]));
    const windows = new Map(read.windows.map((w) => {
      const area = areas.get(w.id);
      // the part of it that was read, from its corner; null for all of it
      const scope = area && area !== w.frame ? move(area, -w.frame.x, -w.frame.y) : null;
      return [w.id, { id: w.id, title: w.title, frame: w.frame, scope }];
    }));
    kept.push({ n: ++count, surface, shown, windows, items });
    if (kept.length > KEPT) kept.shift();
    return count;
  }

  async function thing(t, record, n, windows) {
    const item = record.items.get(n);
    if (!item) return stale(`There's no ${Number.isInteger(n) ? n : "such number"} in see ${record.n}. See again.`);
    const was = record.windows.get(item.windowId);
    const is = windows.find((w) => w.id === item.windowId);
    if (!is) return stale();
    if (is.private) return { no: HIDDEN };
    if (item.window) return { rect: is.frame, windowId: is.id, frame: is.frame, role: "window", name: is.name };
    const area = !was.scope ? is.frame : sameSize(is.frame, was.frame) ? move(was.scope, is.frame.x, is.frame.y) : null;
    if (!area) return stale();
    const got = await t.after(once(`region ${is.id} ${area.x} ${area.y} ${area.width} ${area.height}`, () => eyes.region(area, { window: is.id })));
    if (allPrivate(got)) return { no: HIDDEN };
    if (!got.ok) return { no: got };
    const found = findAgain(item, got.elements.filter((e) => !e.secret), { retitled: is.title !== was.title });
    return found ? { rect: found.frame, windowId: is.id, frame: is.frame, role: found.role, name: found.name } : stale();
  }

  function spot(record, part, windows) {
    const wanted = cleanPart(part);
    if (!wanted) return { no: refused("bad", "That isn't a place in the picture: give x, y, width and height from 0 to 1.") };
    const rect = fromPart(record.shown, wanted);
    // the window it's on: the one shared, or on a whole screen the frontmost under its middle
    const was = record.surface.kind === "window" ? record.windows.get(record.surface.id) : [...record.windows.values()].find((w) => inside(w.frame, center(rect)));
    if (!was) return { rect, windowId: null };
    const is = windows.find((w) => w.id === was.id);
    if (!is) return stale();
    if (is.private) return { no: HIDDEN };
    // another size or title: the picture may show something else there now
    if (!sameSize(is.frame, was.frame) || is.title !== was.title) return stale();
    return { rect: move(rect, is.frame.x - was.frame.x, is.frame.y - was.frame.y), windowId: is.id, frame: is.frame };
  }

  return {
    remember,
    /** `{see, n}` or `{see, part}`, as `t` (the see's turn) finds it now: `{rect, windowId, frame?}` or `{ no }`. */
    async find(t, at) {
      const record = kept.find((r) => r.n === at?.see);
      if (!record) return stale();
      const list = await t.after(once("windows", () => eyes.windows()));
      if (!list.ok) return { no: list };
      return at.part ? spot(record, at.part, list.windows) : thing(t, record, at.n, list.windows);
    },
    drop() {
      kept.length = 0;
      flying.clear();
    },
  };
}

module.exports = { createPlaces, stale };
