// What's going on that only this app knows (CompanionSignal in apps/web/src/desktop.ts), for the
// bubble and the small chats: whether an agent sees this computer's screen or may act on it, whether
// a task is being taught here, whether agents are paused, whether this Mac is waiting to hear "Hey
// Bubble", and the call the main window is on.
const { shown } = require("./final-step.cjs");

const SIGNS = ["watching", "acting", "recording", "sessionPaused", "listening"];
const PHASES = new Set(["connecting", "muted", "listening", "hearing", "thinking", "working", "speaking", "error"]);
const plainId = (v) => typeof v === "string" && v.length > 0 && v.length <= 200 && !/[\s\p{C}]/u.test(v);

/** The call as a page reported it, or null when it isn't one: every field is checked. */
function cleanCall(call) {
  if (!call || typeof call !== "object") return null;
  const { agentId, channelId, phase, level, line, muted, startedAt } = call;
  const ok =
    plainId(agentId) && plainId(channelId) && PHASES.has(phase) && Number.isFinite(level) && typeof line === "string" &&
    typeof muted === "boolean" && (startedAt === null || Number.isFinite(startedAt));
  return ok ? { agentId, channelId, phase, level: Math.max(0, Math.min(1, level)), line: shown(line, 200), muted, startedAt } : null;
}

/**
 * Holds it and says when it changes. setSignal is called only by this app's own modules (where an
 * agent sees or acts here, a task is taught, or the microphone is open for "Hey Bubble"), never for a page:
 * those are the signs that this computer is being seen, touched or heard, so no page may hide or fake them. setPaused follows the
 * app's own pause switch. setCall takes what the main window's page reported (the caller checks the
 * sender, every field is checked here). `send` and `onChange` hear each real change, never a repeat.
 * @param {{ send?: (signal: object) => void }} [d]
 */
function createCompanion({ send = () => {} } = {}) {
  const state = { watching: false, acting: false, recording: false, sessionPaused: false, listening: false, paused: false, call: null };
  const listeners = new Set();
  let last = JSON.stringify(state);
  const signal = () => ({ ...state, call: state.call && { ...state.call } });
  const changed = () => {
    if (JSON.stringify(state) === last) return;
    last = JSON.stringify(state);
    send(signal());
    for (const fn of listeners) fn(signal());
  };
  return {
    /** Any of watching, acting, recording, sessionPaused (a shared screen on pause: not the device's own switch) and listening; the rest stay as they are. */
    setSignal(part) {
      for (const key of SIGNS) if (typeof part?.[key] === "boolean") state[key] = part[key];
      changed();
    },
    setPaused(on) {
      if (typeof on === "boolean") state.paused = on;
      changed();
    },
    setCall(call) {
      state.call = cleanCall(call);
      changed();
    },
    signal,
    /** Hear each change; returns how to stop. */
    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

module.exports = { createCompanion };
