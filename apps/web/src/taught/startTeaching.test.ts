import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api.ts";
import { go } from "../router.ts";
import { useStore } from "../store.ts";
import { startTeaching, takeAgain, useNotNow } from "./startTeaching.ts";

vi.mock("../router.ts", async (original) => ({ ...(await original<typeof import("../router.ts")>()), go: vi.fn() }));
vi.mock("../api.ts", async (original) => ({ ...(await original<typeof import("../api.ts")>()), api: vi.fn() }));
vi.mock("../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false }));

const initial = useStore.getState();
const PC = { id: "pc", name: "Desk", kind: "vm", online: true, paused: false, status: "ready", statusText: "", agents: ["scout"] };
/** The desktop app's side, as far as this asks it. */
const teach = { status: vi.fn(), start: vi.fn() };
const setup = (o: { computer?: object | null; app?: "new" | "old" | "none" } = {}) => {
  vi.stubGlobal("window", { wispDesktop: o.app === "none" ? undefined : o.app === "old" ? {} : { teach } });
  useStore.setState({
    agents: [{ id: "scout", name: "Scout", computerId: o.computer === null ? null : "pc", settings: {} }] as never,
    computers: (o.computer === null ? [] : [{ ...PC, ...o.computer }]) as never,
  });
};
const said = () => useNotNow.getState().now;

beforeEach(() => {
  vi.mocked(go).mockClear();
  teach.status.mockReset().mockResolvedValue({ ok: true });
  teach.start.mockReset().mockResolvedValue({ id: 1 });
  vi.mocked(api).mockReset().mockResolvedValue({ ok: true });
  useNotNow.setState({ now: null });
  takeAgain();
});
afterEach(() => {
  useStore.setState(initial, true);
  vi.unstubAllGlobals();
});

describe("showing an agent a task", () => {
  it("asks the Mac app, naming only the agent", async () => {
    setup();
    await startTeaching({ agentId: "scout", where: "mine" });
    expect(teach.start).toHaveBeenCalledWith({ agentId: "scout", agentName: "Scout" });
    expect(said()).toBeNull();
    expect(go).not.toHaveBeenCalled();
  });

  it("says who records it, and in which workspace, so nobody else who signs in is handed it", async () => {
    setup();
    useStore.setState({ me: { user: { id: "ada" }, workspace: { id: "ws1", name: "Shop" } } as never });
    await startTeaching({ agentId: "scout", where: "mine" });
    expect(teach.start).toHaveBeenCalledWith({ agentId: "scout", agentName: "Scout", whose: "ws1/ada" });
  });

  it("opens the agent's computer to show it there", async () => {
    setup();
    await startTeaching({ agentId: "scout", where: "computer" });
    expect(go).toHaveBeenCalledWith({ view: "computers", computerId: "pc", teach: "scout" });
  });

  it("says why it can't, and offers the agent's computer when that's on", async () => {
    setup();
    teach.status.mockResolvedValue({ ok: false, why: "Not on Windows yet" });
    await startTeaching({ agentId: "scout", where: "mine" });
    expect(said()).toMatchObject({ why: "Not on Windows yet.", offer: "computer" });
    expect(teach.start).not.toHaveBeenCalled();
    for (const [app, words] of [["none", "Open the Bubble AI app on your Mac"], ["old", "Update Bubble AI"]] as const) {
      setup({ app, computer: { online: false } });
      await startTeaching({ agentId: "scout", where: "mine" });
      expect(said()!.why).toContain(words);
      expect(said()!.offer).toBeNull();
    }
  });

  it("says so before anything is recorded when the server wouldn't take it", async () => {
    setup();
    // they keep their screen from this agent: its computer isn't their screen, so that's offered
    vi.mocked(api).mockResolvedValue({ ok: false, screen: true, why: "You keep what's on your screen on your own computers, and Scout's model isn't on one of them." });
    await startTeaching({ agentId: "scout", where: "mine" });
    expect(api).toHaveBeenLastCalledWith("GET", "/api/taught/may?agent=scout&on=mine");
    expect(teach.start).not.toHaveBeenCalled();
    expect(said()).toMatchObject({ why: expect.stringContaining("Scout's model isn't on one of them."), offer: "computer" });
    // anything else would be refused there too
    vi.mocked(api).mockResolvedValue({ ok: false, why: "Saving skills is off" });
    await startTeaching({ agentId: "scout", where: "mine" });
    expect(said()).toMatchObject({ why: "Saving skills is off.", offer: null });
    useNotNow.setState({ now: null });
    await startTeaching({ agentId: "scout", where: "computer", again: { taskId: "t", stepId: "p1" } });
    expect(api).toHaveBeenLastCalledWith("GET", "/api/taught/may?agent=scout&on=computer&again=1");
    expect(said()).toMatchObject({ why: "Saving skills is off.", offer: null });
    expect(go).not.toHaveBeenCalled();
    expect(teach.start).not.toHaveBeenCalled();
    expect(takeAgain()).toBeNull();
    // a server that can't be reached is asked again when the task arrives
    vi.mocked(api).mockRejectedValue(new Error("offline"));
    await startTeaching({ agentId: "scout", where: "mine" });
    expect(teach.start).toHaveBeenCalledTimes(1);
    // no answer in time: the click would be too old for the Mac app, and the server checks again
    vi.useFakeTimers();
    vi.mocked(api).mockReturnValue(new Promise(() => {}));
    const slow = startTeaching({ agentId: "scout", where: "mine" });
    await vi.advanceTimersByTimeAsync(2000);
    await slow;
    vi.useRealTimers();
    expect(teach.start).toHaveBeenCalledTimes(2);
  });

  it("never teaches on a device's own screen, and says when there's no computer or it's off", async () => {
    for (const [computer, why, offer] of [[null, "Scout has no computer yet.", "set-up"], [{ kind: "device" }, "Scout has no computer yet.", "set-up"], [{ online: false }, "Scout's computer isn't on.", null]] as const) {
      setup({ computer });
      await startTeaching({ agentId: "scout", where: "computer" });
      expect(said()).toMatchObject({ why, offer });
    }
    expect(go).not.toHaveBeenCalled();
  });

  it("says nothing when they cancelled, or the app already said what macOS needs", async () => {
    setup();
    for (const answer of [{ cancelled: true }, { needs: true }]) {
      teach.start.mockResolvedValue(answer);
      await startTeaching({ agentId: "scout", where: "mine", again: { taskId: "t", stepId: "p1" } });
      expect(said()).toBeNull();
      expect(takeAgain()).toBeNull();
    }
    teach.start.mockResolvedValue({ why: "Stop sharing your screen first" });
    await startTeaching({ agentId: "scout", where: "mine" });
    expect(said()!.why).toBe("Stop sharing your screen first.");
  });

  it("remembers which step is shown again, once, and forgets it for a new task", async () => {
    setup();
    const again = { taskId: "t", stepId: "p1" };
    await startTeaching({ agentId: "scout", where: "mine", again });
    expect(takeAgain()).toEqual(again);
    expect(takeAgain()).toBeNull();
    await startTeaching({ agentId: "scout", where: "computer", again });
    await startTeaching({ agentId: "scout", where: "mine" });
    expect(takeAgain()).toBeNull();
  });
});
