import { describe, expect, it } from "vitest";
import { hasResponses } from "../src/model-connections.ts";

const answering = (status: number) => (async () => new Response("{}", { status })) as unknown as typeof fetch;

describe("telling whether an Other AI has the Responses API (Codex needs it)", () => {
  it("has it when an empty request is refused as bad, not missing", async () => {
    expect(await hasResponses(answering(400), "http://localhost:11434/v1/")).toBe(true);
    expect(await hasResponses(answering(422), "http://x/v1")).toBe(true);
  });
  it("hasn't when the route isn't there", async () => {
    expect(await hasResponses(answering(404), "https://api.deepseek.com/v1")).toBe(false);
    expect(await hasResponses(answering(405), "https://api.deepseek.com/v1")).toBe(false);
  });
  it("can't tell when it can't be reached", async () => {
    const down = (async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;
    expect(await hasResponses(down, "http://127.0.0.1:1/v1")).toBe(null);
  });
});
