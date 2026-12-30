import { describe, expect, it, vi } from "vitest";

vi.mock("../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false }));
import { currentPlace, places } from "./AgentRunsOn.tsx";
import { href, parseRoute } from "../router.ts";

const mac = { id: "mac", name: "Mac", online: true, mine: true, shared: false, capabilities: { vm: { ok: true }, screen: { ok: true, off: false } } } as any;
const box = { id: "box", name: "Box", online: false, mine: true, shared: false, capabilities: { vm: { ok: true }, screen: { ok: false, detail: "No screen" } } } as any;
const shared = { id: "sh", kind: "vm", nodeId: "mac", name: "Shared", agents: ["a2"], config: { shared: true } } as any;
const own = { id: "vm1", kind: "vm", nodeId: "mac", name: "Nova's computer", agents: ["a1"], config: {} } as any;
const cloud = { id: "o1", kind: "orgo", nodeId: null, name: "Cloud desk", agents: [], config: {} } as any;
const agents = [{ id: "a1", handle: "nova" }, { id: "a2", handle: "milo" }];
const agent = { id: "a1", computerId: null as string | null, nodeId: "mac" as string | null, settings: {} as any };
const keys = (o: Parameters<typeof places>[0]) => places(o).map((p) => p.key);

describe("Runs on", () => {
  it("is one list: the shared computer, then its own computer or no computer", () => {
    const list = places({ agent, nodes: [mac], computers: [shared], agents, sharedId: "sh", isOwner: true });
    expect(list.map((p) => p.title)).toEqual(["Shared computer", "Its own computer", "No computer"]);
    expect(list[0].sub).toBe("With @milo");
  });

  it("puts each device's places under its name when there is more than one, and never offers its screen", () => {
    const list = places({ agent, nodes: [mac, box], computers: [], agents, sharedId: null, isOwner: false });
    expect(list.map((p) => p.key)).toEqual(["own:mac", "none:mac", "own:box", "none:box"]);
    expect(list.some((p) => p.key.startsWith("screen:"))).toBe(false);
    expect(list.map((p) => p.under)).toEqual(["Mac", "Mac", "Box", "Box"]);
    expect(list.find((p) => p.key === "own:box")).toMatchObject({ title: "Its own computer", sub: "Box is offline" });
    // no two rows under one name look alike
    for (const under of ["Mac", "Box"]) expect(new Set(list.filter((p) => p.under === under).map((p) => (p.icon as any).type)).size).toBe(2);
  });

  it("marks where it is now", () => {
    expect(currentPlace({ ...agent, computerId: "sh" }, [shared], "sh")).toBe("shared");
    expect(currentPlace({ ...agent, computerId: "vm1" }, [own], null)).toBe("own:mac");
    expect(currentPlace({ ...agent, settings: { headless: true } }, [], null)).toBe("none:mac");
    expect(currentPlace(agent, [], null)).toBeNull();
  });

  it("offers a window of its own only where the device has a browser for it, and marks the one it's on", () => {
    const able = { ...mac, capabilities: { ...mac.capabilities, window: { ok: true, detail: "Uses Google Chrome", browser: "Google Chrome" } } };
    const list = places({ agent, nodes: [able, box], computers: [], agents, sharedId: null, isOwner: true });
    expect(list.filter((p) => p.how.kind === "window").map((p) => [p.key, p.title])).toEqual([["window:mac", "Its own window"]]);
    const win = { id: "w1", kind: "window", nodeId: "box", name: "Nova's window", agents: ["a1"], config: {} } as any;
    expect(currentPlace({ ...agent, computerId: "w1" }, [win], null)).toBe("window:box");
    // still listed when that device can't make another
    expect(keys({ agent: { ...agent, computerId: "w1" }, nodes: [box], computers: [win], agents, sharedId: null, isOwner: true })).toContain("window:box");
  });

  it("lists every other computer too, with nothing kept behind an Advanced view", () => {
    const list = places({ agent, nodes: [mac], computers: [cloud], agents, sharedId: null, isOwner: true });
    expect(list.find((p) => p.key === "c:o1")).toMatchObject({ title: "Cloud desk", under: "Other computers" });
    expect(keys({ agent: { ...agent, computerId: "o1" }, nodes: [mac], computers: [cloud], agents, sharedId: null, isOwner: true })).toContain("c:o1");
  });
});

describe("adding for one agent", () => {
  it("opens the marketplace with the agent picked, and back", () => {
    expect(href({ view: "marketplace", forAgent: "a1" })).toBe("#/marketplace/for/a1");
    expect(parseRoute("#/marketplace/for/a1")).toEqual({ view: "marketplace", section: null, forAgent: "a1" });
    expect(parseRoute("#/marketplace/skills/for/a1")).toEqual({ view: "marketplace", section: "skills", forAgent: "a1" });
    expect(parseRoute("#/marketplace/apps")).toEqual({ view: "marketplace", section: "apps" });
  });
});
