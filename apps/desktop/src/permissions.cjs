// What this computer lets Bubble AI do for agents: the macOS permissions the first run asks for
// (Screen Recording, Accessibility, Microphone, Notifications), and turning the screen on for agents
// once they're allowed. Windows and Linux have no system prompts for these, so Bubble AI asks one question
// itself (consentPrompt) before the screen turns on for agents.

/** @typedef {"granted" | "denied" | "not-determined" | "restricted" | "unknown"} Status */

const IDS = ["screen", "accessibility", "microphone", "notifications"];

/** System Settings › Privacy & Security, pane by pane. */
const PANE = {
  screen: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
  accessibility: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
  microphone: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
  notifications: "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=ai.bubbleai.desktop",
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
  return {
    screen: media("screen"),
    accessibility: systemPreferences.isTrustedAccessibilityClient(false) ? "granted" : "not-determined",
    microphone: media("microphone"),
    notifications: notificationsAsked ? "granted" : "not-determined",
  };
}

/**
 * Should this computer's screen turn on for agents now? Only when nobody chose at the device yet
 * (the tray's "Let Me Use This Screen" writes shareScreen either way). On a Mac once agents can see
 * it and use the mouse and keyboard (the person allowed those in macOS's own prompts); on Windows
 * and Linux only once the person said yes to consentPrompt on this device (node.screenConsent).
 */
function screenShouldTurnOn({ platform, node, perms }) {
  if (node.shareScreen !== undefined || node.noScreen) return false;
  if (platform !== "darwin") return node.screenConsent === true;
  return perms.screen === "granted" && perms.accessibility === "granted";
}

/**
 * Whether this Windows or Linux device still has to be asked, and which question: "new" before its
 * screen has ever turned on for agents, "existing" for one an older Bubble AI turned on without
 * asking (shareScreen already true, never answered). False on a Mac (macOS asks), once answered, or
 * when someone turned it off at the tray.
 */
function consentNeeded({ platform, node }) {
  if (platform === "darwin" || node.screenConsent !== undefined || node.noScreen) return false;
  if (node.shareScreen === undefined) return "new";
  return node.shareScreen === true ? "existing" : false;
}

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
    detail: "Whoever is signed in as you can then open a terminal here, use command apps you add and run a project's checks, from any of your devices. Turn it off any time from the Bubble AI menu.",
    buttons: ["Allow", "Don’t Allow"],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  };
}

/** The one question Windows and Linux ask before agents can use the device (the Mac's wording, for Bubble AI). */
function consentPrompt(kind = "new") {
  if (kind === "existing") {
    return {
      message: "Keep this device on for Bubble AI agents?",
      detail: "Bubble AI agents can use this device: see its screen, move its mouse and type. An earlier version turned this on without asking. You can change it any time from the Bubble AI menu: Let Me Use This Screen from Bubble AI.",
      buttons: ["Keep on", "Turn off"],
    };
  }
  return {
    message: "Allow this device to be used in Bubble AI",
    detail: "Bubble AI agents will be able to use this device (see its screen, move its mouse and type) if enabled. You can turn it off any time from the Bubble AI menu: Let Me Use This Screen from Bubble AI.",
    buttons: ["Allow", "Not now"],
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
  if (id === "microphone") {
    if (systemPreferences.getMediaAccessStatus("microphone") === "not-determined") {
      await systemPreferences.askForMediaAccess("microphone");
      return "asked";
    }
  } else if (id === "accessibility") {
    // prompts the first time ("Bubble AI would like to control this computer") and lists the app in the pane
    if (systemPreferences.isTrustedAccessibilityClient(first)) return "asked";
    if (first) return "asked";
  } else if (id === "screen") {
    // looking at the screen once is what makes macOS ask, and puts Bubble AI in the list
    if (first && systemPreferences.getMediaAccessStatus("screen") !== "granted") {
      await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 1, height: 1 } }).catch(() => []);
      if (systemPreferences.getMediaAccessStatus("screen") !== "denied") return "asked";
    }
  } else if (id === "notifications") {
    notify("Notifications are on", "You'll hear here when an agent needs you.");
    return "asked";
  }
  await shell.openExternal(PANE[id]);
  return "opened";
}

module.exports = { IDS, PANE, permissionStatus, screenShouldTurnOn, consentNeeded, consentPrompt, fullAccessPrompt, ownCommandsPrompt, requestPermission };
