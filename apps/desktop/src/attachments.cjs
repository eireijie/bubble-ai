// Files handed to a chat from outside the page: dropped on the desktop bubble, or a Point and Chat
// picture. Checked here, once, before any window gets them; the composer uploads them as usual.

/** The hub's own limits (apps/hub/src/api.ts POST /api/files, and the composer's 20 a message). */
const MAX_FILE = 100 * 1024 * 1024;
const MAX_FILES = 20;
const MAX_TOTAL = 200 * 1024 * 1024;

/** A name that is only a name: no folders, no control characters, not too long. */
function cleanName(name) {
  const base = String(name ?? "").split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return (base || "file").slice(0, 200);
}

const toBuffer = (bytes) =>
  Buffer.isBuffer(bytes) ? bytes
  : bytes instanceof ArrayBuffer ? Buffer.from(bytes)
  : ArrayBuffer.isView(bytes) ? Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  : null;

/**
 * `[{ name, type, bytes }]` from a page → `[{ name, type, data: Buffer }]`, or null when it isn't
 * files at all, or too many or too large.
 */
function cleanFiles(list) {
  if (!Array.isArray(list) || !list.length || list.length > MAX_FILES) return null;
  let total = 0;
  const out = [];
  for (const f of list) {
    const data = toBuffer(f?.bytes);
    if (!data || !data.length || data.length > MAX_FILE) return null;
    total += data.length;
    if (total > MAX_TOTAL) return null;
    const type = typeof f.type === "string" && /^[\w.+-]+\/[\w.+-]+$/.test(f.type) && f.type.length < 100 ? f.type : "application/octet-stream";
    out.push({ name: cleanName(f.name), type, data });
  }
  return out;
}

module.exports = { MAX_FILE, MAX_FILES, MAX_TOTAL, cleanName, cleanFiles };
