// Live voice calls this device carries for the hub: each is a Codex session that hears and speaks with
// the ChatGPT sign-in here. The sound goes straight between the caller and OpenAI; this keeps the
// session open and passes on what the agent wants said.
import fs from "node:fs/promises";
import type { HubToNode, NodeToHub } from "@bubble-ai/core";
import { execCommand, startCodexVoice, type CodexVoiceInput, type CodexVoiceSession } from "@bubble-ai/adapters";

type Start = Extract<HubToNode, { type: "voice_start" }>;

/** More at once than anyone talks to: a stuck caller mustn't pile up sessions on someone's plan. */
export const MAX_CALLS = 4;
/** A call that nobody ended (its page crashed) doesn't stay open on someone's plan. */
export const CALL_MAX_MS = 2 * 60 * 60_000;

/** Whether this Codex can carry a live call: older ones have no such feature, or have it switched off. */
export async function canCarryVoice(binary: string, run: typeof execCommand = execCommand): Promise<boolean> {
  const list = await run(binary, ["features", "list"], { timeout: 10_000 }).catch(() => "");
  return /^realtime_conversation\s.*\btrue\s*$/m.test(list);
}

export class LiveVoices {
  private calls = new Map<string, { abort: AbortController; session?: CodexVoiceSession; timer?: ReturnType<typeof setTimeout> }>();

  constructor(
    private o: {
      send(m: NodeToHub): void;
      log(line: string): void;
      /** a folder with nothing in it, for the sessions to stand in */
      folder: string;
      start?: typeof startCodexVoice;
    },
  ) {}

  get size() {
    return this.calls.size;
  }

  /** Open a call; resolves with OpenAI's answer to the caller's offer. `done` runs once, however it ends. */
  async start(msg: Start, binary: string, how: Pick<CodexVoiceInput, "env" | "connection" | "personalServers" | "personalSkills">, done: () => void = () => {}): Promise<string> {
    if (this.calls.size >= MAX_CALLS) { done(); throw new Error("Too many live calls are open on this device"); }
    const call: { abort: AbortController; session?: CodexVoiceSession; timer?: ReturnType<typeof setTimeout> } = { abort: new AbortController() };
    this.calls.set(msg.voiceId, call);
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(call.timer);
      if (this.calls.get(msg.voiceId) === call) this.calls.delete(msg.voiceId);
      done();
    };
    call.abort.signal.addEventListener("abort", finish, { once: true });
    try {
      const cwd = this.o.folder;
      await fs.mkdir(cwd, { recursive: true });
      const session = await (this.o.start ?? startCodexVoice)(binary, {
        ...how, cwd, sdp: msg.sdp, voice: msg.voice, prompt: msg.prompt, items: msg.items, signal: call.abort.signal,
        onClosed: (error) => {
          const known = this.calls.get(msg.voiceId) === call;
          finish();
          if (known) this.o.send({ type: "voice_closed", voiceId: msg.voiceId, error });
        },
      });
      // hung up while it was being set up
      if (finished) { session.stop(); throw new Error("the call ended"); }
      call.session = session;
      call.timer = setTimeout(() => this.stop(msg.voiceId, "Calls end after two hours"), CALL_MAX_MS);
      call.timer.unref?.();
      this.o.log("a live voice call is on");
      return session.sdp;
    } catch (err) {
      finish();
      throw err;
    }
  }

  say(voiceId: string, text: string, quiet = false) {
    const session = this.calls.get(voiceId)?.session;
    if (quiet) session?.note(text);
    else session?.speak(text);
  }

  /** Hang up. `why`: it wasn't the caller, so they're told. */
  stop(voiceId: string, why?: string) {
    const call = this.calls.get(voiceId);
    if (!call) return;
    this.calls.delete(voiceId);
    if (call.session) {
      call.session.stop();
      // it hangs up first; whatever is left of it after that is stopped
      setTimeout(() => call.abort.abort(), 500).unref?.();
    } else call.abort.abort();
    if (why) this.o.send({ type: "voice_closed", voiceId, error: why });
  }

  stopAll(why?: string) {
    for (const id of [...this.calls.keys()]) this.stop(id, why);
  }
}
