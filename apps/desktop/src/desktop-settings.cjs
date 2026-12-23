// Everything the menu bar icon used to hold, for Bubble AI's own Settings: one snapshot of this
// computer's state, and one checked way to change it. The tray stays a launcher; nothing that was
// only there is lost, since every switch here has a row in Settings › Devices or Settings › About.

/** What the page may ask for, and what each one takes. */
const ACTIONS = {
  copyAddress: "string",
  connectDevice: "none",
  disconnectDevice: "none",
  shareScreen: "boolean",
  screenCode: "none",
  paused: "boolean",
  pendingCloud: "none",
  anotherServer: "none",
  autoUpdate: "boolean",
  showLogs: "none",
  bubbleShown: "boolean",
  bubbleAgent: "agent",
  bubbleOverFullscreen: "boolean",
};

/** Is this a call the page may make, with a value of the right kind? */
function validAction(action, value) {
  const kind = typeof action === "string" && Object.hasOwn(ACTIONS, action) ? ACTIONS[action] : null;
  if (!kind) return false;
  if (kind === "none") return value === undefined || value === null;
  if (kind === "boolean") return typeof value === "boolean";
  if (kind === "string") return typeof value === "string" && value.length > 0 && value.length < 300;
  // an agent's id, or null for "the lead (or first) agent"
  return value === null || (typeof value === "string" && value.length > 0 && value.length < 200);
}

/**
 * @param {{
 *   platform: string,
 *   config: Record<string, any>,
 *   save: () => void,
 *   refresh: () => void,
 *   hubLine: () => string,
 *   deviceLine: () => string,
 *   hubOrigin: () => string | null,
 *   addresses: () => string[],
 *   node: () => Record<string, any>,
 *   deviceRunning: () => boolean,
 *   deviceBy: () => string,
 *   deviceWaiting: () => boolean,
 *   deviceHere: () => boolean,
 *   connectDevice: () => unknown,
 *   disconnectDevice: () => unknown,
 *   setDeviceFlag: (key: "shareScreen" | "paused", on: boolean) => void,
 *   screenCode: (change: boolean) => void,
 *   pendingCloud: () => void,
 *   anotherServer: () => void,
 *   showLogs: () => unknown,
 *   copy: (text: string) => void,
 *   buddy: { state: () => any, set: (patch: Record<string, any>) => void },
 * }} d
 */
function createDesktopSettings(d) {
  function state() {
    const n = d.node() || {};
    const service = d.deviceBy() === "service";
    const running = service || d.deviceRunning();
    const waiting = d.deviceWaiting();
    const isDevice = running || d.deviceHere();
    const screen = !!n.shareScreen && !n.noScreen;
    return {
      platform: d.platform,
      server: {
        status: d.hubLine(),
        mode: d.config.mode ?? null,
        // other computers join a server running here at one of these
        addresses: d.config.mode === "local" && d.hubOrigin() ? d.addresses() : [],
        pendingCloud: !!d.config.cloudPending,
      },
      device: {
        status: d.deviceLine(),
        // on (or about to be): the switch reads On; a service keeps running whatever the app says
        on: running || waiting,
        waiting,
        service,
        canConnect: !!d.hubOrigin(),
        isDevice,
        shareScreen: isDevice && screen,
        screenCode: !!n.screenCode,
        paused: isDevice && !!n.paused,
      },
      updates: { auto: d.config.autoUpdate !== false },
      bubble: d.buddy.state(),
    };
  }

  /** Do one thing the page asked for; answers with the state after it (null when refused). */
  async function act(action, value) {
    if (!validAction(action, value)) return null;
    const s = state();
    switch (action) {
      case "copyAddress":
        // only one of the addresses this computer really has
        if (!s.server.addresses.includes(value)) return null;
        d.copy(value);
        break;
      case "connectDevice":
        if (!s.device.canConnect) return null;
        await d.connectDevice();
        break;
      case "disconnectDevice":
        if (s.device.service) return null;
        d.disconnectDevice();
        break;
      case "shareScreen":
      case "paused":
        if (!s.device.isDevice) return null;
        d.setDeviceFlag(action, value);
        break;
      case "screenCode":
        if (!s.device.shareScreen) return null;
        d.screenCode(s.device.screenCode);
        break;
      case "pendingCloud":
        if (!s.server.pendingCloud) return null;
        d.pendingCloud();
        break;
      case "anotherServer":
        d.anotherServer();
        break;
      case "autoUpdate":
        d.config.autoUpdate = value;
        d.save();
        d.refresh();
        break;
      case "showLogs":
        await d.showLogs();
        break;
      case "bubbleShown":
        d.buddy.set({ shown: value });
        break;
      case "bubbleAgent":
        if (value !== null && !s.bubble.agents.some((a) => a.id === value)) return null;
        d.buddy.set({ agentId: value, shown: true });
        break;
      case "bubbleOverFullscreen":
        if (s.bubble.overFullscreen === null) return null;
        d.buddy.set({ overFullscreen: value });
        break;
    }
    return state();
  }

  return { state, act };
}

module.exports = { ACTIONS, validAction, createDesktopSettings };
