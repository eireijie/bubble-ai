import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ApiError } from "../../api.ts";
import { Approval, failure, placeOf, type ApprovalState } from "../SignInApprovalView.tsx";
import { RENEWALS, phoneUrl, spacedCode, startPhoneSignIn, timeLeft, type PhoneState } from "./logic.ts";
import { Choices, PasskeyOffer, PhoneSignIn } from "./parts.tsx";

vi.mock("../../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false, useAppearance: () => ({ resolvedMode: "dark", toggleMode: () => {} }) }));
vi.mock("../../components/MotionMark.tsx", () => ({ MotionMark: () => <i data-bubble /> }));

const none = () => {};
const link = (addresses = ["http://192.168.1.20:4747"]) => `wisp://signin?v=1&id=abc&s=SCAN123${addresses.map((a) => `&u=${encodeURIComponent(a)}`).join("")}`;

describe("the ways in", () => {
  const draw = (passkey: boolean, error: string | null = null) => renderToStaticMarkup(<Choices passkey={passkey} busy={false} error={error} onPasskey={none} onPhone={none} onPassword={none} onInvite={none} />);
  const order = (html: string) => [...html.matchAll(/Sign in with a passkey|Use my phone|Use my password|Join with an invite/g)].map((m) => m[0]);

  it("puts the passkey first where it can work", () => {
    expect(order(draw(true))).toEqual(["Sign in with a passkey", "Use my phone", "Use my password", "Join with an invite"]);
    expect(draw(true)).toContain("Welcome back");
  });

  it("puts the password first where it can't, with nothing about passkeys", () => {
    const html = draw(false);
    expect(order(html)).toEqual(["Use my password", "Use my phone", "Join with an invite"]);
    expect(html).not.toMatch(/passkey/i);
  });

  it("says why a passkey didn't sign in", () => {
    expect(draw(true, "No passkey was used. Try again.")).toContain('role="alert"');
  });

  it("offers a passkey with the device's own words and Not now", () => {
    const html = renderToStaticMarkup(<PasskeyOffer line="Use Touch ID on this Mac." busy={false} error={null} onAdd={none} onLater={none} />);
    for (const text of ["Skip the password next time", "Use Touch ID on this Mac.", "Add a passkey", "Not now"]) expect(html).toContain(text);
  });
});

describe("Use my phone", () => {
  it("opens this Bubble AI at an address the phone can reach, never just the new screen's secret", () => {
    expect(phoneUrl(link(), "abc")).toBe("http://192.168.1.20:4747/#/signin/abc/SCAN123");
    expect(phoneUrl(link(["https://bubble.example.com/", "http://10.0.0.2:4747"]), "abc")).toBe("https://bubble.example.com/#/signin/abc/SCAN123");
    expect(phoneUrl(link([]), "abc")).toBeNull();
    expect(phoneUrl(link(["javascript:alert(1)"]), "abc")).toBeNull();
    expect(phoneUrl("nonsense", "abc")).toBeNull();
  });

  it("writes the code in two halves and counts down", () => {
    expect(spacedCode("048213")).toBe("048 213");
    expect(timeLeft(300_000, 0)).toBe("5:00");
    expect(timeLeft(0, 5000)).toBe("0:00");
  });

  /** A screen waiting for a phone, with the hub's answers in order and time stepped by hand. */
  function waiting(answers: (object | Error)[], start: (n: number) => object | Error = (n) => ({ id: `id${n}`, secret: `SECRET${n}`, code: "482913", link: link(), expiresAt: new Date(300_000).toISOString() })) {
    const states: PhoneState[] = [];
    const calls: string[] = [];
    const tokens: string[] = [];
    let made = 0;
    let next: (() => void) | null = null;
    const clock = { now: 0 };
    const stop = startPhoneSignIn({
      api: (async (_m: string, path: string) => {
        calls.push(path);
        const answer = path === "/api/auth/device" ? start(++made) : (answers.shift() ?? { state: "waiting" });
        if (answer instanceof Error) throw answer;
        return answer;
      }) as never,
      show: (s) => states.push(s),
      signedIn: (t) => tokens.push(t),
      wait: (fn) => {
        next = fn;
        return () => (next = null);
      },
      now: () => clock.now,
    });
    const tick = async (times = 1) => {
      for (let i = 0; i < times; i++) {
        await new Promise((r) => setTimeout(r, 0));
        const run = next as (() => void) | null;
        next = null;
        run?.();
        await new Promise((r) => setTimeout(r, 0));
      }
    };
    return { states, calls, tokens, tick, stop, clock, last: () => states.at(-1)!, pending: () => next !== null };
  }

  it("shows a code, waits, and signs in once it's allowed", async () => {
    const w = waiting([{ state: "waiting" }, { state: "approved", token: "T" }]);
    await w.tick(3);
    expect(w.tokens).toEqual(["T"]);
    expect(w.states.map((s) => s.step)).toContain("code");
    expect(w.pending()).toBe(false);
    // the secret that collects the sign-in is never part of what's drawn
    expect(JSON.stringify(w.states)).not.toContain("SECRET");
  });

  it("says when the phone said no, and stops asking", async () => {
    const w = waiting([{ state: "denied" }]);
    await w.tick(2);
    expect(w.last()).toEqual({ step: "denied" });
    expect(w.pending()).toBe(false);
  });

  it("makes a new code when one runs out or the hub forgot it", async () => {
    const w = waiting([{ state: "expired" }, new ApiError("That sign-in has ended. Start again.", 404)]);
    await w.tick(4);
    expect(w.calls.filter((c) => c === "/api/auth/device")).toHaveLength(3);
    expect(w.last().step).toBe("code");
  });

  it("stops making codes for a page nobody is looking at", async () => {
    const w = waiting(Array.from({ length: 30 }, () => ({ state: "expired" })));
    await w.tick(20);
    expect(w.calls.filter((c) => c === "/api/auth/device")).toHaveLength(RENEWALS + 1);
    expect(w.last()).toEqual({ step: "expired" });
  });

  it("keeps trying while offline", async () => {
    const w = waiting([new TypeError("fetch failed"), { state: "waiting" }]);
    await w.tick(1);
    expect(w.last()).toMatchObject({ step: "code", offline: true });
    await w.tick(1);
    expect(w.last()).toMatchObject({ step: "code", offline: false });
  });

  it("repeats a refusal to start, and says when no phone can reach it", async () => {
    const busy = waiting([], () => new ApiError("Too many people are signing in right now. Try again in a few minutes.", 429));
    await busy.tick(1);
    expect(busy.last()).toEqual({ step: "failed", message: "Too many people are signing in right now. Try again in a few minutes." });
    const alone = waiting([], () => ({ id: "x", secret: "s", code: "1", link: link([]), expiresAt: new Date(0).toISOString() }));
    await alone.tick(1);
    expect(alone.last()).toEqual({ step: "unreachable" });
  });

  it("stops when the screen is left", async () => {
    const w = waiting([{ state: "approved", token: "T" }]);
    await w.tick(0);
    await new Promise((r) => setTimeout(r, 0));
    w.stop();
    await w.tick(3);
    expect(w.tokens).toEqual([]);
  });

  it("draws each ending plainly, with a way on", () => {
    const draw = (state: PhoneState) => renderToStaticMarkup(<PhoneSignIn state={state} qr={null} left="" onAgain={none} onBack={none} />);
    expect(draw({ step: "denied" })).toContain("Your phone said no.");
    expect(draw({ step: "expired" })).toContain("Show a new code");
    expect(draw({ step: "failed", message: "Can't reach your Bubble AI." })).toContain("Try again");
    expect(draw({ step: "unreachable" })).not.toContain("Try again");
    for (const state of [{ step: "starting" }, { step: "denied" }, { step: "unreachable" }] as PhoneState[]) expect(draw(state)).toContain("Other ways to sign in");
    const code = renderToStaticMarkup(<PhoneSignIn state={{ step: "code", url: "u", code: "482913", expiresAt: 0, offline: false }} qr="data:image/png;base64,AAAA" left="4:59" onAgain={none} onBack={none} />);
    expect(code).toContain("482 913");
    expect(code).toContain('alt="QR code to sign in with your phone"');
    expect(code).toContain("New code in 4:59");
  });
});

describe("on the phone", () => {
  const draw = (state: ApprovalState) => renderToStaticMarkup(<Approval state={state} onAllow={none} onSignIn={none} onRefuse={none} onRetry={none} onDone={none} />);

  it("names the browser and place, shows the code, and asks Allow or Don't allow", () => {
    const html = draw({ step: "asking", asking: { device: "Chrome on Mac", address: "192.168.1.30", code: "482913" }, busy: false, error: null });
    for (const text of ["Sign in this computer?", "Chrome on Mac", "192.168.1.30", "482 913", "Allow", "Don&#x27;t allow"]) expect(html).toContain(text);
    expect(placeOf("::ffff:127.0.0.1")).toBe("The computer Bubble AI runs on");
    expect(placeOf("100.64.0.3")).toBe("100.64.0.3");
  });

  it("says wrong, expired, used and turned-down codes in the Bubble AI's own words", () => {
    for (const message of ["That code isn't right.", "That code ran out.", "That code was already used.", "That code was already turned down."]) {
      const state = failure(new ApiError(message, 404));
      expect(state).toEqual({ step: "over", message, retry: false });
      expect(draw(state)).not.toContain("Try again");
    }
    expect(draw(failure(new TypeError("fetch failed")))).toContain("Try again");
  });

  it("asks about a password when that's what the screen wants, with a way on when the passkey isn't here", () => {
    const asking = { device: "Chrome on Windows", address: "192.168.1.24", code: "482913" };
    const reset = draw({ step: "asking", asking: { ...asking, reset: "passkey" }, busy: false, error: null });
    for (const text of ["Reset your password?", "Reset password", "That&#x27;s not me", "482 913"]) expect(reset).toContain(text);
    expect(reset).not.toContain("Only sign it in");
    expect(draw({ step: "asking", asking: { ...asking, reset: "passkey" }, busy: false, error: "No passkey was used. Try again." })).toContain("Only sign it in");
    const only = draw({ step: "asking", asking: { ...asking, reset: "signin" }, busy: false, error: null });
    for (const text of ["Sign in this computer?", "this only signs it in", "Allow"]) expect(only).toContain(text);
    expect(only).not.toContain("Reset password");
    expect(draw({ step: "allowed", reset: true })).toContain("Choose a new password on that computer.");
    expect(draw({ step: "refused", reset: true })).toContain("Your password is the same.");
  });

  it("says what happened after answering", () => {
    expect(draw({ step: "allowed" })).toContain("That computer is signing in.");
    expect(draw({ step: "refused" })).toContain("Nothing was signed in.");
  });
});
