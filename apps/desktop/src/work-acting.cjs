// The blue frame round the window an agent works in, and its pointer on the thing it uses: drawn after each
// step, gliding there before a press, following the window while it shows, and gone once nothing has
// happened for a while, so it never marks the wrong place for long.
const { rectOf } = require("./work-windows.cjs");

const OUTLINE_MS = 6000;
const FOLLOW_MS = 500;
/** The pointer's glide at its slowest (work-look.js), with a moment to see where it landed. */
const GLIDE_MS = 450;

/** `signs`: work-signs.cjs. `wait(ms)`: a wait that stop and pause cut short. */
function createActing({ signs, eyes, wait }) {
  /** what's drawn: { app, windowId, frame, at, agent }, or null */
  let up = null;
  let hideTimer = null;
  let followTimer = null;
  let generation = 0;

  function hide() {
    generation++;
    clearTimeout(hideTimer);
    clearInterval(followTimer);
    hideTimer = followTimer = null;
    up = null;
    signs.act(null);
  }

  /** The window moved or was resized: the frame goes with it, and the pointer with the thing. */
  async function follow() {
    const mine = generation, shown = up;
    const listing = await eyes.windows();
    if (mine !== generation || up !== shown || !listing?.ok) return;
    const found = listing.windows.find((w) => w.id === up.windowId);
    if (!found) return hide();
    const dx = found.frame.x - up.frame.x, dy = found.frame.y - up.frame.y;
    if (dx || dy || found.frame.width !== up.frame.width || found.frame.height !== up.frame.height)
      up = { ...up, frame: found.frame, at: up.at && { ...up.at, x: up.at.x + dx, y: up.at.y + dy } };
    // drawn again either way: it goes back right above that window
    signs.act(up);
  }

  function show({ app, windowId, frame, at }, agent) {
    // no number: it's on another desktop or minimized, and there's nothing to put a line around
    if (!rectOf(frame, 40) || !Number.isInteger(windowId)) return hide();
    up = { app, windowId, frame, at, agent };
    signs.act(up);
    clearTimeout(hideTimer);
    hideTimer = setTimeout(hide, OUTLINE_MS);
    if (!followTimer && eyes.available()) followTimer = setInterval(() => void follow(), FOLLOW_MS);
  }

  /** The pointer goes to what's about to be pressed; answers once it has had time to get there. */
  async function aim({ app, windowId, frame, at }, agent) {
    const mine = generation;
    // where the window is now, not where the last look saw it
    const listing = eyes.available() ? await eyes.windows() : null;
    if (mine !== generation) return;
    const found = listing?.ok ? listing.windows.find((w) => w.id === windowId) : undefined;
    show({ app, windowId, frame: found?.frame ?? frame, at }, agent);
    await wait(GLIDE_MS);
  }

  return { show, aim, hide, up: () => !!up };
}

module.exports = { createActing, OUTLINE_MS, GLIDE_MS };
