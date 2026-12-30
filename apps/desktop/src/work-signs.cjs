// The two signs round what an agent can see or is working in, told apart by shape: corner brackets (it can see;
// never a closed line) and a closed blue frame with a tag (it can act). Clicks pass through them and they are
// never focused. A window's sign sits right above that window, so what covers the window covers the sign too.
const { ABOVE_POINTING, LEVELS, pageFile, createWindow, float, destroy, rectOf, colorOf, clip } = require("./work-windows.cjs");

const OUTLINE = pageFile("work-outline.html");
const BRACKETS = pageFile("work-brackets.html");
/** Room round a window for the frame 4 px outside it and the tag centred on the frame's top line. */
const FRAME = { top: 18, side: 7, bottom: 7 };
/** Room round a window for the brackets just outside it. */
const CORNERS = 8;
/** A page that crashes is drawn again, but not again and again. */
const AGAIN_MS = 10_000;

function createSigns({ BrowserWindow, preload, log = () => {} }) {
  /** pointing covers the screen: the signs stay over that */
  let raised = false;

  /** One sign: its window, and what it should show (null: nothing). */
  function sign(page, channel) {
    let win = null;
    let want = null;
    let loaded = false;
    let redrawn = -Infinity;
    /** whether the window it has was made for the whole screen */
    let wholeScreen = false;
    /** whether it's over the pointing picture now */
    let lifted = false;

    const gone = () => !win || win.isDestroyed();

    function draw() {
      if (gone() || !loaded || !want) return;
      const { bounds, data, windowId } = want;
      const at = win.getBounds();
      if (["x", "y", "width", "height"].some((k) => at[k] !== bounds[k])) win.setBounds(bounds);
      win.webContents.send(channel, data);
      if (!win.isVisible()) win.showInactive();
      if (raised !== lifted) {
        lifted = raised;
        if (raised) win.setAlwaysOnTop(true, ...ABOVE_POINTING);
        else if (windowId === null) win.setAlwaysOnTop(true, ...LEVELS.signs);
        else win.setAlwaysOnTop(false);
      }
      if (raised || windowId === null) return;
      // right above that window, not above everything; a sign that can't be put there isn't shown anywhere
      try {
        win.moveAbove(`window:${windowId}:0`);
      } catch (e) {
        log(`work: ${e.message}`);
        win.hide();
      }
    }

    function make({ bounds, windowId }) {
      const w = createWindow(BrowserWindow, preload, { ...bounds, focusable: false, enableLargerThanScreen: true });
      w.setIgnoreMouseEvents(true);
      // a whole screen's sign floats on every space; a window's stays with its window
      wholeScreen = windowId === null;
      lifted = false;
      if (wholeScreen) float(w, LEVELS.signs);
      loaded = false;
      w.webContents.once("did-finish-load", () => { if (win === w) { loaded = true; draw(); } });
      w.webContents.on("render-process-gone", () => {
        if (win !== w) return;
        destroy(w);
        win = null;
        if (Date.now() - redrawn < AGAIN_MS) return;
        redrawn = Date.now();
        show(want);
      });
      w.once("closed", () => { if (win === w) win = null; });
      w.loadFile(page).catch((e) => log(`work: ${e.message}`));
      return w;
    }

    /** `next`: { bounds, data, windowId (null: the whole screen) }, or null to take it away. */
    function show(next) {
      want = next;
      if (!next) {
        if (!gone()) win.hide();
        return;
      }
      // a whole screen's sign and a window's sit differently: going from one to the other makes a new window
      if (!gone() && wholeScreen !== (next.windowId === null)) {
        destroy(win);
        win = null;
      }
      if (gone()) win = make(next);
      draw();
    }

    return { show, draw, close() { want = null; destroy(win); win = null; } };
  }

  const seeing = sign(BRACKETS, "work-brackets:draw");
  const acting = sign(OUTLINE, "work-outline:draw");
  const grow = (r, by) => ({ x: r.x - by, y: r.y - by, width: r.width + 2 * by, height: r.height + 2 * by });

  /**
   * Corner brackets on the whole screen or round one window; anything impossible takes them away.
   * `recording`: what's seen is kept (teaching a task), so they're red.
   */
  function see(target) {
    const recording = target?.recording === true;
    if (target?.kind === "display") {
      const b = rectOf(target.bounds, 40);
      return seeing.show(b && { bounds: b, data: { kind: "display", recording }, windowId: null });
    }
    const f = target?.kind === "window" && Number.isInteger(target.windowId) ? rectOf(target.frame, 40) : null;
    seeing.show(f && { bounds: grow(f, CORNERS), data: { kind: "window", recording }, windowId: target.windowId });
  }

  /** The closed frame round the window it works in, its tag, and the agent's pointer at the thing just used. */
  function act(target) {
    // no number: it's on another desktop or minimized, and there's nothing to put a line around
    const f = target && Number.isInteger(target.windowId) ? rectOf(target.frame, 40) : null;
    if (!f) return acting.show(null);
    const used = rectOf(target.at, 0);
    const at = used && { x: Math.round(used.x - f.x + Math.min(used.width / 2, 60)) + FRAME.side, y: Math.round(used.y - f.y + used.height / 2) + FRAME.top };
    acting.show({
      bounds: { x: f.x - FRAME.side, y: f.y - FRAME.top, width: f.width + 2 * FRAME.side, height: f.height + FRAME.top + FRAME.bottom },
      data: { app: clip(target.app, 60), color: colorOf(target.agent?.color), at },
      windowId: target.windowId,
    });
  }

  return {
    see,
    act,
    /** While they point at something: over the picture that covers the screen, then back where they were. */
    raise(on) {
      raised = on;
      // the corners over the frame, as they always are
      acting.draw();
      seeing.draw();
    },
    close() {
      seeing.close();
      acting.close();
    },
  };
}

module.exports = { createSigns };
