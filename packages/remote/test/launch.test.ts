import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import type { Computer } from "../src/computers.ts";
import { planLaunch, runPlan, type Machine, type Platform } from "../src/launch.ts";

const id = "c_000000000000";
const rustdesk: Computer = { id, name: "r", kind: "rustdesk", address: "123456789" };
const teamviewer: Computer = { id, name: "t", kind: "teamviewer", address: "1234567890" };
const anydesk: Computer = { id, name: "a", kind: "anydesk", address: "987654321" };
const rdp: Computer = { id, name: "d", kind: "rdp", host: "office-pc", port: 3389 };
const vnc: Computer = { id, name: "v", kind: "vnc", host: "fe80::1", port: 5901 };

const everything = (platform: Platform): Machine => ({
  platform,
  env: { HOME: "/Users/x", PATH: "/usr/bin:.:bin", ProgramFiles: "C:\\Program Files", "ProgramFiles(x86)": "C:\\Program Files (x86)", SystemRoot: "C:\\Windows" },
  exists: () => true,
});
const nothing = (platform: Platform): Machine => ({ ...everything(platform), exists: () => false });
const plan = (c: Computer, m: Machine) => {
  const p = planLaunch(c, m);
  return p.action === "open" ? [p.program, ...p.args] : p;
};

