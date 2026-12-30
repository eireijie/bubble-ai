// Everything the menu bar icon used to hold, for Bubble AI's own Settings: one snapshot of this
// computer's state, and one checked way to change it. The tray stays a launcher; nothing that was
// only there is lost, since every switch here has a row in Settings › Devices or Settings › About.
// The bubble, "Hey Bubble", the shortcuts and what's kept private are changed here too. Stricter is at
// once; looser is the app's own question, so the hub's page can't do it by itself.
const { NAMES } = require("./shortcuts.cjs");

const SIZES = [40, 56, 72];

/** What the page may ask for, and what each one takes. */
const ACTIONS = {
  copyAddress: "string",
  connectDevice: "none",
  disconnectDevice: "none",
  paused: "boolean",
  pendingCloud: "none",
  anotherServer: "none",
  autoUpdate: "boolean",
  showLogs: "none",
  bubbleShown: "boolean",
  bubbleAgent: "agent",
  bubbleOverFullscreen: "boolean",
  bubbleSize: "size",
  bubbleOpacity: "opacity",
  bubbleTuck: "boolean",
  heyBubble: "boolean",
  heyBubbleOverSound: "boolean",
  fixHeyBubble: "none",
  recordShortcut: "shortcut",
  checkShortcuts: "none",
  addPrivateApp: "none",
  removePrivateApp: "string",
  pictures: "pictures",
  removeAllowed: "string",
  openSeen: "none",
};

const KINDS = {
  none: (v) => v === undefined || v === null,
  boolean: (v) => typeof v === "boolean",
  string: (v) => typeof v === "string" && v.length > 0 && v.length < 300,
  // an agent's id, or null for "the lead (or first) agent"
  agent: (v) => v === null || (typeof v === "string" && v.length > 0 && v.length < 200),
  size: (v) => SIZES.includes(v),
  opacity: (v) => Number.isFinite(v) && v >= 0.4 && v <= 1,
  // a shortcut to wait for new keys for, or null to stop waiting
  shortcut: (v) => v === null || NAMES.includes(v),
  pictures: (v) => v === "send" || v === "words",
};

/** Is this a call the page may make, with a value of the right kind? */
function validAction(action, value) {
  return typeof action === "string" && Object.hasOwn(ACTIONS, action) && KINDS[ACTIONS[action]](value);
}

/**
 * `ask(question)` is the app's own yes or no, in its own question window (work-ask.cjs). `shortcuts`, `privacy`,
 * `wake` ("Hey Bubble", wake.cjs), `allowed` (the apps an agent may always use) and `openSeen` may be missing.
 * @param {{
 *   platform: string,
 *   name?: string,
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
 *   setPaused: (on: boolean) => unknown,
 *   pendingCloud: () => void,
 *   anotherServer: () => void,
 *   showLogs: () => unknown,
 *   copy: (text: string) => void,
 *   buddy: { state: () => any, set: (patch: Record<string, any>) => void },
 *   wake?: { state: () => any, turnOn: () => unknown, turnOff: () => void, fix: () => void, onChange: (fn: () => void) => unknown },
 *   shortcuts?: any,
 *   privacy?: any,
 *   allowed?: { list: () => { id: string, agent: string, app: string, icon?: string | null }[], remove: (id: string) => unknown },
 *   openSeen?: () => void,
 *   ask?: (question: string, signal?: AbortSignal) => Promise<boolean>,
 * }} d
 */
