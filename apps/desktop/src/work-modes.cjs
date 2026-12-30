// What each way of working allows on this Mac: a plain copy of core's macAllows (packages/core/src/
// mac-work.ts), since this app can't load TypeScript; a test holds the two together. "own" is no way of
// working here, so it allows nothing, and neither does anything this Mac doesn't know.
const MAC_MODES = ["watch", "guide", "together"];

/** What each step needs. */
const stepMode = (op) => (op === "see" ? "watch" : op === "mark" || op === "clear" ? "guide" : "together");

/** How far a way goes: "own" (and anything unknown) is below them all, so going there is always going down. */
const rank = (mode) => MAC_MODES.indexOf(mode);

const allows = (mode, op) => rank(mode) >= rank(stepMode(op));

/** Why a step isn't allowed the way they're working now, in a sentence the agent can act on. */
const WHY_NOT = {
  own: "They set you to work on your own computer, so you can't see or touch their Mac now.",
  watch: "Right now they're only letting you watch. Tell them what to do, or ask them to choose Show me or Together on their Mac.",
  guide: "Right now they're letting you see and point, not work in their apps. Show them where to click, or ask them to choose Together on their Mac.",
};
const refusal = (mode) => ({ ok: false, code: "mode", error: WHY_NOT[mode] ?? WHY_NOT.own });

module.exports = { MAC_MODES, stepMode, rank, allows, refusal };
