// Saving files the web app downloads: straight into this computer's Downloads folder, the way a
// browser does, never over a file already there. Without this, Electron falls back to a save panel
// of its own that isn't attached to the window and keeps the bytes in a temp file until it's answered.
const fs = require("node:fs");
const path = require("node:path");

/** A file name with nothing that could leave the folder or upset the file system. */
function safeName(name) {
  const base = String(name ?? "").split(/[/\\]/).pop() ?? "";
  // eslint-disable-next-line no-control-regex
  const clean = base.replace(/[\u0000-\u001f\u007f:*?"<>|]/g, "_").trim().replace(/^\.+/, "").slice(0, 200).trim();
  return clean || "download";
}

/** `dir/name`, or `dir/name (1).ext`, `(2)`… when that's taken. */
function uniquePath(dir, name, exists = fs.existsSync) {
  const clean = safeName(name);
  const ext = path.extname(clean);
  const stem = clean.slice(0, clean.length - ext.length);
  let file = path.join(dir, clean);
  for (let n = 1; exists(file); n++) file = path.join(dir, `${stem} (${n})${ext}`);
  return file;
}

/** Writes the bytes under a free name in `dir`; returns the path. `wx` so a race never overwrites. */
async function saveFile(dir, name, bytes) {
  await fs.promises.mkdir(dir, { recursive: true });
  for (let tries = 0; ; tries++) {
    const file = uniquePath(dir, name);
    try {
      await fs.promises.writeFile(file, bytes, { flag: "wx" });
      return file;
    } catch (err) {
      if (err?.code !== "EEXIST" || tries > 20) throw err;
    }
  }
}

/** Turns raw IPC input into bytes: an ArrayBuffer or a typed array; anything else is refused. */
function toBuffer(bytes) {
  if (bytes instanceof ArrayBuffer) return Buffer.from(bytes);
  if (ArrayBuffer.isView(bytes)) return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return null;
}

/**
 * Downloads a page starts (a link with `download`, a blob): saved under a free name in Downloads, no
 * panel. `done(file, ok)` hears how each ended.
 */
function handleDownloads(session, downloadsDir, done) {
  session.on("will-download", (_event, item) => {
    const file = uniquePath(downloadsDir(), item.getFilename());
    item.setSavePath(file);
    item.once("done", (_e, state) => done(file, state === "completed"));
  });
}

module.exports = { safeName, uniquePath, saveFile, toBuffer, handleDownloads };
