// Where things are on this Mac's screens, in global points: what covers what, which part of what's shared
// is meant, and which windows are the system's own. No Electron and no helper here, only sums.

const isRect = (r) => !!r && [r.x, r.y, r.width, r.height].every(Number.isFinite) && r.width > 0 && r.height > 0;
const center = (r) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
const inside = (r, p) => p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height;
const grow = (r, by) => ({ x: r.x - by, y: r.y - by, width: r.width + 2 * by, height: r.height + 2 * by });
const move = (r, dx, dy) => ({ x: r.x + dx, y: r.y + dy, width: r.width, height: r.height });
const sameSize = (a, b) => Math.abs(a.width - b.width) <= 1 && Math.abs(a.height - b.height) <= 1;
const sameRect = (a, b) => Math.abs(a.x - b.x) <= 1 && Math.abs(a.y - b.y) <= 1 && sameSize(a, b);

/** Where two rectangles meet, or null. */
function intersect(a, b) {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const width = Math.min(a.x + a.width, b.x + b.width) - x;
  const height = Math.min(a.y + a.height, b.y + b.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

/** How much of `r` lies under any of `over`, 0 to 1. Parts under two at once count once. */
function coveredShare(r, over) {
  const parts = over.map((o) => intersect(r, o)).filter(Boolean);
  if (!parts.length) return 0;
  const edges = [...new Set(parts.flatMap((p) => [p.x, p.x + p.width]))].sort((a, b) => a - b);
  let covered = 0;
  for (let i = 0; i + 1 < edges.length; i++) {
    const [left, right] = [edges[i], edges[i + 1]];
    let tall = 0;
    let done = -Infinity;
    for (const p of parts.filter((q) => q.x <= left && q.x + q.width >= right).sort((a, b) => a.y - b.y)) {
      tall += Math.max(0, p.y + p.height - Math.max(p.y, done));
      done = Math.max(done, p.y + p.height);
    }
    covered += tall * (right - left);
  }
  return covered / (r.width * r.height);
}

/** Behind something: its middle, or half of it. */
const hidden = (r, over) => over.some((o) => inside(o, center(r))) || coveredShare(r, over) >= 0.5;

/**
 * A sheet is a window of its own but part of the one it hangs on: the same app's, without a title, centred
 * in its top half. Anything else of that app over it is another window, which they didn't share.
 */
const attached = (w, to) =>
  w.pid === to.pid && !w.private && !w.title && w.layer === 0 && coveredShare(w.frame, [to.frame]) >= 0.95 &&
  Math.abs(center(w.frame).x - center(to.frame).x) <= 8 + to.frame.width / 40 && w.frame.y <= to.frame.y + to.frame.height / 2;

/**
 * A floating window over nearly all of a screen is a screen tool's see-through sheet: it covers nothing
 * (bubble-eyes has the same rule). A system app's or a private one is taken at its word.
 */
const sheer = (w, displays) => w.layer > 0 && !w.private && !isSystemApp(w) && displays.some((d) => coveredShare(d.bounds, [w.frame]) > 0.9);

/** The windows in front of `window` that cover what's under them (`windows` front to back; `displays`: Electron's). */
const above = (windows, window, displays) => windows.slice(0, windows.indexOf(window)).filter((w) => !attached(w, window) && !sheer(w, displays));
/** The same, as their frames. */
const inFront = (windows, window, displays) => above(windows, window, displays).map((w) => w.frame);

/** A part given as fractions, cut to what there is, so it never reaches outside it. Null for nothing. */
function cleanPart(part) {
  if (!part || ![part.x, part.y, part.width, part.height].every(Number.isFinite)) return null;
  const within = (n) => Math.min(1, Math.max(0, n));
  const [x, y] = [within(part.x), within(part.y)];
  const width = within(part.x + part.width) - x;
  const height = within(part.y + part.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}
const fromPart = (r, p) => ({ x: r.x + p.x * r.width, y: r.y + p.y * r.height, width: p.width * r.width, height: p.height * r.height });

/** Apps whose windows are the system's own questions: nothing is ever drawn on them, or over them. */
const SYSTEM = new Set([
  "com.apple.securityagent", "com.apple.coreautha", "com.apple.localauthentication.uiagent", "com.apple.usernotificationcenter",
  "com.apple.coreservicesuiagent", "com.apple.coreservices.uiagent", "com.apple.loginwindow", "com.apple.notificationcenterui",
  "com.apple.universalaccessauthwarn", "com.apple.accessibility.universalaccessauthwarn",
]);
const isSystemApp = (w) => SYSTEM.has(String(w.app).toLowerCase());
/** A system app's window, or an alert or panel above ordinary windows (level 8 and up). */
const isSystem = (w) => w.layer >= 8 || isSystemApp(w);

module.exports = { isRect, center, inside, grow, move, sameSize, sameRect, intersect, coveredShare, hidden, attached, sheer, above, inFront, cleanPart, fromPart, isSystem };
