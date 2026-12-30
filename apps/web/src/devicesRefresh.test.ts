import { afterEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => vi.fn());
vi.mock("./api.ts", () => ({ api }));
const effects = vi.hoisted(() => [] as (() => (() => void) | void)[]);
vi.mock("react", async (original) => ({ ...(await original<typeof import("react")>()), useState: (v: unknown) => [v, () => {}], useEffect: (f: () => void) => void effects.push(f) }));
import { agentReadiness, heardFromAgent, refreshDevices, useDevices, type DeviceInfo } from "./devices.ts";

const settle = () => new Promise((r) => setTimeout(r, 0));
afterEach(() => vi.clearAllMocks());

describe("asking about devices again", () => {
  it("does nothing while no screen shows them", () => {
    refreshDevices();
    expect(api).not.toHaveBeenCalled();
  });

  it("asks at once, and once more when an answer from before was still on its way", async () => {
    const answers: ((d: unknown[]) => void)[] = [];
    api.mockImplementation(() => new Promise((r) => answers.push(r)));
    useDevices(60_000);
    const leave = effects.pop()!() as () => void;
    expect(api).toHaveBeenCalledTimes(1);
    // the device came back while that first answer was travelling
    refreshDevices();
    expect(api).toHaveBeenCalledTimes(1);
    answers[0]!([]);
    await settle();
    expect(api).toHaveBeenCalledTimes(2);
    answers[1]!([{ id: "mac", online: false, arriving: true }]);
    await settle();
    expect(api).toHaveBeenCalledTimes(2);

    // the agent was already shown as on while its device was arriving; hearing "on" means the device is here now
    heardFromAgent({ nodeId: "mac" }, "online");
    expect(api).toHaveBeenCalledTimes(3);
    answers[2]!([{ id: "mac", online: true }]);
    await settle();
    // nothing new in these
    heardFromAgent({ nodeId: "mac" }, "busy");
    heardFromAgent({ nodeId: "mac" }, "online");
    expect(api).toHaveBeenCalledTimes(3);
    heardFromAgent({ nodeId: "mac" }, "offline");
    expect(api).toHaveBeenCalledTimes(4);
    leave();
  });
});

describe("a device that is still calling in after a start", () => {
  const agent = { id: "a", nodeId: "mac", harness: "codex", settings: {}, computerId: null } as never;
  const mac = { id: "mac", name: "Mac", online: false, agents: [] } as unknown as DeviceInfo;
  it("isn't a problem yet; one that stays away is", () => {
    expect(agentReadiness(agent, [{ ...mac, arriving: true }])).toEqual({ ready: true, problem: null });
    expect(agentReadiness(agent, [mac])).toEqual({ ready: false, problem: "Mac is offline" });
  });
});
