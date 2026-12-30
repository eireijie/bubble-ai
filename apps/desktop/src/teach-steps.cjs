// What a recording holds: the steps in the order they came, the picture some were given, and what Undo
// step and Important act on. Nothing that went into a private box is kept, whatever it was handed. Plain
// logic: teach.cjs says what happened and when.

/** core's MAX_TAUGHT_STEPS: a recording stops by itself here (test/teach-steps.test.ts holds them together). */
const MAX_STEPS = 500;
/** No more pictures than this in one recording: past it, steps go on without one. */
const MAX_PICTURES = 150;

/** What bubble-eyes tells of; notes and spoken words come from here instead. */
const DID = new Set(["click", "double_click", "right_click", "drag", "scroll", "fill", "key", "open", "switch", "file"]);
/** The steps that act on something, so a picture from before says something. */
const PICTURED = new Set(["click", "double_click", "right_click", "drag", "fill", "file", "key"]);
const WHERE = ["app", "window", "url", "role", "name", "path", "selector", "part"];

/** An object without what isn't there. */
const some = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
/** Where a step was done: only the contract's own fields of it. */
function where(target) {
  if (!target || typeof target !== "object") return undefined;
  const found = some(Object.fromEntries(WHERE.map((k) => [k, target[k]])));
  return Object.keys(found).length ? found : undefined;
}

/** A step as kept: for a private one only where and when, whatever came with it. */
function kept(raw, at) {
  const step = { at, kind: raw.kind, on: where(raw.on), to: where(raw.to) };
  if (raw.secret) return some({ ...step, secret: true });
  return some({ ...step, text: raw.text, keys: raw.keys, direction: raw.direction, before: raw.before, after: raw.after });
}

function createSteps({ max = MAX_STEPS, maxPictures = MAX_PICTURES } = {}) {
  let list = [];
  /** step id → { bytes, at: when it was taken } */
  const pictures = new Map();
  let made = 0;

  function add(step) {
    if (list.length >= max) return null;
    const s = { id: `s${++made}`, ...step };
    list.push(s);
    return s;
  }
  const words = (kind, text, at) => {
    const said = String(text ?? "").trim();
    return said ? add({ at, kind, text: said }) : null;
  };
  /** The last thing they did: never a note or something they said. */
  const done = () => list.findLast((s) => DID.has(s.kind));

  return {
    /** A step bubble-eyes told of, at `at` of the recording. Null when it isn't one, or there's no room. */
    add: (raw, at) => (DID.has(raw?.kind) ? add(kept(raw, at)) : null),
    say: (text, at) => words("say", text, at),
    note: (text, at) => words("note", text, at),
    count: () => list.length,
    full: () => list.length >= max,
    last: () => list.at(-1) ?? null,
    /** Takes the last thing back, with its picture. */
    undo() {
      const s = list.pop();
      if (s) pictures.delete(s.id);
      return s ?? null;
    },
    /** Marks the last thing they did as the part that matters, or takes the mark off again. */
    important() {
      const s = done();
      if (s?.important) delete s.important;
      else if (s) s.important = true;
    },
    marked: () => !!done()?.important,
    canMark: () => !!done(),
    /** Whether a step may have a picture: it acts on something and nothing private went in. */
    pictured: (step) => PICTURED.has(step.kind) && !step.secret,
    picture(id, { bytes, at }) {
      if (pictures.size < maxPictures) pictures.set(id, { bytes, at });
    },
    /** Pictures taken since `since` are let go; with no time, all of them. */
    forget(since = -Infinity) {
      for (const [id, p] of pictures) if (p.at >= since) pictures.delete(id);
    },
    /** Step id → its picture's bytes. */
    images: () => Object.fromEntries([...pictures].map(([id, p]) => [id, p.bytes])),
    /** core's Recording: pictures travel apart from it. */
    recording: ({ device, durationMs }) => ({ name: "", on: some({ kind: "mine", device }), steps: structuredClone(list), durationMs }),
    clear() {
      list = [];
      pictures.clear();
    },
  };
}

module.exports = { createSteps, MAX_STEPS, MAX_PICTURES };
