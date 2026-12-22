import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { withDetails } from "@bubble-ai/core";

/**
 * Harnesses that ship as one program in a GitHub release (Goose): the device downloads the release's
 * archive for its system, checks it against the hash GitHub publishes for that release (pinned here,
 * never "latest"), and puts the program in Bubble AI's own harness folder, the one npm installs go to.
 * That's what the harness's own install script does (Goose's download_cli.sh), without the script.
 */
export interface PinnedRelease {
  label: string;
  /** the program's name ("goose"; "goose.exe" on Windows) */
  binary: string;
  version: string;
  /** "<platform>-<arch>" → the release file and its sha256 */
  files: Partial<Record<string, { file: string; sha256: string }>>;
  url: (file: string) => string;
  /**
   * The program needs the files beside it (Cursor's ships its own Node.js): the whole folder goes to
   * <dest>/../lib/<binary>/<version> and the program is linked from dest. Otherwise only the program is copied.
   */
  wholeFolder?: boolean;
}

export const GOOSE_RELEASE: PinnedRelease = {
  label: "Goose",
  binary: "goose",
  version: "v1.59.0",
  files: {
    "darwin-arm64": { file: "goose-aarch64-apple-darwin.tar.gz", sha256: "0142839f339e3484b49326d69de9d9cf808999087ab421ae9304d2620e647cbc" },
    "darwin-x64": { file: "goose-x86_64-apple-darwin.tar.gz", sha256: "1a15f649cabbdeccbb1905483a6c30681375653264273f022e03358ba53ad2ce" },
    "linux-arm64": { file: "goose-aarch64-unknown-linux-gnu.tar.gz", sha256: "ba96b78394e3050077482bb285ff35f34613646e90b84a18b5d674b71905166e" },
    "linux-x64": { file: "goose-x86_64-unknown-linux-gnu.tar.gz", sha256: "a774667de6c20206a60d78d7bece2d9dda8389667e4f5c2fc8aaa758d1e81ef3" },
    "win32-x64": { file: "goose-x86_64-pc-windows-msvc.zip", sha256: "8b9ef7be66f469bdafd018de943a095ed83c32775dd623bebb0ab730da22d0d0" },
  },
  url: (file) => `https://github.com/block/goose/releases/download/v1.59.0/${file}`,
};

/** Cursor's agent CLI: the files its own install script (cursor.com/install) downloads, pinned, hashed by Bubble AI (Cursor publishes no hashes). */
export const CURSOR_RELEASE: PinnedRelease = {
  label: "Cursor",
  binary: "cursor-agent",
  version: "2026.12.04-3564be9",
  files: {
    "darwin-arm64": { file: "darwin/arm64/agent-cli-package.tar.gz", sha256: "9a4e9409f1c7505827289229a8c8327c2ab5796226402f094e1a8cc8e9c5d91d" },
    "darwin-x64": { file: "darwin/x64/agent-cli-package.tar.gz", sha256: "8277f3e9690321c01152dbd2afaa6ae42e03bf5164409b89b6f23aac8d74088c" },
    "linux-arm64": { file: "linux/arm64/agent-cli-package.tar.gz", sha256: "53792978c23e6fdd50f7153908a3e0a4afa41d861026c16fd745959eaaf5ee44" },
    "linux-x64": { file: "linux/x64/agent-cli-package.tar.gz", sha256: "49a6a2d2c1aa87ad1156d1e639bdefc679c698e90191f7ef591803824063bc68" },
  },
  url: (file) => `https://downloads.cursor.com/lab/2026.12.04-3564be9/${file}`,
  wholeFolder: true,
};

/** uv (Astral), which Mistral Vibe installs with: hashes as GitHub publishes them for the release. */
export const UV_RELEASE: PinnedRelease = {
  label: "uv",
  binary: "uv",
  version: "0.13.13",
  files: {
    "darwin-arm64": { file: "uv-aarch64-apple-darwin.tar.gz", sha256: "9e859ab62a9ad9a37ad8f33bb6982fd1529f1d6cd166355b77eb30fec703a5e5" },
    "darwin-x64": { file: "uv-x86_64-apple-darwin.tar.gz", sha256: "3d03adbdd9f943190a6cc21042396d084f5389a2f2fdeea947616ed8f39d90f5" },
    "linux-arm64": { file: "uv-aarch64-unknown-linux-gnu.tar.gz", sha256: "0fde2c32458c8679c6abfd391a99a3c313527d777859ac2331aa9882bff0aa9e" },
    "linux-x64": { file: "uv-x86_64-unknown-linux-gnu.tar.gz", sha256: "f5721ccf97321af0b405ca7d615a830a332848e3dfb293bcd93e95c829ab37a9" },
    "win32-x64": { file: "uv-x86_64-pc-windows-msvc.zip", sha256: "b656d0fee47bfac6d2656743c74131b248aaadcfa7359fa0b0c05b07d8ed576a" },
  },
  url: (file) => `https://github.com/astral-sh/uv/releases/download/0.13.13/${file}`,
};

