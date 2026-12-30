import { afterEach, expect, it, vi } from "vitest";
import { createPortal } from "react-dom";
import { TourOverlay } from "./TourOverlay.tsx";

const state = vi.hoisted(() => ({ view: "chat", run: { i: 1, end: false, homeChannel: "chat1", agentId: "agent1" } as object | null }));
vi.mock("react-dom", () => ({ createPortal: vi.fn(() => "portal") }));
vi.mock("../../router.ts", () => ({ useRoute: () => ({ view: state.view }) }));
vi.mock("./tourRun.ts", () => ({ useTour: (select: (s: unknown) => unknown) => select({ run: state.run }) }));
vi.mock("../../store.ts", () => ({ useStore: vi.fn() }));
vi.mock("../../theme.ts", () => ({}));
vi.mock("../../features.ts", () => ({}));
vi.mock("../Bubble.tsx", () => ({}));
vi.mock("../ui.tsx", () => ({}));

afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals(); });

it("unmounts Type / over Settings and resumes the same stop when Settings closes", () => {
  vi.stubGlobal("document", { body: {} });
  const run = state.run;
  state.view = "chat";
  TourOverlay();
  expect(createPortal).toHaveBeenCalledOnce();
  vi.mocked(createPortal).mockClear();
  state.view = "settings";
  expect(TourOverlay()).toBeNull();
  expect(createPortal).not.toHaveBeenCalled();
  expect(state.run).toBe(run);
  state.view = "chat";
  TourOverlay();
  expect(createPortal).toHaveBeenCalledOnce();
});
