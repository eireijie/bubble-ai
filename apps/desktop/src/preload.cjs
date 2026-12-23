// What the desktop app adds to pages: the web app can set the Dock badge and connect this
// computer as a device; the app's own setup page gets its setup calls.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("wispDesktop", {
  setBadge: (n) => ipcRenderer.send("badge", n),
  platform: process.platform,
  /** "inset": Mac traffic lights over the page's top-left; "overlay": Windows buttons over its top-right; "native": the OS frame */
  titleBar: process.platform === "darwin" ? "inset" : process.platform === "win32" ? "overlay" : "native",
  setTitleBarColors: (bg, fg) => ipcRenderer.send("titlebar:colors", bg, fg),
  focus: () => ipcRenderer.send("desktop:focus"),
  info: () => ipcRenderer.invoke("desktop:info"),
  connectDevice: (claim) => ipcRenderer.invoke("desktop:connect-device", claim),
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
  removal: {
    available: () => ipcRenderer.invoke("removal:available"),
    open: () => ipcRenderer.invoke("removal:open"),
  },
  /** this computer's switches that once lived only in the menu bar icon (Settings › Devices and About) */
  settings: {
    state: () => ipcRenderer.invoke("desktop-settings:state"),
    act: (action, value) => ipcRenderer.invoke("desktop-settings:act", action, value),
    /** whether someone is signed in: Settings opens the app's own This computer window when not */
    signedIn: (on) => ipcRenderer.send("desktop:signed-in", on),
    /** how the workspace's load is going ("loading", "ready", "failed"): Settings goes to This computer when it failed */
    workspace: (state) => ipcRenderer.send("desktop:workspace", state),
    /** open the app's own This computer window (from the screen shown when the hub can't be reached) */
    openThisComputer: () => ipcRenderer.send("desktop:this-computer"),
  },
  updates: {
    status: () => ipcRenderer.invoke("updates:status"),
    check: () => ipcRenderer.invoke("updates:check"),
    restart: () => ipcRenderer.invoke("updates:restart"),
  },
  /** a chat the launcher (menu bar icon, desktop bubble, Point and Chat) asked the window to open */
  launcher: {
    take: () => ipcRenderer.invoke("launcher:take"),
    onPending: (fn) => {
      const listener = () => fn();
      ipcRenderer.on("launcher:pending", listener);
      return () => ipcRenderer.removeListener("launcher:pending", listener);
    },
  },
  /** small single-chat windows: Pop out from the main window, and the compact page's own controls */
  chatWindow: {
    /** this page is a compact single-chat window */
    compact: new URLSearchParams(location.search).get("compact") === "1",
    open: (channelId) => ipcRenderer.invoke("chat-window:open", channelId),
    take: () => ipcRenderer.invoke("chat-window:take"),
    onPending: (fn) => {
      const listener = () => fn();
      ipcRenderer.on("chat-window:pending", listener);
      return () => ipcRenderer.removeListener("chat-window:pending", listener);
    },
    identify: (ids) => ipcRenderer.send("chat-window:identify", ids),
    pin: (on) => ipcRenderer.invoke("chat-window:pin", on),
    /** the chat in the main window, with the replies its composers had picked ({ replies }) */
    expand: (route, handoff) => ipcRenderer.send("chat-window:expand", route, handoff),
    close: () => ipcRenderer.send("chat-window:close"),
  },
  buddy: {
    agents: (agents, leadId, on) => ipcRenderer.send("buddy:agents", agents, leadId, on),
    /** the launcher menu, at the cursor */
    menu: () => ipcRenderer.send("buddy:menu"),
    /** files dropped on the bubble: [{ name, type, bytes }] */
    drop: (files) => ipcRenderer.send("buddy:drop", files),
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
    thisComputer: () => ipcRenderer.invoke("setup:this-computer"),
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

if (location.protocol === "file:")
  contextBridge.exposeInMainWorld("wispScreenCode", {
    save: (input) => ipcRenderer.invoke("screen-code:save", input),
  });

// the app's own This computer window (this-computer.html): this computer's switches, with no server or sign-in
if (location.protocol === "file:")
  contextBridge.exposeInMainWorld("wispThisComputer", {
    state: () => ipcRenderer.invoke("this-computer:state"),
    act: (action, value) => ipcRenderer.invoke("this-computer:act", action, value),
    updates: {
      status: () => ipcRenderer.invoke("this-computer:updates-status"),
      check: () => ipcRenderer.invoke("this-computer:updates-check"),
      restart: () => ipcRenderer.invoke("this-computer:updates-restart"),
    },
  });

// a pop-out chat window's own "couldn't reach Bubble AI" page (chat-window-offline.html): retry or close, nothing else
if (location.protocol === "file:")
  contextBridge.exposeInMainWorld("wispChatOffline", {
    retry: () => ipcRenderer.send("chat-window:retry"),
    close: () => ipcRenderer.send("chat-window:offline-close"),
  });

// Point and Chat's overlay (point-and-chat.html): the still to show, then the pick, or cancel
if (location.protocol === "file:")
  contextBridge.exposeInMainWorld("wispPoint", {
    init: () => ipcRenderer.invoke("point:init"),
    pick: (selection) => ipcRenderer.invoke("point:pick", selection),
    cancel: () => ipcRenderer.send("point:cancel"),
  });
