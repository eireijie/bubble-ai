import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ApiError } from "./api.ts";
import { canSignInWithPasskey, creationOptions, credentialJSON, fromBase64url, offerAnswered, passkeyProblem, passkeysWorkHere, rememberOffer, requestOptions, shouldOfferPasskey, toBase64url, unlockLine } from "./passkeys.ts";
import { Passkeys, usedLine, type PasskeysProps } from "./views/settings/passkeys.tsx";

vi.mock("./theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false, useAppearance: () => ({ resolvedMode: "dark", toggleMode: () => {} }) }));
/** A browser with or without WebAuthn and a device that checks who you are; `desktop` is the Mac or Windows app's window. */
function browser({ webauthn = true, unlock = true, desktop = false, available = true, stored = {} as Record<string, string> } = {}) {
  const PublicKeyCredential = Object.assign(function () {}, { isUserVerifyingPlatformAuthenticatorAvailable: async () => unlock });
  vi.stubGlobal("window", { ...(webauthn ? { PublicKeyCredential } : {}), ...(desktop ? { wispDesktop: {} } : {}) });
  vi.stubGlobal("navigator", { credentials: {}, userAgent: "Macintosh", maxTouchPoints: 0 });
  vi.stubGlobal("location", { origin: "http://localhost:4747", host: "localhost:4747" });
  vi.stubGlobal("localStorage", { getItem: (k: string) => stored[k] ?? null, setItem: (k: string, v: string) => (stored[k] = v), removeItem: (k: string) => delete stored[k] });
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ available, passkeys: [] }), { headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", fetch);
  return { fetch, stored };
}
afterEach(() => vi.unstubAllGlobals());

describe("where passkeys are offered", () => {
  it("needs the browser to do them and the address to be right", async () => {
    browser();
    expect(await canSignInWithPasskey()).toBe(true);
    browser({ available: false });
    expect(await canSignInWithPasskey()).toBe(false);
    const none = browser({ webauthn: false });
    expect(await canSignInWithPasskey()).toBe(false);
    expect(none.fetch).not.toHaveBeenCalled();
  });

  it("in the desktop app, needs the device's own unlock (the window has no other pop-ups)", async () => {
    browser({ unlock: false });
    expect(await passkeysWorkHere()).toBe(true);
    browser({ unlock: false, desktop: true });
    expect(await passkeysWorkHere()).toBe(false);
    browser({ unlock: true, desktop: true });
    expect(await passkeysWorkHere()).toBe(true);
  });

  it("is offered once after a password sign-in, and Not now is remembered", async () => {
    const b = browser();
    expect(await shouldOfferPasskey("tok")).toBe(true);
    expect((b.fetch.mock.calls[0][1]!.headers as Record<string, string>).authorization).toBe("Bearer tok");
    rememberOffer("not-now");
    expect(offerAnswered()).toBe(true);
    expect(await shouldOfferPasskey("tok")).toBe(false);
    expect(Object.values(b.stored)).toEqual(["not-now"]);
    browser({ unlock: false });
    expect(await shouldOfferPasskey("tok")).toBe(false);
  });
});

describe("talking to the browser", () => {
  const bytes = new Uint8Array([0, 1, 250, 255, 62, 63]).buffer;

  it("turns the Bubble AI's text into bytes and back", () => {
    const text = toBase64url(bytes);
    expect(text).not.toMatch(/[+/=]/);
    expect(new Uint8Array(fromBase64url(text))).toEqual(new Uint8Array(bytes));
    const made = creationOptions({ challenge: text, user: { id: text, name: "m" }, excludeCredentials: [{ id: text, type: "public-key" }] });
    expect(made.challenge).toBeInstanceOf(ArrayBuffer);
    expect(made.user.id).toBeInstanceOf(ArrayBuffer);
    expect(made.excludeCredentials![0].id).toBeInstanceOf(ArrayBuffer);
    expect(requestOptions({ challenge: text }).allowCredentials).toBeUndefined();
  });

  it("sends back both kinds of answer the way the Bubble AI reads them", () => {
    const base = { id: "x", rawId: bytes, getClientExtensionResults: () => ({}), authenticatorAttachment: "platform" };
    const added = credentialJSON({ ...base, response: { clientDataJSON: bytes, attestationObject: bytes, getTransports: () => ["internal"] } } as never);
    expect(added.response).toMatchObject({ attestationObject: toBase64url(bytes), transports: ["internal"] });
    const signed = credentialJSON({ ...base, response: { clientDataJSON: bytes, authenticatorData: bytes, signature: bytes, userHandle: null } } as never);
    expect(Object.keys(signed.response)).toEqual(["clientDataJSON", "authenticatorData", "signature"]);
  });

  it("says what happened in plain words", () => {
    const named = (name: string) => passkeyProblem(Object.assign(new Error("The operation either timed out or was not allowed. See: https://www.w3.org/"), { name }));
    expect(named("NotAllowedError")).toBe("No passkey was used. Try again.");
    expect(named("InvalidStateError")).toBe("This device already has a passkey.");
    expect(named("SecurityError")).toBe("Passkeys don't work here. Use your password.");
    expect(passkeyProblem(new ApiError("That passkey didn't work. Try again, or use your password.", 401))).toContain("didn't work");
    expect(passkeyProblem(new TypeError("fetch failed"))).toBe("Can't reach your Bubble AI. Try again.");
  });

  it("names the device's own unlock", () => {
    expect(unlockLine("Mozilla (Macintosh)", 0)).toBe("Use Touch ID on this Mac.");
    expect(unlockLine("Mozilla (Macintosh)", 5)).toContain("iPad");
    expect(unlockLine("Mozilla (iPhone)", 5)).toContain("iPhone");
    expect(unlockLine("Mozilla (Windows NT 10.0)", 0)).toContain("Windows Hello");
    expect(unlockLine("Mozilla (X11; Linux)", 0)).toBe("Use your screen lock on this computer.");
  });
});

describe("Settings, Passkeys", () => {
  const key = { id: "k1", name: "Kitchen Mac", address: "localhost", synced: false, createdAt: "2026-12-01T10:00:00Z", lastUsed: null };
  const draw = (over: Partial<PasskeysProps>) => renderToStaticMarkup(<Passkeys list={{ available: true, passkeys: [key] }} here host="localhost:4747" error={null} busy={false} onAdd={() => {}} onRename={() => {}} onRemove={() => {}} onRetry={() => {}} {...over} />);

  it("lists each with when it was added and used, rename, remove and add", () => {
    const html = draw({});
    for (const text of ["Kitchen Mac", "Never used", 'aria-label="Rename Kitchen Mac"', 'aria-label="Remove Kitchen Mac"', "Add a passkey"]) expect(html).toContain(text);
    expect(usedLine(key, Date.parse("2026-12-21T00:00:00Z"))).toBe("Added Dec 1 · Never used");
  });

  it("covers loading, failing, empty, and places that can't make one", () => {
    expect(draw({ list: null })).toContain("Loading…");
    expect(draw({ list: null, error: "Can't reach your Bubble AI." })).toContain("Try again");
    expect(draw({ list: { available: true, passkeys: [] } })).toContain("No passkeys yet");
    const off = draw({ list: { available: false, reason: "Passkeys need a secure (https) address.", passkeys: [key] } });
    expect(off).toContain("Passkeys need a secure (https) address.");
    expect(off).toContain("Remove Kitchen Mac");
    expect(off).not.toContain("Add a passkey");
    expect(draw({ here: false })).toContain("This window can&#x27;t make passkeys.");
  });
});
