/** Leaving this sign-in: for another workspace, or signing out. */

let leaving = false;
/** On its way already: nothing asks to stay any more. */
export const isLeaving = () => leaving;

/**
 * What was typed last is saved while this sign-in still works. Pages save on beforeunload and refuse it
 * until they have, so it's asked again and again; after 4 s what's left stays on this device.
 */
export async function saveFirst(): Promise<void> {
  for (let i = 0; i < 40 && !window.dispatchEvent(new Event("beforeunload", { cancelable: true })); i++) await new Promise((r) => setTimeout(r, 100));
}

/** Load the app afresh, `at` another address if given. Nothing holds the page back any more: it would stay here with a sign-in that isn't its own. */
export function startAfresh(at?: string): void {
  // first, as the page hears of the new address at once
  leaving = true;
  if (at !== undefined) location.hash = at;
  location.reload();
}

/**
 * Call once, before anything else listens to the window: browsers ask in that order, so only the first can keep
 * the others from holding a page back.
 */
export function watchSignIn(): void {
  leaving = false;
  for (const going of ["beforeunload", "pagehide"]) window.addEventListener(going, (e) => leaving && e.stopImmediatePropagation());
  // Another window of this browser signed in or out, or went to another workspace. This one goes along: staying, it
  // would show one workspace while everything it saves, moves or deletes goes to the other. What wasn't saved here
  // is kept on this device, for the workspace it belongs to.
  window.addEventListener("storage", (e) => {
    // the desk buddy follows by itself
    if (e.key !== "wisp.token" || e.oldValue === e.newValue || location.hash.startsWith("#/buddy")) return;
    startAfresh(e.oldValue && e.newValue ? "#/" : undefined);
  });
}
