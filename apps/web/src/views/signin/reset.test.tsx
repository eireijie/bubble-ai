import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("../../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false, useAppearance: () => ({ resolvedMode: "dark", toggleMode: () => {} }) }));
vi.mock("../../components/MotionMark.tsx", () => ({ MotionMark: () => <i data-bubble /> }));
const passkeys = { can: false, sign: async () => "FRESH" };
vi.mock("../../passkeys.ts", () => ({ canSignInWithPasskey: async () => passkeys.can, signInWithPasskey: () => passkeys.sign(), passkeyProblem: () => "No passkey was used. Try again." }));

const { approveReset, lastEmail, rememberEmail, startReset } = await import("./reset.ts");
const { AtTheComputer, NewPasswordForm } = await import("../ForgotPassword.tsx");
const { PhoneSignIn } = await import("./parts.tsx");
const { startPhoneSignIn } = await import("./logic.ts");
const { href, parseRoute } = await import("../../router.ts");

const none = () => {};
/** what was asked of the hub: path, body, sign-in used */
let asked: [string, unknown, string | null][] = [];
let answers: Record<string, () => { status: number; data: unknown }> = {};
let kept: Record<string, string> = {};
beforeEach(() => {
  asked = [];
  answers = {};
  kept = { "wisp.token": "MINE" };
  passkeys.can = false;
  passkeys.sign = async () => "FRESH";
  vi.stubGlobal("location", { hash: "#/", origin: "http://x" });
  vi.stubGlobal("window", {});
  vi.stubGlobal("localStorage", { getItem: (k: string) => kept[k] ?? null, setItem: (k: string, v: string) => void (kept[k] = v), removeItem: (k: string) => void delete kept[k] });
  vi.stubGlobal("fetch", async (path: string, init: { headers: Record<string, string>; body?: string }) => {
    asked.push([path, init.body ? JSON.parse(init.body) : undefined, init.headers.authorization?.slice(7) ?? null]);
    const a = answers[path]?.() ?? { status: 200, data: {} };
    return { ok: a.status < 400, status: a.status, statusText: "", text: async () => JSON.stringify(a.data) };
  });
});
afterEach(() => vi.unstubAllGlobals());
const desktop = (resetPassword: () => Promise<unknown>) => vi.stubGlobal("window", { wispDesktop: { resetPassword } });

describe("Forgot password?", () => {
  it("on the server's own computer goes straight to a new password once the app says it's them", async () => {
    desktop(async () => ({ code: "ab/12" }));
    await startReset(false);
    expect(location.hash).toBe("#/reset/ab%2F12");
    expect(parseRoute(location.hash)).toEqual({ view: "reset", code: "ab/12" });
  });

  it("stays put on a no, and shows the other ways anywhere else", async () => {
    desktop(async () => ({ declined: true }));
    await startReset(false);
    expect(location.hash).toBe("#/");
    for (const way of [async () => null, async () => Promise.reject(new Error("older app"))]) {
      desktop(way);
      await startReset(false);
      expect(location.hash).toBe("#/forgot");
      location.hash = "#/";
    }
  });

  it("signed in with a passkey here, that passkey does it", async () => {
    passkeys.can = true;
    answers["/api/auth/reset/mine"] = () => ({ status: 200, data: { code: "CODE" } });
    await startReset(true);
    // the sign-in made for it goes again
    expect(asked).toEqual([["/api/auth/reset/mine", {}, "FRESH"], ["/api/auth/logout", {}, "FRESH"]]);
    expect(location.hash).toBe("#/reset/CODE");
  });

  it("isn't stuck when the passkey here is somebody else's, or the hub won't take it", async () => {
    passkeys.can = true;
    passkeys.sign = async () => Promise.reject(new Error("closed"));
    await startReset(true);
    expect(location.hash).toBe("#/forgot");
    location.hash = "#/settings";
    passkeys.sign = async () => "FRESH";
    answers["/api/auth/reset/mine"] = () => ({ status: 403, data: { error: "Use your passkey first." } });
    await startReset(true);
    expect(location.hash).toBe("#/forgot");
    expect(asked.at(-1)).toEqual(["/api/auth/logout", {}, "FRESH"]);
  });

  it("remembers the email, never the password", () => {
    rememberEmail(" alex@example.com ");
    expect(lastEmail()).toBe("alex@example.com");
    expect(Object.keys(kept)).toEqual(["wisp.token", "wisp.lastEmail"]);
  });
});

describe("the phone's yes", () => {
  it("uses its passkey when the hub asks, and gives that sign-in back", async () => {
    let first = true;
    answers["/p/approve"] = () => (first ? ((first = false), { status: 403, data: { error: "Use your passkey first." } }) : { status: 200, data: { ok: true } });
    await approveReset("/p", "SCAN");
    expect(asked).toEqual([["/p/approve", { scan: "SCAN" }, "MINE"], ["/p/approve", { scan: "SCAN" }, "FRESH"], ["/api/auth/logout", {}, "FRESH"]]);
    expect(kept["wisp.token"]).toBe("MINE");
  });

  it("doesn't ask for a passkey when the code itself is no good", async () => {
    answers["/p/approve"] = () => ({ status: 404, data: { error: "That code ran out." } });
    await expect(approveReset("/p", "SCAN")).rejects.toThrow("That code ran out.");
    expect(asked).toHaveLength(1);
  });

  it("the waiting screen gets a code to go on with, or is just signed in", async () => {
    const run = async (answer: object) => {
      const got: string[] = [];
      const bodies: unknown[] = [];
      const steps: (() => void)[] = [];
      const api = async (_m: string, path: string, body?: unknown) => (path === "/api/auth/device" ? (bodies.push(body), { id: "a", secret: "s", code: "482913", link: "wisp://signin?s=S&u=http%3A%2F%2F10.0.0.2", expiresAt: new Date(Date.now() + 9e5).toISOString() }) : answer);
      const stop = startPhoneSignIn({ api: api as never, show: none, signedIn: (t) => got.push(`in ${t}`), onReset: (c) => got.push(`code ${c}`), wait: (fn) => (steps.push(fn), none) });
      await new Promise((r) => setTimeout(r, 5));
      steps[0]();
      await new Promise((r) => setTimeout(r, 5));
      stop();
      return [bodies[0], got];
    };
    expect(await run({ state: "approved", reset: "C" })).toEqual([{ for: "reset" }, ["code C"]]);
    expect(await run({ state: "approved", token: "T" })).toEqual([{ for: "reset" }, ["in T"]]);
  });
});

describe("the pages", () => {
  const one = [{ id: "u1", name: "Alex Kim", email: "alex@example.com" }];
  const form = (people: typeof one, picked: string | null, password: string) => renderToStaticMarkup(<NewPasswordForm people={people} picked={picked} onPick={none} password={password} onPassword={none} busy={false} error={null} onSave={none} />);

  it("shows whose password it is, and saves only one that's long enough", () => {
    const html = form(one, "u1", "short");
    for (const text of ["Choose a new password", "Alex Kim", "alex@example.com", "Too short", "Signs you out everywhere else."]) expect(html).toContain(text);
    expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled=""/);
    expect(form(one, "u1", "long-enough-1")).not.toMatch(/type="submit"[^>]*disabled=""/);
  });

  it("asks whose when there are two owners", () => {
    const two = [...one, { id: "u2", name: "Sam", email: "sam@example.com" }];
    expect(form(two, null, "long-enough-1")).toMatch(/type="submit"[^>]*disabled=""/);
    expect(form(two, "u2", "long-enough-1")).toMatch(/aria-checked="true"[^>]*>(?:(?!<button).)*Sam/);
  });

  it("offers the other computer when there's no phone, and a command where it has no screen", () => {
    const phone = renderToStaticMarkup(<PhoneSignIn state={{ step: "code", url: "u", code: "482913", expiresAt: 0, offline: false }} qr={null} left="4:59" onAgain={none} onBack={none} backTo="Back to sign in" onOther={none} />);
    for (const text of ["Reset with your phone", "signed in.", "No signed-in phone?", "Back to sign in"]) expect(phone).toContain(text);
    const there = renderToStaticMarkup(<AtTheComputer onBack={none} />);
    for (const text of ["Use the computer Bubble runs on", "Forgot password?", "bubble-ai reset-password", 'aria-label="Code"']) expect(there).toContain(text);
  });

  it("keeps its own addresses", () => {
    expect(parseRoute("#/reset")).toEqual({ view: "forgot" });
    for (const r of [{ view: "forgot" }, { view: "reset", code: "a b" }] as const) expect(parseRoute(href(r))).toEqual(r);
  });
});
