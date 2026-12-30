import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const afterPack = createRequire(import.meta.url)("../scripts/after-pack.cjs");
const HELPERS = ["listen", "hands", "eyes", "sound"];
/** electron-builder's numbers */
const X64 = 1, ARM64 = 3, UNIVERSAL = 4;

describe("a Mac app on its way to a release", () => {
  let dir: string;
  beforeEach(() => void (dir = fs.mkdtempSync(path.join(os.tmpdir(), "after-pack-"))));
  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const put = (root: string, names = HELPERS) => {
    for (const name of names) {
      fs.mkdirSync(path.join(root, name), { recursive: true });
      fs.writeFileSync(path.join(root, name, `bubble-${name}`), "bin");
    }
  };
  /** What lipo and vtool say of a helper: the processors it's built for, and the SDK of each. */
  const tools = (o: { archs?: Record<string, string>; sdk?: Record<string, string> } = {}) =>
    vi.fn((tool: string, args: string[]) => {
      const helper = args.at(-1)!;
      if (tool === "lipo") return `${o.archs?.[path.basename(helper)] ?? "x86_64 arm64"} \n`;
      return `${helper} (architecture ${args[1]}):\nLoad command 11\n      cmd LC_BUILD_VERSION\n  cmdsize 32\n platform MACOS\n    minos 12.0\n      sdk ${o.sdk?.[args[1]] ?? "26.1"}\n   ntools 1\n     tool LD\n  version 1230.1\n`;
    });

  it("has every helper, for the Macs it's for, with the newer recognizer in", async () => {
    put(dir);
    for (const arch of [X64, ARM64, UNIVERSAL]) await afterPack.checkHelpers(dir, arch, tools());
    // a helper for the other kind of Mac too is only looked at for this one
    await afterPack.checkHelpers(dir, ARM64, tools({ archs: { "bubble-eyes": "arm64" }, sdk: { x86_64: "15.5" } }));
  });

  it("isn't released without one of them", async () => {
    for (const gone of HELPERS) {
      const at = path.join(dir, gone);
      put(at, HELPERS.filter((name) => name !== gone));
      await expect(afterPack.checkHelpers(at, ARM64, tools())).rejects.toThrow(`This Mac app can't be released: bubble-${gone} is missing`);
    }
  });

  it("isn't released with one that can't run there, or that was built without the newer recognizer", async () => {
    put(dir);
    await expect(afterPack.checkHelpers(dir, X64, tools({ archs: { "bubble-hands": "arm64" } }))).rejects.toThrow("bubble-hands isn't built for x86_64");
    await expect(afterPack.checkHelpers(dir, UNIVERSAL, tools({ archs: { "bubble-sound": "x86_64" } }))).rejects.toThrow("bubble-sound isn't built for arm64");
    await expect(afterPack.checkHelpers(dir, ARM64, tools({ sdk: { arm64: "15.5" } }))).rejects.toThrow("bubble-listen for arm64 was built with a macOS SDK older than 26");
    await expect(afterPack.checkHelpers(dir, ARM64, (tool: string) => (tool === "lipo" ? "arm64" : "nothing it knows"))).rejects.toThrow("SDK older than 26");
  });

  it("is only checked for a release: a build from source without Xcode still gets an app", async () => {
    const runtime = path.join(dir, "build", "wisp-runtime", "bin");
    fs.mkdirSync(runtime, { recursive: true });
    fs.writeFileSync(path.join(runtime, "bubble-ai.mjs"), "");
    const pack = (electronPlatformName: string) => afterPack.default({ electronPlatformName, arch: ARM64, appOutDir: path.join(dir, "out"), packager: { info: { projectDir: dir }, appInfo: { productFilename: "Bubble AI" } } });
    vi.stubEnv("BUBBLE_NEED_HELPERS", "");
    await pack("darwin");
    expect(fs.existsSync(path.join(dir, "out", "Bubble AI.app", "Contents", "Resources", "wisp", "bin", "bubble-ai.mjs"))).toBe(true);
    vi.stubEnv("BUBBLE_NEED_HELPERS", "1");
    await expect(pack("darwin")).rejects.toThrow("bubble-listen is missing; bubble-hands is missing; bubble-eyes is missing; bubble-sound is missing");
    await pack("win32");
    // both release workflows ask for it, in the step that packs
    for (const workflow of ["desktop-release.yml", "beta-release.yml"]) {
      const steps = fs.readFileSync(fileURLToPath(new URL(`../../../.github/workflows/${workflow}`, import.meta.url)), "utf8").split(/\n {6}- /);
      const packing = steps.filter((step) => step.includes("npx electron-builder"));
      expect(packing).toHaveLength(1);
      expect(packing[0]).toContain('BUBBLE_NEED_HELPERS: "1"');
    }
  });
});
