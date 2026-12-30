// The one small menu behind the menu bar icon and a right-click on the desktop bubble: Point and Chat,
// a voice chat, your agents, the bubble, Bubble AI itself, Settings and Quit. Over the bubble, your agents
// are whose bubble it is: picking one changes it there; from the menu bar icon, it opens that one's chat.
// Everything else the tray used to hold lives in Settings now (desktop-settings.cjs), but for the switches
// for this computer's agents, which the menu bar icon's menu alone adds (main.cjs).
const zlib = require("node:zlib");

/** Settings' keys, shown in the menu (the app menu owns ⌘, on a Mac). */
const settingsKeys = (platform) => (platform === "darwin" ? "Cmd+," : "Ctrl+,");
/** How many agents the menu lists before it would grow taller than the screen. */
const MAX_AGENTS = 12;

const HEX = /^#[0-9a-f]{6}$/i;

// ---------------------------------------------------------------- a small face for each agent

let crcTable = null;
function crc32(buf) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/**
 * A small bubble in an agent's colour with its two eyes, as PNG bytes: a menu item's icon. PNG (not SVG,
 * which menus can't draw; not a raw bitmap, whose byte order differs by platform) works on every system.
 * `px` is the bitmap's size; show it at half that for sharp faces on high-density screens.
 */
