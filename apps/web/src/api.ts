import type { ClientEvent } from "@bubble-ai/core";
import { startAfresh } from "./leaving.ts";
import { heicAsJpeg, photoName } from "./photoName.ts";

const TOKEN_KEY = "wisp.token";

export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(t: string | null) {
  try {
    if (t) localStorage.setItem(TOKEN_KEY, t);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {}
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** A tool's raw output behind the plain message, for Details. */
    readonly details: string | null = null,
    /** the hub wants your own password with this (components/ConfirmPassword.tsx) */
    readonly needsPassword = false,
  ) {
    super(message);
  }
}

/**
 * The secret for the work on this computer's screen ("<id>.<key>"), while the Mac app gives this page
 * one. Every request carries it (x-bubble-work), so only what's sent from this very app can hand an
 * agent the screen. Never in an address or a log.
 */
let carried: string | null = null;
export const carryWork = (work: string | null) => {
  carried = work;
};
export const carriedWork = () => carried;

/** An error's raw output for Details, when it has one. */
export const errorDetails = (e: unknown): string | null => (e instanceof ApiError ? e.details : null);

export async function api<T = any>(method: string, path: string, body?: unknown, init: { headers?: Record<string, string>; raw?: BodyInit; keepalive?: boolean } = {}): Promise<T> {
  const token = getToken();
  const headers: Record<string, string> = {
    ...(token ? { authorization: `Bearer ${token}` } : {}),
    ...(body !== undefined ? { "content-type": "application/json" } : {}),
    ...(carried ? { "x-bubble-work": carried } : {}),
    ...init.headers,
  };
  const sent = headers.authorization?.replace(/^Bearer\s+/i, "") ?? null;
  const res = await fetch(path, {
    method,
    ...(init.keepalive ? { keepalive: true } : {}),
    headers,
    body: init.raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
  });
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { error: text };
  }
  // only sign out when this token is still the one in use: switching organizations revokes the old one while requests may be in flight
  if (res.status === 401 && sent && getToken() === sent) {
    setToken(null);
    startAfresh();
  }
  if (!res.ok) throw new ApiError(data?.error ?? res.statusText, res.status, typeof data?.details === "string" ? data.details : null, !!data?.needsPassword);
  return data as T;
}

/** `private`: only the person and the agents it's handed to can open it, nobody else in the workspace. */
export async function uploadFile(original: File, channelId?: string, opts: { private?: boolean } = {}) {
  const converted = await heicAsJpeg(original);
  const name = photoName(converted.name, converted.type);
  const file = name === converted.name ? converted : new File([converted], name, { type: converted.type });
  return api<{ id: string; name: string; size: number; mime: string }>("POST", "/api/files", undefined, {
    raw: file,
    headers: { "content-type": "application/octet-stream", "x-filename": encodeURIComponent(file.name), "x-mime-type": file.type || "application/octet-stream", ...(channelId ? { "x-channel-id": channelId } : {}), ...(opts.private ? { "x-private": "1" } : {}) },
  });
}

const INLINE_TYPE = /^(image\/(png|jpeg|gif|webp|avif|bmp)|text\/(plain|csv|markdown)|video\/(mp4|webm|ogg|quicktime)|audio\/(mpeg|mp4|ogg|wav|webm|aac|flac|x-m4a)|application\/pdf)$/;

/** Files are fetched with the auth header, then shown via object URLs. */
/** A chat file's bytes, as the hub sent them. */
export async function fileBlob(id: string): Promise<Blob> {
  const res = await fetch(`/api/files/${id}`, { headers: { authorization: `Bearer ${getToken()}` } });
  if (!res.ok) throw new ApiError("file unavailable", res.status);
  return res.blob();
}

export async function fileUrl(id: string): Promise<string> {
  const res = await fetch(`/api/files/${id}`, { headers: { authorization: `Bearer ${getToken()}` } });
  if (!res.ok) throw new ApiError("file unavailable", res.status);
  // An object URL opens on Bubble AI's own origin, so only plain media keeps its type; anything else
  // (an uploaded HTML, SVG or XML file) becomes plain bytes that can't run as Bubble AI.
  const blob = await res.blob();
  return URL.createObjectURL(INLINE_TYPE.test(blob.type) ? blob : new Blob([blob], { type: "application/octet-stream" }));
}

const eventListeners = new Set<(event: ClientEvent) => void>();
/** Observe the existing live connection; calls never open a second socket. */
export function observeEvents(listener: (event: ClientEvent) => void): () => void {
  eventListeners.add(listener);
  return () => { eventListeners.delete(listener); };
}

/** The live connection, once it has signed in. */
let signedIn: WebSocket | null = null;
const signIns = new Set<() => void>();
/** Each time a live connection signs in: what has to be said again on a new one. */
export function onSignIn(fn: () => void): () => void {
  signIns.add(fn);
  return () => void signIns.delete(fn);
}
/** Say something to the hub on the live connection. False when it isn't up: say it again after the next connect. */
export function tellHub(message: object): boolean {
  if (signedIn?.readyState !== WebSocket.OPEN) return false;
  signedIn.send(JSON.stringify(message));
  return true;
}

/** Realtime events with automatic reconnect. Returns a disposer. */
/** Try the live connection again now instead of waiting for the next automatic retry (the offline banner's Retry). */
export function reconnectNow() {
  reconnect?.();
}
let reconnect: (() => void) | null = null;

export function connectEvents(onEvent: (e: ClientEvent) => void, onStatus: (connected: boolean) => void): () => void {
  let ws: WebSocket | null = null;
  let stopped = false;
  let delay = 500;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const open = () => {
    if (stopped) return;
    const proto = location.protocol === "https:" ? "wss" : "ws";
    // The token goes in the first frame, not the URL, so it never lands in access logs.
    ws = new WebSocket(`${proto}://${location.host}/ws`);
    ws.onopen = () => ws!.send(JSON.stringify({ type: "auth", token: getToken() }));
    ws.onmessage = (m) => {
      // a connection that was let go can still hear the hub for a moment; the one after it has those events
      if (stopped) return;
      let e: any;
      try {
        e = JSON.parse(m.data);
      } catch {
        return;
      }
      if (e.type === "ready") {
        delay = 500;
        signedIn = ws;
        signIns.forEach((fn) => fn());
        onStatus(true);
      } else {
        onEvent(e);
        eventListeners.forEach((listener) => listener(e));
      }
    };
    ws.onclose = () => {
      // let go on purpose: the disposer below already said so. Its close arrives later, and by then the
      // next connection may be up, so saying "disconnected" here would leave the app offline while it isn't.
      if (stopped) return;
      signedIn = null;
      onStatus(false);
      retry = setTimeout(open, delay);
      delay = Math.min(delay * 2, 10_000);
    };
  };
  reconnect = () => {
    clearTimeout(retry);
    if (!ws || ws.readyState === WebSocket.CLOSED) {
      delay = 500;
      open();
    }
  };
  // Not in this same tick: React's development check runs an effect, undoes it and runs it again at once,
  // and a socket opened and closed on the spot is logged by the browser as a failed connection.
  queueMicrotask(() => {
    if (!ws) open();
  });
  return () => {
    stopped = true;
    reconnect = null;
    clearTimeout(retry);
    if (signedIn === ws) signedIn = null;
    ws?.close();
    onStatus(false);
  };
}
