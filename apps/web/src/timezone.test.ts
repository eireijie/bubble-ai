import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "./api.ts";
import type { Me } from "./store.ts";
import { fillTimezone } from "./timezone.ts";

vi.mock("./api.ts", () => ({ api: vi.fn() }));
vi.mock("./store.ts", () => ({}));

const me = (timezone: string | null, id = "maya") => ({ user: { id, timezone } }) as unknown as Me;
const here = Intl.DateTimeFormat().resolvedOptions().timeZone;

beforeEach(() => {
  const kept = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
  vi.mocked(api).mockReset().mockResolvedValue({ id: "maya", timezone: here });
});
afterEach(() => vi.unstubAllGlobals());

it("sends this device's time zone when the person has none", async () => {
  expect(await fillTimezone(me(null))).toEqual({ id: "maya", timezone: here });
  expect(api).toHaveBeenCalledWith("PATCH", "/api/me", { timezone: here });
});

it("leaves one that's set alone", async () => {
  expect(await fillTimezone(me("Asia/Tokyo"))).toBeNull();
  expect(api).not.toHaveBeenCalled();
});

it("leaves \"Not set\" alone once it has filled it in, and asks for each account on its own", async () => {
  await fillTimezone(me(null));
  expect(await fillTimezone(me(null))).toBeNull();
  expect(api).toHaveBeenCalledTimes(1);
  await fillTimezone(me(null, "sam"));
  expect(api).toHaveBeenCalledTimes(2);
});

it("tries again next time when the hub didn't take it", async () => {
  vi.mocked(api).mockRejectedValueOnce(new Error("offline"));
  expect(await fillTimezone(me(null))).toBeNull();
  await fillTimezone(me(null));
  expect(api).toHaveBeenCalledTimes(2);
});
