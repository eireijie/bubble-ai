// "Ask Bubble" in other apps' right-click menus (a Mac): the selected text, or the files selected in Finder, in a
// message box, for its person to say what they want with it. macOS calls it a Service: package.json's NSServices puts
// it in the menus, bubble-eyes receives it (native/eyes) and looks where it came from.
// Any program can call a service, and macOS doesn't say which did. So what comes here only ever fills a message box:
// nothing goes anywhere until its person sends it, files aren't even read before then, and the box takes the keyboard
// only when the app in front says that very text is what's selected and their last act, just before, was a click. Otherwise
// someone typing in another app could send it with their next Return.
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const { constants } = require("node:fs");
const path = require("node:path");
const { MAX_FILE, MAX_FILES, MAX_TOTAL, cleanName } = require("./attachments.cjs");

/** One chosen while Bubble AI is still opening waits this long for it. */
const WAITS_MS = 60_000;
/** How many files are remembered for message boxes still open. */
const KEPT = 200;
/** The same few words to them no more often than this, whoever keeps asking. */
const SAID_MS = 5_000;
const UPDATE = "Update your Bubble AI server first.";

const TYPES = { pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", heic: "image/heic", avif: "image/avif", bmp: "image/bmp", svg: "image/svg+xml", txt: "text/plain", md: "text/markdown", csv: "text/csv", json: "application/json", mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm", mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav" };
const typeOf = (name) => TYPES[path.extname(name).slice(1).toLowerCase()] ?? "application/octet-stream";

/** What macOS knows the service by: package.json (and a beta's build) has the same in NSServices' NSPortName. */
const portName = (appName) => `${appName.replace(/\s+/g, "")}Ask`;

/** What a page may be told of files that wait here, and hand on to another window: never where they are. */
function cleanAsked(list) {
  return (Array.isArray(list) ? list : []).slice(0, MAX_FILES).flatMap((f) =>
    typeof f?.id === "string" && /^[\w-]{1,60}$/.test(f.id) && typeof f.name === "string" && f.name && Number.isFinite(f.size) ? [{ id: f.id, name: f.name.slice(0, 200), size: f.size }] : []);
}

/**
 * @param {{
 *   eyes: any, name: string, say: (words: string) => void,
 *   ready: () => boolean, older?: () => boolean, writing: () => boolean, chatting: (agentId: string | null) => boolean, agent: () => string | null,
 *   take: (asked: any, who: { agentId: string | null }) => Promise<{ pick: any, image?: Buffer, around?: Buffer, rect: any } | null>,
 *   pointer: () => { x: number, y: number },
 *   open: (request: { agentId: string | null, picks?: any[], asked?: any[] }, opts: { near: any, keyboard: boolean }) => void,
 *   log?: (line: string) => void, now?: () => number,
 * }} d  `ready`: there's someone to ask. `older`: the server is from before message boxes, so there won't be.
 *   `writing`: one of the small chats has the keyboard. `chatting`:
 *   that agent has a small chat or box open. `take`: Point and
 *   Chat's, which makes the text a pick. `say`: a few words to its person.
 */
function createAskBubble({ eyes, name, say, ready, older = () => false, writing, chatting, agent, take, pointer, open, log = () => {}, now = Date.now }) {
  /** files named to a page: their id → where each is */
  const files = new Map();
  /** chosen before Bubble AI was ready: only the last, in memory only */
  let waiting = null;
  let said = -Infinity;
  /** counts up when everything here is forgotten: what was still being looked at then is nobody's */
  let turn = 0;

  function tell(words) {
    if (now() - said < SAID_MS) return;
    said = now();
    say(words);
  }

  /** The files that can be attached, as a message box names them, and where each is. Nothing in them is read yet. */
  async function named(paths) {
    const found = [];
    let total = 0;
    for (const asked of paths.slice(0, MAX_FILES)) {
      const real = await fs.realpath(asked).catch(() => null);
      const info = real && (await fs.lstat(real).catch(() => null));
      if (!info?.isFile() || !info.size || info.size > MAX_FILE || total + info.size > MAX_TOTAL) continue;
      total += info.size;
      found.push({ real, file: { id: crypto.randomUUID(), name: cleanName(real), size: info.size } });
    }
    return found;
  }

  async function came(asked) {
    // a program that calls by itself doesn't get to have anything said to anyone
    if (asked.private) return asked.chosen && tell("That’s private, so Bubble AI didn’t take it.");
    if (older()) return asked.chosen && tell(UPDATE);
    if (!ready()) {
      clearTimeout(waiting?.timer);
      waiting = { asked, timer: setTimeout(() => { waiting = null; if (asked.chosen) tell(older() ? UPDATE : "Bubble AI wasn’t ready. Try Ask Bubble again."); }, WAITS_MS) };
      waiting.timer.unref?.();
      return;
    }
    await show(asked, asked.chosen && !!asked.app);
  }

  async function show(asked, keyboard) {
    const agentId = agent(), mine = turn;
    // asked before the box opens as well, since looking takes a moment. A small chat with the keyboard means it isn't
    // another app's menu they used (in Bubble AI itself, bubble-eyes says nothing), and they may be writing. One that's
    // open gets nothing added that they didn't click for: it would go with what they're writing there
    const may = () => mine === turn && ready() && !writing() && (asked.chosen || !chatting(agentId));
    if (!may()) return;
    if (asked.files?.length) {
      const list = await named(asked.files);
      if (!may()) return;
      if (!list.length) return asked.chosen && tell("Those files can’t be attached. Up to 100 MB each.");
      for (const { file, real } of list) files.set(file.id, real);
      while (files.size > KEPT) files.delete(files.keys().next().value);
      if (asked.chosen && (list.length < asked.files.length || asked.more)) tell("Some of those files were left out. Up to 20, 100 MB each.");
      return open({ agentId, asked: list.map((x) => x.file) }, { near: { ...pointer(), width: 1, height: 1 }, keyboard: false });
    }
    const taken = asked.text ? await take(asked, { agentId }) : null;
    if (!taken || !may()) return;
    if (asked.chosen && asked.more) tell("That’s long. Only the first 8,000 characters were taken.");
    const { rect, pick, image, around } = taken;
    open({ agentId, picks: [{ pick, ...(image ? { image } : {}), ...(around ? { around } : {}) }] }, { near: rect, keyboard });
  }

  const handle = (job) => job.catch((e) => log(`Ask Bubble: ${e.message}`));

  return {
    /** From when Bubble AI is up, before it's ready: macOS opens it for the menu, and waits for this. */
    start() {
      if (!eyes.available()) return;
      eyes.on("asked", (asked) => handle(came(asked)));
      void eyes.asks(portName(name)).then((a) => { if (!a.ok) log(`Ask Bubble: not in other apps' menus: ${a.error}`); });
    },
    /** There's a server now: one that waited goes in its message box. The keyboard is elsewhere by now, and stays there. */
    nowReady() {
      if (!waiting || !ready()) return;
      const { asked, timer } = waiting;
      clearTimeout(timer);
      waiting = null;
      void handle(show(asked, false));
    },
    /** The files with these ids, for sending: null for one that isn't there any more. */
    async files(ids) {
      if (!Array.isArray(ids) || ids.length > MAX_FILES) return [];
      let total = 0;
      const out = [];
      for (const id of ids) {
        const file = files.get(id);
        // not through a link, nor waiting for a pipe, put in its place since
        const from = file && (await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => null));
        if (!from) { out.push(null); continue; }
        try {
          const info = await from.stat();
          total += info.size;
          const data = info.isFile() && info.size <= MAX_FILE && total <= MAX_TOTAL ? await from.readFile() : null;
          out.push(data?.length ? { name: cleanName(file), type: typeOf(file), data } : null);
        } catch {
          out.push(null);
        } finally {
          await from.close().catch(() => {});
        }
      }
      return out;
    },
    /** Signed out, another server, or going: what waited, and the files named so far, are nobody's any more. */
    forget() {
      turn++;
      clearTimeout(waiting?.timer);
      waiting = null;
      files.clear();
    },
  };
}

module.exports = { createAskBubble, cleanAsked, portName };
