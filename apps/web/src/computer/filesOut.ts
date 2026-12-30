/** Files on their way from this window to an agent's computer. They go with the window, so whatever closes it asks here first. */
let out = 0;
let errors = 0;
const heard = new Set<() => void>();
const tell = () => heard.forEach((fn) => fn());

/** Whether one is on its way, and how many haven't made it so far. */
export const filesOut = () => ({ busy: out > 0, errors });

export function subscribeFilesOut(fn: () => void): () => void {
  heard.add(fn);
  return () => void heard.delete(fn);
}

/** Counts it as on its way until `sending` settles. */
export async function onItsWay<T>(sending: Promise<T>): Promise<T> {
  out++;
  tell();
  try {
    return await sending;
  } catch (e) {
    errors++;
    throw e;
  } finally {
    out--;
    tell();
  }
}

let waits = 0;
/** This window is only put out of sight while one is on its way (a small chat, CompactChat.tsx): the page needn't hold it open itself. */
export function closingWaits(): () => void {
  waits++;
  return () => void waits--;
}
export const waitsByItself = () => waits > 0;
