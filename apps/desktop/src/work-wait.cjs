// What ends a mark that waits: they did something and the screen changed, they clicked what was marked,
// they pressed Next, or it took too long. A change counts only after their own click, key or mouse, so a ticking clock alone never ends it.

/** Many AI apps give up on a tool after a minute. */
const TIMEOUT_MS = 45_000;
/** The screen has stopped changing when nothing more did for this long... */
const QUIET_MS = 400;
/** ...and never later than this after the first change that counted. */
const LONGEST_MS = 3000;
/** Clicking what's marked is doing it, also when that changes nothing on what's shared (it opened something else, say). */
const DONE_MS = 2000;

/** `done(answer)` is called once. */
function createWait({ eyes, now = Date.now, done }) {
  const began = now();
  let over = false;
  let acted = false;
  let asking = false;
  let first = 0;
  let quiet = null;
  let clicked = null;
  /** changes heard while it isn't known yet whether they did something */
  let heard = [];
  /** things that changed with nobody touching anything: they change by themselves */
  const itself = new Set();
  const limit = setTimeout(() => finish({ ok: true, after: "timeout" }), TIMEOUT_MS);

  function finish(answer) {
    if (over) return;
    over = true;
    clearTimeout(limit);
    clearTimeout(quiet);
    clearTimeout(clicked);
    done(answer);
  }

  function count() {
    first ||= now();
    clearTimeout(quiet);
    quiet = setTimeout(() => finish({ ok: true, after: "changed" }), Math.min(QUIET_MS, first + LONGEST_MS - now()));
  }

  /** Something changed. `key` names the thing that did, when it's known. */
  async function change(key) {
    if (over) return;
    if (acted) {
      if (!itself.has(key)) count();
      return;
    }
    heard.push(key);
    if (asking) return;
    asking = true;
    const person = await eyes.person();
    asking = false;
    if (over) return;
    // their own last mouse, scroll or key, since the mark went up
    if (person?.ok && now() - person.idle * 1000 > began) acted = true;
    const keys = heard;
    heard = [];
    if (!acted) for (const k of keys) { if (k) itself.add(k); }
    else if (keys.some((k) => !itself.has(k))) count();
  }

  return {
    change,
    /** They clicked something there; `marked`: the very thing that's marked. */
    pressed(marked) {
      acted = true;
      if (marked && !over) clicked ??= setTimeout(() => finish({ ok: true, after: "changed" }), DONE_MS);
    },
    finish,
  };
}

module.exports = { createWait };
