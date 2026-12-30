// Stepping in: while they're using the window an agent is about to change, its step waits until they've
// been still for a moment, so the two never type over each other. Only how long ago their own last input
// was is asked, never what it was. The same cancellable wait holds a step while the pointer glides.

/** This long without input of theirs, and the window is free. */
const QUIET_S = 2;
/** A step never waits longer than this for them. */
const MOST_MS = 20_000;
/** They're looked at again no sooner than this. */
const AGAIN_MS = 200;

/** `eyes`: bubble-eyes' adapter (work-others.cjs), for who has the front window and how long they've been still. */
function createYield({ eyes, now = Date.now }) {
  const sleeping = new Set();
  /** moves on at every cancel: a wait asked for before it is over */
  let generation = 0;

  /** True once `ms` have passed, false when stop or pause cut it short. */
  function sleep(ms) {
    return new Promise((resolve) => {
      const wake = (ran) => {
        clearTimeout(timer);
        sleeping.delete(wake);
        resolve(ran);
      };
      const timer = setTimeout(wake, ms, true);
      sleeping.add(wake);
    });
  }

  /** Every wait ends now. */
  function cancel() {
    generation++;
    for (const wake of [...sleeping]) wake(false);
  }

  /** In front, and typed or moved within the last two seconds. */
  function using(person, { pid, windowId }) {
    const front = person.front;
    if (!front || !(person.idle < QUIET_S)) return false;
    return windowId !== undefined && front.window !== undefined ? front.window === windowId : front.pid === pid;
  }

  /**
   * Wait while they're using that app's window: "free" when they weren't, "waited" once they stopped,
   * "busy" when they still were after 20 s, "cancelled" when the work ended or paused meanwhile.
   * When it can't be told, they aren't taken to be using it: the step looks at the thing again anyway.
   */
  async function to(target) {
    if (!eyes.available()) return "free";
    const mine = generation;
    const began = now();
    let waited = false;
    for (;;) {
      const person = await eyes.person();
      if (mine !== generation) return "cancelled";
      if (!person?.ok || !using(person, target)) return waited ? "waited" : "free";
      const left = MOST_MS - (now() - began);
      if (left <= 0) return "busy";
      waited = true;
      if (!(await sleep(Math.min(left, Math.max(AGAIN_MS, Math.ceil((QUIET_S - person.idle) * 1000)))))) return "cancelled";
    }
  }

  return { to, sleep, cancel };
}

module.exports = { createYield, QUIET_S, MOST_MS };
