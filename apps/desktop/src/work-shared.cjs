// What's shared right now: which screen or window, watched so its brackets and marks follow it, and let go
// of the moment it closes or turns private. A window that's only out of sight (minimized, its app hidden, on
// another desktop) stays shared, without brackets, until it's back. Nothing else is ever shown in its place.
const NOTHING = { surface: { kind: "none" }, bundle: null };

/** `see`: work-see.cjs. `signs`: work-signs.cjs. `onLost(why)`: what was shared can't be any more. */
function createShared({ eyes, screen, signs, see, isPrivate, onLost }) {
  let current = NOTHING;
  let frame = null;
  let paused = false;
  /** the shared window is out of sight for now */
  let away = false;
  let offs = [];
  /** moves on with every change: a late answer about what was shared before is ignored */
  let generation = 0;

  const sharing = () => current.surface.kind !== "none";

  /** The corner brackets, on the screen or round the window, as it is now. */
  function brackets() {
    const s = current.surface;
    if (paused || away || s.kind === "none") return signs.see(null);
    if (s.kind === "display") {
      const found = screen.getAllDisplays().find((d) => String(d.id) === s.id);
      return signs.see(found ? { kind: "display", bounds: found.bounds } : null);
    }
    signs.see(frame ? { kind: "window", frame, windowId: s.id } : null);
  }

  /** a check that events asked for is under way */
  let looking = null;

  /** False, and let go of, when the shared window has turned private. */
  async function check() {
    const s = current.surface, mine = generation;
    if (s.kind !== "window" || paused) return true;
    const listing = await eyes.windows();
    if (mine !== generation || !listing?.ok) return true;
    const found = listing.windows.find((w) => w.id === s.id);
    away = !found;
    if (!found) {
      brackets();
      return true;
    }
    const secret = found.private || (!!current.bundle && (await isPrivate(current.bundle, found.pid, s.id)));
    if (mine !== generation) return true;
    if (secret) {
      onLost("private");
      return false;
    }
    frame = found.frame;
    brackets();
    return true;
  }

  /** Events come in bursts: one check for all of them at a time. */
  const soon = () => (looking ??= check().finally(() => (looking = null)));

  function listen() {
    const s = current.surface;
    const mine = (id) => s.kind === "window" && id === s.id;
    offs = [
      eyes.on("moved", (e) => {
        if (!mine(e?.window) || !e.frame) return;
        frame = e.frame;
        brackets();
      }),
      eyes.on("gone", (e) => {
        // out of sight isn't closed: it's told again when it's back
        if (mine(e?.window) && e.why === "hidden") {
          away = true;
          return brackets();
        }
        if (mine(e?.window) || (s.kind === "display" && e?.display === s.id) || e?.why === "stopped") onLost(e.why);
      }),
      eyes.on("window", () => void soon()),
      eyes.on("changed", () => void soon()),
      // the brackets go back right above theirs; one that turned private is only told this way
      eyes.on("front", () => {
        brackets();
        void soon();
      }),
      eyes.on("restarted", () => void soon()),
    ];
    // a screen given another size (a projector can change it): its corners go to the new ones
    const resized = () => { if (current.surface.kind === "display") brackets(); };
    screen.on("display-metrics-changed", resized);
    offs.push(() => screen.removeListener("display-metrics-changed", resized));
  }

  function watch() {
    const mine = generation, s = current.surface;
    void eyes.watch(s).then((answer) => {
      // brackets that can't follow their window would mislead: that window isn't shared after all
      if (mine === generation && s.kind === "window" && answer?.ok === false) onLost(answer.code === "gone" ? "closed" : answer.code === "private" ? "private" : "stopped");
    });
    brackets();
    void check();
  }

  return {
    /** Share this choice (null: nothing). `paused` keeps it for later, unwatched and without brackets. */
    set(next, { agent, paused: held = false } = {}) {
      generation++;
      for (const off of offs.splice(0)) off();
      const had = sharing();
      current = next ?? NOTHING;
      paused = held;
      away = false;
      frame = current.frame ?? null;
      see.share(sharing() ? current.surface : null, { agent });
      if (!sharing()) {
        if (had) void eyes.unwatch();
        return brackets();
      }
      listen();
      if (paused) brackets();
      else watch();
    },
    /** Pausing stops watching and takes the brackets down; what's shared is kept. */
    pause(on) {
      if (paused === !!on) return;
      paused = !!on;
      generation++;
      if (!sharing()) return;
      if (!paused) return watch();
      void eyes.unwatch();
      brackets();
    },
    check,
  };
}

module.exports = { createShared, NOTHING };
