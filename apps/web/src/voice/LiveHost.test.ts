import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount, type Mounted } from "../views/testHooks.ts";
import { followMac } from "./liveSession.ts";
import { followWorkKey } from "./macWork.ts";
import { LiveHost } from "./LiveHost.tsx";

// Only the main window follows the Mac app; every chat window sends the work's key.

vi.mock("react", async (original) => (await import("../views/testHooks.ts")).hookMocks(await original()));
vi.mock("../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false, useAppearance: () => ({ resolvedMode: "light" }) }));
vi.mock("./liveSession.ts", () => ({ followMac: vi.fn(() => ({ session: () => null, asked: () => false, stop: vi.fn() })) }));
vi.mock("./macBar.ts", () => ({ barState: vi.fn(() => null), liveShown: vi.fn(), liveStarted: vi.fn(), macCommand: vi.fn(), onHangUp: vi.fn() }));
const onCommand = vi.fn((_fn: (c: object) => void) => () => {});
vi.mock("./macWork.ts", () => ({ followWorkKey: vi.fn(() => () => {}), liveBridge: () => ({}), macBridge: () => ({ onCommand }) }));
vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });

const mounted: Mounted[] = [];
/** The page's tree for this window, with the follower inside it mounted too. */
function host(main: boolean) {
  const page = mount(() => LiveHost({ main }));
  mounted.push(page);
  if (page.tree) mounted.push(mount(() => page.tree.type(page.tree.props)));
  return page;
}
beforeEach(() => { vi.clearAllMocks(); });
afterEach(() => { mounted.splice(0).forEach((m) => m.dispose()); });

describe("the page's part in sharing", () => {
  it("follows the Mac app in the main window, and listens to the bar there", () => {
    host(true);
    expect(followWorkKey).toHaveBeenCalledOnce();
    expect(followMac).toHaveBeenCalledOnce();
    expect(onCommand).toHaveBeenCalledOnce();
  });

  it("only sends the key in a small chat", () => {
    expect(host(false).tree).toBeNull();
    expect(followWorkKey).toHaveBeenCalledOnce();
    expect(followMac).not.toHaveBeenCalled();
    expect(onCommand).not.toHaveBeenCalled();
  });
});
