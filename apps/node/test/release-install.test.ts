import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HARNESSES, harnessInfo, offerToSetUp, oneTapInstall, splitDetails } from "@bubble-ai/core";
import { CURSOR_RELEASE, GOOSE_RELEASE, installRelease, type PinnedRelease } from "../src/release-install.ts";

const temporary: string[] = [];
afterEach(() => temporary.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "bubble-release-test-"));
  temporary.push(d);
  return d;
};
const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");

/** Goose's pin, with one system's file swapped for a stand-in archive and its hash. */
function standIn(archive: Buffer, target: string, file = "goose-test.tar.gz"): PinnedRelease {
  return { ...GOOSE_RELEASE, files: { [target]: { file, sha256: sha(archive) } } };
}

describe("Goose's pinned release", () => {
  it("is a fixed release with GitHub's published hash for each system, never \"stable\" or \"latest\"", () => {
    expect(GOOSE_RELEASE.version).toMatch(/^v\d+\.\d+\.\d+$/);
    for (const target of ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64", "win32-x64"]) {
      const f = GOOSE_RELEASE.files[target]!;
      expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(GOOSE_RELEASE.url(f.file)).toBe(`https://github.com/block/goose/releases/download/${GOOSE_RELEASE.version}/${f.file}`);
    }
  });

  it("makes Goose, Cursor (pinned and hashed by Bubble AI, 2026-12-08) and Mistral Vibe (uv) one tap", () => {
    expect(harnessInfo("goose")?.install?.installer).toBe("release");
    for (const id of ["goose", "cursor", "vibe"]) {
      expect(oneTapInstall(id)).toBe(true);
      expect(offerToSetUp(id, false)).toBe(true);
    }
  });

  it("is the same list of one-tap installs the iPhone app offers", () => {
    const swift = fs.readFileSync(fileURLToPath(new URL("../../ios/Wisp/AgentCatalog.swift", import.meta.url)), "utf8");
    const ios = JSON.parse(swift.match(/static let oneTapInstall = (\[[^\]]*\])/)![1]);
    expect([...ios].sort()).toEqual(HARNESSES.filter((h) => oneTapInstall(h.id)).map((h) => h.id).sort());
  });
});

describe.skipIf(process.platform === "win32")("installing from a release", () => {
  function tarball(files: Record<string, string>) {
    const src = tmp();
    for (const [rel, body] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(src, rel)), { recursive: true });
      fs.writeFileSync(path.join(src, rel), body);
    }
    const out = path.join(tmp(), "a.tar.gz");
    execFileSync("tar", ["-czf", out, "-C", src, "."]);
    return fs.readFileSync(out);
  }

  it("checks the download, unpacks it and puts the program in Bubble AI's harness folder, ready to run", async () => {
    const archive = tarball({ goose: "#!/bin/sh\necho goose 1.59.0\n" });
    const dest = path.join(tmp(), "harnesses", "bin");
    let asked = "";
    const out = await installRelease(standIn(archive, "linux-x64"), { dest, device: "laptop", platform: "linux", arch: "x64", download: async (url) => ((asked = url), archive) });
    expect(out).toBe(`Goose ${GOOSE_RELEASE.version} is installed.`);
    expect(asked).toBe(`https://github.com/block/goose/releases/download/${GOOSE_RELEASE.version}/goose-test.tar.gz`);
    expect(execFileSync(path.join(dest, "goose"), { encoding: "utf8" }).trim()).toBe("goose 1.59.0");
    // installing again replaces it (an update)
    const newer = tarball({ goose: "#!/bin/sh\necho goose 1.60.0\n" });
    await installRelease(standIn(newer, "linux-x64"), { dest, device: "laptop", platform: "linux", arch: "x64", download: async () => newer });
    expect(execFileSync(path.join(dest, "goose"), { encoding: "utf8" }).trim()).toBe("goose 1.60.0");
    expect(fs.readdirSync(dest)).toEqual(["goose"]);
  });

  it("keeps a whole-folder release (Cursor's, with its own Node.js) by version and links its program", async () => {
    const archive = tarball({ "dist-package/cursor-agent": "#!/bin/sh\nhere=$(dirname \"$(readlink \"$0\" || echo \"$0\")\")\ncat \"$here/version.txt\"\n", "dist-package/version.txt": "2026.12.04\n" });
    const dest = path.join(tmp(), "harnesses", "bin");
    const pin: PinnedRelease = { ...CURSOR_RELEASE, files: { "linux-x64": { file: "cursor-test.tar.gz", sha256: sha(archive) } } };
    expect(await installRelease(pin, { dest, device: "laptop", platform: "linux", arch: "x64", download: async () => archive })).toBe(`Cursor ${CURSOR_RELEASE.version} is installed.`);
    fs.chmodSync(path.join(path.dirname(dest), "lib", "cursor-agent", CURSOR_RELEASE.version, "cursor-agent"), 0o755);
    expect(fs.lstatSync(path.join(dest, "cursor-agent")).isSymbolicLink()).toBe(true);
    expect(execFileSync(path.join(dest, "cursor-agent"), { encoding: "utf8" }).trim()).toBe("2026.12.04");
    // again (an update) swaps the link, nothing left over
    await installRelease(pin, { dest, device: "laptop", platform: "linux", arch: "x64", download: async () => archive });
    expect(fs.readdirSync(dest)).toEqual(["cursor-agent"]);
  });

  it("refuses a download that isn't the pinned file, and installs nothing", async () => {
    const dest = path.join(tmp(), "bin");
    const pinned = standIn(Buffer.from("the real one"), "darwin-arm64");
    const err = await installRelease(pinned, { dest, device: "mac", platform: "darwin", arch: "arm64", download: async () => Buffer.from("something else") }).then(() => new Error("it installed"), (e: Error) => e);
    const { text, details } = splitDetails(err.message);
    expect(text).toBe("The Goose download wasn't the file Bubble AI expects, so it wasn't installed.");
    expect(details).toContain(pinned.files["darwin-arm64"]!.sha256);
    expect(fs.existsSync(dest)).toBe(false);
  });

  it("says plainly when there's no build for the computer, or the download has no program in it", async () => {
    await expect(installRelease(GOOSE_RELEASE, { dest: tmp(), device: "pi", platform: "linux", arch: "ia32", download: async () => Buffer.from("") })).rejects.toThrow("Goose doesn't make a build for pi (linux, ia32).");
    const empty = tarball({ "README.md": "hi" });
    const err = await installRelease(standIn(empty, "linux-x64"), { dest: tmp(), device: "laptop", platform: "linux", arch: "x64", download: async () => empty }).then(() => new Error("it installed"), (e: Error) => e);
    expect(splitDetails(err.message).text).toBe("Goose didn't install: its program isn't in the download.");
  });

  it("on Windows, takes goose.exe and its DLLs from the zip's goose-package folder", async () => {
    const zip = Buffer.from("zip bytes");
    const dest = tmp();
    await installRelease(standIn(zip, "win32-x64", "goose.zip"), {
      dest,
      device: "pc",
      platform: "win32",
      arch: "x64",
      download: async () => zip,
      extract: async (_archive, into) => {
        fs.mkdirSync(path.join(into, "goose-package"));
        for (const f of ["goose.exe", "libgcc.dll", "notes.txt"]) fs.writeFileSync(path.join(into, "goose-package", f), f);
      },
    });
    expect(fs.readdirSync(dest).sort()).toEqual(["goose.exe", "libgcc.dll"]);
  });
});
