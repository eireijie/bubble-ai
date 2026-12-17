// Optional desktop audio and notification permissions. Personal screen/input control is not part of core.

/** @typedef {"granted" | "denied" | "not-determined" | "restricted" | "unknown"} Status */

const IDS = ["microphone", "notifications"];

/** System Settings › Privacy & Security, pane by pane. */
const PANE = {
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
    microphone: media("microphone"),
    notifications: notificationsAsked ? "granted" : "not-determined",
  };
}

/** Compatibility helpers: legacy permission/consent grants never enable personal control. */
function screenShouldTurnOn() { return false; }
function consentNeeded() { return false; }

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
  } else if (id === "notifications") {
    notify("Notifications are on", "You'll hear here when an agent needs you.");
    return "asked";
  }
  await shell.openExternal(PANE[id]);
  return "opened";
}

module.exports = { IDS, PANE, permissionStatus, screenShouldTurnOn, consentNeeded, requestPermission };
