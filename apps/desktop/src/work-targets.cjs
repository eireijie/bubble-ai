// Where a mark goes now, and whether it may be drawn there: only inside what's shared, never on or under
// something private, a password box, a system window or alert, or another window, and never touching
// Bubble AI's own bar or question.
const { allPrivate } = require("./work-read.cjs");
const { isRect, sameRect, grow, intersect, coveredShare, inside, center, attached, sheer, above, isSystem } = require("./work-screen.cjs");

/** Room a mark's line takes round its thing: the bar and questions are kept that far clear. */
const AROUND = 10;
/** Looked round a mark for password boxes, which reach beyond what's marked. */
const NEAR = 100;

const WHY = {
  nothing: "there's nothing shared to draw on. Ask them to share their screen.",
  outside: "it's outside what they share. Mark only what's shared.",
  private: "it's on or under something private. Leave it out and say it in words.",
  secret: "it's on a password or code box. Never mark those: say which box in words.",
  system: "it's on a system window or alert. Tell them what to do in words.",
  covered: "it's behind another window. Ask them to bring it to the front.",
  "keep-out": "it would sit on Bubble AI's own bar or question. Say where it is in words.",
  stale: "it can't be found where it was. See or look again.",
  scrolled: "it's scrolled out of view. Ask them to scroll to it.",
  failed: "what's there couldn't be checked just now. Try again.",
};
const no = (code) => ({ no: { code, error: WHY[code] } });

/** `place`: work-see.cjs. `thing({look, n})`: hands'. `pick(id)`: Point and Chat's. `shared()`: the surface now. */
function createTargets({ eyes, screen, place, thing, pick, shared, keepOut }) {
  /**
   * A thing from a look, found again in its window by role, name and order. Where hands saw it is from when
   * it looked: that's taken only when bubble-eyes doesn't list the thing at all.
   */
  async function looked(at, windows, was) {
    const known = await thing?.({ look: at.look, n: at.n });
    const like = known ?? was?.found;
    const window = windows.find((w) => w.id === like?.windowId);
    if (!window) return no("stale");
    if (window.private) return no("private");
    const got = await eyes.region(window.frame, { window: window.id });
    if (allPrivate(got)) return no("private");
    if (!got.ok) return no("failed");
    const same = got.elements.filter((e) => !e.secret && e.role === like.role && e.name === like.name);
    const rect = same.length ? (same.find((e) => known?.frame && sameRect(e.frame, known.frame)) ?? same[like.nth ?? 0])?.frame : known?.frame;
    return rect ? { rect, windowId: window.id, found: like, named: { role: like.role, name: like.name } } : no("stale");
  }

  async function resolve(at, windows, was) {
    if (at.see !== undefined) {
      const spot = await place(at);
      return spot.no ? { no: spot.no } : { rect: spot.rect, windowId: spot.windowId, seenIn: spot.frame, ...(spot.name ? { named: { role: spot.role, name: spot.name } } : {}) };
    }
    if (at.pick === undefined) return looked(at, windows, was);
    const where = await pick?.(at.pick);
    // scrolled away, or its app too busy to say: not gone
    if (where?.away) return no(where.away === "unseen" ? "scrolled" : "failed");
    return where ? { rect: where.rect, windowId: where.windowId ?? null, pick: true, loose: !!where.loose } : no("stale");
  }

  /**
   * Whether `target` ({rect, windowId, pick?}) may be drawn on now: `{rect, frame}` is the part inside what's
   * shared and its window's place. Under a window, a system alert or our own bar is `no` for now, and says
   * where all the same, so the mark can come back.
   */
  function judge(target, windows) {
    const surface = shared();
    if (!surface || (surface.kind === "none" && !target.pick)) return no("nothing");
    if (!isRect(target.rect)) return no("stale");
    const on = target.windowId == null ? null : windows.find((w) => w.id === target.windowId);
    if (target.windowId != null && !on) return no("stale");
    if (on?.private) return no("private");
    let area = target.rect;
    // the window whose front ones would cover it: the one it's on, or the one shared
    let under = on;
    if (surface.kind === "window") {
      under = windows.find((w) => w.id === surface.id);
      if (!under) return no("stale");
      if (under.private) return no("private");
      if (on && on !== under && !attached(on, under)) return no("outside");
      area = under.frame;
    } else if (surface.kind === "display") {
      area = screen.getAllDisplays().find((d) => String(d.id) === surface.id)?.bounds;
      if (!area) return no("stale");
    }
    const displays = screen.getAllDisplays();
    const rect = intersect(target.rect, area);
    if (!rect || rect.width < 2 || rect.height < 2) return no("outside");
    const front = under ? above(windows, under, displays) : windows.filter((w) => !sheer(w, displays));
    if (front.some((w) => w.private && intersect(w.frame, rect))) return no("private");
    const where = { rect, frame: on?.frame };
    const notNow = (code) => ({ ...no(code), ...where });
    if ([on, ...front].some((w) => w && isSystem(w) && intersect(w.frame, rect))) return notNow("system");
    // a picked place with no window of its own is there only while nothing over it changed
    if ((under || !target.pick) && front.some((w) => inside(w.frame, center(rect)) || coveredShare(rect, [w.frame]) >= 0.1)) return notNow("covered");
    return keepOut().some((r) => r && intersect(grow(rect, AROUND), r)) ? notNow("keep-out") : where;
  }

  /** A password or code box there, or something private near it that only reading it tells. A code, or null. */
  async function secretAt(rect, windowId, windows) {
    const window = windows.find((w) => w.id === windowId);
    const round = grow(rect, NEAR);
    const got = await eyes.region(window ? intersect(round, window.frame) ?? rect : round, window ? { window: window.id } : undefined);
    if (got.private) return "private";
    if (!got.ok) return "failed";
    return got.elements.some((e) => e.secret && intersect(e.frame, rect)) ? "secret" : null;
  }

  /**
   * `at` (a MarkAt) as it can be drawn now: `{raw, rect, frame, windowId, pick?, found?, named?}`, or `{ no }`.
   * `was`: what it last was, for a look's thing hands no longer remembers.
   */
  async function find(at, windows, was) {
    const target = await resolve(at, windows, was);
    if (target.no) return target;
    const judged = judge(target, windows);
    // the window as it was when the place in it was worked out: moves are counted from there
    const whole = { ...target, ...judged, raw: target.rect, ...(target.seenIn ? { frame: target.seenIn } : {}) };
    if (judged.no) return whole;
    const secret = await secretAt(judged.rect, target.windowId, windows);
    return secret ? no(secret) : whole;
  }

  /** A request's marks, each as it can be drawn (with its `to`, and `from` for an arrow), or its reason not. */
  async function findAll(specs) {
    const list = await eyes.windows();
    if (!list.ok) return specs.map((spec) => ({ kind: spec.kind, no: list }));
    return Promise.all(specs.map(async (spec) => {
      const to = await find(spec.at, list.windows);
      const from = !to.no && spec.from ? await find(spec.from, list.windows) : null;
      const why = to.no ?? from?.no;
      return why ? { kind: spec.kind, no: why } : { kind: spec.kind, label: spec.label, at: spec.at, fromAt: spec.from, to, from, version: 0, gone: false };
    }));
  }

  return { find, findAll, judge };
}

module.exports = { createTargets, AROUND };
