import { beforeEach, describe, expect, it, vi } from "vitest";

const launch = vi.hoisted(() => ({ launchChannel: vi.fn(), holdPicks: vi.fn() }));
const router = vi.hoisted(() => ({ go: vi.fn() }));
vi.mock("../../desktopLaunch.ts", () => launch);
vi.mock("../../router.ts", () => router);

const { agentFor, askAbout } = await import("./chat.ts");

const agents = [{ id: "a", status: "online" }, { id: "b", status: "online" }, { id: "c", status: "busy" }] as never;
const computer = (ids: string[], activity?: { agentId: string; at: string }) => ({ agents: ids, activity: activity ? { ...activity, text: "" } : null }) as never;

describe("which agent a computer's picks go to", () => {
  const now = Date.parse("2026-12-24T12:00:00Z");
  const just = new Date(now - 5_000).toISOString();
  const earlier = new Date(now - 120_000).toISOString();

  it("is the one whose screen is watched, else the one working, else the first", () => {
    expect(agentFor(computer(["a", "b", "c"]), agents, "b", now)).toBe("b");
    expect(agentFor(computer(["a", "b", "c"], { agentId: "b", at: just }), agents, null, now)).toBe("b");
    // an old move isn't working now; an agent that's busy is
    expect(agentFor(computer(["a", "b", "c"], { agentId: "b", at: earlier }), agents, null, now)).toBe("c");
    expect(agentFor(computer(["a", "b"], { agentId: "b", at: earlier }), agents, null, now)).toBe("a");
    // someone watched who doesn't use it isn't picked
    expect(agentFor(computer(["a"]), agents, "b", now)).toBe("a");
    expect(agentFor(computer([]), agents, null, now)).toBeNull();
  });
});

describe("asking about what was picked", () => {
  const picks = [{ pick: { id: "p1" } }] as never;
  beforeEach(() => vi.clearAllMocks());

  it("puts them in the agent's chat before going there, so its message box takes them", async () => {
    const order: string[] = [];
    launch.launchChannel.mockResolvedValue("dm-a");
    launch.holdPicks.mockImplementation(() => order.push("hold"));
    router.go.mockImplementation(() => order.push("go"));
    await askAbout(picks, "a", "why is 1");
    expect(launch.launchChannel).toHaveBeenCalledWith({ agentId: "a", channelId: null });
    // the chat's own message box, not a thread's, with what they had begun to type
    expect(launch.holdPicks).toHaveBeenCalledWith("dm-a", null, picks, "why is 1");
    expect(router.go).toHaveBeenCalledWith({ view: "chat", channelId: "dm-a", threadId: null });
    expect(order).toEqual(["hold", "go"]);
  });

  it("says so when there's no agent to ask", async () => {
    launch.launchChannel.mockResolvedValue(null);
    await expect(askAbout(picks, null)).rejects.toThrow("There's no agent to ask yet.");
    expect(launch.holdPicks).not.toHaveBeenCalled();
    expect(router.go).not.toHaveBeenCalled();
  });
});
