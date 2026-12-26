import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { APPLE_APPS } from "@bubble-ai/core";
import { buildHub } from "../src/app.ts";

let dir: string;
let built: Awaited<ReturnType<typeof buildHub>>;
let headers: { authorization: string };
beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-icon-api-"));
  built = await buildHub({ dataDir: dir, setupCode: false });
  const res = await built.app.inject({ method: "POST", url: "/api/setup", payload: { email: "me@example.com", name: "Me", password: "password123", workspaceName: "Lab" } });
  headers = { authorization: `Bearer ${res.json().token}` };
});
afterAll(async () => { await built?.app.close(); await fs.rm(dir, { recursive: true, force: true }); });

describe("Marketplace Apple icons", () => {
  it.each(APPLE_APPS)("returns a PNG with 200 when %s has no Mac icon", async (name) => {
    const icon = vi.spyOn(built.hub.apple, "icon").mockResolvedValue(null);
    try {
      const res = await built.app.inject({ url: `/api/apple/icons/${name}.png`, headers });
      expect(res.statusCode).toBe(200);
      expect(res.headers["content-type"]).toBe("image/png");
      expect(res.headers["x-apple-icon-fallback"]).toBe("1");
      expect(res.headers["cache-control"]).toContain("no-store");
      expect(res.rawPayload.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
      expect(res.rawPayload.readUInt32BE(16)).toBe(1);
    } finally { icon.mockRestore(); }
  });

  it("also falls back when producing the icon throws", async () => {
    const icon = vi.spyOn(built.hub.apple, "icon").mockRejectedValue(new Error("No Mac available"));
    try {
      const res = await built.app.inject({ url: "/api/apple/icons/messages", headers });
      expect(res.statusCode).toBe(200);
      expect(res.headers["x-apple-icon-fallback"]).toBe("1");
    } finally { icon.mockRestore(); }
  });

  it("keeps real icons and rejects unknown app names", async () => {
    const png = Buffer.from("real icon");
    const icon = vi.spyOn(built.hub.apple, "icon").mockResolvedValue(png);
    try {
      const res = await built.app.inject({ url: "/api/apple/icons/calendar", headers });
      expect(res.statusCode).toBe(200);
      expect(res.headers["x-apple-icon-fallback"]).toBeUndefined();
      expect(res.rawPayload).toEqual(png);
      expect((await built.app.inject({ url: "/api/apple/icons/unknown", headers })).statusCode).toBe(404);
      expect(icon).toHaveBeenCalledTimes(1);
    } finally { icon.mockRestore(); }
  });
});
