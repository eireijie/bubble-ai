#!/usr/bin/env node
// Compiles the Mac app's eyes (native/eyes) for Apple silicon and Intel into one file,
// build/eyes/bubble-eyes, which after-pack.cjs copies into the app. Windows, Linux and a Mac
// without Swift skip it: pointing then takes windows and regions as pictures, as it did.
//
//   node apps/desktop/scripts/build-eyes.mjs
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildHelper } from "./build-hands.mjs";

export const OUT = fileURLToPath(new URL("../build/eyes/bubble-eyes", import.meta.url));
export const buildEyes = (o = {}) => buildHelper("eyes", { out: OUT, without: "Point and Chat takes pictures only, and agents can't see this screen", ...o });

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) buildEyes();
