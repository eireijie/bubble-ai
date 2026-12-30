// What there is to share on this Mac, for the picker and the bar's list: its screens, and the open windows
// as bubble-eyes lists them, never Bubble AI's own or private ones. What's chosen last is remembered as a
// screen or an app, never a window's title. A choice is { surface, bundle, frame? }.
const { shown } = require("./final-step.cjs");

/** Windows smaller than this are palettes and the like. */
const SMALLEST = 40;
/** The picker's pictures, twice their size on screen. */
const PICTURE = { max: 416, quality: 0.6 };

function createSurfaces({ eyes, screen, picker, privacy, iconOf, ownPids, config, save, log = () => {} }) {
  /** an app's path → its icon as a data: URL (a promise) */
  const icons = new Map();

  function icon(path) {
    if (!path || !iconOf) return Promise.resolve(null);
    if (!icons.has(path))
      icons.set(path, Promise.resolve().then(() => iconOf(path)).then((image) => (image && !image.isEmpty?.() ? image.toDataURL() : null)).catch((e) => (log(`work: ${e.message}`), null)));
    return icons.get(path);
  }

  const screens = () => {
    const all = screen.getAllDisplays();
    return all.map((d, i) => ({ surface: { kind: "display", id: String(d.id), name: all.length === 1 ? "This whole screen" : d.label || `Screen ${i + 1}` }, bundle: null }));
  };
  // names and titles are whatever an app says: one clean line each, before they go anywhere
  const ofWindow = (w) => ({ surface: { kind: "window", id: w.id, app: shown(w.name, 200) || "A window", name: shown(w.title, 300) }, bundle: w.app || null, frame: w.frame });

  async function listed() {
    const listing = await eyes.windows();
    return listing?.ok ? listing.windows : [];
  }
  /** Windows worth sharing, front to back: ordinary ones, not ours, not private. */
  async function windows() {
    const own = new Set(ownPids());
    return (await listed()).filter((w) => w.layer === 0 && !w.private && !(w.app && privacy.listed(w.app)) && !own.has(w.pid) && w.frame?.width >= SMALLEST && w.frame?.height >= SMALLEST && (w.title || w.name));
  }

  const display = (id) => screens().find((s) => s.surface.id === id) ?? null;
  const ofApp = async (bundle) => {
    const found = (await windows()).find((w) => w.app === bundle);
    return found ? ofWindow(found) : null;
  };
  /** The screen nearest `rect` (the bar), for "This Mac". */
  const here = (rect) => {
    const nearest = rect ? screen.getDisplayMatching(rect) : screen.getPrimaryDisplay();
    return display(String(nearest?.id)) ?? screens()[0] ?? null;
  };
  /** What's still there of an earlier choice: the same window or screen, never another in its place. */
  async function still(choice) {
    if (choice.surface.kind === "display") return display(choice.surface.id);
    const found = (await windows()).find((w) => w.id === choice.surface.id);
    return found ? ofWindow(found) : null;
  }

  /** What they chose last, if it's still there. Only for the agent it was chosen for. */
  async function last(agentId) {
    const was = config.liveLast;
    if (!was || was.agentId !== agentId) return null;
    if (was.kind === "display") return display(was.id);
    return was.kind === "app" ? ofApp(was.app) : null;
  }
  function remember(agentId, { surface, bundle }) {
    if (surface.kind === "display") config.liveLast = { agentId, kind: "display", id: surface.id };
    else if (surface.kind === "window" && bundle) config.liveLast = { agentId, kind: "app", app: bundle };
    else return;
    save();
  }

  /**
   * The Mac app's own picker, naming the agent: what they choose, or null. With an `agentId`, the arrows
   * start at what they chose last for it; `title` and `action` say what else it's for.
   */
  async function pick({ agentId, agentName, title, action }) {
    const before = agentId ? await last(agentId) : null;
    let choices = new Map();
    const keyOf = (c) => (c ? `${c.surface.kind}:${c.surface.id}` : undefined);
    const list = async () => {
      const [open, whole] = [await windows(), screens()];
      choices = new Map([...whole, ...open.map(ofWindow)].map((c) => [keyOf(c), c]));
      return {
        displays: whole.map((c) => ({ key: keyOf(c), name: c.surface.name })),
        windows: await Promise.all(open.map(async (w) => ({ key: `window:${w.id}`, app: w.name, title: w.title, icon: await icon(w.path) }))),
        never: privacy.never(),
      };
    };
    const picture = async (key) => {
      const s = choices.get(key)?.surface;
      if (!s) return null;
      const taken = await eyes.picture({ ...(s.kind === "display" ? { display: Number(s.id) } : { window: s.id }), ...PICTURE });
      return taken?.ok && taken.image ? `data:image/jpeg;base64,${taken.image}` : null;
    };
    const key = await picker.pick({ agentName, list, picture, title, action, selected: keyOf(before) });
    return (key && choices.get(key)) || null;
  }

  return {
    pick,
    last,
    remember,
    here,
    still,
    ofApp,
    /** One window as it is now, private ones too, or null. */
    async window(id) {
      return (await listed()).find((w) => w.id === id) ?? null;
    },
    iconOfPid: async (pid) => icon((await listed()).find((w) => w.pid === pid)?.path),
    iconOfApp: async (bundle) => icon((await listed()).find((w) => w.app === bundle)?.path),
  };
}

module.exports = { createSurfaces };
