import { api, ApiError } from "../../api.ts";
import { canSignInWithPasskey, signInWithPasskey } from "../../passkeys.ts";

/**
 * Forgot password: which way someone can show it's them from here. What each is worth is the hub's to
 * say (apps/hub/src/password-reset.ts); this only gets a code and opens "Choose a new password" with it.
 */

const bearer = (token: string) => ({ headers: { authorization: `Bearer ${token}` } });
const EMAIL = "wisp.lastEmail";

/** The email someone last signed in with in this browser or app, so only the password is left to know. */
export function lastEmail(): string {
  try {
    return localStorage.getItem(EMAIL) ?? "";
  } catch {
    return "";
  }
}
export function rememberEmail(email: string) {
  try {
    localStorage.setItem(EMAIL, email.trim());
  } catch {}
}

const open = (code: string) => (location.hash = `#/reset/${encodeURIComponent(code)}`);

/**
 * At the computer Bubble AI runs on, the desktop app asks right there. Signed in with a passkey here, that
 * does. Else the page with the other ways. Stays put when they said no to the app.
 */
export async function startReset(signedIn: boolean): Promise<void> {
  const here = await window.wispDesktop?.resetPassword?.().catch(() => null);
  if (here && "declined" in here) return;
  if (here) return void open(here.code);
  if (signedIn && (await canSignInWithPasskey())) {
    let token: string | null = null;
    try {
      token = await signInWithPasskey();
      open((await api<{ code: string }>("POST", "/api/auth/reset/mine", {}, bearer(token))).code);
      return;
    } catch {
      // no passkey of theirs here, or not now: the other ways are on the next page
    } finally {
      // it was only made for this
      if (token) await api("POST", "/api/auth/logout", {}, bearer(token)).catch(() => {});
    }
  }
  location.hash = "#/forgot";
}

/**
 * On the phone: say yes to choosing a new password. The hub wants a passkey used just now, so a sign-in
 * someone got hold of can't do it. The one made for this is given back once it has said yes.
 */
export async function approveReset(path: string, scan: string): Promise<void> {
  try {
    await api("POST", `${path}/approve`, { scan });
  } catch (err) {
    if (!(err instanceof ApiError && err.status === 403)) throw err;
    const token = await signInWithPasskey();
    try {
      await api("POST", `${path}/approve`, { scan }, bearer(token));
    } finally {
      await api("POST", "/api/auth/logout", {}, bearer(token)).catch(() => {});
    }
  }
}
