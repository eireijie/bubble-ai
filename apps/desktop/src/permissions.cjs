// The macOS permissions Bubble AI asks for, all optional: the microphone for calls, notifications, and
// Accessibility for working in this Mac's apps together (work.cjs), which its person starts here and
// allows app by app. Nobody controls this Mac's screen or input from anywhere else.

/** @typedef {"granted" | "denied" | "not-determined" | "restricted" | "unknown"} Status */

const IDS = ["accessibility", "microphone", "notifications"];

/** System Settings › Privacy & Security, pane by pane. */
const PANE = {
  accessibility: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
  microphone: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
  // for pointing at your own screen (Point and Chat); not one the page can ask for, so it isn't in IDS
  screen: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
  // for "Hey Bubble" (wake.cjs) and shared sound (sound.cjs): the older speech engine's permission, and where an English for dictation is added
  speech: "x-apple.systempreferences:com.apple.preference.security?Privacy_SpeechRecognition",
  keyboard: "x-apple.systempreferences:com.apple.Keyboard-Settings.extension",
  notifications: `x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=${require("./identity.cjs").identity.bundleId}`,
};

/**
 * Where each permission stands. macOS has no way to read the notifications answer, so it counts as
 * allowed once Bubble AI asked (the first notification is when macOS asks).
 * @param {{ platform: string, systemPreferences: any, notificationsAsked?: boolean }} o
 * @returns {Record<string, Status>}
 */
function permissionStatus({ platform, systemPreferences, notificationsAsked }) {
  if (platform !== "darwin") return Object.fromEntries(IDS.map((id) => [id, "granted"]));
  const media = (kind) => {
    try {
      return systemPreferences.getMediaAccessStatus(kind) || "unknown";
    } catch {
      return "unknown";
    }
  };
  let trusted = false;
  try { trusted = !!systemPreferences.isTrustedAccessibilityClient(false); } catch {}
  return {
    accessibility: trusted ? "granted" : "not-determined",
    microphone: media("microphone"),
    notifications: notificationsAsked ? "granted" : "not-determined",
  };
}

/**
 * Before System Settings opens on "screen" or "accessibility": macOS is asked first, by looking (one dot of the
 * screen) or by its own question. That's what puts Bubble AI in the list those panes show; without it, someone
 * is sent to a list it isn't in.
 */
async function askFirst(kind, { systemPreferences, desktopCapturer }) {
  try {
    if (kind === "screen") await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 1, height: 1 } });
    else if (kind === "accessibility") systemPreferences.isTrustedAccessibilityClient(true);
  } catch {
    // a no is an error here; the pane still opens
  }
}

/** Compatibility helpers: legacy permission/consent grants never enable personal control. */
function screenShouldTurnOn() { return false; }
function consentNeeded() { return false; }

/**
 * The question before agents get full access here (the menu's Allow Full Access on This Computer).
 * It reaches only the agents someone set to it in Bubble AI. Don't Allow is what Enter and Esc mean.
 */
function fullAccessPrompt(platform = process.platform) {
  const here = platform === "darwin" ? "this Mac" : platform === "win32" ? "this PC" : "this computer";
  return {
    message: `Allow full access on ${here}?`,
    detail: "Agents you set to Full access or Bypass permissions can open any file and run any command here, as you. Other agents stay in their own folders. Turn it off any time from this menu.",
    buttons: ["Allow", "Don’t Allow"],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  };
}

/** The question before commands someone starts in Bubble AI may run here. Don't Allow is what Enter and Esc mean. */
function ownCommandsPrompt(platform = process.platform) {
  const here = platform === "darwin" ? "this Mac" : platform === "win32" ? "this PC" : "this computer";
  return {
    message: `Allow commands from Bubble AI on ${here}?`,
    detail: "Whoever is signed in as you can then open an AI app's setup screen here, use command apps you add and run a project's checks, from any of your devices. Turn it off any time from the Bubble AI menu.",
    buttons: ["Allow", "Don’t Allow"],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  };
}

/**
 * The Allow button: macOS's own prompt where there is one, else the right pane of System Settings
 * (macOS asks once; after that only the switch there changes the answer).
 * @returns {Promise<"asked" | "opened">}
 */
async function requestPermission(id, { platform, systemPreferences, shell, desktopCapturer, notify, asked = new Set() }) {
  if (platform !== "darwin" || !IDS.includes(id)) return "asked";
  // a second click: macOS won't ask again, so the switch in System Settings it is
  const first = !asked.has(id);
  asked.add(id);
  if (id === "accessibility") {
    // macOS shows its own question once, with a button to the right switch
    if (first && !systemPreferences.isTrustedAccessibilityClient(true)) return "asked";
  } else if (id === "microphone") {
    if (systemPreferences.getMediaAccessStatus("microphone") === "not-determined") {
      await systemPreferences.askForMediaAccess("microphone");
      return "asked";
    }
  } else if (id === "notifications") {
    notify("Notifications are on", "You'll hear here when an agent needs you.");
    return "asked";
  }
  await shell.openExternal(PANE[id]);
  return "opened";
}

module.exports = { IDS, PANE, askFirst, permissionStatus, screenShouldTurnOn, consentNeeded, fullAccessPrompt, ownCommandsPrompt, requestPermission };
