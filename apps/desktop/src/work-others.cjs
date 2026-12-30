// The pieces other parts of this app make (what reads the screen, the private list, the keys, the bubble's
// signs, Point and Chat), each behind one steady shape, so a piece this build hasn't got, or one that
// changes, is dealt with here and nowhere else. Each may be handed over as itself, or as a function that
// answers it, for a piece main.cjs only makes further down.
const NO_EYES = "This version of Bubble AI can't see this Mac's screen.";
const WORDS_ONLY = "Pictures stay on this Mac (Words only).";
const no = (code, error) => ({ ok: false, code, error });

function createOthers({ eyes, privacy, shortcuts, companion, point, log = () => {} } = {}) {
  const late = (piece) => (typeof piece === "function" ? piece : () => piece ?? null);
  const eyesNow = late(eyes), privacyNow = late(privacy), shortcutsNow = late(shortcuts), companionNow = late(companion), pointNow = late(point);

  /** The rules as they are now: nothing private and pictures when there's no list; null when it can't be read. */
  function rules() {
    const p = privacyNow();
    if (!p) return { private: [], pictures: "send" };
    try {
      return p.rules();
    } catch (e) {
      log(`work: ${e.message}`);
      return null;
    }
  }
  // what can't be told is taken to be private, and words only
  const wordsOnly = () => {
    const r = rules();
    return !r || r.pictures === "words";
  };
  const listed = (bundle) => {
    const r = rules();
    return !r || (r.private ?? []).includes(bundle);
  };

  const ask = (op, ...args) => {
    const e = eyesNow();
    return e ? e[op](...args) : Promise.resolve(no("none", NO_EYES));
  };

  const seeing = {
    available: () => !!eyesNow()?.available(),
    async status() {
      const s = await eyesNow()?.status();
      return { accessibility: !!s?.accessibility, screen: !!s?.screen };
    },
    at: (at) => ask("at", at),
    region: (rect, options) => ask("region", rect, options),
    windows: () => ask("windows"),
    text: () => ask("text"),
    // no picture is made for anyone while they chose words only
    picture: (o) => (wordsOnly() ? Promise.resolve(no("words-only", WORDS_ONLY)) : ask("picture", o)),
    read: (o) => ask("read", o),
    watch: (surface) => ask("watch", surface),
    unwatch: () => ask("unwatch"),
    person: () => ask("person"),
    on: (event, fn) => eyesNow()?.on(event, fn) ?? (() => {}),
  };

  /**
   * Whether an app, or a window of it, is one never to be read: their list, or what bubble-eyes says (which
   * takes anything it can't tell as private). Without a window, it's the one the app has in front.
   */
  async function isPrivate(bundle, pid, window) {
    if (listed(bundle)) return true;
    const e = eyesNow();
    return e?.available() ? e.isPrivate({ app: bundle, ...(window === undefined ? {} : { window }) }) : false;
  }

  return {
    eyes: seeing,
    isPrivate,
    privacy: {
      wordsOnly,
      listed,
      /** Their list, as names and icons, for the picker's "Never shared". */
      never: () => (privacyNow()?.state?.().apps ?? []).map(({ name, icon }) => ({ name, icon })),
      note: ({ agent, kind, app, what, how }) => privacyNow()?.note?.({ agent, what: kind, app, text: what, how }),
      onChange: (fn) => privacyNow()?.onChange?.(fn) ?? (() => {}),
    },
    shortcuts: {
      on: (name, fn) => shortcutsNow()?.on(name, fn) ?? (() => {}),
      /** Its live session keys were changed and no screen was picked since. */
      liveKeysNew: () => shortcutsNow()?.liveKeysNew?.() === true,
      liveKeysUsed: () => shortcutsNow()?.liveKeysUsed?.(),
    },
    companion: {
      setSignal: (signal) => companionNow()?.setSignal?.(signal),
      /** The call that's on, whose agent the live session keys mean. */
      call: () => companionNow()?.signal?.().call ?? null,
    },
    point: {
      start: (who) => pointNow()?.start?.(who),
      /** Where a pick is now: Point and Chat answers once it has looked, or null. */
      pick: (id) => pointNow()?.pick?.(id) ?? null,
      /** What was pointed at stops being findable. */
      forget: () => pointNow()?.forget?.(),
    },
  };
}

module.exports = { createOthers };
