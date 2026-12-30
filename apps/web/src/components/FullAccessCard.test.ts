/** Full access: no from anywhere, yes only at that computer, and in the desktop app only from its main window. */
import type { Approval } from "@bubble-ai/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { elements, find, mount, words, type Mounted } from "../views/testHooks.ts";
import { FullAccessCard, SayYesAt } from "./FullAccessCard.tsx";
import { PillButton } from "./kit.tsx";
import { CopyBlock } from "./ui.tsx";

vi.mock("react", async (original) => (await import("../views/testHooks.ts")).hookMocks(await original()));
const state = vi.hoisted(() => ({ me: "u1" }));
vi.mock("../store.ts", () => ({ useStore: (select: (s: unknown) => unknown) => select({ me: { user: { id: state.me } }, agents: [{ id: "scout", name: "Scout", handle: "scout" }], members: [{ id: "u1", name: "Maya" }] }) }));
vi.mock("../api.ts", () => ({ api: vi.fn() }));
vi.mock("../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false }));

const ask = { id: "ap1", agentId: "scout", channelId: "dm", threadId: null, summary: "Full access", details: "", status: "pending", fullAccess: { nodeId: "mac", deviceName: "MacBook Air", ownerId: "u1", platform: "darwin" } } as unknown as Approval;
let card: Mounted;
const show = async (wispDesktop?: object) => {
  vi.stubGlobal("window", { wispDesktop });
  card = mount(() => FullAccessCard({ approval: ask }));
  await new Promise((r) => setTimeout(r, 0));
  card.render();
};
const pills = () => elements(card.tree).filter((el) => el.type === PillButton);
const pill = (name: string) => find(card.tree, (el) => el.type === PillButton && words(el.props.children).includes(name));
const names = () => pills().map((p) => words(p.props.children).trim());

beforeEach(() => void (state.me = "u1"));
afterEach(() => {
  card?.dispose();
  vi.unstubAllGlobals();
});

describe("the card that asks for full access", () => {
  it("asks at that computer, in the app's own question", async () => {
    const giveFullAccess = vi.fn(async () => "job");
    await show({ thisDevice: { id: async () => "mac", giveFullAccess } });
    expect(names()).toEqual(["Not now", expect.stringMatching(/^Allow on this/)]);
    pill("Allow on this")!.props.onClick();
    expect(giveFullAccess).toHaveBeenCalledWith({ agentId: "scout", name: "Scout", approvalId: "ap1" });
  });

  it("has no Allow anywhere else", async () => {
    await show();
    expect(names()).toEqual(["Not now"]);
    card.dispose();
    await show({ thisDevice: { id: async () => "another", giveFullAccess: vi.fn() }, chatWindow: { compact: false, openRoute: vi.fn() } });
    expect(names()).toEqual(["Not now"]);
  });

  it("leads from a small chat, which the app doesn't tell where it is, to the main window", async () => {
    const openRoute = vi.fn();
    const giveFullAccess = vi.fn();
    await show({ thisDevice: { id: async () => null, giveFullAccess }, chatWindow: { compact: true, openRoute } });
    expect(names()).toEqual(["Not now", "Open in the main window"]);
    pill("Open in the main window")!.props.onClick();
    expect(openRoute).toHaveBeenCalledWith("#/c/dm");
    expect(giveFullAccess).not.toHaveBeenCalled();
  });

  it("says yes on Linux with a command, as that computer takes it", () => {
    const command = (cli?: string) => find(SayYesAt({ name: "wisp-1", platform: "linux", handle: "scout", cli }), (el) => el.type === CopyBlock)!.props.text;
    expect(command()).toBe("bubble-ai node allow @scout");
    expect(command("cd /opt/wisp && docker compose exec device bubble-ai")).toBe("cd /opt/wisp && docker compose exec device bubble-ai node allow @scout");
  });

  it("is only for the computer's owner to answer", async () => {
    state.me = "u2";
    await show({ thisDevice: { id: async () => "mac", giveFullAccess: vi.fn() }, chatWindow: { compact: true, openRoute: vi.fn() } });
    expect(names()).toEqual([]);
  });
});
