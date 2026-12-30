// What Bubble AI's pages may ask the browser engine for. Electron grants everything unless told
// otherwise, and once macOS lets this app record the screen (Point and Chat, live sessions), that
// "everything" includes the whole screen and the computer's sound, with no click and no sign. A page
// comes from the hub, so it never gets either: this app's own windows do the seeing (docs/everywhere.md).
const path = require("node:path");
const { isObsidianLink, isPage, isRemoteDesktopLink, onOrigin } = require("./trust.cjs");

/** The recording bar, this app's own page: it hears voice notes while a task is taught (teach-voice.cjs). */
const TEACH_BAR = path.join(__dirname, "teach-bar.html");

/**
 * @param {string} permission  Electron's name for it
 * @param {{ mediaTypes?: string[], requestingUrl?: string, securityOrigin?: string, externalURL?: string } | undefined} details
 * @param {string | null} origin  the hub that is open
 */
function pageMay(permission, details, origin) {
  if (permission === "display-capture") return false;
  // another app's link, opened by a frame with no click (ssh:, shortcuts:, …): only those a page may open anyway (main.cjs)
  if (permission === "openExternal") {
    const url = details?.externalURL ?? "";
    return isRemoteDesktopLink(url) || isObsidianLink(url) || /^mailto:/.test(url);
  }
  if (permission !== "media") return true;
  // the microphone, for a call on the hub's own page or a voice note in the recording bar, and nothing with it. A capture of the screen or
  // of a tab arrives as "media" with no types at all, so an empty list is a no too.
  const types = details?.mediaTypes, asker = details?.requestingUrl || details?.securityOrigin || "";
  return Array.isArray(types) && types.length === 1 && types[0] === "audio" && (onOrigin(asker, origin) || isPage(asker, TEACH_BAR));
}

/** Put it on a session; `origin` is asked each time, since the server can change. */
function guardPages(session, origin, log = () => {}) {
  session.setPermissionRequestHandler((_contents, permission, callback, details) => {
    const yes = pageMay(permission, details, origin());
    if (!yes) log(`refused a page's request for ${permission} (${(details?.mediaTypes ?? []).join(", ") || "no types"})`);
    callback(yes);
  });
}

module.exports = { pageMay, guardPages };