describe("how each service opens", () => {
  it("macOS", () => {
    const m = everything("darwin");
    expect(plan(rustdesk, m)).toEqual(["/usr/bin/open", "-a", "/Applications/RustDesk.app", "rustdesk://connect/123456789"]);
    expect(plan(anydesk, m)).toEqual(["/usr/bin/open", "-a", "/Applications/AnyDesk.app", "anydesk:987654321"]);
    expect(planLaunch(teamviewer, m)).toMatchObject({ args: ["-a", "/Applications/TeamViewer.app"], straight: false, copy: "1234567890" });
    expect(plan(rdp, m)).toEqual(["/usr/bin/open", "-a", "/Applications/Windows App.app", "rdp://full%20address=s%3Aoffice-pc%3A3389"]);
    expect(plan(vnc, m)).toEqual(["/usr/bin/open", "vnc://[fe80::1]:5901"]);
  });

  it("Windows", () => {
    const m = everything("win32");
    expect(plan(rustdesk, m)).toEqual(["C:\\Program Files\\RustDesk\\rustdesk.exe", "--connect", "123456789"]);
    expect(plan(teamviewer, m)).toEqual(["C:\\Program Files\\TeamViewer\\TeamViewer.exe", "-i", "1234567890"]);
    expect(plan(anydesk, m)).toEqual(["C:\\Program Files\\AnyDesk\\AnyDesk.exe", "987654321"]);
    expect(plan(rdp, m)).toEqual(["C:\\Windows\\System32\\mstsc.exe", "/v:office-pc:3389"]);
    expect(plan(vnc, m)).toEqual(["C:\\Program Files\\RealVNC\\VNC Viewer\\vncviewer.exe", "[fe80::1]::5901"]);
    expect(plan({ id, name: "j", kind: "jetkvm", host: "10.0.0.2", https: false }, m)).toEqual(["C:\\Windows\\System32\\rundll32.exe", "url.dll,FileProtocolHandler", "http://10.0.0.2/"]);
  });

  it("Linux, using only absolute folders on PATH", () => {
    const m = everything("linux");
    expect(plan(rustdesk, m)).toEqual(["/usr/bin/rustdesk", "--connect", "123456789"]);
    expect(plan(anydesk, m)).toEqual(["/usr/bin/anydesk", "987654321"]);
    expect(planLaunch(teamviewer, m)).toMatchObject({ args: [], straight: false, copy: "1234567890" });
    expect(plan(rdp, m)).toEqual(["/usr/bin/remmina", "-c", "rdp://office-pc:3389"]);
    const noRemmina = { ...m, exists: (f: string) => !f.endsWith("remmina") };
    expect(plan(rdp, noRemmina)).toEqual(["/usr/bin/xfreerdp3", "/v:office-pc:3389"]);
    expect(plan(vnc, noRemmina)).toEqual(["/usr/bin/vncviewer", "[fe80::1]::5901"]);
    expect(planLaunch(rustdesk, { ...m, env: { PATH: ".:bin" } })).toMatchObject({ action: "get" });
  });

  it("opens a page for the web ones, without pretending to pick the computer in Chrome Remote Desktop", () => {
    expect(planLaunch({ id, name: "c", kind: "chrome-remote-desktop" }, everything("darwin"))).toMatchObject({ url: "https://remotedesktop.google.com/access", straight: false });
    expect(planLaunch({ id, name: "p", kind: "pikvm", host: "fe80::1", port: 8443, https: true }, everything("linux"))).toMatchObject({ url: "https://[fe80::1]:8443/" });
    expect(planLaunch({ id, name: "k", kind: "kvm", layout: "us" }, everything("darwin"))).toMatchObject({ action: "none" });
  });

  it("says where to get an app that isn't there", () => {
    for (const platform of ["darwin", "win32", "linux"] as const)
      for (const c of [rustdesk, teamviewer, anydesk]) {
        const p = planLaunch(c, nothing(platform));
        expect(p).toMatchObject({ action: "get", url: expect.stringMatching(/^https:\/\/(rustdesk\.com|www\.teamviewer\.com|anydesk\.com)\//) });
      }
    expect(planLaunch(rdp, nothing("darwin"))).toMatchObject({ action: "get", url: "https://apps.apple.com/app/id1295203466" });
    expect(planLaunch(vnc, nothing("win32"))).toMatchObject({ action: "get" });
  });

  it("checks the address again, so nothing unchecked reaches a command line", () => {
    for (const platform of ["darwin", "win32", "linux"] as const)
      for (const bad of ["--password=x", "1 & calc", "x?key=1", "/tmp/a.rdp", "a\nb"]) {
        for (const kind of ["rustdesk", "teamviewer", "anydesk"]) expect(() => planLaunch({ id, name: "x", kind, address: bad } as Computer, everything(platform))).toThrow();
        for (const kind of ["rdp", "vnc"]) expect(() => planLaunch({ id, name: "x", kind, host: bad, port: 1 } as Computer, everything(platform))).toThrow();
      }
  });
});

describe("running a plan", () => {
  const child = (event: "spawn" | "error") => {
    const c = Object.assign(new EventEmitter(), { unref: vi.fn() });
    queueMicrotask(() => c.emit(event, new Error("ENOENT")));
    return c;
  };

  it("starts the program with an argument list and no shell", async () => {
    const spawn = vi.fn(() => child("spawn"));
    await runPlan(planLaunch(rustdesk, everything("linux")), { spawn });
    expect(spawn).toHaveBeenCalledWith("/usr/bin/rustdesk", ["--connect", "123456789"], { shell: false, detached: true, stdio: "ignore" });
  });

  it("lets the app open web pages itself", async () => {
    const openUrl = vi.fn(async () => {});
    const spawn = vi.fn(() => child("spawn"));
    await runPlan(planLaunch({ id, name: "c", kind: "chrome-remote-desktop" }, everything("win32")), { openUrl, spawn });
    expect(openUrl).toHaveBeenCalledWith("https://remotedesktop.google.com/access");
    expect(spawn).not.toHaveBeenCalled();
  });

  it("says plainly when it couldn't", async () => {
    await expect(runPlan(planLaunch(rustdesk, everything("linux")), { spawn: () => child("error") })).rejects.toThrow("RustDesk couldn't be opened");
    await expect(runPlan(planLaunch(rustdesk, nothing("linux")))).rejects.toThrow("isn't installed");
  });

  it("really runs a program", async () => {
    await runPlan({ action: "open", service: "node", program: process.execPath, args: ["-e", ""], straight: true });
    await expect(runPlan({ action: "open", service: "x", program: "/no/such/program", args: [], straight: true })).rejects.toThrow();
  });
});
