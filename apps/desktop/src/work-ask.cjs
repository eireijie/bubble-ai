// The Mac app's own question ("Let Scout use Numbers?"), at the bottom of the screen. Only a click on it
// counts: no key does (no button is the default), not a voice, not a page. No answer is never a yes.
const { LEVELS, PANEL, pageFile, sentBy, createWindow, float, destroy, clip, pictureOf } = require("./work-windows.cjs");

const PAGE = pageFile("work-ask.html");
const SIZE = { width: 660, height: 150 };
/** Room the window keeps round the pill (which the page sets 50 from the bottom). */
const ROOM = 90;
/** One about an app has a small menu over it, for how long a yes lasts. */
const MENU_ROOM = 84;
/** How long a yes about an app lasts: this step, until Stop, or always for this agent in this app. */
const LASTS = new Set(["once", "stop", "always"]);

function createAsk({ BrowserWindow, ipcMain, preload, area, askMs = 120_000, readMs = 500, log = () => {} }) {
  /** the question that's up: its window, when it was shown, and how to settle it */
  let question = null;

  /**
   * `start`: about working on this Mac at all. `what`: about one step in `appName`. Else: about using `appName`.
   * `plain`: a question of the app's own in its own words ("Let agents see Slack again?"), with `yes` on its button.
   * With `lasts` (only about using an app) a yes says how long: "stop", "once" or "always"; otherwise it's true.
   * `signal`: whoever asked can take this question back, with no answer.
   */
  function ask({ agentName, appName, ask: what, detail, start, icon, lasts, plain, yes: label, signal }) {
    // a new one ends the old: whoever answers later didn't see that one
    question?.answer(null);
    return new Promise((resolve) => {
      const a = area();
      const timed = lasts === true && !what && !start && !plain;
      const size = { width: SIZE.width, height: SIZE.height + (timed ? MENU_ROOM : 0) };
      const win = createWindow(BrowserWindow, preload, { ...PANEL, ...size, x: Math.round(a.x + (a.width - size.width) / 2), y: Math.round(a.y + a.height - size.height - 8), acceptFirstMouse: true });
      float(win, LEVELS.question);
      const mine = (question = { win, timed, at: Infinity, answer: done });
      const timer = setTimeout(done, askMs, null);
      // done() leaves any question but this one alone
      signal?.addEventListener("abort", () => done(null), { once: true });
      function done(yes) {
        if (question !== mine) return;
        question = null;
        clearTimeout(timer);
        destroy(win);
        resolve(yes);
      }
      win.once("ready-to-show", () => {
        if (question !== mine) return;
        win.showInactive();
        mine.at = Date.now();
      });
      win.once("closed", () => done(null));
      win.webContents.on("render-process-gone", () => done(null));
      const logo = start || plain ? null : pictureOf(icon, "png", 200_000);
      const query = plain ? { plain: clip(plain, 200), yes: clip(label, 30) } : {
        agent: clip(agentName, 60),
        ...(start ? { start: "1" } : { app: clip(appName, 100) }),
        ...(what ? { what: clip(what, 300) } : {}),
        ...(detail ? { detail: clip(detail, 300) } : {}),
        ...(logo ? { icon: logo } : {}),
        ...(timed ? { lasts: "1" } : {}),
      };
      // a long question (long names, wide letters) gets a taller window: none of it is ever cut off
      win.webContents.once("did-finish-load", async () => {
        const pill = await win.webContents.executeJavaScript?.("document.querySelector('.ask').offsetHeight").catch(() => 0);
        const height = pill + ROOM + (timed ? MENU_ROOM : 0);
        if (question !== mine || !(height > size.height)) return;
        const b = win.getBounds();
        win.setBounds({ x: b.x, y: b.y + b.height - height, width: b.width, height });
      });
      win.loadFile(PAGE, { query }).catch((e) => { log(`work: ${e.message}`); done(null); });
    });
  }

  ipcMain.on("work-ask:answer", (e, yes) => {
    const q = question;
    const known = yes === false || (q?.timed ? LASTS.has(yes) : yes === true);
    // a click right as it appeared was meant for what was there before it
    if (!q || !known || !sentBy(e, q.win, PAGE) || Date.now() - q.at < readMs) return;
    q.answer(yes);
  });

  return {
    ask,
    cancel: () => question?.answer(null),
    /** Where it is on the screen, for what must keep clear of it; null when none is up. */
    bounds: () => (question && !question.win.isDestroyed() ? question.win.getBounds() : null),
  };
}

module.exports = { createAsk };
