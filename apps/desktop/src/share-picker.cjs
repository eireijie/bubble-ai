// "Share my screen": the Mac app's own window for choosing a whole screen or one window. Only what was listed
// can be chosen, and only by a click or key in this window. Pictures come as they're ready, so it opens at once.
const { LEVELS, PANEL, pageFile, sentBy, createWindow, float, destroy, clip, pictureOf } = require("./work-windows.cjs");

const PAGE = pageFile("share-picker.html");
/** The panel is 720 x 560; the window leaves room round it for its shadow. */
const PANEL_SIZE = { width: 720, height: 560 };
const SHADOW = 40;
/** Pictures are made a few at a time. */
const AT_ONCE = 3;

/** The list as the page gets it: every word and picture bounded, and only entries with a key to choose. */
function tidy(found) {
  const keyed = (x) => typeof x?.key === "string" && x.key.length > 0 && x.key.length <= 200;
  return {
    displays: (found?.displays ?? []).filter(keyed).slice(0, 8).map((d) => ({ key: d.key, name: clip(d.name, 100) })),
    windows: (found?.windows ?? []).filter(keyed).slice(0, 80).map((w) => ({ key: w.key, app: clip(w.app, 100), title: clip(w.title, 200), icon: pictureOf(w.icon, "png", 200_000) })),
    never: (found?.never ?? []).slice(0, 24).map((n) => ({ name: clip(n?.name, 100), icon: pictureOf(n?.icon, "png", 200_000) })),
  };
}

function createSharePicker({ BrowserWindow, ipcMain, screen, preload, area, log = () => {} }) {
  /** the picker that's up */
  let current = null;

  function settle(mine, choice) {
    if (current !== mine) return;
    current = null;
    destroy(mine.win);
    mine.resolve(choice);
  }
  const cancel = () => { if (current) settle(current, null); };

  /**
   * The chosen key, or null when it's cancelled or closed. `title` and `action`: its heading and button, when
   * it isn't for sharing. `selected`: the key chosen last time, where the arrows start; it isn't chosen for them.
   */
  function pick({ agentName, list, picture, title, action, selected }) {
    cancel();
    return new Promise((resolve) => {
      // on the screen they're looking at: the pointer's, whether they clicked or used the shortcut
      const a = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())?.workArea ?? area();
      const width = PANEL_SIZE.width + 2 * SHADOW, height = PANEL_SIZE.height + 2 * SHADOW;
      const win = createWindow(BrowserWindow, preload, { ...PANEL, width, height, x: Math.round(a.x + (a.width - width) / 2), y: Math.round(a.y + Math.max(0, a.height - height) / 2), movable: true, acceptFirstMouse: true, enableLargerThanScreen: true });
      float(win, LEVELS.question);
      const found = Promise.resolve().then(list).then(tidy, (e) => { log(`share: ${e.message}`); return null; });
      const mine = (current = { win, resolve, found, picture, agentName: clip(agentName, 60), title: clip(title, 80), action: clip(action, 30), selected, keys: new Set() });
      win.once("ready-to-show", () => {
        if (current !== mine) return;
        win.show();
        win.focus();
      });
      win.once("closed", () => settle(mine, null));
      win.webContents.on("render-process-gone", () => settle(mine, null));
      win.loadFile(PAGE).catch((e) => { log(`share: ${e.message}`); settle(mine, null); });
    });
  }

  /** Each picture as it comes, while this picker is still the one up. */
  async function pictures(mine) {
    const queue = [...mine.keys];
    const next = async () => {
      for (let key = queue.shift(); key !== undefined && current === mine; key = queue.shift()) {
        const shot = await Promise.resolve().then(() => mine.picture(key)).catch((e) => { log(`share: ${e.message}`); return null; });
        if (current !== mine) return;
        mine.win.webContents.send("share-picker:picture", { key, picture: pictureOf(shot, "jpeg|png", 4_000_000) });
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, next));
  }

  ipcMain.handle("share-picker:init", async (e) => {
    const mine = current;
    if (!mine || !sentBy(e, mine.win, PAGE)) return null;
    const found = await mine.found;
    if (current !== mine) return null;
    if (!found) return { agentName: mine.agentName, failed: true };
    mine.keys = new Set([...found.displays, ...found.windows].map((x) => x.key));
    void pictures(mine);
    const { agentName, title, action, selected, keys } = mine;
    return { agentName, ...found, ...(title ? { title } : {}), ...(action ? { action } : {}), ...(keys.has(selected) ? { selected } : {}) };
  });
  ipcMain.on("share-picker:choose", (e, key) => {
    const mine = current;
    if (mine && sentBy(e, mine.win, PAGE) && mine.keys.has(key)) settle(mine, key);
  });
  ipcMain.on("share-picker:cancel", (e) => { if (current && sentBy(e, current.win, PAGE)) settle(current, null); });

  return { pick, cancel };
}

module.exports = { createSharePicker };
