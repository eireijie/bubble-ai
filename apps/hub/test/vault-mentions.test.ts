import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { WispClient } from "@bubble-ai/sdk";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";

let dir: string;
let close: () => Promise<void>;
let hub: Hub;
let owner: WispClient;
let scout: WispClient;
let helper: WispClient;
let other: WispClient;
let scoutId: string;

const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status: number }) => e.status);

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-mentions-"));
  const built = await buildHub({ dataDir: dir, setupCode: false });
  hub = built.hub;
  hub.autoMemory.stop(); // the daily tidy links notes by itself, and on a slow computer that's before these tests look
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  const url = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();
  const setup = await (await fetch(url + "/api/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "me@example.com", name: "Me", password: "password123", features: "everything" }) })).json();
  owner = new WispClient({ url, token: setup.token });
  const as = async (handle: string) => {
    const a = await owner.request("POST", "/api/agents", { handle, name: handle, harness: "codex" });
    const { token } = await owner.request("POST", `/api/agents/${a.id}/token`);
    return { id: a.id as string, client: new WispClient({ url, token }) };
  };
  const s = await as("scout");
  scoutId = s.id;
  scout = s.client;
  helper = (await as("helper")).client;
  other = (await as("other")).client;

  await owner.writeNote("shared/topics/cloudflare-pages.md", "# Cloudflare Pages\nWhere the site is hosted.\n");
  await owner.writeNote("shared/deploy.md", "# Deploy\nShip to [[Cloudflare Pages]] after review.\n");
  await owner.writeNote("shared/costs.md", "# Costs\nWe pay nothing for `cloudflare pages`, and cloudflare pages is free.\n");
  await owner.writeNote(`agents/${scoutId}/private.md`, "# Private\nSee [[cloudflare-pages]]. Also cloudflare pages.\n");
  await owner.writeNote(`agents/${scoutId}/plain.md`, "# Plain\nCloudflare Pages, privately.\n");
});

afterAll(async () => {
  await close();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe("GET /api/vault/mentions", () => {
  it("lists linked and unlinked mentions the caller can read", async () => {
    const r = await helper.request("GET", "/api/vault/mentions?path=shared/topics/cloudflare-pages.md");
    expect(r).toEqual({
      linked: [{ path: "shared/deploy.md", title: "Deploy", snippets: ["Ship to [[Cloudflare Pages]] after review."] }],
      unlinked: [{ path: "shared/costs.md", title: "Costs", snippets: ["We pay nothing for `cloudflare pages`, and cloudflare pages is free."] }],
    });
    const mine = await scout.request("GET", "/api/vault/mentions?path=shared/topics/cloudflare-pages");
    expect(mine.linked.map((l: { path: string }) => l.path)).toEqual(["shared/deploy.md", `agents/${scoutId}/private.md`].sort());
    expect(mine.unlinked.map((l: { path: string }) => l.path).sort()).toEqual([`agents/${scoutId}/plain.md`, "shared/costs.md"]);
  });

  it("needs read access to the note", async () => {
    expect(await status(helper.request("GET", `/api/vault/mentions?path=agents/${scoutId}/private.md`))).toBe(403);
    expect(await status(helper.request("GET", "/api/vault/mentions?path=shared/nope.md"))).toBe(404);
  });
});

describe("POST /api/vault/link-mention", () => {
  it("links the first unlinked mention, saved as the caller", async () => {
    const r = await helper.request("POST", "/api/vault/link-mention", { path: "shared/costs.md", target: "shared/topics/cloudflare-pages.md" });
    expect(r).toEqual({ ok: true, path: "shared/costs.md" });
    expect((await helper.readNote("shared/costs.md")).content).toBe("# Costs\nWe pay nothing for `cloudflare pages`, and [[cloudflare pages]] is free.\n");
    const [last] = await helper.request("GET", "/api/vault/history?path=shared/costs.md");
    expect(last).toMatchObject({ author: "@helper", message: 'Make "cloudflare pages" a link' });
    expect(await status(helper.request("POST", "/api/vault/link-mention", { path: "shared/costs.md", target: "shared/topics/cloudflare-pages.md" }))).toBe(409);
  });

  it("needs edit on the note and read on the target", async () => {
    expect(await status(helper.request("POST", "/api/vault/link-mention", { path: `agents/${scoutId}/plain.md`, target: "shared/topics/cloudflare-pages.md" }))).toBe(403);
    await owner.writeNote(`agents/${scoutId}/target.md`, "# Secret Plan\nhidden\n");
    await owner.writeNote("shared/mention-secret.md", "# M\nthe secret plan\n");
    expect(await status(helper.request("POST", "/api/vault/link-mention", { path: "shared/mention-secret.md", target: `agents/${scoutId}/target.md` }))).toBe(403);
  });
});

describe("GET /api/vault/handoffs", () => {
  it("lists handoffs newest first, who opened them, and which are waiting on the caller", async () => {
    const sent = await scout.request("POST", "/api/vault/handoff", { to: "@helper", title: "Pricing is ready", text: "Use the per-seat numbers for the deck. ".repeat(10) });
    const before = await helper.request("GET", "/api/vault/handoffs");
    expect(before).toHaveLength(1);
    expect(before[0]).toMatchObject({ path: sent.path, title: "Pricing is ready", from: "@scout", to: "@helper", readBy: [], forYou: true });
    expect(before[0].created).toMatch(/^\d{4}-\d\d-\d\d$/);
    expect(typeof before[0].updatedAt).toBe("number");
    expect(before[0].excerpt).toMatch(/^Use the per-seat numbers for the deck\. Use .*…$/);
    expect(before[0].excerpt.length).toBe(201);

    // the sender and the owner see it, but it isn't waiting on them; an agent it wasn't for can't see it
    expect((await scout.request("GET", "/api/vault/handoffs"))[0]).toMatchObject({ path: sent.path, forYou: false });
    expect((await owner.request("GET", "/api/vault/handoffs"))[0]).toMatchObject({ path: sent.path, forYou: false });
    expect(await other.request("GET", "/api/vault/handoffs")).toEqual([]);

    await helper.readNote(sent.path);
    expect((await helper.request("GET", "/api/vault/handoffs"))[0]).toMatchObject({ readBy: ["@helper"], forYou: false });

    const all = await scout.request("POST", "/api/vault/handoff", { to: "all agents", title: "Freeze on Friday", text: "No deploys." });
    const list = await other.request("GET", "/api/vault/handoffs");
    expect(list.map((h: { path: string }) => h.path)).toEqual([all.path]);
    expect(list[0]).toMatchObject({ to: "all agents", forYou: true, excerpt: "No deploys." });
    const newest = await helper.request("GET", "/api/vault/handoffs");
    expect(newest.map((h: { path: string }) => h.path)).toEqual([all.path, sent.path]);
  });
});