export interface ReleaseInstallOptions {
  /** where the program goes (Bubble AI's harness folder: prefixBin(harnessPrefix(dir))) */
  dest: string;
  device: string;
  platform?: NodeJS.Platform;
  arch?: string;
  /** fetches a URL's bytes (for tests) */
  download?: (url: string) => Promise<Buffer>;
  /** unpacks an archive into a folder (for tests) */
  extract?: (archive: string, into: string, platform: NodeJS.Platform) => Promise<void>;
}

async function fetchBytes(url: string): Promise<Buffer> {
  let last: unknown;
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(10 * 60_000) });
      if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
      return Buffer.from(await r.arrayBuffer());
    } catch (err) {
      last = err;
      await new Promise((res) => setTimeout(res, 1000 * (i + 1)));
    }
  }
  throw last;
}

/** tar unpacks .tar.gz everywhere, and .zip too on Windows (its own bsdtar). */
function untar(archive: string, into: string, platform: NodeJS.Platform): Promise<void> {
  const tar = platform === "win32" ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe") : "tar";
  return new Promise((resolve, reject) => execFile(tar, ["-xf", archive, "-C", into], { windowsHide: true, timeout: 5 * 60_000 }, (err, _out, stderr) => (err ? reject(new Error(`${err.message}\n${stderr}`)) : resolve())));
}

/** The folder in an unpacked release that holds the program (at the top, or one folder down: Goose's Windows zip has goose-package/). */
function programDir(root: string, exe: string): string | null {
  if (fs.existsSync(path.join(root, exe))) return root;
  for (const d of fs.readdirSync(root, { withFileTypes: true })) if (d.isDirectory() && fs.existsSync(path.join(root, d.name, exe))) return path.join(root, d.name);
  return null;
}

/** Install a pinned release's program into `dest`. Fails in plain words, with what happened under Details. */
export async function installRelease(release: PinnedRelease, o: ReleaseInstallOptions): Promise<string> {
  const platform = o.platform ?? process.platform;
  const arch = o.arch ?? process.arch;
  const pinned = release.files[`${platform}-${arch}`];
  if (!pinned) throw new Error(`${release.label} doesn't make a build for ${o.device} (${platform}, ${arch}).`);
  const url = release.url(pinned.file);
  let bytes: Buffer;
  try {
    bytes = await (o.download ?? fetchBytes)(url);
  } catch (err) {
    throw new Error(withDetails(`Couldn't download ${release.label} on ${o.device}. Check its internet and try again.`, `${url}\n${(err as Error).message}`));
  }
  const sha = crypto.createHash("sha256").update(bytes).digest("hex");
  if (sha !== pinned.sha256) throw new Error(withDetails(`The ${release.label} download wasn't the file Bubble AI expects, so it wasn't installed.`, `${url}\nexpected sha256 ${pinned.sha256}\ngot      ${sha}`));
  const exe = platform === "win32" ? `${release.binary}.exe` : release.binary;
  const work = fs.mkdtempSync(path.join(os.tmpdir(), `bubble-${release.binary}-`));
  try {
    const archive = path.join(work, path.basename(pinned.file));
    fs.writeFileSync(archive, bytes);
    const unpacked = path.join(work, "unpacked");
    fs.mkdirSync(unpacked);
    try {
      await (o.extract ?? untar)(archive, unpacked, platform);
    } catch (err) {
      throw new Error(withDetails(`${release.label} didn't unpack on ${o.device}.`, (err as Error).message));
    }
    const from = programDir(unpacked, exe);
    if (!from) throw new Error(withDetails(`${release.label} didn't install: its program isn't in the download.`, `${pinned.file} has no ${exe}`));
    fs.mkdirSync(o.dest, { recursive: true });
    if (release.wholeFolder) {
      // the folder, kept by version; the link swapped whole, so a running copy keeps its files
      const home = path.join(path.dirname(o.dest), "lib", release.binary, release.version);
      fs.rmSync(home, { recursive: true, force: true });
      fs.mkdirSync(path.dirname(home), { recursive: true });
      fs.cpSync(from, home, { recursive: true, verbatimSymlinks: true });
      const tmp = path.join(o.dest, `.${exe}.${process.pid}.tmp`);
      fs.rmSync(tmp, { force: true });
      fs.symlinkSync(path.join(home, exe), tmp);
      fs.renameSync(tmp, path.join(o.dest, exe));
      return `${release.label} ${release.version} is installed.`;
    }
    // the program, and on Windows the runtime DLLs beside it; each replaced whole, so a running copy
    // (Linux: "text file busy") keeps its old file and the next start gets the new one
    const files = [exe, ...(platform === "win32" ? fs.readdirSync(from).filter((f) => /\.dll$/i.test(f)) : [])];
    for (const f of files) {
      const tmp = path.join(o.dest, `.${f}.${process.pid}.tmp`);
      fs.copyFileSync(path.join(from, f), tmp);
      fs.chmodSync(tmp, 0o755);
      fs.renameSync(tmp, path.join(o.dest, f));
    }
    return `${release.label} ${release.version} is installed.`;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
