/** Refresh on a chip from an agent's computer, with the real react-dom over a page that's just enough for it (testDom.ts). */
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { fakePage } from "../../views/testDom.ts";
import type { DraftPick } from "./pickText.ts";

const h = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("../../api.ts", () => ({ api: vi.fn(), fileUrl: vi.fn(), uploadFile: vi.fn(), getToken: () => "token", observeEvents: () => () => {}, ApiError: class extends Error {} }));
vi.mock("../../theme.ts", () => ({ useIsDark: () => false, motionReduced: () => false, useMotionReduced: () => false, subscribeAppearance: () => () => {} }));
vi.mock("../pointing/refresh.ts", async (original) => ({ ...(await original<typeof import("../pointing/refresh.ts")>()), refreshComputerPick: h.refresh }));

const { body, document } = fakePage();
const { createRoot } = await import("react-dom/client");
const { useStore } = await import("../../store.ts");
const { PickChips } = await import("./PickChips.tsx");

const at = document.createElement("div");
body.appendChild(at);
const root = createRoot(at as never);
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it("is there only while that computer is on, shows it's looking, and looks once", async () => {
  const desk = (online: boolean) => ({ id: "desk", name: "Desk", kind: "vm", status: "ready", online, paused: false, agents: [], config: {} });
  const computer = (online: boolean) => act(async () => useStore.setState({ computers: [desk(online)] as never }));
  const pick = { id: "p1", n: 1, name: "Prices", kind: "region", on: { kind: "computer", computerId: "desk" }, rect: { x: 0, y: 0, width: 9, height: 9 }, part: { x: 0, y: 0, width: 1, height: 1 }, sure: 1, at: "2026-12-28T00:00:00Z" } as DraftPick;
  const again = () => body.querySelectorAll("button").find((b: any) => b.getAttribute("aria-label") === "Refresh Prices") as any;
  await computer(true);
  await act(async () => root.render(<PickChips picks={[pick]} edit={() => {}} onFocusBox={() => {}} />));
  expect(again()).toBeTruthy();
  // it turned off, and on again, with nothing else changing here
  await computer(false);
  expect(again()).toBeUndefined();
  await computer(true);

  let done!: (now: null) => void;
  h.refresh.mockImplementation(() => new Promise((r) => (done = r)));
  expect(body.querySelector(".pick-busy")).toBeNull();
  await act(async () => void again().fire("click"));
  expect(body.querySelector(".pick-busy")).toBeTruthy();
  await act(async () => void again().fire("click"));
  expect(h.refresh).toHaveBeenCalledOnce();
  await act(async () => done(null));
  expect(body.querySelector(".pick-busy")).toBeNull();
});
