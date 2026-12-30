// Whose sound may be heard while something is shared: worked out from what bubble-eyes lists and the windows
// bubble-sound finds, never taken from anyone else. Only sums, no helper here. Sound can't be told apart by
// window, so an app is heard whole or not at all, and whatever can't be told leaves it out.
const { RELEASE, BETA } = require("./identity.cjs");
const { intersect } = require("./work-screen.cjs");
const { clean } = require("./work-plain.cjs");

/** Bubble AI's own apps and their helpers are never heard, whatever bubble-eyes lists. */
const OWN = [RELEASE.bundleId, BETA.bundleId];
const ours = (bundle) => OWN.some((id) => bundle.toLowerCase().startsWith(id));
const onScreen = (windows, pid) => windows.some((w) => w.pid === pid && w.layer === 0);

/**
 * The apps what's shared is about, as `pid → { bundle, name }`: one window shared, that window's app; a whole
 * screen, those with a window on it. One heard `before` that is only out of sight now stays; one whose windows
 * are all on another screen goes. `bounds`: the shared screen's, when one is.
 */
function candidates({ surface, bounds, windows, before }) {
  const found = new Map();
  const add = (w) => found.set(w.pid, { bundle: String(w.app ?? ""), name: String(w.name ?? "") });
  if (surface.kind === "window") {
    const shared = windows.find((w) => w.id === surface.id);
    if (shared) add(shared);
    else for (const [pid, app] of before) found.set(pid, app);
  } else if (bounds) {
    for (const w of windows) if (w.layer === 0 && intersect(w.frame, bounds)) add(w);
    for (const [pid, app] of before) if (!onScreen(windows, pid)) found.set(pid, app);
  }
  return found;
}

/**
 * Of those, the ones that may be heard, and a few words on a browser that isn't. `answer`: bubble-sound's
 * windows of them (`{ windows: [{id, pid}], browsers: [pid] }`). `seen`: the windows seen here as not private,
 * kept up to date from `windows`.
 */
function allowed({ windows, found, answer, seen }) {
  for (const w of windows) {
    if (w.private) seen.delete(w.id);
    else seen.add(w.id);
  }
  const apps = new Map();
  let note = "";
  for (const [pid, app] of found) {
    if (ours(app.bundle)) continue;
    const browser = answer.browsers.includes(pid);
    const name = clean(app.name, 60) || "an app";
    if (windows.some((w) => w.private && (w.pid === pid || (app.bundle && w.app === app.bundle)))) {
      // also a browser that couldn't be asked in time, or shows Bubble AI
      if (browser) note ||= `Not hearing ${name}: it may have a private window`;
      continue;
    }
    const listed = answer.windows.filter((w) => w.pid === pid);
    if (browser) {
      // a window on another desktop or in the Dock may be a private one: only windows seen to be fine will do
      if (!listed.length || listed.some((w) => !seen.has(w.id))) {
        note ||= `Not hearing ${name}: it has a window that can't be checked`;
        continue;
      }
      // neither showing nor with a window left: it quit, or closed them all
    } else if (!listed.length && !onScreen(windows, pid)) continue;
    apps.set(pid, app);
  }
  return { apps, note };
}

module.exports = { candidates, allowed };
