// What the desktop app adds to pages: the web app can set the Dock badge and connect this
// computer as a device; the app's own setup page gets its setup calls.
const { contextBridge, ipcRenderer } = require("electron");

/** Hear one kind of message; returns how to stop. */
function on(channel, fn) {
  const listener = (_event, ...data) => fn(...data);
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
  /** whether this window can be seen, now and each time that changes: not while it's closed to the menu bar, hidden, minimised, or the computer is locked. A second word, `covered`: it's none of those, but another app's window covers it whole, or it's on another desktop */
  onShown: (fn) => { const off = on("window:shown", fn); ipcRenderer.send("window:watch-shown"); return off; },
  info: () => ipcRenderer.invoke("desktop:info"),
  /** ask, in the app's own window, to allow commands from Bubble AI on this computer; true once they are */
  allowCommands: () => ipcRenderer.invoke("commands:allow"),
  /** forgot password: asks here that it's them. { code }, { declined } for no, or null when the server isn't on this computer */
  resetPassword: () => ipcRenderer.invoke("password:reset"),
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
          /** what was heard so far has been sent, or was nothing */
          sent: (id) => ipcRenderer.send("listen:sent", id),
          stop: (id) => ipcRenderer.send("listen:stop", id),
          /** ready, partial, pause, resume, final, error, needs-language, each with its call's id; returns unsubscribe */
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
          act: (id, request, requestId) => ipcRenderer.invoke("work:act", id, request, requestId),
          /** the marks this app can draw (work-request.cjs) */
          marks: ["point", "box", "circle", "arrow", "underline", "differ"],
          /** the agent was stopped: that one step isn't wanted any more */
          withdraw: (id, requestId) => ipcRenderer.send("work:withdraw", id, requestId),
          stop: (id) => ipcRenderer.invoke("work:stop", id),
          /** how the call looks now, for the strip at the top */
          show: (state) => ipcRenderer.send("work:state", state),
          onCommand: (fn) => on("work:command", fn),
          onOver: (fn) => on("work:over", fn),
        },
      }
    : {}),
  /** sharing this screen with an agent, with or without a call (work.cjs). There in every page, so one that can't says why */
  live: {
    /** { ok: true }, or { ok: false, why } in a few words ("Not on Windows yet") */
    status: () => ipcRenderer.invoke("live:status"),
    /** { agentId, agentName, channelId, mention, voice } → { id }, { cancelled }, { needs } (a macOS permission), { why }, or null without a click here */
    start: (options) => ipcRenderer.invoke("live:start", options),
    /** what's on now, or null */
    state: () => ipcRenderer.invoke("live:state"),
    onState: (fn) => on("live:state", fn),
    /** the main window's page: the hub's name for this work and its key ("<id>.<key>"), for this app's own pages */
    attach: (id, work) => ipcRenderer.send("live:attach", id, work),
    /** both only ever make things less; `why` is said on the bar */
    pause: (why) => ipcRenderer.send("live:pause", why),
    stop: (why) => ipcRenderer.invoke("live:stop", why),
    /** they began or stopped speaking: what's under their pointer is looked at then */
    speaking: (on) => ipcRenderer.send("live:speaking", on === true),
    /** what's shared right now, in a few words, for the message about to go to that chat; null when nothing is shared there */
    glance: (channelId) => ipcRenderer.invoke("live:glance", channelId),
  },
  /** teaching a task on this computer's own screen (teach.cjs). There in every page, so one that can't says why */
  teach: {
    /** { ok: true }, or { ok: false, why } in a few words ("Not on Windows yet") */
    status: () => ipcRenderer.invoke("teach:status"),
    /** { agentId, agentName, whose? } → { id }, { cancelled }, { needs } (a macOS permission), { why }, or null without a click here */
    start: (options) => ipcRenderer.invoke("teach:start", options),
    /** ends it; the app itself offers what was recorded so far */
    stop: () => ipcRenderer.invoke("teach:stop"),
    /** Done was pressed: { agentId, agentName, recording, images }. The app keeps it until a page of `whose` (who recorded it, and in which workspace) has taken it */
    onDone: (fn, whose) => {
      const take = () => ipcRenderer.invoke("teach:take", whose).then((taught) => { if (taught) fn(taught); });
      const off = on("teach:done", take);
      void take();
      return off;
    },
    /** it's over and nothing comes of it: { why? } */
    onOver: (fn) => on("teach:over", fn),
  },
  removal: {
    available: () => ipcRenderer.invoke("removal:available"),
    open: () => ipcRenderer.invoke("removal:open"),
  },
  /** this computer's switches that once lived only in the menu bar icon (Settings › Devices and About) */
  settings: {
    state: () => ipcRenderer.invoke("desktop-settings:state"),
    act: (action, value) => ipcRenderer.invoke("desktop-settings:act", action, value),
    /** something in it changed: read it again */
    onChange: (fn) => on("desktop-settings:changed", () => fn()),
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
  /** Point and Chat from a chat's + menu: what's picked arrives as a launch. `marks`: the numbers in the message box beside them now; `sent`: those a message went out with */
  point: {
    start: (options) => ipcRenderer.invoke("point:start", options),
    marks: (picks) => ipcRenderer.send("point:marks", picks),
    sent: (picks, agentId) => ipcRenderer.send("point:sent", picks, agentId),
    holding: (box) => ipcRenderer.send("point:holding", box),
    /** a pick pictured again, once the person says so in the app's own menu (a Mac: elsewhere a window can't be found again) */
    ...(process.platform === "darwin" ? { refresh: (id) => ipcRenderer.invoke("point:refresh", id) } : {}),
  },
  /** files "Ask Bubble" was chosen for in another app: read when the message with them is sent */
  asked: { files: (ids) => ipcRenderer.invoke("asked:files", ids) },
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
    /** it opened as only the message box, beside what was pointed at (a Mac) */
    box: new URLSearchParams(location.search).get("box") === "1",
    /** the message box is ready, or changed size: how tall it is */
    fit: (height) => ipcRenderer.send("chat-window:fit", height),
    /** the message went out: the box becomes the small chat */
    unbox: () => ipcRenderer.send("chat-window:unbox"),
    /** a message or a file is on its way from this window (closing it waits), or no longer is (`failed`: it didn't go) */
    busy: (on, failed) => ipcRenderer.send("chat-window:busy", on, failed),
    open: (channelId, route, handoff) => ipcRenderer.invoke("chat-window:open", channelId, route, handoff),
    /** a small chat's call starts in the main window's page, which holds the microphone */
    call: (channelId) => ipcRenderer.send("chat-window:call", channelId),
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
    /** any other address of Bubble AI, in the main window */
    openRoute: (route) => ipcRenderer.send("chat-window:open-route", route),
    close: () => ipcRenderer.send("chat-window:close"),
  },
  /** an agent's computer in a small window above other apps (computer-windows.cjs), and that window's own controls */
  computerWindow: {
    /** this page is that window */
    floating: new URLSearchParams(location.search).get("computer") === "1",
    /** from the main window or a small chat, right after a click: open it, or bring it back; whether it did */
    open: (who) => ipcRenderer.invoke("computer-window:open", who),
    close: () => ipcRenderer.send("computer-window:close"),
    /** an address of Bubble AI, in the main window; this one stays */
    openRoute: (route) => ipcRenderer.send("computer-window:route", route),
    /** what was pointed at in it, for the small chat with that agent */
    ask: (request) => ipcRenderer.invoke("computer-window:ask", request),
    /** its bar shows, or not */
    bar: (shown) => ipcRenderer.send("computer-window:bar", shown),
    /** "start" | "move" | "end": the app follows the pointer itself */
    drag: (phase) => ipcRenderer.send("computer-window:drag", phase),
    /** whether the pointer is over the window: a Mac doesn't tell a page without the keyboard */
    onPointer: (fn) => { const off = on("computer-window:pointer", fn); ipcRenderer.send("computer-window:watch"); return off; },
  },
  /** the bubble everywhere: what's going on, and the call */
  companion: {
    state: () => ipcRenderer.invoke("companion:state"),
    onSignal: (fn) => on("companion:signal", fn),
    /** the main window's page: how the call stands now, or null */
    call: (call) => ipcRenderer.send("companion:call", call),
    /** { agentId, channelId }: start a call in the main window's page */
    talk: (who) => ipcRenderer.send("companion:talk", who),
    /** "mute" or "end", from the bubble or a small chat to the main window's page */
    command: (type) => ipcRenderer.send("companion:command", type),
    onCommand: (fn) => on("companion:command", fn),
  },
  buddy: {
    agents: (agents, leadId, on) => ipcRenderer.send("buddy:agents", agents, leadId, on),
    /** the launcher menu, at the cursor */
    menu: () => ipcRenderer.send("buddy:menu"),
    /** a click: the app points, or opens its agent's small chat; `asks`: that agent waits for an answer, so always the chat */
    chat: (asks) => ipcRenderer.send("buddy:chat", asks === true),
    /** this page knows sizes and sides (older pages don't say, and get the room they were drawn for) */
    ready: () => ipcRenderer.send("buddy:ready"),
    onToward: (fn) => on("buddy:toward", fn),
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
    drag: (phase, still) => ipcRenderer.send("buddy:drag", phase, still),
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

if (location.protocol === "file:") {
  contextBridge.exposeInMainWorld("wispWorkAsk", { answer: (yes) => ipcRenderer.send("work-ask:answer", yes) });
  /** a window that is only drawn on: hears what to draw, and says when it's ready for the first of it */
  const drawn = (name) => ({ onDraw: (fn) => { const off = on(`${name}:draw`, fn); ipcRenderer.send(`${name}:ready`); return off; } });
  contextBridge.exposeInMainWorld("wispWorkOutline", drawn("work-outline"));
  contextBridge.exposeInMainWorld("wispWorkBrackets", drawn("work-brackets"));
  contextBridge.exposeInMainWorld("wispWorkMarks", drawn("work-marks"));
  contextBridge.exposeInMainWorld("wispWorkBar", {
    onState: (fn) => { const off = on("work-bar:state", fn); ipcRenderer.send("work-bar:ready"); return off; },
    command: (command) => ipcRenderer.send("work-bar:command", command),
    ignoreMouse: (ignore) => ipcRenderer.send("work-bar:ignore", ignore),
    /** "start" | "move" | "end": the app follows the pointer itself */
    drag: (phase) => ipcRenderer.send("work-bar:drag", phase),
    /** the small bar, or the full one; remembered */
    small: (small) => ipcRenderer.send("work-bar:small", small === true),
  });
  contextBridge.exposeInMainWorld("wispSharePicker", {
    /** { agentName, displays, windows, never }, pictures to follow */
    init: () => ipcRenderer.invoke("share-picker:init"),
    onPicture: (fn) => on("share-picker:picture", fn),
    choose: (key) => ipcRenderer.send("share-picker:choose", key),
    cancel: () => ipcRenderer.send("share-picker:cancel"),
  });
}

// the recording bar while a task is taught here (teach-bar.html): what it shows, what was pressed, and the microphone's sound for voice notes
if (location.protocol === "file:")
  contextBridge.exposeInMainWorld("wispTeachBar", {
    onState: (fn) => { const off = on("teach-bar:state", fn); ipcRenderer.send("teach-bar:ready"); return off; },
    command: (command) => ipcRenderer.send("teach-bar:command", command),
    ignoreMouse: (ignore) => ipcRenderer.send("teach-bar:ignore", ignore),
    /** "start" | "move" | "end": the app follows the pointer itself */
    drag: (phase) => ipcRenderer.send("teach-bar:drag", phase),
    /** 16 kHz mono 16-bit PCM; resolves when taken, false once nothing listens */
    audio: (chunk) => ipcRenderer.invoke("teach-bar:audio", chunk),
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

// Point and Chat's overlay (point-and-chat.html): what to draw, and what the person does with the mouse and keys
if (location.protocol === "file:")
  contextBridge.exposeInMainWorld("wispPoint", {
    init: () => ipcRenderer.invoke("point:init"),
    onView: (fn) => on("point:view", fn),
    onStill: (fn) => on("point:still", fn),
    move: (p) => ipcRenderer.send("point:move", p),
    down: () => ipcRenderer.send("point:down"),
    up: (gesture) => ipcRenderer.send("point:up", gesture),
    key: (key) => ipcRenderer.send("point:key", key),
    type: (typed) => ipcRenderer.send("point:type", typed),
    shift: (held) => ipcRenderer.send("point:shift", held),
    wheel: (dy) => ipcRenderer.send("point:wheel", dy),
    finish: () => ipcRenderer.send("point:finish"),
    takeText: () => ipcRenderer.send("point:text"),
    cancel: () => ipcRenderer.send("point:cancel"),
  });

// what Bubble AI saw and did on this computer (seen.html): this window only, never the hub's page
if (location.protocol === "file:")
  contextBridge.exposeInMainWorld("wispSeen", {
    entries: () => ipcRenderer.invoke("seen:entries"),
    /** the app asks first; answers with the list as it is then */
    clear: () => ipcRenderer.invoke("seen:clear"),
    onChange: (fn) => on("seen:changed", () => fn()),
  });