function dotPng(color, px = 32) {
  const hex = HEX.test(color ?? "") ? color : "#8e8e93";
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const radius = px * 0.4;
  const mid = px / 2;
  // white eyes, dark ones on a colour too light for them
  const eye = 0.299 * r + 0.587 * g + 0.114 * b > 186 ? 30 : 255;
  const rows = Buffer.alloc(px * (px * 4 + 1));
  for (let y = 0; y < px; y++) {
    const row = y * (px * 4 + 1);
    rows[row] = 0; // no filter
    for (let x = 0; x < px; x++) {
      // coverage of this pixel, softened over one pixel at the rim
      const d = Math.hypot(x + 0.5 - mid, y + 0.5 - mid);
      const a = Math.max(0, Math.min(1, radius + 0.5 - d));
      // two upright ovals, side by side a little above the middle
      const e = Math.hypot((Math.abs(x + 0.5 - mid) - px * 0.13) / (px * 0.062), (y + 0.5 - mid + px * 0.04) / (px * 0.115));
      const inEye = Math.max(0, Math.min(1, (1 - e) * px * 0.062 + 0.5));
      const i = row + 1 + x * 4;
      rows[i] = Math.round(r + (eye - r) * inEye);
      rows[i + 1] = Math.round(g + (eye - g) * inEye);
      rows[i + 2] = Math.round(b + (eye - b) * inEye);
      rows[i + 3] = Math.round(a * 255);
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(px, 0);
  header.writeUInt32BE(px, 4);
  header[8] = 8; // bits per channel
  header[9] = 6; // RGBA
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", zlib.deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

/** A cache of these faces by colour, made with Electron's nativeImage (passed in, so tests needn't load Electron). */
function dotIcons(nativeImage) {
  const made = new Map();
  return (color) => {
    const key = HEX.test(color ?? "") ? color.toLowerCase() : "";
    if (!made.has(key)) {
      try {
        made.set(key, nativeImage.createFromBuffer(dotPng(key || undefined), { scaleFactor: 2 }));
      } catch {
        made.set(key, undefined);
      }
    }
    return made.get(key);
  };
}

// ---------------------------------------------------------------- the menu

/**
 * The launcher's items, for Menu.buildFromTemplate. The same list for the tray and the bubble, so
 * they can never drift apart; `over` is what only the bubble's own has. `name` is the app's own (Bubble Beta says so); `pointAndChatKeys` are
 * the ones that really work now (shortcuts.cjs), or null.
 * @param {{
 *   platform: string,
 *   name?: string,
 *   agents: { id: string, name: string, color?: string }[],
 *   bubble: { available: boolean, shown: boolean },
 *   calling?: boolean,
 *   muted?: boolean,
 *   over?: { agentId: string | null, chatOpen?: boolean, chatKeys?: string | null } | null,
 *   pointAndChatKeys?: string | null,
 *   watch?: { name: string } | null,
 *   icon?: (color: string | undefined) => unknown,
 *   on: {
 *     pointAndChat: () => void, voiceChat: () => void, endVoiceChat?: () => void, openAgent: (id: string) => void,
 *     mute?: () => void, chat?: () => void, closeChat?: () => void, pickAgent?: (id: string) => void,
 *     watchComputer?: () => void,
 *     toggleBubble: (show: boolean) => void, openApp: () => void, openSettings: () => void, quit: () => void,
 *   },
 * }} o `watch`: the bubble's agent, when it has a computer with a screen. `over`: right-clicked on the
 *   bubble, which is `agentId`'s, whose small chat is open or not
 */
function launcherTemplate(o) {
  const all = o.agents ?? [];
  // whose bubble it is is always among them, however many there are
  const its = all.findIndex((a) => a.id === o.over?.agentId);
  const agents = its < MAX_AGENTS ? all.slice(0, MAX_AGENTS) : [...all.slice(0, MAX_AGENTS - 1), all[its]];
  const name = o.name || "Bubble AI";
  const keys = (accelerator) => (accelerator ? { accelerator, registerAccelerator: false } : {});
  return [
    // the keys are shown, not taken by the menu: the global shortcut (when it could be had) does that
    { id: "point-and-chat", label: "Point and Chat…", ...keys(o.pointAndChatKeys), click: () => o.on.pointAndChat() },
    // while a voice chat is on, the same row ends it, and one above it mutes you
    ...(o.calling
      ? [
          { id: "mute", label: o.muted ? "Unmute" : "Mute", click: () => o.on.mute?.() },
          { id: "voice-chat", label: "End Voice Chat", click: () => o.on.endVoiceChat?.() },
        ]
      : [{ id: "voice-chat", label: "Start Voice Chat", enabled: agents.length > 0, click: () => o.on.voiceChat() }]),
    // a click on the bubble points; its chat is here
    ...(o.over && agents.length
      ? [o.over.chatOpen
          ? { id: "chat", label: "Close Chat", click: () => o.on.closeChat?.() }
          : { id: "chat", label: "Open Chat", ...keys(o.over.chatKeys), click: () => o.on.chat?.() }]
      : []),
    // that agent's screen, in a small window above other apps (computer-windows.cjs)
    ...(o.watch ? [{ id: "watch-computer", label: `Watch ${o.watch.name}’s Computer`, click: () => o.on.watchComputer?.() }] : []),
    // over the bubble: whose it is, ticked, and a click makes it another's (a call keeps it until it ends)
    ...((o.over ? agents.length > 1 : agents.length)
      ? [
          { type: "separator" },
          ...agents.map((a) => {
            const icon = o.icon?.(a.color);
            const row = { id: `agent:${a.id}`, label: a.name, ...(icon ? { icon } : {}) };
            if (!o.over) return { ...row, click: () => o.on.openAgent(a.id) };
            const its = a.id === o.over.agentId;
            return { ...row, type: "checkbox", checked: its, enabled: !o.calling, click: () => { if (!its) o.on.pickAgent?.(a.id); } };
          }),
        ]
      : []),
    { type: "separator" },
    { id: "bubble", label: o.bubble?.shown ? "Hide Bubble on Desktop" : "Show Bubble on Desktop", enabled: !!o.bubble?.available, click: () => o.on.toggleBubble(!o.bubble?.shown) },
    { id: "open", label: `Open ${name}`, click: () => o.on.openApp() },
    { id: "settings", label: "Settings…", accelerator: settingsKeys(o.platform), registerAccelerator: false, click: () => o.on.openSettings() },
    { id: "quit", label: `Quit ${name}`, accelerator: "CmdOrCtrl+Q", registerAccelerator: false, click: () => o.on.quit() },
  ];
}

module.exports = { MAX_AGENTS, settingsKeys, dotPng, dotIcons, launcherTemplate };
