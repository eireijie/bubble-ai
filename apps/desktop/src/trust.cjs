// Which pages the app trusts: the hub it opened (by exact origin, so hub.example.evil.test isn't
// hub.example) and its own setup page (that one file, not any file: page).
const { pathToFileURL } = require("node:url");

/** Whether `url` is on `origin` exactly. */
function onOrigin(url, origin) {
  if (!origin) return false;
  try {
    return new URL(url).origin === origin;
  } catch {
    return false;
  }
}

/** Whether `url` is the setup page at `file`, whatever its query or hash. */
function isPage(url, file) {
  try {
    const u = new URL(url);
    if (u.protocol !== "file:") return false;
    u.search = "";
    u.hash = "";
    return u.href === pathToFileURL(file).href;
  } catch {
    return false;
  }
}

/** The URL of the IPC sender when it's `win`'s main frame (not an iframe, not another window), else null. */
function mainFrameUrl(e, win) {
  if (!win || win.isDestroyed?.() || e.sender !== win.webContents) return null;
  const frame = e.senderFrame;
  if (!frame || frame !== e.sender.mainFrame) return null;
  return frame.url || null;
}

/** A device page's "Open" for a remote desktop app (RustDesk, AnyDesk, TeamViewer, Remote Desktop, VNC): opens that app here. */
function isRemoteDesktopLink(url) {
  return /^(rustdesk:\/\/|anydesk:)[A-Za-z0-9@._-]+$|^teamviewer10:\/\/control\?device=\d+$|^rdp:\/\/full%20address=s%3A[A-Za-z0-9.-]+(%3A\d+)?$|^vnc:\/\/[A-Za-z0-9.-]+(:\d+)?$/.test(url);
}

/**
 * How to open one of those here: a link for the system, or a program with what to tell it. Windows has its own
 * Remote Desktop, which no link starts, and the apps on Linux take the computer's name alone.
 */
function openRemoteDesktop(url, platform = process.platform, windows = process.env.SystemRoot || "C:\\Windows") {
  const at = /^rdp:/.test(url) ? decodeURIComponent(url).replace(/^rdp:\/\/full address=s:/, "") : "";
  if (at && platform === "win32") return { program: `${windows}\\System32\\mstsc.exe`, args: [`/v:${at}`] };
  return { link: at && platform === "linux" ? `rdp://${at}` : url };
}

/** The vault's "Open in Obsidian": opens the Obsidian app here on that folder or note. */
function isObsidianLink(url) {
  return /^obsidian:\/\/open\?path=[A-Za-z0-9%._~!*'()-]+$/.test(url);
}

module.exports = { onOrigin, isPage, mainFrameUrl, isRemoteDesktopLink, openRemoteDesktop, isObsidianLink };
