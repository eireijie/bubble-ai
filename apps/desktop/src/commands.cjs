// The `bubble-ai` command (`bubble-beta` in Bubble Beta, which runs beside it) in ~/.local/bin, so someone who only
// downloaded the app can run what its screens tell them to. The terminal installers write the same kind of wrapper.
// Nothing here runs the command, and a problem is logged, never in the way of the app starting.
const nativeFs = require("node:fs");
const nodePath = require("node:path");
const { execFile } = require("node:child_process");

/** How a command file of ours is known again, to update it or remove it. */
const MARKER = "bubble-ai-desktop-command";
const NOTE = `${MARKER}: written by the desktop app, which rewrites it when it starts.`;
/** The line install.sh adds to the shell's profile. */
const PATH_LINE = 'export PATH="$HOME/.local/bin:$PATH"';
/** Every name a setting can have from before the renames: the CLI reads all of them. */
const names = (setting) => ["BUBBLE", "WISP", "WARREN"].map((brand) => `${brand}_${setting}`);
/**
 * What a beta never takes from the terminal it's run in (identity.cjs does the same for the app). In a terminal the
 * beta opened, the released command leaves them behind too, or it would change the beta's computer instead of its own.
 */
const BETA_CLEARS = ["DATA_DIR", "DEFAULT_DATA_DIR", "LOCAL_DEVICE_DIR", "NODE_DIR", "VAULT_DIR", "DIR", "PUBLIC_URL"].flatMap(names);

const sh = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
// PowerShell reads the curly single quotes as quotes too
const ps = (s) => `'${String(s).replace(/['\u2018\u2019\u201a\u201b]/g, "$&$&")}'`;

/** The command's files: one shell script, or on Windows the .ps1 and the .cmd that starts it, as install.ps1 has them. */
function commandFiles({ platform, bin, who, node, cli, stateDir, logs }) {
  const p = platform === "win32" ? nodePath.win32 : nodePath.posix;
  const name = who.command;
  const data = p.join(stateDir, "data");
  const gone = `The ${who.name} app was moved or removed. Open it once to fix this command.`;
  if (platform !== "win32") {
    const settings = who.beta
      ? [`unset ${BETA_CLEARS.join(" ")}`, `state=${sh(stateDir)}`, `data=${sh(data)}`, `export BUBBLE_CHANNEL=beta BUBBLE_NODE_DIR="$state" BUBBLE_DATA_DIR="$data" PORT=${who.port}`]
      : [`case "$${names("CHANNEL").join("$")}" in *beta*) unset ${BETA_CLEARS.join(" ")} PORT ;; esac`, `unset ${names("CHANNEL").join(" ")}`, `data=${sh(data)}`, `export BUBBLE_DATA_DIR="\${BUBBLE_DATA_DIR:-\${WISP_DATA_DIR:-\${WARREN_DATA_DIR:-$data}}}"`];
    const lines = [
      "#!/bin/sh",
      `# ${NOTE}`,
      `node=${sh(node)}`,
      `cli=${sh(cli)}`,
      `if [ ! -x "$node" ] || [ ! -f "$cli" ]; then`,
      `  echo ${sh(gone)} >&2`,
      "  exit 127",
      "fi",
      ...settings,
      `export BUBBLE_FROM_APP=1 BUBBLE_APP_LOGS=${sh(logs)}`,
      `exec "$node" "$cli" "$@"`,
    ];
    return [{ file: p.join(bin, name), content: `${lines.join("\n")}\n` }];
  }
  const settings = who.beta
    ? [
        ...BETA_CLEARS.map((key) => `Remove-Item Env:${key} -ErrorAction SilentlyContinue`),
        "$env:BUBBLE_CHANNEL = 'beta'",
        `$env:BUBBLE_NODE_DIR = ${ps(stateDir)}`,
        `$env:BUBBLE_DATA_DIR = ${ps(data)}`,
        `$env:PORT = '${who.port}'`,
      ]
    : [
        `if ("${names("CHANNEL").map((key) => `$env:${key}`).join("")}" -match 'beta') {`,
        ...[...BETA_CLEARS, "PORT"].map((key) => `  Remove-Item Env:${key} -ErrorAction SilentlyContinue`),
        "}",
        ...names("CHANNEL").map((key) => `Remove-Item Env:${key} -ErrorAction SilentlyContinue`),
        `if (-not ($env:BUBBLE_DATA_DIR -or $env:WISP_DATA_DIR -or $env:WARREN_DATA_DIR)) { $env:BUBBLE_DATA_DIR = ${ps(data)} }`,
      ];
  const entry = [
    `# ${NOTE}`,
    `$node = ${ps(node)}`,
    `$cli = ${ps(cli)}`,
    "if (-not (Test-Path -LiteralPath $node) -or -not (Test-Path -LiteralPath $cli)) {",
    `  [Console]::Error.WriteLine(${ps(gone)})`,
    "  exit 127",
    "}",
    ...settings,
    "$env:BUBBLE_FROM_APP = '1'",
    `$env:BUBBLE_APP_LOGS = ${ps(logs)}`,
    "& $node $cli @args",
    "exit $LASTEXITCODE",
  ];
  // typed in PowerShell 7, its list of modules would reach Windows' own PowerShell too, which can't load them
  const cmd = ["@echo off", `rem ${NOTE}`, "setlocal", 'set "PSModulePath="', `"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0${name}-entry.ps1" %*`];
  return [
    // the byte order mark makes Windows PowerShell read a path with letters outside English as written
    { file: p.join(bin, `${name}-entry.ps1`), content: `\ufeff${entry.join("\r\n")}\r\n` },
    { file: p.join(bin, `${name}.cmd`), content: `${cmd.join("\r\n")}\r\n` },
  ];
}

