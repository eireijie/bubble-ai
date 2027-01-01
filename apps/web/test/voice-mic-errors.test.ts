// Each way of not hearing someone says what to do about it, in the call itself.
import { describe, expect, it, vi } from "vitest";

vi.mock("../src/theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false, usePrefersDark: () => true }));
import { micCardText, micHelp } from "../src/voice/CallScreen.tsx";
import { micError, recognitionError } from "../src/voice/engine.ts";

const browsers = (name: string) => Object.assign(new Error("Requested device not found"), { name });

describe("when the microphone or recognition fails", () => {
  it.each([["NotAllowedError", /denied/], ["NotFoundError", /No microphone was found/], ["OverconstrainedError", /No microphone was found/], ["NotReadableError", /busy in another app/], ["AbortError", /busy in another app/], ["InvalidStateError", /Couldn't open your microphone/]])("%s says what to do", (name, says) => {
    expect(micError(browsers(name)).message).toMatch(says);
  });
  it("keeps our own words as they are", () => {
    expect(micError(new Error("This browser can't listen on its own.")).message).toBe("This browser can't listen on its own.");
  });
  it.each([["not-allowed", /denied/], ["audio-capture", /No microphone/], ["network", /connection/], ["language-not-supported", /language/], ["something-new", /isn't available right now/]])("recognition: %s", (code, says) => {
    expect(recognitionError(code)).toMatch(says);
  });
  it("is shown on the call; only a refusal, or nothing heard of it, asks to allow the microphone", () => {
    for (const shown of [micError(browsers("NotFoundError")).message, recognitionError("network"), "OpenAI couldn't process the audio (401). Check your key, quota and voice."]) expect(micCardText("Scout", shown)).toBe(shown);
    for (const asks of [micError(browsers("NotAllowedError")).message, recognitionError("not-allowed"), ""]) expect(micCardText("Scout", asks)).toBe(micHelp("Scout"));
  });
});
