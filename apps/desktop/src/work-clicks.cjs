// Who is really here: the person's own clicks and keys in each of this app's windows, as macOS delivers
// them (a page can't make them up). Starting to share takes one in the very window that asks, and each
// one counts once.

/** A click or key this long ago still counts. */
const CLICK_MS = 5000;

function createClicks({ now = Date.now } = {}) {
  const windows = new Map();
  const touched = new Map();

  return {
    /** Hear a window's own clicks and keys (mouse moves don't count). Watching one twice does nothing more. */
    watch(win) {
      const contents = win?.webContents;
      if (!contents || windows.has(contents)) return;
      windows.set(contents, win);
      const touch = () => touched.set(contents, now());
      contents.on("input-event", (_e, input) => { if (["mouseDown", "mouseUp", "rawKeyDown", "keyDown"].includes(input?.type)) touch(); });
      contents.on("before-input-event", (_e, input) => { if (input?.type === "keyDown") touch(); });
      win.once?.("closed", () => {
        windows.delete(contents);
        touched.delete(contents);
      });
    },
    /** Whether that window had a click or key just now; it can't be used again. */
    take(contents) {
      const at = touched.get(contents);
      touched.delete(contents);
      return at !== undefined && now() - at <= CLICK_MS;
    },
    /** The watched window showing `contents`, or null. */
    window: (contents) => windows.get(contents) ?? null,
    /** Every window watched that's still there. */
    all: () => [...windows.values()].filter((w) => !w.isDestroyed?.()),
  };
}

module.exports = { createClicks, CLICK_MS };
