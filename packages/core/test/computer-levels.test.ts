import { describe, expect, it } from "vitest";
import { levelOn } from "../src/index.ts";

const agent = (harness: string, settings: Parameters<typeof levelOn>[0]["settings"] = {}) => ({ id: "a1", harness, settings });
const at = "2026-12-24T12:00:00.000Z";
const caps = { fullAccess: false, fullAccessAgents: [], writeLock: true };

describe("what an agent may do on a computer", () => {
  it("an agent that doesn't run there only gets to files, one computer at a time", () => {
    const a = agent("codex", { access: "full", useDevices: { mac: "tell", pc: "ask" }, deviceLevels: { pc: "read-only" } });
    expect(levelOn(a, "mac", caps, false)).toEqual({ level: "edit", options: ["none", "read-only", "edit"] });
    expect(levelOn(a, "pc", caps, false).level).toBe("read-only");
    expect(levelOn(a, "other", caps, false).level).toBe("none");
    // from before levels per computer: its own access says it
    expect(levelOn(agent("codex", { access: "read-only", useDevices: { mac: "tell" } }), "mac", caps, false).level).toBe("read-only");
  });

  it("full access counts only when that computer gave it, whatever the agent is set to", () => {
    const a = agent("claude-code", { access: "full" });
    expect(levelOn(a, "mac", caps, true)).toEqual({ level: "edit", options: ["read-only", "edit", "full"] });
    expect(levelOn(a, "mac", { ...caps, fullAccessAgents: [{ agentId: "a2", until: "off", at }] }, true).level).toBe("edit");
    expect(levelOn(a, "mac", { ...caps, fullAccessAgents: [{ agentId: "a1", until: "off", at }] }, true)).toMatchObject({ level: "full", until: "off" });
    expect(levelOn(a, "mac", { ...caps, fullAccess: true }, true)).toMatchObject({ level: "full" });
    // for one job, whatever it's set to otherwise
    expect(levelOn(agent("codex", { access: "read-only" }), "mac", { ...caps, fullAccessAgents: [{ agentId: "a1", until: "job", at }] }, true)).toMatchObject({ level: "full", until: "job" });
  });

  it("an app that can't be kept to its folder there gets full access or nothing", () => {
    const none = { ...caps, writeLock: false };
    expect(levelOn(agent("hermes"), "pc", none, true)).toEqual({ level: "none", options: ["none", "full"] });
    expect(levelOn(agent("hermes"), "mac", caps, true).options).toEqual(["read-only", "edit", "full"]);
    expect(levelOn(agent("codex"), "pc", none, true).options).toEqual(["read-only", "edit", "full"]);
    // it isn't about files it reaches through Bubble AI
    expect(levelOn(agent("hermes", { useDevices: { pc: "tell" } }), "pc", none, false).level).toBe("edit");
  });

  it("an older computer, which can't give it to one agent, doesn't offer it", () => {
    expect(levelOn(agent("codex"), "mac", { fullAccess: false }, true).options).toEqual(["read-only", "edit"]);
    expect(levelOn(agent("hermes"), "mac", undefined, true).options).toEqual(["read-only", "edit"]);
  });
});
