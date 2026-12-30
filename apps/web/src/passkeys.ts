import { api, ApiError } from "./api.ts";

/**
 * Passkeys in this window: whether they work here, asking the browser for one, and what to say when
 * it doesn't happen. The hub's rules (which addresses, who may add one) are in apps/hub/src/passkeys.ts.
 */

export interface Passkey {
  id: string;
  name: string;
  address: string;
  synced: boolean;
  createdAt: string;
  lastUsed: string | null;
}

export interface PasskeyList {
  available: boolean;
  reason?: string;
  passkeys: Passkey[];
}

const api_ = () => (typeof window !== "undefined" && typeof window.PublicKeyCredential === "function" && !!navigator.credentials ? window.PublicKeyCredential : null);

/** This device checks who you are itself: Touch ID, Face ID, Windows Hello or a screen lock. */
export async function hasDeviceUnlock(): Promise<boolean> {
  try {
    return !!(await api_()?.isUserVerifyingPlatformAuthenticatorAvailable?.());
  } catch {
    return false;
  }
}

/**
 * Whether asking for a passkey here can work. A browser can also use a phone or a security key. The
 * desktop app's window has none of the browser's pop-ups for those, so there it takes the device's
 * own unlock (Windows Hello; on a Mac the app has no Touch ID passkeys, so it isn't offered).
 */
export async function passkeysWorkHere(): Promise<boolean> {
  if (!api_()) return false;
  return window.wispDesktop ? hasDeviceUnlock() : true;
}

/** Whether the sign-in page should show "Sign in with a passkey": this window can, and one is set up on this address. */
export async function canSignInWithPasskey(): Promise<boolean> {
  if (!(await passkeysWorkHere())) return false;
  try {
    return (await api<{ available: boolean }>("GET", `/api/auth/passkey?origin=${encodeURIComponent(location.origin)}`)).available;
  } catch {
    return false;
  }
}

// --- the browser's shapes <-> the hub's ---------------------------------------------------------

export function fromBase64url(text: string): ArrayBuffer {
  const raw = atob(text.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(text.length / 4) * 4, "="));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0)).buffer;
}

export function toBase64url(bytes: ArrayBuffer): string {
  let raw = "";
  for (const b of new Uint8Array(bytes)) raw += String.fromCharCode(b);
  return btoa(raw).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const descriptors = (list: { id: string }[] | undefined) => list?.map((d) => ({ ...d, id: fromBase64url(d.id) }));

export const creationOptions = (o: any): PublicKeyCredentialCreationOptions => ({ ...o, challenge: fromBase64url(o.challenge), user: { ...o.user, id: fromBase64url(o.user.id) }, excludeCredentials: descriptors(o.excludeCredentials) as PublicKeyCredentialDescriptor[] | undefined });

export const requestOptions = (o: any): PublicKeyCredentialRequestOptions => ({ ...o, challenge: fromBase64url(o.challenge), allowCredentials: descriptors(o.allowCredentials) as PublicKeyCredentialDescriptor[] | undefined });

export function credentialJSON(cred: PublicKeyCredential) {
  const r = cred.response as AuthenticatorAttestationResponse & AuthenticatorAssertionResponse;
  const response: Record<string, unknown> = { clientDataJSON: toBase64url(r.clientDataJSON) };
  if (r.attestationObject) {
    response.attestationObject = toBase64url(r.attestationObject);
    response.transports = r.getTransports?.() ?? [];
  } else {
    response.authenticatorData = toBase64url(r.authenticatorData);
    response.signature = toBase64url(r.signature);
    if (r.userHandle) response.userHandle = toBase64url(r.userHandle);
  }
  return { id: cred.id, rawId: toBase64url(cred.rawId), type: "public-key" as const, response, clientExtensionResults: cred.getClientExtensionResults(), authenticatorAttachment: cred.authenticatorAttachment ?? undefined };
}

/** Sign in: the browser shows the passkeys it has for this address. Returns the new sign-in. */
export async function signInWithPasskey(): Promise<string> {
  const options = await api("POST", "/api/auth/passkey/options", {});
  const cred = (await navigator.credentials.get({ publicKey: requestOptions(options) })) as PublicKeyCredential;
  return (await api<{ token: string }>("POST", "/api/auth/passkey", { response: credentialJSON(cred) })).token;
}

/** Make a passkey on this device and keep it. The hub asks for the password again unless the sign-in is fresh. */
export async function addPasskey(password?: string): Promise<Passkey> {
  const options = await api("POST", "/api/me/passkeys/options", password ? { password } : {});
  const cred = (await navigator.credentials.create({ publicKey: creationOptions(options) })) as PublicKeyCredential;
  return api<Passkey>("POST", "/api/me/passkeys", { response: credentialJSON(cred) });
}

/** What to say when a passkey didn't happen. The browser's own words are for developers, so these are ours. */
export function passkeyProblem(err: unknown): string {
  if (err instanceof ApiError) return err.status >= 500 ? "That didn't work. Try again." : err.message;
  const name = (err as { name?: string } | null)?.name;
  // closed, timed out or turned down: the browser says the same for all three
  if (name === "NotAllowedError" || name === "AbortError") return "No passkey was used. Try again.";
  if (name === "InvalidStateError") return "This device already has a passkey.";
  if (name === "SecurityError" || name === "NotSupportedError") return "Passkeys don't work here. Use your password.";
  return "Can't reach your Bubble AI. Try again.";
}

/** How this device checks it's you, for "Use Touch ID on this Mac." */
export function unlockLine(ua = typeof navigator === "undefined" ? "" : navigator.userAgent, touches = typeof navigator === "undefined" ? 0 : navigator.maxTouchPoints): string {
  if (/iPhone/.test(ua)) return "Use Face ID or Touch ID on this iPhone.";
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && touches > 1)) return "Use Face ID or Touch ID on this iPad.";
  if (/Android/.test(ua)) return "Use your screen lock on this device.";
  if (/Macintosh/.test(ua)) return "Use Touch ID on this Mac.";
  if (/Windows/.test(ua)) return "Use Windows Hello on this PC.";
  return "Use your screen lock on this computer.";
}

// --- "Skip the password next time", once per device ---------------------------------------------

const OFFERED = "wisp.passkeyOffer";

export function offerAnswered(): boolean {
  try {
    return localStorage.getItem(OFFERED) !== null;
  } catch {
    // nowhere to remember a "Not now": don't ask, rather than ask every time
    return true;
  }
}

export function rememberOffer(answer: "added" | "not-now") {
  try {
    localStorage.setItem(OFFERED, answer);
  } catch {}
}

/** After a password sign-in: offer a passkey once, where the device and this address can do it. */
export async function shouldOfferPasskey(token: string): Promise<boolean> {
  if (offerAnswered() || !(await hasDeviceUnlock())) return false;
  try {
    return (await api<PasskeyList>("GET", `/api/me/passkeys?origin=${encodeURIComponent(location.origin)}`, undefined, { headers: { authorization: `Bearer ${token}` } })).available;
  } catch {
    return false;
  }
}
