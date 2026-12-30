// Forgot password, on the computer Bubble AI runs on. The page asks; the yes is given here, to the
// system (Touch ID or the Mac's password) or to the app's own question. Then a code goes into the
// server's data folder, and the page gets it (apps/hub/src/password-reset.ts says what it's worth).
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

/** The same file and code as apps/hub/src/password-reset-local.ts, which can't be loaded here. */
const RESET_FILE = "password-reset";
const RESET_MS = 15 * 60_000;
const LETTERS = "23456789abcdefghjkmnpqrstuvwxyz";

function writeCode(dir, now = Date.now()) {
  const code = Array.from({ length: 24 }, () => LETTERS[crypto.randomInt(LETTERS.length)]).join("");
  const file = path.join(dir, RESET_FILE);
  fs.rmSync(file, { force: true });
  fs.writeFileSync(file, JSON.stringify({ hash: crypto.createHash("sha256").update(code).digest("hex"), expiresAt: new Date(now + RESET_MS).toISOString() }) + "\n", { mode: 0o600, flag: "wx" });
  return code;
}

/** The app's own question, where the computer can't ask for a fingerprint. No is what Enter and Esc mean. */
function question(platform = process.platform) {
  const here = platform === "darwin" ? "this Mac" : platform === "win32" ? "this PC" : "this computer";
  return { type: "question", message: `Reset the Bubble AI password on ${here}?`, detail: "Only if you just pressed Forgot password.", buttons: ["Reset", "Cancel"], defaultId: 1, cancelId: 1, noLink: true };
}

/** Is it them? macOS checks a fingerprint or the Mac's password; elsewhere they answer the app's question. */
async function proven({ systemPreferences, ask, platform = process.platform }) {
  if (platform === "darwin" && systemPreferences.canPromptTouchID()) {
    return systemPreferences.promptTouchID("reset your password").then(
      () => true,
      () => false,
    );
  }
  return (await ask(question(platform))) === 0;
}

/**
 * Null when this computer doesn't hold that server's data (the page then offers the other ways).
 * `dirs` are where it could be: only the running server knows, so a code counts once it takes it.
 */
async function reset({ dirs, prove, server, fetchImpl = fetch }) {
  const here = [...new Set(dirs)].filter((d) => fs.existsSync(path.join(d, "wisp.db")));
  if (!here.length) return null;
  if (!(await prove())) return { declined: true };
  for (const dir of here) {
    try {
      const code = writeCode(dir);
      const res = await fetchImpl(new URL("/api/auth/reset/look", server), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }), redirect: "error", signal: AbortSignal.timeout(8000) });
      if (res.ok) return { code };
    } catch {}
    // another Bubble AI's folder: leave nothing behind
    fs.rmSync(path.join(dir, RESET_FILE), { force: true });
  }
  return null;
}

module.exports = { writeCode, question, proven, reset, RESET_FILE, RESET_MS };
