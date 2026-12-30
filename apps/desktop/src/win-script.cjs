// A PowerShell script that goes on by itself after Bubble AI has quit: what installs an update on Windows,
// and what removes the app.
//
// Started on its own (`detached`), powershell.exe has no console: it ends at once, says nothing is wrong and never
// runs a line. As a plain child it ends with the app. So a short hidden one starts it, with Start-Process, in a
// console of its own that nobody sees. And the script says that it runs before anybody quits because of it.
const fs = require("node:fs");
const path = require("node:path");
const nodeSpawn = require("node:child_process").spawn;

const POWERSHELL = path.win32.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
/** PowerShell's first start on a slow or busy computer takes many seconds. */
const PATIENCE_MS = 45_000;

/** Quote a string for PowerShell, which takes the curly quotes for quotes too. */
const ps = (s) => `'${String(s).replace(/['\u2018\u2019\u201a\u201b]/g, "$&$&")}'`;

/**
 * Write `script` to `file` and start it. Resolves once it runs, and it's safe to quit; rejects when it can't be
 * started or hasn't said so in time, and then it won't run later either.
 */
function startScript(file, script, { spawn = nodeSpawn, patience = PATIENCE_MS } = {}) {
  const go = `${file}.go`;
  const runs = `${file}.runs`;
  fs.rmSync(runs, { force: true });
  fs.writeFileSync(go, "");
  // the mark in front: without it Windows PowerShell reads "José" in a path as something else
  fs.writeFileSync(file, `\ufeff${[
    `try { Rename-Item -LiteralPath ${ps(go)} -NewName ${ps(path.basename(runs))} -ErrorAction Stop } catch { exit }`,
    script,
  ].join("\r\n")}`, { mode: 0o700 });
  return new Promise((resolve, reject) => {
    const until = Date.now() + patience;
    let timer = null;
    const end = (err) => {
      clearTimeout(timer);
      timer = null;
      child.removeListener("exit", exited);
      if (err) {
        try {
          fs.rmSync(go); // taken back; when it's gone already, the script has just begun
        } catch {
          if (fs.existsSync(runs)) err = null;
        }
        if (err) try { fs.rmSync(file, { force: true }); } catch {}
      }
      fs.rmSync(runs, { force: true });
      if (err) reject(err);
      else resolve();
    };
    const look = () => {
      if (fs.existsSync(runs)) return end();
      if (Date.now() >= until) return end(new Error("Windows didn't start it"));
      timer = setTimeout(look, 100);
    };
    const exited = (code) => code && timer && end(new Error(`PowerShell ended with ${code}`));
    const child = spawn(POWERSHELL, ["-NoProfile", "-NonInteractive", "-Command",
      `$ErrorActionPreference = 'Stop'; Start-Process -FilePath ${ps(POWERSHELL)} -WindowStyle Hidden -ArgumentList ${ps(`-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${file}"`)}`,
    ], { stdio: "ignore", windowsHide: true });
    child.once("error", (e) => timer && end(e));
    child.once("exit", exited);
    child.unref?.();
    timer = setTimeout(look, 100);
  });
}

module.exports = { startScript, ps, POWERSHELL };
