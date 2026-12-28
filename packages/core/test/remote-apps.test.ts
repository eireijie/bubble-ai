import { describe, expect, it } from "vitest";
import { OwnRemoteDesktop, OwnRemoteDesktops, remoteDesktopLink } from "../src/computers.ts";

describe("a device's own remote desktop app", () => {
  it("takes an ID, an address or an https link, by app", () => {
    expect(OwnRemoteDesktop.safeParse({ app: "anydesk", value: "123456789" }).success).toBe(true);
    expect(OwnRemoteDesktop.safeParse({ app: "rdp", value: "shop-pc.local:3389" }).success).toBe(true);
    expect(OwnRemoteDesktop.safeParse({ app: "chrome", value: "https://remotedesktop.google.com/access" }).success).toBe(true);
    const bad = OwnRemoteDesktop.safeParse({ app: "rdp", value: "javascript:alert(1)" });
    expect(bad.success).toBe(false);
    expect(bad.error?.issues[0].message).toMatch(/computer name or address/);
    expect(OwnRemoteDesktop.safeParse({ app: "other", value: "http://plain.example" }).success).toBe(false);
    expect(OwnRemoteDesktop.safeParse({ app: "teamviewer", value: "1 2" }).success).toBe(false);
  });

  it("opens each app with its own link, or none when it has no link", () => {
    expect(remoteDesktopLink({ app: "rustdesk", value: "482117903" })).toBe("rustdesk://482117903");
    expect(remoteDesktopLink({ app: "anydesk", value: "123456789" })).toBe("anydesk:123456789");
    expect(remoteDesktopLink({ app: "teamviewer", value: "123456789" })).toBe("teamviewer10://control?device=123456789");
    expect(remoteDesktopLink({ app: "teamviewer", value: "shop-alias" })).toBeNull();
    expect(remoteDesktopLink({ app: "rdp", value: "shop-pc.local" })).toBe("rdp://full%20address=s%3Ashop-pc.local");
    expect(remoteDesktopLink({ app: "rdp", value: "192.168.1.20:3389" })).toBe("rdp://full%20address=s%3A192.168.1.20%3A3389");
    // a link no browser can read turns the page it's on blank
    for (const r of [{ app: "rdp", value: "192.168.1.20:3389" }, { app: "vnc", value: "192.168.1.20" }, { app: "screen-sharing", value: "mac.local" }, { app: "rustdesk", value: "482117903" }, { app: "anydesk", value: "shop@ad" }, { app: "teamviewer", value: "123456789" }, { app: "chrome", value: "https://remotedesktop.google.com/access" }] as const) expect(() => new URL(remoteDesktopLink(r)!), r.app).not.toThrow();
    expect(remoteDesktopLink({ app: "screen-sharing", value: "my-mac.local" })).toBe("vnc://my-mac.local");
    expect(remoteDesktopLink({ app: "chrome", value: "https://remotedesktop.google.com/access" })).toBe("https://remotedesktop.google.com/access");
  });

  it("saves one per app", () => {
    const one = { app: "anydesk", value: "123456789" };
    expect(OwnRemoteDesktops.safeParse([one, { app: "rustdesk", value: "482117903" }]).success).toBe(true);
    expect(OwnRemoteDesktops.safeParse([one, one]).success).toBe(false);
  });
});
