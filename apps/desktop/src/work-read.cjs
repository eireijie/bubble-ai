// Reading what's shared for a see: one window, or a whole screen window by window, and only what shows of
// each. When an app says nothing (a game, a drawing), the words are read from the picture on this Mac. A
// password box, a private window and what's behind another window are never in it.
//
// `t` is the see's turn (work-see.cjs): every answer is awaited through t.after, which drops the whole see
// when what's shared changed meanwhile.
const { says } = require("./work-lines.cjs");
const { center, inside, intersect, sameSize, coveredShare, hidden, sheer, inFront, fromPart } = require("./work-screen.cjs");

/** Windows listed in a see of a whole screen, and pictures read for words in it. */
const MAX_WINDOWS = 12;
const MAX_READS = 3;
/** Less of a window than this showing is as good as none. */
const SHOWS = 40 * 40;
const PICTURE_SIDE = 1600;
const MAX_IMAGE = 4_000_000;

/** A thrown word: something turned out private, so none of this see goes anywhere. */
const PRIVATE = Symbol("private");
const refused = (code, error) => ({ ok: false, code, error });
const HIDDEN = refused("private", "That window is private, so nothing of it can be seen. Ask them to share something else.");
const GONE = refused("gone", "The window they shared isn't on screen: it's closed, minimized or on another desktop. Ask them.");

/** A region that was private through and through. `private` alone says only that part of it was left out. */
const allPrivate = (got) => !!got.private && !got.elements?.length && !got.text;

/** Mostly inside `area`. */
const within = (r, area) => inside(area, center(r)) || coveredShare(r, [area]) >= 0.5;
/** `area` of `frame` as the fraction bubble-eyes takes, when it isn't all of it. */
const partOf = (frame, area) =>
  area === frame ? {} : { part: { x: (area.x - frame.x) / frame.width, y: (area.y - frame.y) / frame.height, width: area.width / frame.width, height: area.height / frame.height } };

/** The words a picture of one window reads, only from where it shows inside `area`. */
async function pictured(t, eyes, window, area, over, covered) {
  const got = await t.after(eyes.read({ window: window.id, ...partOf(window.frame, area) }));
  if (got.code === "private") throw PRIVATE;
  // unsure: it couldn't be checked for private boxes, so its words may hold one
  if (!got.ok || got.unsure) return "";
  if (got.lines.length) return got.lines.filter((l) => within(l.frame, area) && !hidden(l.frame, over)).map((l) => l.text).join("\n");
  return covered || area !== window.frame ? "" : got.text;
}

/** One window inside `area`, under `over`. `mayRead` says whether another picture may be read for words. */
async function readOne(t, eyes, window, area, over, mayRead) {
  const got = await t.after(eyes.region(area, { window: window.id }));
  if (allPrivate(got)) throw PRIVATE;
  const covered = !!got.covered || coveredShare(area, over) > 0.02;
  if (!got.ok) return { window, area, over, covered, failed: got, all: [], shown: [], words: "", cut: false };
  const all = got.elements.filter((e) => !e.secret);
  const shown = all.filter((e) => within(e.frame, area) && !hidden(e.frame, over));
  // the helper may have read a picture already; that's only good when nothing of it is covered
  const fromPicture = got.readBy === "picture";
  let words = fromPicture && !covered ? got.text : "";
  if (!words && (fromPicture || !says(shown)) && mayRead()) words = await pictured(t, eyes, window, area, over, covered);
  return { window, area, over, covered, all, shown, words, cut: !!got.cut };
}

/** The shared window, as the one section. `{ refusal }` when it can't be. */
async function readWindow(t, eyes, id, part, displays) {
  const list = await t.after(eyes.windows());
  if (!list.ok) return { refusal: list };
  const window = list.windows.find((w) => w.id === id);
  if (!window) return { refusal: GONE };
  if (window.private) return { refusal: HIDDEN };
  const area = part ? fromPart(window.frame, part) : window.frame;
  const section = await readOne(t, eyes, window, area, inFront(list.windows, window, displays), () => true);
  return section.failed ? { refusal: section.failed } : { area, windows: list.windows, sections: [section] };
}

/** A whole screen (`bounds`): each window that shows on it, front to back. A private one is never there. */
async function readDisplay(t, eyes, bounds, part, displays) {
  const list = await t.after(eyes.windows());
  if (!list.ok) return { refusal: list };
  const area = part ? fromPart(bounds, part) : bounds;
  const showing = list.windows.flatMap((window) => {
    let on = !window.private && intersect(window.frame, area);
    if (!on) return [];
    // all of it: then the window itself, not a part of it, is what's read
    if (sameSize(on, window.frame)) on = window.frame;
    const over = inFront(list.windows, window, displays);
    return (1 - coveredShare(on, over)) * on.width * on.height >= SHOWS ? [{ window, on, over }] : [];
  });
  const sections = [];
  let reads = 0;
  for (const { window, on, over } of showing.slice(0, MAX_WINDOWS)) {
    // a screen tool's see-through sheet has no picture worth reading, and is left out when it has nothing
    const through = sheer(window, displays);
    try {
      const section = await readOne(t, eyes, window, on, over, () => !through && reads++ < MAX_READS);
      if (!through || section.shown.length || section.words) sections.push(section);
    } catch (e) {
      // one window turning private takes only itself out
      if (e !== PRIVATE) throw e;
    }
  }
  return { area, windows: list.windows, sections, cut: showing.length > MAX_WINDOWS };
}

/** A picture of `shot`, unless its person keeps pictures on this Mac, then or by the time it's made. */
async function photo(t, eyes, shot, wordsOnly) {
  if (wordsOnly()) return {};
  const got = await t.after(eyes.picture({ ...shot, max: PICTURE_SIDE, quality: 0.7 }));
  if (got.code === "private") throw PRIVATE;
  if (!got.ok || got.unsure || wordsOnly() || got.image.length > MAX_IMAGE) return {};
  return { image: got.image, rect: got.rect };
}

module.exports = { readOne, readWindow, readDisplay, photo, allPrivate, PRIVATE, HIDDEN, GONE };