function createDesktopSettings(d) {
  const watchers = new Set();
  const changed = () => {
    for (const fn of watchers) fn();
  };
  d.shortcuts?.onChange(changed);
  d.wake?.onChange(changed);
  d.privacy?.onChange((what) => {
    if (what !== "seen") changed();
  });

  const allowed = () => (d.allowed?.list() ?? []).map(({ id, agent, app, icon }) => ({ id, agent, app, icon: icon ?? null }));

  function state() {
    const n = d.node() || {};
    const service = d.deviceBy() === "service";
    const running = service || d.deviceRunning();
    const waiting = d.deviceWaiting();
    const isDevice = running || d.deviceHere();
    return {
      platform: d.platform,
      name: d.name,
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
        paused: isDevice && !!n.paused,
      },
      updates: { auto: d.config.autoUpdate !== false },
      bubble: d.buddy.state(),
      ...(d.wake ? { heyBubble: d.wake.state() } : {}),
      ...(d.shortcuts ? { shortcuts: { list: d.shortcuts.list(), recording: d.shortcuts.recording() } } : {}),
      ...(d.privacy ? { privacy: { ...d.privacy.state(), allowed: allowed() } } : {}),
    };
  }

  let asking = false;
  /** Takes back the last question about new shortcut keys, and no other: nothing else is given its signal. */
  let keysQuestion = null;
  /** The app's own question. One at a time, and anything but a yes is a no. `takeBack`: `keysQuestion`'s signal, or nothing. */
  async function yes(question, ...takeBack) {
    if (asking || !d.ask) return false;
    asking = true;
    try {
      return (await d.ask(question, ...takeBack)) === true;
    } catch {
      return false;
    } finally {
      asking = false;
    }
  }

  /** May a page connect this computer? Its person took agents off it, so putting them back is theirs to say. */
  async function connectAsked(who = {}) {
    return !(who.page && d.config.device === false) || yes("Let agents use this computer?");
  }

  /**
   * Do one thing that was asked for; answers with the state after it, or as it was when they said no
   * (null when refused). `who`: `page` when the hub's page asks, and the window it asks from.
   */
  async function act(action, value, who = {}) {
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
        if (await connectAsked(who)) await d.connectDevice();
        break;
      case "disconnectDevice":
        if (s.device.service) return null;
        d.disconnectDevice();
        break;
      case "paused":
        if (!s.device.isDevice) return null;
        // letting agents back is the app's own question: this may be the hub's page asking
        await d.setPaused(value);
        break;
      case "pendingCloud":
        if (!s.server.pendingCloud) return null;
        d.pendingCloud();
        break;
      case "anotherServer":
        d.anotherServer();
        break;
      case "autoUpdate":
        if (!value && who.page && s.updates.auto && !(await yes("Turn off automatic updates?"))) break;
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
      case "bubbleSize":
        d.buddy.set({ size: value });
        break;
      case "bubbleOpacity":
        d.buddy.set({ opacity: value });
        break;
      case "bubbleTuck":
        d.buddy.set({ tuck: value });
        break;
      case "heyBubble":
        if (!s.heyBubble) return null;
        if (!value) d.wake.turnOff();
        else if (!s.heyBubble.can) return null;
        // an open microphone is its person's to allow: the hub's page can only ask for the question
        else if (!s.heyBubble.on && (await yes("Let Bubble listen for “Hey Bubble”?"))) await d.wake.turnOn();
        break;
      case "heyBubbleOverSound":
        if (!s.heyBubble?.can) return null;
        // listening more is asked, as above; listening less is at once
        if (!value) d.wake.setOverSound(false);
        else if (!s.heyBubble.overSound && (await yes("Listen for “Hey Bubble” while other apps play sound?"))) d.wake.setOverSound(true);
        break;
      case "fixHeyBubble":
        if (!s.heyBubble?.fix) return null;
        d.wake.fix();
        break;
      case "recordShortcut":
        // the keys are heard from the main window's page only (shortcuts.cjs)
        if (!d.shortcuts || !who.page || !who.window) return null;
        if (value === null) d.shortcuts.cancelRecording();
        else {
          // starting over: a question still up about keys pressed before gets a no. Left up, the new ones would be
          // refused without a word, and its yes would set the old ones
          keysQuestion?.abort();
          // which keys do something on this computer isn't the page's to change: once they're pressed, the app asks
          d.shortcuts.record(value, who.window.webContents, (keys, name) => {
            keysQuestion = new AbortController();
            return yes(`Use ${keys} for ${name}?`, keysQuestion.signal);
          });
        }
        break;
      case "checkShortcuts":
        if (!d.shortcuts) return null;
        await d.shortcuts.check({ notes: true });
        break;
      case "addPrivateApp":
        if (!s.privacy?.apps) return null;
        await d.privacy.addApp(who.window);
        break;
      case "removePrivateApp": {
        const app = s.privacy?.apps?.find((a) => a.id === value);
        if (!app) return null;
        if (await yes(`Let agents see ${app.name} again?`)) d.privacy.removeApp(value);
        break;
      }
      case "pictures":
        if (!s.privacy) return null;
        if (value === "send" && s.privacy.pictures === "words" && !(await yes("Send pictures of your screen again?"))) break;
        d.privacy.setPictures(value);
        break;
      case "removeAllowed":
        if (!s.privacy?.allowed.some((a) => a.id === value)) return null;
        await d.allowed.remove(value);
        break;
      case "openSeen":
        if (!d.openSeen) return null;
        d.openSeen();
        break;
    }
    return state();
  }

  return {
    state,
    act,
    connectAsked,
    /** Hear that the shortcuts or what's kept private changed; returns how to stop. */
    onChange(fn) {
      watchers.add(fn);
      return () => watchers.delete(fn);
    },
  };
}

module.exports = { ACTIONS, validAction, createDesktopSettings };
