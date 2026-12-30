// Voice notes while a task is taught: what's said becomes steps. bubble-listen (the ears of voice calls,
// listen.cjs) turns the sound of the recording bar's microphone into words on this Mac; nothing leaves it.
const { createListenBridge } = require("./listen.cjs");

/**
 * @param {{ helper: string | null, spawn?: any, log?: (line: string) => void,
 *   onWords: (text: string) => void, onSaid: (text: string) => void, onFail: (words: string) => void }} o
 *   `onWords`: a turn so far; `onSaid`: a turn once it's over; `onFail`: listening can't go on, with the
 *   words of a turn that didn't finish
 */
function createVoice({ helper, spawn, log = () => {}, onWords, onSaid, onFail }) {
  let id = null;
  let words = "";
  let starting = false, failed = false;
  const listening = createListenBridge({ pauses: false, helper, send: heard, log, ...(spawn ? { spawn } : {}) });

  function heard(e) {
    const broken = e.type === "error" || e.type === "needs-language";
    // a helper that can't run says so before start has even answered
    if (starting) {
      failed ||= broken;
      return;
    }
    if (e.id !== id) return;
    if (broken) return onFail(stop());
    if (e.type === "partial") {
      words = String(e.text ?? "");
      onWords(words);
    } else if (e.type === "final") {
      words = "";
      onSaid(String(e.text ?? ""));
    }
  }

  /** Listening ends; answers the words of a turn that didn't get to finish. */
  function stop() {
    const left = words;
    words = "";
    if (id !== null) listening.stop(id);
    id = null;
    return left;
  }

  return {
    available: () => !!helper,
    /** False when it can't. */
    start() {
      if (!helper) return false;
      stop();
      starting = true;
      failed = false;
      const call = listening.start({});
      starting = false;
      if (!call || failed) {
        if (call) listening.stop(call.id);
        return false;
      }
      id = call.id;
      return true;
    },
    /** 16 kHz mono 16-bit PCM; resolves once taken, false when nothing listens. */
    audio: (bytes) => (id === null ? Promise.resolve(false) : listening.audio(id, bytes)),
    stop,
  };
}

module.exports = { createVoice };
