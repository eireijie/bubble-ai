// Whether each of the app's windows can be seen, told to the page in it. The main window's page runs on at full
// speed while it's closed to the menu bar, so notifications keep coming, and so it can't tell by itself, not even
// that another app's window covers it whole. What a page does with it (apps/web/src/seen.ts): a window nobody can
// see streams no picture of an agent's computer and moves no bubble, and one that was put away doesn't keep control
// of the computer either. Covered is a word of its own: nobody can see the window, but nobody left it.

/** The Mac is locked, or someone else is using it. */
const AWAY = [["lock-screen", "unlock-screen"], ["user-did-resign-active", "user-did-become-active"]];

/** `windowOf(e)`: the window a page's call came from, when it's one of the hub's pages in a window of ours; else null. */
function createWindowShown({ ipcMain, powerMonitor, windowOf }) {
  /** window → what its page was last told */
  const told = new Map();
  /** why nobody is at this computer now, if so */
  const away = new Set();
  /** windows macOS says nobody can see, though they still count as visible: covered whole, or on another desktop */
  const covered = new WeakSet();
  let watching = false;

  function tell(win, again = false) {
    if (win.isDestroyed()) return;
    const up = win.isVisible() && !win.isMinimized();
    // only a window that's up can be covered: one that was put away starts over when it's back
    if (!up) covered.delete(win);
    const shown = up && !away.size;
    const under = shown && covered.has(win);
    const words = `${shown} ${under}`;
    if (!again && told.get(win) === words) return;
    told.set(win, words);
    win.webContents.send("window:shown", shown, under);
  }

  // a page listens from here on, and is told how it is now
  ipcMain.on("window:watch-shown", (e) => {
    const win = windowOf(e);
    if (!win) return;
    // heard only once a page asks: Electron has no power events before the app is ready
    if (!watching) {
      watching = true;
      for (const [gone, back] of AWAY) {
        powerMonitor?.on?.(gone, () => { away.add(gone); told.forEach((_, w) => tell(w)); });
        powerMonitor?.on?.(back, () => { away.delete(gone); told.forEach((_, w) => tell(w)); });
      }
      // not every way out of sight says so (a window hidden while another covered it, Hide Others pressed
      // in another app), so they're looked at too; tell() says nothing when nothing changed
      setInterval(() => told.forEach((_, w) => tell(w)), 2000).unref?.();
    }
    if (!told.has(win)) {
      // macOS says "hide" of one that only got covered, too; tell() forgets it at once when the window really went away
      win.on("hide", () => { covered.add(win); tell(win); });
      // each of these says it can be seen: a bubble frozen in a window somebody is looking at would be worse than
      // one that costs power
      for (const change of ["show", "focus", "restore"]) win.on(change, () => { covered.delete(win); tell(win); });
      win.on("minimize", () => tell(win));
      win.on("closed", () => told.delete(win));
    }
    tell(win, true);
  });
}

module.exports = { createWindowShown };
