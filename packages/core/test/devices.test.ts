import { describe, expect, it } from "vitest";
import { DEVICE_KINDS, SHARED_HOST_ORDER, effectiveDeviceKind, type DeviceKind } from "../src/index.ts";

describe("effectiveDeviceKind", () => {
  it("lets an explicit kind win, even on the home device", () => {
    expect(effectiveDeviceKind({ id: "a", kind: "compute" }, "a")).toBe("compute");
    expect(effectiveDeviceKind({ id: "a", kind: "thin" }, null)).toBe("thin");
  });
  it("calls the home device the server", () => {
    expect(effectiveDeviceKind({ id: "a" }, "a")).toBe("server");
    expect(effectiveDeviceKind({ id: "a", kind: null }, "a")).toBe("server");
  });
  it("calls everything else personal", () => {
    expect(effectiveDeviceKind({ id: "b" }, "a")).toBe("personal");
    expect(effectiveDeviceKind({ id: "b", kind: null }, null)).toBe("personal");
  });
  it("ignores an unknown stored kind", () => {
    expect(effectiveDeviceKind({ id: "b", kind: "weird" as DeviceKind }, null)).toBe("personal");
  });
});

describe("DEVICE_KINDS", () => {
  it("has short descriptions and labels", () => {
    for (const k of Object.values(DEVICE_KINDS)) {
      expect(k.label.length).toBeGreaterThan(0);
      expect(k.description.split(/\s+/).length).toBeLessThanOrEqual(6);
    }
  });
  it("only thin hosts nothing", () => {
    for (const [kind, info] of Object.entries(DEVICE_KINDS)) {
      expect(info.hostsAgents).toBe(kind !== "thin");
      expect(info.hostsComputers).toBe(kind !== "thin");
    }
  });
  it("prefers compute, then server, then personal for shared computers", () => {
    expect(SHARED_HOST_ORDER).toEqual(["compute", "server", "personal"]);
  });
});
