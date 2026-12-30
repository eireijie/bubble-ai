import { afterEach, describe, expect, it, vi } from "vitest";
import { androidNotifyStatus, androidPush, parseState } from "./push-android.ts";

vi.mock("./api.ts", () => ({ api: vi.fn() }));

afterEach(() => vi.unstubAllGlobals());

describe("push in the Android app", () => {
  it("is only on when the app exposes its push bridge", () => {
    vi.stubGlobal("window", {});
    expect(androidPush()).toBe(false);
    vi.stubGlobal("window", { WispAndroid: { signedOut() {} } });
    expect(androidPush()).toBe(false);
    vi.stubGlobal("window", { WispAndroid: { pushState: () => "{}" } });
    expect(androidPush()).toBe(true);
  });

  it("reads the phone's push state, and treats nonsense as off", () => {
    expect(parseState('{"available":true,"permission":true,"registered":true}')).toEqual({ allowed: true, registered: true });
    expect(parseState('{"permission":false}')).toEqual({ allowed: false, registered: false });
    expect(parseState("nope")).toEqual({ allowed: false, registered: false });
    expect(parseState(undefined)).toEqual({ allowed: false, registered: false });
  });
});

describe("what Settings says about notifications in the Android app", () => {
  const phone = { hubReady: true, allowed: true, registered: true, problem: null };
  it("says On only when the server can send and nothing says it is failing", () => {
    expect(androidNotifyStatus(phone)).toBe("On");
    expect(androidNotifyStatus({ ...phone, hubReady: false })).toBe("Not set up");
    expect(androidNotifyStatus({ ...phone, problem: "Google didn't accept the last notification." })).toBe("Not arriving");
    expect(androidNotifyStatus({ ...phone, allowed: false })).toBe("Off");
    expect(androidNotifyStatus({ ...phone, registered: false })).toBe("Off");
    expect(androidNotifyStatus({ ...phone, hubReady: null })).toBe("Off");
  });
});
