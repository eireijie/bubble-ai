import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { agentAiSummary } from "@bubble-ai/core";
import { placeableDevices, runsOnLine, subAgentsChoice, subAgentsPatch } from "../src/agentAdvanced.ts";
import { runsOnChoices, agentRunsOn } from "../src/devices.ts";
import { places, sharedList } from "../src/views/AgentRunsOn.tsx";
import { AdvancedRows, hostsAgents } from "../src/views/AgentSections.tsx";

vi.mock("../src/theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false }));

const dev = (id: string, name: string, effectiveKind: string) => ({ id, name, effectiveKind, mine: true, online: true, agents: [] }) as any;
const comp = (id: string, name: string, nodeId: string, extra: object = {}) => ({ id, name, nodeId, kind: "vm", agents: [], config: { shared: true, ...extra } }) as any;
const agent = { id: "a1", handle: "a1", nodeId: "n1", computerId: null, settings: {} } as any;

describe("an agent's AI as app, model and place", () => {
  it("summarises in one line", () => {
    const s = agentAiSummary({ harness: "claude-code", model: "claude-sonnet-5-5", nodeId: "n1" }, { devices: [dev("n1", "Mac mini", "compute")] });
    expect(s.line).toBe("Claude Code · Sonnet 5.5 · Mac mini");
    expect(runsOnLine({ nodeId: "n1", computerId: "c1" }, [dev("n1", "Mac mini", "compute")], [{ id: "c1", name: "Desk" }])).toBe("Mac mini · Desk");
    expect(runsOnLine({ nodeId: null, computerId: null }, [], [])).toBe("Not placed yet");
  });

  it("keeps advanced controls behind one closed disclosure", () => {
    const rows = createElement("span", null, "Effort Fast Model ID Can make sub-agents");
    const closed = renderToStaticMarkup(createElement(AdvancedRows, null, rows));
    expect(closed).toContain("Advanced");
    expect(closed).toContain('aria-expanded="false"');
    expect(closed).not.toContain("Model ID");
    expect(renderToStaticMarkup(createElement(AdvancedRows, { start: true }, rows))).toContain("Model ID");
  });

  it("sub-agents are workspace default, on or off", () => {
    expect(subAgentsPatch("default")).toEqual({ settings: { subAgents: null } });
    expect(subAgentsPatch("on")).toEqual({ settings: { subAgents: true } });
    expect(subAgentsPatch("off")).toEqual({ settings: { subAgents: false } });
    expect(subAgentsChoice({ settings: {} } as any)).toBe("default");
    expect(subAgentsChoice({ settings: { subAgents: false } } as any)).toBe("off");
    expect(subAgentsChoice({ settings: { subAgents: true } } as any)).toBe("on");
  });
});

describe("several shared computers", () => {
  const nodes = [dev("n1", "Mac mini", "compute"), dev("n2", "Laptop", "personal"), dev("n3", "Phone", "thin")];
  const computers = [comp("s1", "Main", "n1", {}), comp("s2", "Second", "n1"), comp("s3", "Far", "n2")];
  const base = { agent, nodes, computers, agents: [], sharedId: "s2", isOwner: true, advanced: false };

  it("lists each, the default first, and disables one on another device", () => {
    expect(sharedList(computers, "s2").map((c) => c.id)).toEqual(["s2", "s1", "s3"]);
    const list = places(base).filter((p) => p.how.kind === "shared");
    expect(list.map((p) => p.key)).toEqual(["shared", "shared:s1", "shared:s3"]);
    expect(list[0]!.title).toContain("Default");
    expect(list.map((p) => !!p.disabled)).toEqual([false, false, true]);
    expect(list[2]!.sub).toMatch(/not Mac mini/);
    expect(list[1]!.how).toEqual({ kind: "shared", computerId: "s1" });
  });

  it("looks like today with one, and never offers thin devices", () => {
    const one = places({ ...base, computers: [comp("s1", "Main", "n1")] });
    expect(one.filter((p) => p.how.kind === "shared").map((p) => p.title)).toEqual(["Shared computer"]);
    expect(places(base).some((p) => p.key.endsWith("n3"))).toBe(false);
    expect(runsOnChoices(nodes, computers).some((c) => c.key === "d:n3")).toBe(false);
    expect(runsOnChoices(nodes, [comp("t1", "Thin one", "n3")]).some((c) => c.key.startsWith("shared"))).toBe(false);
    expect(placeableDevices(nodes).map((d) => d.id)).toEqual(["n1", "n2"]);
    expect(hostsAgents(nodes[2]!)).toBe(false);
  });

  it("keys the picked computer", () => {
    // the hub's default (sharedComputerId) is "shared"; without one, the first
    expect(agentRunsOn({ nodeId: "n1", computerId: "s2" }, computers, "s2")).toBe("shared");
    expect(agentRunsOn({ nodeId: "n1", computerId: "s1" }, computers, "s2")).toBe("shared:s1");
    expect(agentRunsOn({ nodeId: "n1", computerId: "s1" }, computers)).toBe("shared");
    expect(runsOnChoices(nodes, computers, "s2").map((c) => c.key).slice(0, 3)).toEqual(["shared", "shared:s1", "shared:s3"]);
    expect(runsOnChoices(nodes, computers, "s2")[0]!.to).toMatchObject({ computerId: "s2" });
    expect(runsOnChoices(nodes, computers).map((c) => c.key).slice(0, 2)).toEqual(["shared", "shared:s2"]);
  });
});
