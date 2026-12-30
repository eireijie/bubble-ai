import { describe, expect, it } from "vitest";
import { roleChangeDenial } from "../src/devices.ts";

const ask = (from: "server" | "compute" | "personal" | "thin" | null, to: "server" | "compute" | "personal" | "thin" | null, deviceOwner: boolean, workspaceOwner: boolean) => roleChangeDenial({ from, to, deviceOwner, workspaceOwner });

describe("who may change a device's role", () => {
  it("leaves roles that don't involve Server to the device's owner", () => {
    expect(ask("personal", "compute", true, false)).toBeNull();
    expect(ask("personal", "compute", false, true)).toBe("device");
    expect(ask(null, "thin", false, false)).toBe("device");
  });
  it("leaves anything involving Server to a workspace owner, whoever owns the device", () => {
    expect(ask("personal", "server", false, true)).toBeNull();
    expect(ask("server", "personal", false, true)).toBeNull();
    expect(ask("server", null, true, false)).toBe("server");
    expect(ask("compute", "server", true, false)).toBe("server");
  });
  it("treats setting the role it already has as no change", () => {
    expect(ask("server", "server", true, false)).toBeNull();
    expect(ask(null, null, true, false)).toBeNull();
  });
});
