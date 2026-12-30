import { describe, expect, it, vi } from "vitest";
import type { Agent } from "@bubble-ai/core";
import { fileReach, modeBlock, runsWith } from "../agentPages.ts";
import { plainAsk } from "../voice/ask.tsx";
import { fullAccessLine, levelRows } from "./ComputerLevels.tsx";

vi.mock("../theme.ts", () => ({ motionReduced: () => true, useMotionReduced: () => true }));

const at = "2026-12-24T12:00:00.000Z";
const agent = (id: string, name: string, nodeId: string | null, settings: Agent["settings"] = {}, harness = "codex") => ({ id, name, handle: id, harness, nodeId, computerId: null, settings }) as unknown as Agent;
const mac = (fullAccessAgents: { agentId: string; until: "job" | "off"; at: string }[] = []) => ({ id: "mac", name: "MacBook Air", capabilities: { platform: "darwin", fullAccess: false, writeLock: true, fullAccessAgents } }) as unknown as Parameters<typeof levelRows>[1] & { name: string };

describe("what agents may do, on a computer's page", () => {
  const agents = [agent("p", "Pepper", "cloud"), agent("a", "Atlas", "mac", { access: "read-only" }), agent("s", "Scout", "mac")];

  it("lists who runs on it first, and names who has full access", () => {
    const rows = levelRows(agents, mac([{ agentId: "s", until: "job", at }]));
    expect(rows.map((r) => [r.agent.name, r.level, r.until])).toEqual([["Scout", "full", "job"], ["Atlas", "read-only", undefined], ["Pepper", "none", undefined]]);
    expect(fullAccessLine(rows)).toBe("Scout has full access");
    expect(fullAccessLine(levelRows(agents, mac()))).toBeUndefined();
  });

  it("an agent inside its own computer there only reaches files", () => {
    const vm = { ...agent("v", "Vera", "mac", { runIn: "computer" }), computerId: "vm1" } as Agent;
    expect(levelRows([vm], mac())[0]).toMatchObject({ runsHere: false, options: ["none", "read-only", "edit"] });
  });

  it("its own Permissions page goes by the same yes: until it's turned off, not one job's", () => {
    const scout = agents[2];
    expect(modeBlock({ access: "full" }, scout, mac())).toBe("Full access is off on MacBook Air");
    expect(modeBlock({ access: "full" }, scout, mac([{ agentId: "s", until: "job", at }]))).not.toBeNull();
    expect(modeBlock({ access: "full" }, scout, mac([{ agentId: "s", until: "off", at }]))).toBeNull();
  });

  it("set to full access isn't having it: until the yes, it can change its own folder", () => {
    const files = (device: ReturnType<typeof mac>) => fileReach(runsWith("full", agents[2], device), { device: device.name, computer: null, handle: "s" }).value;
    expect(files(mac())).toBe("Its own folder");
    expect(files(mac([{ agentId: "s", until: "off", at }]))).toBe("Any file on MacBook Air");
    expect(runsWith("read-only", agents[2], mac())).toBe("read-only");
  });

  it("isn't answered with a yes out loud in a call", () => {
    expect(plainAsk({ fullAccess: { nodeId: "mac", deviceName: "MacBook Air", ownerId: "u", platform: "darwin" } } as never)).toBe(false);
    // what it learned is looked over on its card before it runs by itself
    expect(plainAsk({ taught: { taskId: "t", routineId: "r", version: 1 } } as never)).toBe(false);
    // a report is read on its card before it's sent
    expect(plainAsk({ report: { title: "drive_read fails" } } as never)).toBe(false);
  });
});
