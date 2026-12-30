/** A look at a place for `same` is this many cells each way, and a cell this much lighter, darker or of another colour (of 255) is another one. */
const CELLS = 96;
const CELL = 12;
const canvases = new WeakMap<Snapshot, HTMLCanvasElement>();

/** The live screen as it is at one moment, copied so pieces of it can be cut later as JPEGs, private boxes blacked out. */
import { clipTo, type Size } from "./geometry.ts";
import type { Snapshot } from "./pointer.ts";

export function snapshotOf(source: HTMLCanvasElement | HTMLImageElement | ImageBitmap, size: Size): Snapshot | null {
  if (!size.width || !size.height) return null;
  const full = document.createElement("canvas");
  full.width = size.width;
  full.height = size.height;
  const at = full.getContext("2d");
  if (!at) return null;
  at.drawImage(source, 0, 0, size.width, size.height);
  const snapshot: Snapshot = {
    // a compressed picture's noise is the same screen; anything a person could read differently isn't
    same(other, rect) {
      const was = canvases.get(other);
      if (!was || was.width !== full.width || was.height !== full.height) return false;
      const [a, b] = [cells(full, clipTo(rect, size)), cells(was, clipTo(rect, size))];
      return !!a && !!b && a.every((v, i) => Math.abs(v - b[i]) <= CELL);
    },
    cut(rect, longest, hide = []) {
      const r = clipTo(rect, size);
      if (!r.width || !r.height) return undefined;
      const s = Math.min(1, longest / Math.max(r.width, r.height));
      const piece = document.createElement("canvas");
      piece.width = Math.max(1, Math.round(r.width * s));
      piece.height = Math.max(1, Math.round(r.height * s));
      const on = piece.getContext("2d")!;
      on.drawImage(full, r.x, r.y, r.width, r.height, 0, 0, piece.width, piece.height);
      // over the drawn piece, and a little past each box: shrinking smears its edge outwards
      on.fillStyle = "#000";
      const sx = piece.width / r.width, sy = piece.height / r.height;
      for (const h of hide) {
        const x = Math.floor((h.x - r.x) * sx) - 2, y = Math.floor((h.y - r.y) * sy) - 2;
        on.fillRect(x, y, Math.ceil((h.x + h.width - r.x) * sx) + 2 - x, Math.ceil((h.y + h.height - r.y) * sy) + 2 - y);
      }
      return jpegBytes(piece.toDataURL("image/jpeg", 0.85));
    },
  };
  canvases.set(snapshot, full);
  return snapshot;
}

function cells(from: HTMLCanvasElement, r: { x: number; y: number; width: number; height: number }): Uint8ClampedArray | null {
  const small = document.createElement("canvas");
  small.width = small.height = CELLS;
  const on = small.getContext("2d", { willReadFrequently: true });
  if (!on || !r.width || !r.height) return null;
  on.imageSmoothingQuality = "high";
  on.drawImage(from, r.x, r.y, r.width, r.height, 0, 0, CELLS, CELLS);
  return on.getImageData(0, 0, CELLS, CELLS).data;
}

function jpegBytes(dataUrl: string): Uint8Array | undefined {
  const comma = dataUrl.indexOf(",");
  if (!dataUrl.startsWith("data:image/jpeg") || comma < 0) return undefined;
  return Uint8Array.from(atob(dataUrl.slice(comma + 1)), (c) => c.charCodeAt(0));
}
