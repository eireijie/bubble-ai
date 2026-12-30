/**
 * PDF.js, fetched only when a PDF is opened. Its worker, fonts, character maps and image decoders
 * are all served by this app (vite.config.ts copies them out of the package): nothing comes from
 * anywhere else. It runs no script from a PDF and follows no link in one.
 */
import type { PDFDocumentProxy } from "pdfjs-dist";
// the "legacy" build also runs in Safari and Chrome versions a little behind the newest
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";

export type PdfJs = typeof import("pdfjs-dist");

let loading: Promise<PdfJs> | null = null;
export function pdfjs(): Promise<PdfJs> {
  return (loading ??= (import("pdfjs-dist/legacy/build/pdf.mjs") as Promise<PdfJs>).then(
    (lib) => {
      lib.GlobalWorkerOptions.workerSrc = workerUrl;
      return lib;
    },
    (e) => {
      loading = null;
      throw e;
    },
  ));
}

/** Open a PDF's bytes. The bytes are handed to the worker, so don't use them again. */
export async function openPdf(data: ArrayBuffer): Promise<PDFDocumentProxy> {
  const lib = await pdfjs();
  const assets = `${import.meta.env.BASE_URL}assets/pdfjs-${lib.version}/`;
  return lib.getDocument({
    data: new Uint8Array(data),
    // no code made from what's in the file (newer PDF.js never does; older builds asked this way)
    isEvalSupported: false,
    enableXfa: false,
    cMapUrl: `${assets}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${assets}standard_fonts/`,
    wasmUrl: `${assets}wasm/`,
    iccUrl: `${assets}iccs/`,
  } as Parameters<PdfJs["getDocument"]>[0]).promise;
}
