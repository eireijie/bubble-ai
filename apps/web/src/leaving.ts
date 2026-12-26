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

/**
 * Another window of this browser signed in or out, or went to another workspace. This one goes along:
 * staying, it would show one workspace while everything it saves, moves or deletes goes to the other.
 * What wasn't saved here is kept on this device, for that workspace.
 */
export function followOtherWindows(): void {
  window.addEventListener("storage", (e) => {
    // the desk buddy follows by itself
    if (e.key !== "wisp.token" || e.oldValue === e.newValue || location.hash.startsWith("#/buddy")) return;
    if (e.oldValue && e.newValue) location.hash = "#/";
    startAfresh();
  });
}
