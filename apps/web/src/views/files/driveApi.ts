/** The drive's addresses (api-drive.ts on the server). */
import type { DriveAccess, DriveEntry, DrivePlace, DriveTrashEntry, DriveVersion } from "@bubble-ai/core/src/drive.ts";
import { MAX_DRIVE_BYTES } from "@bubble-ai/core/src/drive.ts";
import { api, ApiError, getToken } from "../../api.ts";

const q = encodeURIComponent;

export const drive = {
  list: (path: string) => api<{ path: string; entries: DriveEntry[] }>("GET", `/api/drive?path=${q(path)}`),
  info: (ref: string) => api<DriveEntry>("GET", `/api/drive/info?path=${q(ref)}`),
  search: (words: string) => api<{ entries: DriveEntry[] }>("GET", `/api/drive/search?q=${q(words)}`).then((r) => r.entries),
  /** what changed last, wherever it is. The search takes a name: every file with an ending has a dot in it */
  recent: () => api<{ entries: DriveEntry[] }>("GET", "/api/drive/search?q=.").then((r) => r.entries.filter((e) => e.kind === "file")),
  places: () => api<{ places: DrivePlace[] }>("GET", "/api/drive/places").then((r) => r.places),
  access: (path: string) => api<DriveAccess>("GET", `/api/drive/access?path=${q(path)}`),
  mkdir: (path: string) => api<DriveEntry>("POST", "/api/drive/folder", { path }),
  move: (path: string, to: string) => api<DriveEntry>("POST", "/api/drive/move", { path, to }),
  trash: (path: string) => api<{ id: string; path: string }>("POST", "/api/drive/trash", { path }),
  trashList: () => api<{ entries: DriveTrashEntry[] }>("GET", "/api/drive/trash").then((r) => r.entries),
  restore: (id: string, to?: string) => api<DriveEntry>("POST", "/api/drive/restore", { id, ...(to ? { to } : {}) }),
  emptyTrash: () => api<{ deleted: number }>("DELETE", "/api/drive/trash"),
  versions: (path: string) => api<{ versions: DriveVersion[] }>("GET", `/api/drive/versions?path=${q(path)}`).then((r) => r.versions),
  restoreVersion: (path: string, version: number, ifVersion?: number) => api<DriveEntry>("POST", "/api/drive/versions/restore", { path, version, ifVersion }),
  readDoc: (path: string) => api<{ entry: DriveEntry; text: string }>("GET", `/api/drive/doc?path=${q(path)}`),
  /** `keepalive`: the page is closing, finish the request anyway (only small bodies may) */
  saveDoc: (path: string, text: string, ifVersion?: number) => api<DriveEntry>("PUT", "/api/drive/doc", { path, text, ...(ifVersion === undefined ? {} : { ifVersion }) }),
  share: (path: string, channelId: string, asPdf?: boolean) => api<{ id: string; name: string; size: number }>("POST", "/api/drive/share", { path, channelId, ...(asPdf ? { asPdf } : {}) }),
};

export async function driveBlob(path: string, version?: number): Promise<Blob> {
  return authedBlob(`/api/drive/file?path=${q(path)}${version ? `&version=${version}` : ""}`);
}

/** The first part of a file, without waiting for (or keeping) the rest of a long one. */
export async function driveHead(path: string, bytes: number): Promise<Uint8Array> {
  const token = getToken();
  const stop = new AbortController();
  const res = await fetch(`/api/drive/file?path=${q(path)}`, { headers: token ? { authorization: `Bearer ${token}` } : {}, signal: stop.signal });
  if (!res.ok || !res.body) throw new ApiError("Couldn't get that file. Try again.", res.status);
  const reader = res.body.getReader();
  const out = new Uint8Array(bytes);
  let at = 0;
  while (at < bytes) {
    const { done, value } = await reader.read();
    if (done) return out.slice(0, at);
    out.set(value.subarray(0, bytes - at), at);
    at += Math.min(value.length, bytes - at);
  }
  stop.abort();
  return out;
}

export const docPdf = (path: string) => authedBlob(`/api/drive/doc/pdf?path=${q(path)}`);

async function authedBlob(url: string): Promise<Blob> {
  const token = getToken();
  const res = await fetch(url, { headers: token ? { authorization: `Bearer ${token}` } : {} });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new ApiError(body?.error ?? "Couldn't get that file. Try again.", res.status);
  }
  return res.blob();
}

export const MAX_UPLOAD_MB = MAX_DRIVE_BYTES / 1024 / 1024;
export const tooBig = (file: { name: string; size: number }) => (file.size > MAX_DRIVE_BYTES ? `${file.name} is over ${MAX_UPLOAD_MB} MB, the most a file can be here.` : null);

/** Send one file into a folder, saying how far along it is (fetch can't). */
export function upload(folder: string, file: Blob, name: string, opts: { replace?: boolean; progress?: (part: number) => void; signal?: AbortSignal } = {}): Promise<DriveEntry> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/api/drive/upload?path=${q(folder)}${opts.replace ? "&replace=1" : ""}`);
    const token = getToken();
    if (token) xhr.setRequestHeader("authorization", `Bearer ${token}`);
    xhr.setRequestHeader("content-type", "application/octet-stream");
    xhr.setRequestHeader("x-filename", q(name));
    xhr.upload.onprogress = (e) => e.lengthComputable && opts.progress?.(e.loaded / e.total);
    xhr.onload = () => {
      let data: (DriveEntry & { error?: string }) | null = null;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        // a proxy's error page: the status says enough
      }
      if (xhr.status >= 200 && xhr.status < 300 && data) resolve(data);
      else reject(new ApiError(xhr.status === 413 ? `${name} is too big to keep here (${MAX_UPLOAD_MB} MB at most).` : (data?.error ?? "Couldn't upload. Try again."), xhr.status));
    };
    xhr.onerror = () => reject(new ApiError("Couldn't reach Bubble AI. Check your connection and try again.", 0));
    xhr.onabort = () => reject(new ApiError("Stopped.", -1));
    opts.signal?.addEventListener("abort", () => xhr.abort());
    xhr.send(file);
  });
}
