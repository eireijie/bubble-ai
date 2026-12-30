#!/usr/bin/env node
// Compiles the Mac app's helper for the Mac's own sound (native/sound) for Apple silicon and Intel into one
// file, build/sound/bubble-sound, which after-pack.cjs copies into the app. Windows, Linux and a Mac without
// Swift skip it: a live session then shares the screen only.
//
//   node apps/desktop/scripts/build-sound.mjs
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildHelper } from "./build-hands.mjs";

export const OUT = fileURLToPath(new URL("../build/sound/bubble-sound", import.meta.url));
export const buildSound = (o = {}) => buildHelper("sound", { out: OUT, without: "the Mac's own sound can't be shared with an agent", ...o });

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) buildSound();
