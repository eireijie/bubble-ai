/**
 * How to open each service at a saved computer. `planLaunch` only says what to run; `runPlan` runs it,
 * always as a program plus an argument list, never through a shell.
 */
import { spawn as nodeSpawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { Computer } from "./computers.ts";

export type Platform = "darwin" | "win32" | "linux";

export interface Machine {
  platform: Platform;
  env: Record<string, string | undefined>;
  exists(file: string): boolean;
}

export const thisMachine = (): Machine => ({ platform: process.platform as Platform, env: process.env, exists: fs.existsSync });

export type LaunchPlan =
  | {
      action: "open";
      service: string;
      program: string;
      args: string[];
      /** a web page: an app can open this itself instead of running the program */
      url?: string;
      /** false: only the app (or site) opens, and the person picks the computer there */
      straight: boolean;
      /** an ID for the person to copy into the app */
      copy?: string;
    }
  | { action: "get"; service: string; url: string; note: string }
  | { action: "none"; service: string; note: string };

const GET = {
  rustdesk: "https://rustdesk.com/download",
  teamviewer: "https://www.teamviewer.com/en/download/",
  anydesk: "https://anydesk.com/en/downloads",
  // Microsoft's Windows App, formerly Microsoft Remote Desktop
  windowsApp: "https://apps.apple.com/app/id1295203466",
  remmina: "https://remmina.org/how-to-install-remmina/",
  tigervnc: "https://github.com/TigerVNC/tigervnc/releases",
};

export function planLaunch(input: Computer, machine: Machine): LaunchPlan {
  // checked again here: this is the last stop before a command line
  const c = Computer.parse(input);
  const { platform, env, exists } = machine;
  if (platform !== "darwin" && platform !== "win32" && platform !== "linux") return { action: "none", service: c.kind, note: "Bubble Remote can open other apps on macOS, Windows and Linux only." };

  const macApp = (...names: string[]) => names.flatMap((n) => ["/Applications", ...(env.HOME ? [path.posix.join(env.HOME, "Applications")] : [])].map((d) => `${d}/${n}.app`)).find(exists);
  const winFile = (...rest: string[]) =>
    [env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA]
      .filter((d): d is string => !!d)
      .map((d) => path.win32.join(d, ...rest))
      .find(exists);
  const system32 = (file: string) => path.win32.join(env.SystemRoot || "C:\\Windows", "System32", file);
  const onPath = (name: string) =>
    (env.PATH ?? "")
      .split(":")
      .filter((d) => path.posix.isAbsolute(d))
      .map((d) => path.posix.join(d, name))
      .find(exists);

  const open = (service: string, program: string, args: string[], more: { straight?: boolean; copy?: string; url?: string } = {}): LaunchPlan => ({ action: "open", service, program, args, straight: true, ...more });
  const get = (service: string, url: string): LaunchPlan => ({ action: "get", service, url, note: `${service} isn't installed on this computer. Install it, then try again.` });
  /** `open -a <app> [url]`: macOS hands the URL to that app, starting it if needed */
  const mac = (service: string, app: string | undefined, fallback: string, url?: string, more: { straight?: boolean; copy?: string } = {}) =>
    app ? open(service, "/usr/bin/open", ["-a", app, ...(url ? [url] : [])], more) : get(service, fallback);
  /** a web page in the person's browser */
  const web = (service: string, url: string, straight: boolean): LaunchPlan => {
    if (platform === "darwin") return open(service, "/usr/bin/open", [url], { url, straight });
    // the usual way to open a URL on Windows without cmd.exe, which would read & and % in it
    if (platform === "win32") return open(service, system32("rundll32.exe"), ["url.dll,FileProtocolHandler", url], { url, straight });
    const xdg = onPath("xdg-open");
    return xdg ? open(service, xdg, [url], { url, straight }) : { action: "none", service, note: `Open ${url} in your browser.` };
  };
  const bracket = (host: string) => (host.includes(":") ? `[${host}]` : host);

  switch (c.kind) {
    case "kvm":
      return { action: "none", service: "USB box", note: "This computer is plugged in here: Bubble Remote shows it itself." };

    case "rustdesk": {
      // `--connect <id>` and rustdesk://connect/<id>: https://github.com/rustdesk/rustdesk/blob/master/src/core_main.rs
      const service = "RustDesk";
      if (platform === "darwin") return mac(service, macApp("RustDesk"), GET.rustdesk, `rustdesk://connect/${c.address}`);
      const exe = platform === "win32" ? winFile("RustDesk", "rustdesk.exe") : onPath("rustdesk");
      return exe ? open(service, exe, ["--connect", c.address]) : get(service, GET.rustdesk);
    }

    case "teamviewer": {
      // Windows has a documented -i <id>:
      // https://www.teamviewer.com/en/global/support/knowledge-base/teamviewer-remote/for-developers/command-line-parameters/
      // Elsewhere nothing documented connects to an ID, so open the app and let the person paste it.
      const service = "TeamViewer";
      if (platform === "darwin") return mac(service, macApp("TeamViewer"), GET.teamviewer, undefined, { straight: false, copy: c.address });
      if (platform === "win32") {
        const exe = winFile("TeamViewer", "TeamViewer.exe");
        return exe ? open(service, exe, ["-i", c.address]) : get(service, GET.teamviewer);
      }
      const exe = onPath("teamviewer");
      return exe ? open(service, exe, [], { straight: false, copy: c.address }) : get(service, GET.teamviewer);
    }

    case "anydesk": {
      // command line (Windows, Linux): https://support.anydesk.com/docs/command-line-interface-for-windows
      // anydesk:<address> (macOS): https://support.anydesk.com/docs/url-handler
      const service = "AnyDesk";
      if (platform === "darwin") return mac(service, macApp("AnyDesk"), GET.anydesk, `anydesk:${c.address}`);
      const exe = platform === "win32" ? winFile("AnyDesk", "AnyDesk.exe") : onPath("anydesk");
      return exe ? open(service, exe, [c.address]) : get(service, GET.anydesk);
    }

    case "rdp": {
      const service = "Remote Desktop";
      const at = `${bracket(c.host)}:${c.port}`;
      // https://learn.microsoft.com/en-us/windows-server/remote/remote-desktop-services/remote-desktop-uri
      if (platform === "darwin") return mac(service, macApp("Windows App", "Microsoft Remote Desktop"), GET.windowsApp, `rdp://full%20address=s%3A${at.replaceAll(":", "%3A")}`);
      // https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/mstsc
      if (platform === "win32") return exists(system32("mstsc.exe")) ? open(service, system32("mstsc.exe"), [`/v:${at}`]) : { action: "none", service, note: "This copy of Windows has no Remote Desktop Connection app." };
      // https://manpages.debian.org/testing/remmina/remmina.1.en.html, else FreeRDP
      const remmina = onPath("remmina");
      if (remmina) return open(service, remmina, ["-c", `rdp://${at}`]);
      const free = onPath("xfreerdp3") ?? onPath("xfreerdp");
      return free ? open(service, free, [`/v:${at}`]) : get(service, GET.remmina);
    }

    case "vnc": {
      const service = "Screen Sharing (VNC)";
      const url = `vnc://${bracket(c.host)}:${c.port}`;
      // part of macOS: https://support.apple.com/guide/mac-help/mchlp1177/mac
      if (platform === "darwin") return open(service, "/usr/bin/open", [url]);
      // host::port is a TCP port; a single colon would be a display number: https://tigervnc.org/doc/vncviewer.html
      const direct = `${bracket(c.host)}::${c.port}`;
      if (platform === "win32") {
        const exe = winFile("RealVNC", "VNC Viewer", "vncviewer.exe") ?? winFile("TigerVNC", "vncviewer.exe");
        return exe ? open(service, exe, [direct]) : get("A VNC viewer", GET.tigervnc);
      }
      const remmina = onPath("remmina");
      if (remmina) return open(service, remmina, ["-c", url]);
      const viewer = onPath("vncviewer");
      return viewer ? open(service, viewer, [direct]) : get("A VNC viewer", GET.tigervnc);
    }

    // no documented link to one computer: https://support.google.com/chrome/answer/1649523
    case "chrome-remote-desktop":
      return web("Chrome Remote Desktop", "https://remotedesktop.google.com/access", false);

    case "jetkvm":
    case "nanokvm":
    case "pikvm": {
      const service = { jetkvm: "JetKVM", nanokvm: "NanoKVM", pikvm: "PiKVM" }[c.kind];
      return web(service, `${c.https ? "https" : "http"}://${bracket(c.host)}${c.port ? `:${c.port}` : ""}/`, true);
    }
  }
}

type Spawn = (program: string, args: string[], options: { shell: false; detached: true; stdio: "ignore" }) => { once(event: "spawn" | "error", cb: (e?: Error) => void): unknown; unref(): void };

/** Do what the plan says. `openUrl` (Electron's shell.openExternal) takes web pages if given. */
export async function runPlan(plan: LaunchPlan, opts: { spawn?: Spawn; openUrl?: (url: string) => Promise<unknown> } = {}): Promise<void> {
  if (plan.action !== "open") throw new Error(plan.note);
  if (plan.url && opts.openUrl) return void (await opts.openUrl(plan.url));
  const child = (opts.spawn ?? (nodeSpawn as unknown as Spawn))(plan.program, plan.args, { shell: false, detached: true, stdio: "ignore" });
  await new Promise<void>((resolve, reject) => {
    child.once("spawn", () => resolve());
    child.once("error", () => reject(new Error(`${plan.service} couldn't be opened. Check that it's installed, then try again.`)));
  });
  child.unref();
}
