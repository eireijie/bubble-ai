// Keeping a mark with its thing: moved along with its window, or looked up again when that may not be
// enough, and out of sight while something is over it, or while it's scrolled away or still moving.
// `target`: work-targets.cjs's.
const { move, sameSize, sameRect, intersect, grow } = require("./work-screen.cjs");
const { AROUND } = require("./work-targets.cjs");

/** Not an answer about the thing, so the mark stays as it was until there is one. */
const TRANSIENT = new Set(["failed", "busy", "newer"]);
/** Reasons a mark isn't drawn for now: it comes back when they pass. */
const HELD = new Set(["covered", "system", "keep-out"]);
/** A picked thing that moved is looked for this many times to find it at rest: then its mark goes. */
const LOOKS = 10;

/** Where a target is in its window, so that a window which only moved has changed nothing. */
const inWindow = (t) => (t.frame ? move(t.raw, -t.frame.x, -t.frame.y) : t.raw);

/**
 * A picked thing somewhere else in its window than at the last look (or scrolled since) is out of sight until two
 * looks in a row find it at one place (`settling.seen`), so a mark never chases a list that's still moving.
 */
function settle(was, now) {
  const seen = was.settling ? was.settling.seen : inWindow(was);
  if (seen && sameRect(inWindow(now), seen)) return now;
  const looks = (was.settling?.looks ?? 0) + 1;
  return looks < LOOKS ? { ...now, held: true, settling: { seen: inWindow(now), looks } } : null;
}

/** Their wheel turned over its window: out of sight at once, until it's found at rest. */
function scrolled(target) {
  target.held = true;
  target.settling = { seen: null, looks: 0 };
}

function createFollow({ targets, keepOut }) {
  /**
   * Where one end of a mark (`was`, placed by `at`) is now, with the windows as they are: null when it's gone.
   * `full`: what's in the window may have changed.
   */
  async function again(at, was, windows, full) {
    const window = was.windowId == null ? null : windows.find((w) => w.id === was.windowId);
    if (window === undefined) return null;
    // scrolled out of sight: only something changing is a reason to look for it
    if (was.away && !full) return was;
    // one that's still moving has to be found, not only moved along
    if (!full && !was.settling && !(window && !sameSize(window.frame, was.frame))) {
      const raw = window ? move(was.raw, window.frame.x - was.frame.x, window.frame.y - was.frame.y) : was.raw;
      const judged = targets.judge({ ...was, rect: raw }, windows);
      if (judged.no && !HELD.has(judged.no.code)) return null;
      // coming back into view is looked up afresh, passwords and all
      if (judged.no || !was.held) return { ...was, raw, frame: window?.frame, rect: judged.rect, held: !!judged.no, missed: false };
    }
    const is = await targets.find(at, windows, was);
    if (is.no?.code === "scrolled") return { ...was, held: true, away: true, settling: { seen: null, looks: 0 }, missed: false };
    if (is.no && !HELD.has(is.no.code)) return TRANSIENT.has(is.no.code) ? { ...was, missed: true } : null;
    const now = { ...is, no: undefined, held: !!is.no };
    return was.pick ? settle(was, now) : now;
  }

  /**
   * Its window moved to `frame` without changing size: it comes along at once. `area`: what's shared. It only
   * ever goes out of sight from here; the check that follows says when it's clear again.
   */
  function slide(target, frame, area) {
    target.raw = move(target.raw, frame.x - target.frame.x, frame.y - target.frame.y);
    target.frame = frame;
    const rect = intersect(target.raw, area);
    target.held ||= !rect || keepOut().some((r) => r && intersect(grow(rect, AROUND), r));
    if (rect) target.rect = rect;
  }

  /** A window moved (`e`: eyes' event): what's on it slides along. Says whether anything did, or changed size. */
  function moved(marks, e, area) {
    let slid = false;
    let resized = false;
    for (const m of marks) {
      for (const target of [m.to, m.from]) {
        if (!target || target.windowId !== e.window) continue;
        if (!sameSize(e.frame, target.frame)) resized = true;
        else {
          slide(target, e.frame, area);
          m.version++;
          slid = true;
        }
      }
    }
    return { slid, resized };
  }

  return { again, moved, scrolled };
}

module.exports = { createFollow };
