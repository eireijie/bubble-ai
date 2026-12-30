// What Bubble saw and did, in a window of the app's own (seen.html): the hub's page never gets the list.
const path = require("node:path");
const { isPage, mainFrameUrl } = require("./trust.cjs");

const SEEN_PAGE = path.join(__dirname, "seen.html");

/** `dark()` says whether the computer is in dark mode, for the window's colour before its page is drawn. */
function createSeenWindow({ BrowserWindow, ipcMain, dialog, preload, icon, dark = () => false, privacy }) {
  let win = null;
  let asking = false;
  const isOpen = () => !!win && !win.isDestroyed();
  /** Only this window's own page, in its main frame. */
  const mine = (e) => isPage(mainFrameUrl(e, win) ?? "", SEEN_PAGE);

  ipcMain.handle("seen:entries", (e) => (mine(e) ? privacy.entries() : null));
  ipcMain.handle("seen:clear", async (e) => {
    if (!mine(e) || asking) return null;
    asking = true;
    try {
      const { response } = await dialog.showMessageBox(win, { type: "question", message: "Clear the list?", buttons: ["Clear", "Cancel"], defaultId: 1, cancelId: 1 });
      if (response === 0) privacy.clear();
    } finally {
      asking = false;
    }
    return privacy.entries();
  });
  privacy.onChange((what) => {
    if (what === "seen" && isOpen()) win.webContents.send("seen:changed");
  });

  function open() {
    if (isOpen()) {
      if (win.isMinimized?.()) win.restore();
      win.show();
      return win.focus();
    }
    const w = (win = new BrowserWindow({
      width: 480,
      height: 640,
      minWidth: 360,
      minHeight: 360,
      title: "What Bubble saw and did",
      icon,
      show: false,
      fullscreenable: false,
      backgroundColor: dark() ? "#191919" : "#ffffff",
      webPreferences: { preload, contextIsolation: true, sandbox: true, spellcheck: false },
    }));
    w.setMenuBarVisibility?.(false);
    w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    w.webContents.on("will-navigate", (e) => e.preventDefault());
    w.once("ready-to-show", () => !w.isDestroyed() && w.show());
    w.on("closed", () => {
      if (win === w) win = null;
    });
    w.loadFile(SEEN_PAGE);
  }

  return { open, isOpen };
}

module.exports = { createSeenWindow };
