// The one small menu behind both the menu bar icon and the desktop bubble: Point and Chat, a voice
// chat, your agents, the bubble, Bubble AI itself, Settings and Quit. Everything else the tray used
// to hold lives in Settings now (desktop-settings.cjs).
const zlib = require("node:zlib");

/** Point and Chat's keys: Option+Space on a Mac, Alt+Space elsewhere. */
const pointAndChatKeys = (platform) => (platform === "darwin" ? "Option+Space" : "Alt+Space");
/** Settings' keys, shown in the menu (the app menu owns ⌘, on a Mac). */
const settingsKeys = (platform) => (platform === "darwin" ? "Cmd+," : "Ctrl+,");
/** How many agents the menu lists before it would grow taller than the screen. */
const MAX_AGENTS = 12;

const HEX = /^#[0-9a-f]{6}$/i;

// ---------------------------------------------------------------- a coloured dot for each agent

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
 * A small filled circle in an agent's colour, as PNG bytes: a menu item's icon. PNG (not SVG, which
 * menus can't draw; not a raw bitmap, whose byte order differs by platform) works on every system.
 * `px` is the bitmap's size; show it at half that for sharp dots on high-density screens.
 */
function dotPng(color, px = 32) {
  const hex = HEX.test(color ?? "") ? color : "#8e8e93";
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const radius = px * 0.3;
  const mid = px / 2;
  const rows = Buffer.alloc(px * (px * 4 + 1));
  for (let y = 0; y < px; y++) {
    const row = y * (px * 4 + 1);
    rows[row] = 0; // no filter
    for (let x = 0; x < px; x++) {
      // coverage of this pixel, softened over one pixel at the rim
      const d = Math.hypot(x + 0.5 - mid, y + 0.5 - mid);
      const a = Math.max(0, Math.min(1, radius + 0.5 - d));
      const i = row + 1 + x * 4;
      rows[i] = r;
      rows[i + 1] = g;
      rows[i + 2] = b;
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

/** A cache of dot icons by colour, made with Electron's nativeImage (passed in, so tests needn't load Electron). */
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
 * they can never drift apart.
 * @param {{
 *   platform: string,
 *   agents: { id: string, name: string, color?: string }[],
 *   bubble: { available: boolean, shown: boolean },
 *   pointAndChatKeys?: string | null,
 *   icon?: (color: string | undefined) => unknown,
 *   on: {
 *     pointAndChat: () => void, voiceChat: () => void, openAgent: (id: string) => void,
 *     toggleBubble: (show: boolean) => void, openApp: () => void, openSettings: () => void, quit: () => void,
 *   },
 * }} o
 */
function launcherTemplate(o) {
  const agents = (o.agents ?? []).slice(0, MAX_AGENTS);
  const keys = o.pointAndChatKeys === undefined ? pointAndChatKeys(o.platform) : o.pointAndChatKeys;
  return [
    // the keys are shown, not taken by the menu: the global shortcut (when it could be had) does that
    { id: "point-and-chat", label: "Point and Chat…", ...(keys ? { accelerator: keys, registerAccelerator: false } : {}), click: () => o.on.pointAndChat() },
    { id: "voice-chat", label: "Start Voice Chat", enabled: agents.length > 0, click: () => o.on.voiceChat() },
    ...(agents.length
      ? [
          { type: "separator" },
          ...agents.map((a) => {
            const icon = o.icon?.(a.color);
            return { id: `agent:${a.id}`, label: a.name, ...(icon ? { icon } : {}), click: () => o.on.openAgent(a.id) };
          }),
        ]
      : []),
    { type: "separator" },
    ...(o.bubble?.available ? [{ id: "bubble", label: o.bubble.shown ? "Hide Bubble on Desktop" : "Show Bubble on Desktop", click: () => o.on.toggleBubble(!o.bubble.shown) }] : []),
    { id: "open", label: "Open Bubble", click: () => o.on.openApp() },
    { id: "settings", label: "Settings…", accelerator: settingsKeys(o.platform), registerAccelerator: false, click: () => o.on.openSettings() },
    { id: "quit", label: "Quit", accelerator: "CmdOrCtrl+Q", registerAccelerator: false, click: () => o.on.quit() },
  ];
}

/**
 * Take Point and Chat's keys for the whole computer. Another app may hold them already (Spotlight's
 * alternatives, a launcher, Windows' own window menu): then the menu still has Point and Chat, just
 * without keys, instead of failing. Returns the keys it got, or null.
 */
function registerShortcut(globalShortcut, keys, fn, log = () => {}) {
  try {
    if (globalShortcut.isRegistered?.(keys)) globalShortcut.unregister(keys);
    if (globalShortcut.register(keys, fn)) return keys;
    log(`${keys} is in use by another app; Point and Chat stays in the menu without it`);
  } catch (err) {
    log(`couldn't take ${keys}: ${err.message}`);
  }
  return null;
}

module.exports = { MAX_AGENTS, pointAndChatKeys, settingsKeys, dotPng, dotIcons, launcherTemplate, registerShortcut };