const lstat = (fs, file) => { try { return fs.lstatSync(file); } catch { return null; } };
/** A command file's text, or "" for anything that isn't a small text file (a program, a folder, a link). */
function textOf(fs, file) {
  const s = lstat(fs, file);
  if (!s?.isFile() || s.size > 65_536) return "";
  try { return fs.readFileSync(file, "utf8"); } catch { return ""; }
}

const SH_QUOTED = `'(?:[^']|'\\\\'')*'`;
const SH_INSTALLED = new RegExp(`^#!/bin/sh\\nexec (${SH_QUOTED}) (${SH_QUOTED}) "\\$@"\\n?$`);
const PS_INSTALLED = /^\ufeff?& '((?:[^']|'')*)' '((?:[^']|'')*)' @args\r?\nexit \$LASTEXITCODE\s*$/;

/** The program and script an installer's wrapper starts, or null for anything else. */
function installed(text) {
  const unix = text.match(SH_INSTALLED);
  if (unix) return unix.slice(1).map((s) => s.slice(1, -1).replace(/'\\''/g, "'"));
  return text.match(PS_INSTALLED)?.slice(1).map((s) => s.replace(/''/g, "'")) ?? null;
}

/** install.ps1's .cmd, which only starts the .ps1 beside it. */
const startsEntry = (text, name) => text.startsWith("@echo off") && text.includes(`-File "%~dp0${name}-entry.ps1" %*`);

/**
 * Whether Bubble AI wrote this command file: this app (the marker), install.sh or install.ps1 (their wrapper
 * around a Bubble AI script), or an older install's link to one. Removal only deletes these.
 */
function ourCommand(fs, file) {
  const s = lstat(fs, file);
  if (!s) return false;
  if (s.isSymbolicLink()) {
    // a link to nothing is left over; a link to something else belongs to whoever made it
    try { fs.statSync(file); } catch { return true; }
    try { return /[\\/](bubble-ai|wisp|warren)(-hub|-mcp)?(\.mjs)?$/.test(fs.realpathSync(file)); } catch { return false; }
  }
  const text = textOf(fs, file);
  if (text.includes(MARKER)) return true;
  const cmd = nodePath.basename(file).match(/^(.*)\.cmd$/i);
  if (cmd) return startsEntry(text, cmd[1]);
  return /[\\/](bubble-ai|wisp|warren)(-hub|-mcp)?\.mjs$/.test(installed(text)?.[1] ?? "");
}

/** "free" to write, "ours" to update, "dead" (starts something that's gone) to replace, or "theirs" to keep. */
function whose({ fs, platform, bin, name }) {
  const p = platform === "win32" ? nodePath.win32 : nodePath.posix;
  const exists = (file) => { try { fs.statSync(file); return true; } catch { return false; } };
  const gone = (targets) => !!targets && !targets.every(exists);
  if (platform !== "win32") {
    const file = p.join(bin, name);
    const s = lstat(fs, file);
    if (!s) return "free";
    if (s.isSymbolicLink()) return exists(file) ? "theirs" : "dead";
    const text = textOf(fs, file);
    if (text.includes(MARKER)) return "ours";
    return gone(installed(text)) ? "dead" : "theirs";
  }
  // a program of that name is run before the .cmd
  if (lstat(fs, p.join(bin, `${name}.exe`))) return "theirs";
  const cmd = p.join(bin, `${name}.cmd`), entry = p.join(bin, `${name}-entry.ps1`);
  const has = { cmd: !!lstat(fs, cmd), entry: !!lstat(fs, entry) };
  if (!has.cmd && !has.entry) return "free";
  const text = { cmd: textOf(fs, cmd), entry: textOf(fs, entry) };
  if (text.cmd.includes(MARKER) || (!has.cmd && text.entry.includes(MARKER))) return "ours";
  if (has.cmd && !startsEntry(text.cmd, name)) return "theirs";
  if (!has.entry) return "dead";
  if (text.entry.includes(MARKER)) return "ours";
  const targets = installed(text.entry);
  return targets && (!has.cmd || gone(targets)) ? "dead" : "theirs";
}

/** Another command of this name that works, in one of `dirs`; `appDir`'s own (a Linux package links the app itself) doesn't count. */
function elsewhere({ fs, platform, name, dirs, bin, appDir }) {
  const p = platform === "win32" ? nodePath.win32 : nodePath.posix;
  const real = (file) => { try { return fs.realpathSync(file); } catch { return p.resolve(file); } };
  const inApp = (file) => real(file).startsWith(real(appDir) + p.sep);
  for (const dir of dirs) {
    if (!dir || !p.isAbsolute(dir) || real(dir) === real(bin)) continue;
    for (const ext of platform === "win32" ? [".exe", ".cmd", ".bat", ".ps1"] : [""]) {
      const file = p.join(dir, name + ext);
      try {
        const s = fs.statSync(file);
        if (!s.isFile() || (platform !== "win32" && !(s.mode & 0o111)) || inApp(file)) continue;
      } catch { continue; }
      const targets = installed(textOf(fs, file));
      if (!targets || targets.every((t) => fs.existsSync(t))) return file;
    }
  }
  return null;
}

/** Only when it differs, and by renaming a new file over it, so a link there is replaced and never written through. */
function write(fs, { file, content }) {
  if (textOf(fs, file) === content) return false;
  const temporary = `${file}.${process.pid}.tmp`;
  try {
    fs.rmSync(temporary, { force: true });
    fs.writeFileSync(temporary, content, { flag: "wx", mode: 0o755 });
    fs.chmodSync(temporary, 0o755);
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  return true;
}

/**
 * install.ps1's change to the person's own Path, leaving %VARS% in it as written and the value's type as it was.
 * Setting and clearing a variable of no use tells open programs that the environment changed.
 */
const windowsPathScript = (bin) => [
  "$ErrorActionPreference = 'Stop'",
  `$bin = ${ps(bin)}`,
  "$key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)",
  "$old = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)",
  "$kind = if ($key.GetValueNames() -contains 'Path') { $key.GetValueKind('Path') } else { [Microsoft.Win32.RegistryValueKind]::ExpandString }",
  "if (-not (($old -split ';') | Where-Object { [Environment]::ExpandEnvironmentVariables($_).TrimEnd('\\') -ieq $bin })) {",
  "  $key.SetValue('Path', $(if ($old) { $bin + ';' + $old } else { $bin }), $kind)",
  "  [Environment]::SetEnvironmentVariable('BUBBLE_PATH_CHANGED', '1', 'User')",
  "  [Environment]::SetEnvironmentVariable('BUBBLE_PATH_CHANGED', $null, 'User')",
  "}",
  "$key.Close()",
].join("; ");

const runFile = (file, args) => new Promise((resolve, reject) => execFile(file, args, { timeout: 30_000, windowsHide: true }, (err) => (err ? reject(err) : resolve())));

/** The file new terminals read, as install.sh picks it. But a Mac's Terminal starts bash as a login shell, which reads only the first of its own. */
function profileOf({ fs, platform, home, shell }) {
  if (shell.endsWith("/zsh")) return ".zshrc";
  if (!shell.endsWith("/bash")) return ".profile";
  if (platform !== "darwin") return ".bashrc";
  return [".bash_profile", ".bash_login", ".profile"].find((name) => fs.existsSync(nodePath.posix.join(home, name))) ?? ".bash_profile";
}

/**
 * Puts ~/.local/bin on the PATH new terminals get, once: `config.commandPathAdded` remembers it, so a line the
 * person takes out stays out. `ownPath` is the login shell's PATH as it is, or null when it couldn't be asked.
 */
async function addToPath({ fs, platform, home, bin, env, config, save, ownPath, run, log }) {
  if (config.commandPathAdded) return;
  const done = () => {
    config.commandPathAdded = true;
    save();
  };
  if (platform === "win32") {
    await run("powershell.exe", ["-NoProfile", "-Command", windowsPathScript(bin)]);
    return done();
  }
  const profile = nodePath.posix.join(home, profileOf({ fs, platform, home, shell: env.SHELL ?? "" }));
  let text = "";
  try { text = fs.readFileSync(profile, "utf8"); }
  catch (err) {
    if (err.code !== "ENOENT") return log(`command: couldn't read ${profile} (${err.message})`);
  }
  if (text.includes(PATH_LINE)) return done();
  const path = await ownPath();
  if (path === null || path.split(":").some((dir) => dir && nodePath.posix.resolve(dir) === bin)) return;
  try { fs.appendFileSync(profile, `\n${PATH_LINE}\n`); }
  catch (err) { return log(`command: couldn't add ~/.local/bin to ${profile} (${err.message})`); }
  done();
}

/**
 * Write or update the command for this copy of the app. `ownPath()` resolves to the login shell's own PATH.
 * Resolves to what happened, for the log and tests; never rejects.
 */
async function installCommand({
  packaged, who, home, logs, config, save, log, ownPath,
  platform = process.platform, env = process.env, execPath = process.execPath, resourcesPath = process.resourcesPath, fs = nativeFs, run = runFile,
}) {
  try {
    if (!packaged) return "skipped";
    const p = platform === "win32" ? nodePath.win32 : nodePath.posix;
    // a disk image or a translocated copy is gone soon after; an AppImage runs from a folder that's new every time
    // (the .deb is the Linux package that stays put)
    if (platform === "darwin" && (execPath.startsWith("/Volumes/") || execPath.includes("/AppTranslocation/"))) return "skipped";
    if (platform === "linux" && env.APPIMAGE) return "skipped";
    const wisp = p.join(resourcesPath, "wisp");
    const node = p.join(wisp, "node", ...(platform === "win32" ? ["node.exe"] : ["bin", "node"]));
    const cli = p.join(wisp, "bin", "bubble-ai.mjs");
    if (!fs.existsSync(node) || !fs.existsSync(cli)) {
      log(`command: not written, this copy of the app has no ${node} or ${cli}`);
      return "skipped";
    }
    const name = who.command;
    const bin = p.join(home, ".local", "bin");
    const found = whose({ fs, platform, bin, name });
    if (found === "theirs") {
      log(`command: left ${p.join(bin, name)} as it is, the app didn't make it`);
      return "kept";
    }
    if (found !== "ours") {
      const theirPath = platform === "win32" ? env.PATH ?? env.Path ?? "" : (await ownPath()) ?? env.PATH ?? "";
      const dirs = [...theirPath.split(p.delimiter), ...(platform === "win32" ? [] : ["/opt/homebrew/bin", "/usr/local/bin", p.join(home, ".volta/bin")])];
      const other = elsewhere({ fs, platform, name, dirs, bin, appDir: p.dirname(execPath) });
      if (other) {
        log(`command: not written, there's already ${other}`);
        return "kept";
      }
    }
    fs.mkdirSync(bin, { recursive: true });
    const files = commandFiles({ platform, bin, who, node, cli, stateDir: p.join(home, who.stateDir), logs });
    const changed = files.filter((file) => write(fs, file)).length;
    await addToPath({ fs, platform, home, bin, env, config, save, ownPath, run, log }).catch((err) => log(`command: couldn't add ~/.local/bin to PATH (${err.message})`));
    return changed ? "written" : "unchanged";
  } catch (err) {
    log(`command: couldn't write it (${err.message})`);
    return "failed";
  }
}

module.exports = { MARKER, PATH_LINE, commandFiles, installCommand, ourCommand, windowsPathScript };
