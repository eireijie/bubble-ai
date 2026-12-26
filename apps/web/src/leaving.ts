/** Leaving this sign-in: for another workspace, or signing out. */

/**
 * What was typed last is saved while this sign-in still works. Pages save on beforeunload and refuse it
 * until they have, so it's asked again and again; after 4 s what's left stays on this device.
 */
export async function saveFirst(): Promise<void> {
  for (let i = 0; i < 40 && !window.dispatchEvent(new Event("beforeunload", { cancelable: true })); i++) await new Promise((r) => setTimeout(r, 100));
}

/** Load the app afresh. Nothing holds the page back any more: it would stay here with a sign-in that isn't its own. */
export function startAfresh(): void {
  for (const going of ["beforeunload", "pagehide"]) window.addEventListener(going, (e) => e.stopImmediatePropagation(), true);
  location.reload();
}
