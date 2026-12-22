// Reads the words of one PDF (pdfjs), apart from the hub: a file from outside can't stall it or take
// its memory. Started by pdfText() in pdf.ts, which ends it after a while. Plain JavaScript, since a
// worker isn't given the TypeScript loader.
import { parentPort, workerData } from "node:worker_threads";

// only drawing needs a real one, and nothing is drawn here
globalThis.DOMMatrix ??= class DOMMatrix {};
globalThis.Path2D ??= class Path2D {};
globalThis.ImageData ??= class ImageData {};
const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");

const { bytes, maxPages, maxChars } = workerData;
const doc = await getDocument({ data: bytes, isEvalSupported: false, useWorkerFetch: false, disableFontFace: true, useSystemFonts: false, stopAtErrors: false, verbosity: 0 }).promise;
const pages = [];
let left = maxChars;
for (let n = 1; n <= Math.min(doc.numPages, maxPages) && left > 0; n++) {
  const page = await doc.getPage(n);
  const { items } = await page.getTextContent();
  const text = items.map((i) => (i.str ?? "") + (i.hasEOL ? "\n" : "")).join("").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, left);
  left -= text.length;
  pages.push(text);
  page.cleanup();
}
parentPort.postMessage({ pages, more: doc.numPages > pages.length || left <= 0 });
