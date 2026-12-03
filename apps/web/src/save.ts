/**
 * Saving a file on this device, however the app is running:
 * - the desktop app writes it into Downloads itself and says whether that worked,
 * - the Android app takes the bytes over its bridge into Downloads,
 * - a browser gets a link with `download` (it shows its own download UI).
 * "saved" means the file is on disk; "started" means the browser has it. A failure throws.
 */
export type Saved = "saved" | "started";

interface AndroidSave {
  saveBegin(name: string, mime: string): string;
  saveChunk(id: string, base64: string): boolean;
  saveEnd(id: string): void;
  saveFailed(id: string): void;
}

/** bytes per call over the Android bridge (base64 grows it by a third) */
const CHUNK = 786_432;

const androidBridge = (): AndroidSave | null => {
  const b = (globalThis as { WispAndroid?: Partial<AndroidSave> }).WispAndroid;
  return b && typeof b.saveBegin === "function" && typeof b.saveChunk === "function" && typeof b.saveEnd === "function" ? (b as AndroidSave) : null;
};

function base64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 32_768) s += String.fromCharCode(...bytes.subarray(i, i + 32_768));
  return btoa(s);
}

async function saveOnAndroid(bridge: AndroidSave, blob: Blob, name: string): Promise<void> {
  const id = bridge.saveBegin(name, blob.type || "application/octet-stream");
  if (!id) throw new Error("couldn't save");
  try {
    for (let i = 0; i < blob.size; i += CHUNK) {
      if (!bridge.saveChunk(id, base64(new Uint8Array(await blob.slice(i, i + CHUNK).arrayBuffer())))) throw new Error("couldn't save");
    }
  } catch (err) {
    bridge.saveFailed(id);
    throw err;
  }
  bridge.saveEnd(id);
}

function saveInBrowser(blob: Blob, name: string) {
  // plain bytes, so nothing in it can run as part of Bubble AI's page
  const url = URL.createObjectURL(new Blob([blob], { type: "application/octet-stream" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  // iOS Safari asks "Do you want to download…?" first and only reads the blob once it's accepted, so
  // a link revoked after a minute fails for anyone who took longer to tap Download
  setTimeout(() => URL.revokeObjectURL(url), 10 * 60_000);
}

export async function saveBlob(blob: Blob, name: string): Promise<Saved> {
  const desktop = typeof window !== "undefined" ? window.wispDesktop : undefined;
  if (desktop?.saveFile) {
    if (!(await desktop.saveFile(name, await blob.arrayBuffer()))) throw new Error("couldn't save");
    return "saved";
  }
  const android = androidBridge();
  if (android) {
    await saveOnAndroid(android, blob, name);
    return "saved";
  }
  saveInBrowser(blob, name);
  return "started";
}
