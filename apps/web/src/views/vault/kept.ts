import { useStore } from "../../store.ts";

/**
 * What the Vault's three pages keep while the app is open: their lists, so switching between Notes,
 * Files and Passwords draws at once and is brought up to date after, and where you were in each.
 * Never a password or a key (no route sends them to the page). Gone when the app closes.
 */
const kept = new Map<string, unknown>();
/** one workspace's never shows in another's, nor one person's to another */
const mine = (key: string) => {
  // some tests (and the first frame) have no store to ask
  const me = useStore.getState?.().me;
  return `${me?.workspace?.id ?? ""}:${me?.user?.id ?? ""}:${key}`;
};

export const keep = <T,>(key: string, value: T): T => (kept.set(mine(key), value), value);
export const recall = <T,>(key: string): T | undefined => kept.get(mine(key)) as T | undefined;
