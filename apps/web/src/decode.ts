/** Percent-decoding for text a person can type: a stray % would throw, so it's shown as written. */
export function decodeOrRaw(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
