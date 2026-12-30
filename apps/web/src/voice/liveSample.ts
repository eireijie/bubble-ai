import type { LiveVoice } from "@bubble-ai/core";
import { api } from "../api.ts";
import { openLine, type Line } from "./line.ts";
import type { VoiceSpeaker } from "./providers.ts";

const LOUD = 0.02;
/** It has finished once it has been quiet this long; and it never keeps the line open for longer than a sample takes. */
const QUIET_MS = 900, MAX_MS = 15_000;

/** Lets you hear one live voice: a short call with no microphone that says one line. */
export function liveSpeaker(agentId: string, channelId: string | null, voice: LiveVoice): VoiceSpeaker {
  let cancel = () => {};
  return {
    throughPage: true,
    cancel() { cancel(); cancel = () => {}; },
    async speak(text, level) {
      cancel();
      let line: Line | undefined, id = "", over = false;
      let finish = () => {};
      const finished = new Promise<void>((resolve) => { finish = resolve; });
      const end = () => { if (over) return; over = true; line?.close(); if (id) void api("DELETE", `/api/voice/live/${id}`).catch(() => {}); level(0); finish(); };
      cancel = end;
      let heardAt = 0;
      const timer = setTimeout(end, MAX_MS);
      try {
        line = await openLine({
          deaf: true,
          answer: async (sdp) => { const r = await api<{ id: string; sdp: string }>("POST", "/api/voice/live", { agentId, ...(channelId ? { channelId } : {}), sdp, voice, sample: true }); id = r.id; return r.sdp; },
          event: () => {},
          levels: (_mic, speech) => {
            if (over) return;
            level(speech);
            const now = Date.now();
            if (speech > LOUD) heardAt = now;
            else if (heardAt && now - heardAt > QUIET_MS) end();
          },
          lost: end,
        });
        if (over) { line.close(); return; }
        await api("POST", `/api/voice/live/${id}/say`, { text });
        await finished;
      } catch (e) { if (!over) { end(); throw e; } }
      finally { clearTimeout(timer); }
    },
  };
}
