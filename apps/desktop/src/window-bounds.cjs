// Where other apps' windows are on screen, so Point and Chat can pick one with a click. Each system
// has its own small way to ask, run as a short-lived helper; none needs anything installed on a Mac
// or Windows. Linux uses wmctrl when it's there (X11). Wherever it can't tell, the list is empty and
// Point and Chat still works by dragging a region, or a click takes the whole screen.
const { execFile } = require("node:child_process");

const TIMEOUT = 2500;
const MIN_SIDE = 40;

// macOS: the window server's own list (front to back), in points like Electron's screen. Bounds
// don't need Screen Recording; only window titles do, and those aren't asked for.
const MAC_SCRIPT = `
ObjC.import("CoreGraphics");
const info = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1 | 16, 0))) || [];
JSON.stringify(info.filter((w) => w.kCGWindowLayer === 0 && w.kCGWindowBounds).map((w) => ({
  x: w.kCGWindowBounds.X, y: w.kCGWindowBounds.Y, width: w.kCGWindowBounds.Width, height: w.kCGWindowBounds.Height, pid: w.kCGWindowOwnerPID, name: w.kCGWindowOwnerName,
})));`;

// Windows: visible, uncloaked top-level windows with a title, front to back, in physical pixels
// (the helper says it's DPI aware, so nothing is scaled for it); converted to Electron's DIPs after.
const WIN_SCRIPT = `
Add-Type @"
using System; using System.Text; using System.Runtime.InteropServices;
public static class BubbleWindows {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr h);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out RECT r, int s);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out int v, int s);
  public static string List() {
    SetProcessDPIAware();
    var sb = new StringBuilder("[");
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h) || IsIconic(h) || GetWindowTextLength(h) == 0) return true;
      int cloaked; if (DwmGetWindowAttribute(h, 14, out cloaked, 4) == 0 && cloaked != 0) return true;
      RECT r; if (DwmGetWindowAttribute(h, 9, out r, 16) != 0) return true;
      if (sb.Length > 1) sb.Append(",");
      uint pid; GetWindowThreadProcessId(h, out pid);
      sb.Append("{\\"x\\":" + r.L + ",\\"y\\":" + r.T + ",\\"width\\":" + (r.R - r.L) + ",\\"height\\":" + (r.B - r.T) + ",\\"pid\\":" + pid + "}");
      return true;
    }, IntPtr.Zero);
    return sb.Append("]").ToString();
  }
}
"@
[BubbleWindows]::List()`;

const run = (file, args) =>
  new Promise((resolve) => {
    execFile(file, args, { timeout: TIMEOUT, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, out) => resolve(err ? "" : String(out)));
  });

/** `wmctrl -lG`: "0x03a00003  0 120 80 900 700 host Title" → bounds (no stacking order). */
function parseWmctrl(text) {
  return String(text)
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter((p) => p.length >= 6 && /^0x[0-9a-f]+$/i.test(p[0]) && p[1] !== "-1")
    .map((p) => ({ x: Number(p[2]), y: Number(p[3]), width: Number(p[4]), height: Number(p[5]) }));
}

/** Only real, sizeable rectangles (with the app's name, where the system says it). */
function cleanBounds(list) {
  return (Array.isArray(list) ? list : [])
    .filter((w) => w && [w.x, w.y, w.width, w.height].every(Number.isFinite) && w.width >= MIN_SIDE && w.height >= MIN_SIDE)
    .map((w) => ({ x: Math.round(w.x), y: Math.round(w.y), width: Math.round(w.width), height: Math.round(w.height), ...(Number.isFinite(w.pid) ? { pid: w.pid } : {}), ...(typeof w.name === "string" && w.name ? { name: w.name } : {}) }));
}

const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return [];
  }
};

/**
 * Other apps' windows in screen coordinates (Electron's), and whether the list is front to back.
 * `toDip` converts a Windows physical-pixel rectangle (screen.screenToDipRect); `selfPid` leaves
 * Bubble AI's own windows out on a Mac and Windows.
 * @returns {Promise<{ windows: { x: number, y: number, width: number, height: number }[], ordered: boolean }>}
 */
async function windowBounds({ platform, toDip = (r) => r, selfPid = process.pid, exec = run } = {}) {
  try {
    if (platform === "darwin") {
      const list = cleanBounds(parse(await exec("osascript", ["-l", "JavaScript", "-e", MAC_SCRIPT])));
      return { windows: list.filter((w) => w.pid !== selfPid).map(({ pid: _pid, ...r }) => r), ordered: true };
    }
    if (platform === "win32") {
      // encoded, so the script's own quotes survive Windows' argument parsing
      const encoded = Buffer.from(WIN_SCRIPT, "utf16le").toString("base64");
      const list = cleanBounds(parse(await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded])));
      return { windows: list.filter((w) => w.pid !== selfPid).map(({ pid: _pid, ...r }) => toDip(r)), ordered: true };
    }
    if (platform === "linux") return { windows: cleanBounds(parseWmctrl(await exec("wmctrl", ["-lG"]))), ordered: false };
  } catch {}
  return { windows: [], ordered: false };
}

module.exports = { windowBounds, parseWmctrl, cleanBounds, MAC_SCRIPT, WIN_SCRIPT };
