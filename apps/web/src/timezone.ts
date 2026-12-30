import type { Me } from "./store.ts";
import { api } from "./api.ts";

const key = (userId: string) => `bubble.timezone-filled.${userId}`;

/**
 * "Tomorrow at 9" is only right when agents know the person's time zone. Sign-up sends it; anyone who
 * came another way (an older account, the phone) gets this device's, once: "Not set", picked later, stays.
 */
export async function fillTimezone(me: Me): Promise<Me["user"] | null> {
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (me.user.timezone || !timezone) return null;
  try {
    if (localStorage.getItem(key(me.user.id))) return null;
    localStorage.setItem(key(me.user.id), "1");
  } catch {
    return null; // nowhere to remember it was done
  }
  return api<Me["user"]>("PATCH", "/api/me", { timezone }).catch(() => {
    localStorage.removeItem(key(me.user.id));
    return null;
  });
}
