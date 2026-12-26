// What the desktop app adds to pages: the web app can set the Dock badge and connect this
// computer as a device; the app's own setup page gets its setup calls.
const { contextBridge, ipcRenderer } = require("electron");

/** Hear one kind of message; returns how to stop. */
function on(channel, fn) {
  const listener = (_event, data) => fn(data);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld("wispDesktop", {
  setBadge: (n) => ipcRenderer.send("badge", n),
  platform: process.platform,
  /** "inset": Mac traffic lights over the page's top-left; "overlay": Windows buttons over its top-right; "native": the OS frame */
  titleBar: process.platform === "darwin" ? "inset" : process.platform === "win32" ? "overlay" : "native",
  setTitleBarColors: (bg, fg) => ipcRenderer.send("titlebar:colors", bg, fg),
  focus: () => ipcRenderer.send("desktop:focus"),
  info: () => ipcRenderer.invoke("desktop:info"),
  /** ask, in the app's own window, to allow commands from Bubble AI on this computer; true once they are */
  allowCommands: () => ipcRenderer.invoke("commands:allow"),
  connectDevice: (claim) => ipcRenderer.invoke("desktop:connect-device", claim),
  /** this computer as a device of the open Bubble AI: its id (null when it isn't one), and agents using it or not */
  thisDevice: {
    id: () => ipcRenderer.invoke("device:id"),
    /** true stops agents at once; false asks here, in the app's own window, first. Resolves to how it is now */
    setPaused: (paused) => ipcRenderer.invoke("device:pause", paused),
    /** { agentId, name, approvalId? }: asks here, in the app's own question. Resolves to "job", "off" (until turned off) or null for no */
    giveFullAccess: (o) => ipcRenderer.invoke("device:full-access", { agentId: o?.agentId, name: o?.name, approvalId: o?.approvalId ?? null }),
  },
  /** save a file into Downloads; resolves to the name it got there, or null */
  saveFile: (name, bytes) => ipcRenderer.invoke("file:save", name, bytes),
  notifications: {
    openSettings: () => ipcRenderer.invoke("notifications:open-settings"),
  },
  permissions: {
    status: () => ipcRenderer.invoke("permissions:status"),
    request: (id) => ipcRenderer.invoke("permissions:request", id),
  },
  microphone: {
    status: () => ipcRenderer.invoke("microphone:status"),
    request: () => ipcRenderer.invoke("microphone:request"),
    openSettings: () => ipcRenderer.invoke("microphone:open-settings"),
  },
  // call listening on this Mac (absent when this build or computer has no helper)
  ...(process.argv?.includes("--bubble-listen")
    ? {
        listen: {
          /** { language } → { id }, or null when refused */
          start: (options) => ipcRenderer.invoke("listen:start", options),
          /** 16 kHz mono 16-bit PCM; resolves when taken, false once that call is over */
          audio: (id, chunk) => ipcRenderer.invoke("listen:audio", id, chunk),
          stop: (id) => ipcRenderer.send("listen:stop", id),
          /** ready, partial, final, error, needs-language, each with its call's id; returns unsubscribe */
          onEvent: (fn) => {
            const listener = (_event, event) => fn(event);
            ipcRenderer.on("listen:event", listener);
            return () => ipcRenderer.removeListener("listen:event", listener);
          },
        },
      }
    : {}),
  // working in this Mac's apps with an agent (absent when this build or computer can't)
  ...(process.argv?.includes("--bubble-hands")
    ? {
        work: {
          /** { accessibility, screen }: what macOS has let Bubble AI do */
          status: () => ipcRenderer.invoke("work:status"),
          /** macOS's own question about Accessibility */
          requestAccess: () => ipcRenderer.invoke("work:access"),
          /** { agentName } → { id }, { declined } when they said not now, or null without a click in Bubble AI's window */
          start: (options) => ipcRenderer.invoke("work:start", options),
          act: (id, request) => ipcRenderer.invoke("work:act", id, request),
          stop: (id) => ipcRenderer.invoke("work:stop", id),
          /** how the call looks now, for the strip at the top */
          show: (state) => ipcRenderer.send("work:state", state),
          onCommand: (fn) => on("work:command", fn),
          onOver: (fn) => on("work:over", fn),
        },
      }
    : {}),
  removal: {
    available: () => ipcRenderer.invoke("removal:available"),
    open: () => ipcRenderer.invoke("removal:open"),
  },
  updates: {
    status: () => ipcRenderer.invoke("updates:status"),
    check: () => ipcRenderer.invoke("updates:check"),
    restart: () => ipcRenderer.invoke("updates:restart"),
  },
  buddy: {
    agents: (agents, leadId) => ipcRenderer.send("buddy:agents", agents, leadId),
    settings: () => ipcRenderer.invoke("buddy:settings"),
    onSettings: (fn) => {
      const listener = (_event, settings) => fn(settings);
      ipcRenderer.on("buddy:settings", listener);
      return () => ipcRenderer.removeListener("buddy:settings", listener);
    },
    onPointer: (fn) => {
      const listener = (_event, point) => fn(point);
      ipcRenderer.on("buddy:pointer", listener);
      return () => ipcRenderer.removeListener("buddy:pointer", listener);
    },
    ignoreMouse: (ignore) => ipcRenderer.send("buddy:ignore", ignore),
    expand: (expanded) => ipcRenderer.send("buddy:expand", expanded),
    drag: (phase) => ipcRenderer.send("buddy:drag", phase),
    open: (route) => ipcRenderer.send("buddy:open", route),
  },
});

if (location.protocol === "file:")
  contextBridge.exposeInMainWorld("wispSetup", {
    check: () => ipcRenderer.invoke("setup:check"),
    create: (opts) => ipcRenderer.invoke("setup:create", opts),
    open: () => ipcRenderer.invoke("setup:open"),
    returnToServer: () => ipcRenderer.invoke("setup:return"),
    discover: () => ipcRenderer.invoke("setup:discover"),
    requestJoin: (input) => ipcRenderer.invoke("setup:request-join", input),
    pollJoin: () => ipcRenderer.invoke("setup:poll-join"),
    cancelJoin: () => ipcRenderer.invoke("setup:cancel-join"),
    retry: () => ipcRenderer.invoke("setup:retry"),
    cloudProviders: () => ipcRenderer.invoke("setup:cloud-providers"),
    cloudSignIn: () => ipcRenderer.invoke("setup:cloud-sign-in"),
    cloudSignInCancel: () => ipcRenderer.invoke("setup:cloud-sign-in-cancel"),
    clipboardToken: (provider) => ipcRenderer.invoke("setup:clipboard-token", provider),
    cloudPlans: (provider, token) => ipcRenderer.invoke("setup:cloud-plans", provider, token),
    cloudCreate: (provider, token, choice) => ipcRenderer.invoke("setup:cloud-create", provider, token, choice),
    cloudKeep: () => ipcRenderer.invoke("setup:cloud-keep"),
    cloudDelete: (provider, token, id) => ipcRenderer.invoke("setup:cloud-delete", provider, token, id),
    rustdeskStatus: () => ipcRenderer.invoke("setup:rustdesk-status"),
    rustdeskInstall: () => ipcRenderer.invoke("setup:rustdesk-install"),
    onCloudStep: (fn) => ipcRenderer.on("setup:cloud-step", (_event, step) => fn(step)),
  });

if (location.protocol === "file:")
  contextBridge.exposeInMainWorld("wispRemoval", {
    scan: () => ipcRenderer.invoke("removal:scan"),
    backup: () => ipcRenderer.invoke("removal:backup"),
    start: (ids, word) => ipcRenderer.invoke("removal:start", ids, word),
    finish: () => ipcRenderer.invoke("removal:finish"),
    close: () => ipcRenderer.invoke("removal:close"),
    onSteps: (fn) => {
      const listener = (_event, steps) => fn(steps);
      ipcRenderer.on("removal:steps", listener);
      return () => ipcRenderer.removeListener("removal:steps", listener);
    },
  });

if (location.protocol === "file:") {
  contextBridge.exposeInMainWorld("wispWorkAsk", { answer: (yes) => ipcRenderer.send("work-ask:answer", yes) });
  contextBridge.exposeInMainWorld("wispWorkOutline", { onDraw: (fn) => on("work-outline:draw", fn) });
  contextBridge.exposeInMainWorld("wispWorkBar", {
    onState: (fn) => { const off = on("work-bar:state", fn); ipcRenderer.send("work-bar:ready"); return off; },
    command: (command) => ipcRenderer.send("work-bar:command", command),
    ignoreMouse: (ignore) => ipcRenderer.send("work-bar:ignore", ignore),
  });
}

if (location.protocol === "file:")
  contextBridge.exposeInMainWorld("wispScreenCode", {
    save: (input) => ipcRenderer.invoke("screen-code:save", input),
  });
