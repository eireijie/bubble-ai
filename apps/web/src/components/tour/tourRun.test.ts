import { afterEach, expect, it, vi } from "vitest";
import { go } from "../../router.ts";
import { startTour, useTour } from "./tourRun.ts";

vi.mock("../../router.ts", async (original) => ({ ...await original<typeof import("../../router.ts")>(), go: vi.fn() }));
vi.mock("../../store.ts", () => ({ useStore: { getState: () => ({
  me: { role: "owner", prefs: { learn: { started: true, seen: ["write"] } } },
  channels: [{ id: "chat1", kind: "dm", name: "user:agent1", createdAt: "2026-01-01" }],
  agents: [{ id: "agent1" }],
}) } }));

afterEach(() => { useTour.setState({ run: null }); vi.clearAllMocks(); vi.unstubAllGlobals(); });

it("lets Show me around leave Settings and resume at Type /", () => {
  vi.stubGlobal("location", { hash: "#/settings" });
  startTour();
  expect(go).toHaveBeenCalledWith({ view: "chat", channelId: "chat1", threadId: null });
  expect(useTour.getState().run).toMatchObject({ i: 1, homeChannel: "chat1", agentId: "agent1" });
});

it("starts normally from chat without changing the route", () => {
  vi.stubGlobal("location", { hash: "#/c/chat1" });
  startTour(0);
  expect(go).not.toHaveBeenCalled();
  expect(useTour.getState().run?.i).toBe(0);
});
