// The marks an agent draws to show where to click: its own pointer and shapes round things, in one
// click-through window per screen that has any. They sit below the bar and the Mac app's questions, so
// nothing an agent says can cover those or pass for them.
const { LEVELS, pageFile, sentBy, createWindow, float, destroy, rectOf, colorOf, clip } = require("./work-windows.cjs");

const PAGE = pageFile("work-marks.html");
const KINDS = new Set(["point", "box", "circle", "arrow", "underline", "differ"]);

const centre = (r) => ({ x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) });
/** Gliding to a new thing takes 220 to 420 ms, by how far it is. */
const glideMs = (a, b) => Math.round(220 + Math.min(1, Math.hypot(b.x - a.x, b.y - a.y) / 1000) * 200);

function createMarksLayer({ BrowserWindow, ipcMain, screen, preload, log = () => {} }) {
  /** a window for each screen drawn on, by the screen's id */
  const layers = new Map();
  /** the pointer: which mark it's at, that thing's middle and screen */
  let pointer = null;
  let watching = false;

  function drop(id) {
    const layer = layers.get(id);
    if (!layer) return;
    layers.delete(id);
    clearTimeout(layer.timer);
    destroy(layer.win);
  }

  function layerFor(display) {
    let layer = layers.get(display.id);
    if (layer) return layer;
    const win = createWindow(BrowserWindow, preload, { ...display.bounds, focusable: false, enableLargerThanScreen: true });
    float(win, LEVELS.marks);
    win.setIgnoreMouseEvents(true);
    layer = { win, bounds: display.bounds, ready: false, data: null, timer: null };
    layers.set(display.id, layer);
    const lost = () => { if (layers.get(display.id) === layer) drop(display.id); };
    win.once("closed", lost);
    win.webContents.on("render-process-gone", lost);
    win.loadFile(PAGE).catch((e) => { log(`work: ${e.message}`); lost(); });
    return layer;
  }

  /** What a screen's window shows now; one with nothing to show is put away. */
  function send(layer) {
    if (!layer.ready || layer.win.isDestroyed()) return;
    layer.win.webContents.send("work-marks:draw", layer.data);
    if (!layer.data.marks.length && !layer.data.pointer) layer.win.hide();
    else if (!layer.win.isVisible()) layer.win.showInactive();
  }

  const screenOf = (r) => screen.getDisplayMatching({ x: r.x, y: r.y, width: Math.max(1, r.width), height: Math.max(1, r.height) });

  function clean(marks) {
    return (Array.isArray(marks) ? marks : []).slice(0, 12).flatMap((m) => {
      const rect = m && KINDS.has(m.kind) && typeof m.id === "string" ? rectOf(m.rect, 0) : null;
      return rect ? [{ id: m.id.slice(0, 80), kind: m.kind, rect, from: rectOf(m.from, 0), label: clip(m.label, 120) }] : [];
    });
  }

  /**
   * Replaces what's drawn. The pointer goes to the first "point" mark, else the first mark: to a new one it
   * glides (from one screen to another, out of one and into the other); the same one moved, it follows at once.
   */
  function draw({ agent, step, marks } = {}) {
    const list = clean(marks);
    if (!list.length) return clear();
    if (!watching) {
      watching = true;
      for (const change of ["display-removed", "display-metrics-changed"]) screen.on(change, (_e, display) => drop(display.id));
    }
    const target = list.find((m) => m.kind === "point") ?? list[0];
    const shown = screenOf(target.rect);
    const to = centre(target.rect);
    const was = pointer;
    const glide = was && was.id !== target.id ? glideMs(was.at, to) : 0;
    pointer = { id: target.id, at: to, screen: shown.id };

    const perScreen = new Map();
    const put = (display, m) => {
      if (!perScreen.has(display.id)) perScreen.set(display.id, { display, marks: [] });
      perScreen.get(display.id).marks.push(m);
    };
    for (const m of list) {
      const display = screenOf(m.rect);
      const other = m.kind === "differ" && m.from ? screenOf(m.from) : display;
      if (other.id === display.id) put(display, m);
      else {
        // two things on two screens: each is outlined on its own, and the words stay with the first
        put(display, { ...m, from: null });
        put(other, { ...m, id: `${m.id}+`, rect: m.from, from: null, label: "" });
      }
    }
    const leaving = glide && was.screen !== shown.id ? was.screen : null;
    const color = colorOf(agent?.color);
    const counted = Number.isInteger(step?.n) && Number.isInteger(step?.of) ? { n: step.n, of: step.of } : null;

    for (const id of new Set([...layers.keys(), ...perScreen.keys()])) {
      const here = perScreen.get(id);
      const layer = here ? layerFor(here.display) : layers.get(id);
      const local = (p) => ({ ...p, x: p.x - layer.bounds.x, y: p.y - layer.bounds.y });
      clearTimeout(layer.timer);
      let own = null;
      if (id === shown.id) own = { id: target.id, kind: target.kind, rect: local(target.rect), label: target.label, glide, from: glide && was.screen !== id ? local(was.at) : null, ...(target.kind === "differ" && target.from && screenOf(target.from).id === id ? { and: local(target.from) } : {}) };
      else if (id === leaving) own = { leaving: true, to: local(to), glide };
      layer.data = { color, step: counted, marks: (here?.marks ?? []).map((m) => ({ id: m.id, kind: m.kind, rect: local(m.rect), from: m.from && local(m.from), label: m.label })), pointer: own };
      send(layer);
      // its way out ends off this screen: then the pointer is gone from here
      if (id === leaving) layer.timer = setTimeout(() => { layer.data = { ...layer.data, pointer: null }; send(layer); }, glide);
    }
  }

  function clear() {
    pointer = null;
    for (const layer of layers.values()) {
      clearTimeout(layer.timer);
      layer.data = { color: null, step: null, marks: [], pointer: null };
      send(layer);
    }
  }

  ipcMain.on("work-marks:ready", (e) => {
    for (const layer of layers.values()) {
      if (!sentBy(e, layer.win, PAGE)) continue;
      layer.ready = true;
      if (layer.data) send(layer);
    }
  });

  return { draw, clear, close() { pointer = null; for (const id of [...layers.keys()]) drop(id); } };
}

module.exports = { createMarksLayer };
