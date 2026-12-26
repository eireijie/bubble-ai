/**
 * The signature remembered on this device, for this person, so it needn't be drawn again. It's never
 * sent anywhere except as a picture placed on a page by their own hand.
 */
export interface Signature {
  /** a PNG data: URL */
  data: string;
  width: number;
  height: number;
}

export const signatureKey = (userId: string) => `wisp.pdf.signature.${userId}`;

export function remembered(userId: string): Signature | null {
  try {
    const s = JSON.parse(localStorage.getItem(signatureKey(userId)) ?? "null") as Signature | null;
    return s?.data.startsWith("data:image/png;base64,") && s.width > 0 && s.height > 0 ? s : null;
  } catch {
    return null;
  }
}

export function remember(userId: string, s: Signature | null): void {
  try {
    if (s) localStorage.setItem(signatureKey(userId), JSON.stringify(s));
    else localStorage.removeItem(signatureKey(userId));
  } catch {
    // no storage: it's asked for again next time
  }
}

/** The part of a picture that has something in it: [x, y, width, height], or null when it's blank. */
export function inked(rgba: Uint8ClampedArray, width: number, height: number): [number, number, number, number] | null {
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      if (rgba[(y * width + x) * 4 + 3]! > 8) {
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
  return right < 0 ? null : [left, top, right - left + 1, bottom - top + 1];
}

/** Paper in a photo or scan of a signature, made see-through so the form's line shows. */
export function clearPaper(rgba: Uint8ClampedArray): void {
  for (let i = 0; i < rgba.length; i += 4) if (rgba[i]! > 215 && rgba[i + 1]! > 215 && rgba[i + 2]! > 215) rgba[i + 3] = 0;
}

/** A canvas cut down to what's on it, as a signature. Null when there's nothing. */
export function cut(canvas: HTMLCanvasElement): Signature | null {
  const ctx = canvas.getContext("2d")!;
  const box = inked(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height);
  if (!box) return null;
  const [x, y, w, h] = box;
  const out = document.createElement("canvas");
  out.width = w;
  out.height = h;
  out.getContext("2d")!.drawImage(canvas, x, y, w, h, 0, 0, w, h);
  return { data: out.toDataURL("image/png"), width: w, height: h };
}
