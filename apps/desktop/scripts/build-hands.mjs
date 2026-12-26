#!/usr/bin/env node
// Compiles the Mac app's hands (native/hands) for Apple silicon and Intel into one file,
// build/hands/bubble-hands, which after-pack.cjs copies into the app. Windows, Linux and a Mac
// without Swift skip it: the app then offers only the agent's own computer.
//
//   node apps/desktop/scripts/build-hands.mjs
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ARCHS, toolchain } from "./build-listen.mjs";

const desktop = fileURLToPath(new URL("..", import.meta.url));
export const SOURCE = path.join(desktop, "native", "hands", "main.swift");
export const OUT = path.join(desktop, "build", "hands", "bubble-hands");
const MIN_MACOS = "12.0";

export function buildHands({ platform = process.platform, out = OUT, archs = ARCHS, log = console.log } = {}) {
  if (platform !== "darwin") return null;
  const tools = toolchain();
  if (!tools) {
    log("hands: Swift isn't installed here, so this build has none (agents work on their own computer only)");
    fs.rmSync(out, { force: true });
    return null;
  }
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const slices = archs.map((arch) => {
    const slice = `${out}-${arch}`;
    execFileSync("xcrun", ["--sdk", "macosx", "swiftc", "-O", "-swift-version", "5", "-target", `${arch}-apple-macos${MIN_MACOS}`, "-o", slice, SOURCE], { env: tools.env, stdio: "inherit" });
    return slice;
  });
  if (slices.length === 1) fs.renameSync(slices[0], out);
  else {
    execFileSync("lipo", ["-create", ...slices, "-output", out], { stdio: "inherit" });
    slices.forEach((s) => fs.rmSync(s));
  }
  log(`hands: built ${path.relative(desktop, out)} (${archs.join(" and ")})`);
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) buildHands();
