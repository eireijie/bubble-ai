import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 30_000 });
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { WispClient } from "@bubble-ai/sdk";
import { createWispMcp } from "@bubble-ai/mcp/src/server.ts";
import { buildHub } from "../src/app.ts";
import { createOrganization } from "../src/api-orgs.ts";
import { makeRoom } from "./room.ts";
import type { Hub } from "../src/hub.ts";

/**
 * Cross-workspace agent grants, end to end with real tokens: an owner of both workspaces lets an
 * agent into another one to read (its chats and shared notes) or edit (post there, write shared
 * notes). The agent names the workspace on each request; without a grant, with the wrong one, or
 * after it's taken back, the same token is refused. Its own workspace works as before.
 */

let dir: string;
let hub: Hub;
let close: () => Promise<void>;
let url: string;
let owner: WispClient; // owns Home and Shop
let ownerShop: WispClient; // the same person, signed in to Shop
let member: WispClient; // a member of Home, not an owner
let me: string;
let home: string; // the agent's own workspace
let shop: string; // the one it's let into
let other: string; // one it never gets a grant for
let scout: { id: string; api: WispClient }; // the granted agent
let quiet: { id: string; api: WispClient }; // an agent with no grant
let shopGeneral: string;
let shopPrivate: string;
let homeGeneral: string;

const code = async (p: Promise<unknown>) => p.then(() => 200, (e: { status?: number }) => e.status ?? -1);
const login = async (email: string) => new WispClient({ url, token: (await (await fetch(url + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: "password123" }) })).json()).token });
const agentWithToken = async (handle: string) => {
  const a = await owner.request("POST", "/api/agents", { handle, name: handle[0].toUpperCase() + handle.slice(1), harness: "custom", greet: "later" });
  return { id: a.id as string, api: new WispClient({ url, token: (await owner.request("POST", `/api/agents/${a.id}/token`)).token }) };
};

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-step1-grants-"));
  const built = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
  hub = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  url = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();
  const setup = await (await fetch(url + "/api/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "me@example.com", name: "Me", password: "password123", features: "everything" }) })).json();
  owner = new WispClient({ url, token: setup.token });
  home = hub.store.firstWorkspace()!.id;
  me = hub.store.members(home)[0].id;
  await owner.request("POST", "/api/members", { email: "m@example.com", name: "Mem", password: "password123", role: "member" });
  member = await login("m@example.com");
  const user = hub.store.user(me)!;
  shop = (await createOrganization(hub, user, "Shop")).id;
  other = (await createOrganization(hub, user, "Other")).id;
  ownerShop = new WispClient({ url, token: (await (await login("me@example.com")).request("POST", `/api/orgs/${shop}/switch`)).token });
  homeGeneral = makeRoom(hub, { workspaceId: home, userId: me }, { name: "general" }).data.id;
  shopGeneral = makeRoom(hub, { workspaceId: shop, userId: me }, { name: "orders" }).data.id;
  shopPrivate = makeRoom(hub, { workspaceId: shop, userId: me }, { name: "payroll", private: true }).data.id;
  makeRoom(hub, { workspaceId: other, userId: me }, { name: "secret-plans" });
  hub.store.insertMessage({ channelId: shopGeneral, author: { kind: "user", id: me }, body: "Order 42 ships Friday" });
  await ownerShop.writeNote("shared/Suppliers.md", "# Suppliers\n\nFlour from Millers.\n");
  await ownerShop.writeNote("people/private-notes.md", "not for visitors");
  scout = await agentWithToken("scout");
  quiet = await agentWithToken("quiet");
});

afterAll(async () => {
  await close();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** Scout, working in `ws`. */
const scoutIn = (ws: string) => scout.api.inWorkspace(ws);

describe("before any grant", () => {
  it("keeps every workspace closed to the agent, and its own one open", async () => {
    expect(await code(scoutIn(shop).channels())).toBe(403);
    expect(await code(scoutIn(shop).readNote("shared/Suppliers.md"))).toBe(403);
    expect(await code(scoutIn(shop).search("Flour"))).toBe(403);
    expect(await code(scoutIn(shop).send(shopGeneral, "hi"))).toBe(403);
    expect(await scout.api.otherWorkspaces()).toEqual([]);
    // home, as always
    expect((await scout.api.channels()).map((c) => c.id)).toContain(homeGeneral);
    // naming its own workspace is the same as naming none
    expect((await scoutIn(home).channels()).map((c) => c.id)).toContain(homeGeneral);
  });
});

describe("a read grant", () => {
  it("can only be made by an owner of both workspaces", async () => {
    expect(await code(member.request("POST", `/api/agents/${scout.id}/grants`, { workspaceId: shop, access: "read" }))).toBe(403);
    expect(hub.store.agentGrants(shop)).toEqual([]);
    expect(await owner.request("POST", `/api/agents/${scout.id}/grants`, { workspaceId: shop, access: "read" })).toMatchObject({ access: "read", workspaceName: "Shop" });
    expect(await scout.api.otherWorkspaces()).toEqual([{ id: shop, name: "Shop", access: "read" }]);
  });

  it("reads the other workspace's chats and shared notes, nothing private", async () => {
    const chans = await scoutIn(shop).channels();
    expect(chans.map((c) => c.id)).toEqual([shopGeneral]);
    expect(chans.map((c) => c.id)).not.toContain(shopPrivate);
    const { messages } = await scoutIn(shop).messages(shopGeneral);
    expect(messages.map((m) => m.body)).toContain("Order 42 ships Friday");
    expect(await code(scoutIn(shop).messages(shopPrivate))).toBe(404);
    expect((await scoutIn(shop).readNote("shared/Suppliers.md")).content).toContain("Flour from Millers");
    expect((await scoutIn(shop).search("Flour")).map((h) => h.path)).toEqual(["shared/Suppliers.md"]);
    expect(await code(scoutIn(shop).readNote("people/private-notes.md"))).toBe(403);
    expect((await scoutIn(shop).request("GET", "/api/vault/notes")).map((n: { path: string }) => n.path).every((p: string) => p.startsWith("shared/"))).toBe(true);
    // the other workspace's own agents' notes are not shared/
    expect(await code(scoutIn(shop).readNote(`agents/${scout.id}/SOUL.md`))).toBe(403);
  });

  it("doesn't reach a private note by another spelling, or by a link to it in shared/", async () => {
    for (const p of ["People/Private-Notes.md", "shared/../people/private-notes.md", "\u017fhared/../people/private-notes.md", "people\u200d/private-notes.md"]) expect(await code(scoutIn(shop).readNote(p)), p).not.toBe(200);
    if (process.platform === "win32") return; // making a link takes special rights there
    const link = path.join(hub.vault(shop).root, "shared", "Prices.md");
    await fs.symlink(path.join("..", "people", "private-notes.md"), link);
    try {
      expect(await code(scoutIn(shop).readNote("shared/Prices.md"))).toBe(403);
    } finally {
      await fs.rm(link);
    }
  });

  it("can't post, write, or reach anything else there", async () => {
    expect(await code(scoutIn(shop).send(shopGeneral, "hello from home"))).toBe(403);
    expect(await code(scoutIn(shop).writeNote("shared/Suppliers.md", "changed"))).toBe(403);
    expect(await code(scoutIn(shop).appendNote("shared/Suppliers.md", "more"))).toBe(403);
    for (const [method, route] of [
      ["GET", "/api/agents"],
      ["GET", "/api/nodes"],
      ["GET", "/api/computers"],
      ["GET", "/api/me"],
      ["GET", "/api/tasks"],
      ["POST", "/api/agents/spawn"],
      ["GET", "/api/vault/notes?as=user:" + me],
    ] as const)
      expect(await code(scoutIn(shop).request(method, route, method === "POST" ? { name: "x" } : undefined)), `${method} ${route}`).toBe(403);
    expect(hub.store.messages(shopGeneral, {}).map((m) => m.body)).not.toContain("hello from home");
  });

  it("doesn't reach a workspace it has no grant for, and an ungranted agent reaches none", async () => {
    expect(await code(scoutIn(other).channels())).toBe(403);
    expect(await code(scoutIn("ws_nope").channels())).toBe(403);
    expect(await code(quiet.api.inWorkspace(shop).channels())).toBe(403);
    expect(await code(quiet.api.inWorkspace(shop).readNote("shared/Suppliers.md"))).toBe(403);
  });

  it("is never something a person's session can use", async () => {
    expect(await code(owner.request("GET", "/api/channels", undefined, { "x-bubble-workspace": shop }))).toBe(403);
  });
});

describe("an edit grant", () => {
  it("posts in the other workspace's channels without joining them or waking anyone", async () => {
    await owner.request("POST", `/api/agents/${scout.id}/grants`, { workspaceId: shop, access: "edit" });
    const runsBefore = (hub.store.db.prepare("SELECT COUNT(*) AS n FROM runs").get() as { n: number }).n;
    const posted = await scoutIn(shop).send(shopGeneral, "Supplier confirmed for Friday");
    expect(posted).toMatchObject({ channelId: shopGeneral, author: { kind: "agent", id: scout.id } });
    expect(hub.store.isMember(shopGeneral, { kind: "agent", id: scout.id })).toBe(false);
    expect((hub.store.db.prepare("SELECT COUNT(*) AS n FROM runs").get() as { n: number }).n).toBe(runsBefore);
    // people there see who it is and where it's from
    expect(await ownerShop.request("GET", "/api/workspace/agent-grants")).toEqual([expect.objectContaining({ agentId: scout.id, name: "Scout", fromWorkspace: { id: home, name: hub.store.workspace(home)!.name }, access: "edit" })]);
    // still not a private channel
    expect(await code(scoutIn(shop).send(shopPrivate, "x"))).toBe(404);
  });

  it("writes shared notes, but nothing outside shared/", async () => {
    expect((await scoutIn(shop).writeNote("shared/Deliveries.md", "# Deliveries\n\nFriday 9am.\n")).path).toBe("shared/Deliveries.md");
    expect((await ownerShop.readNote("shared/Deliveries.md")).content).toContain("Friday 9am.");
    await scoutIn(shop).appendNote("shared/Deliveries.md", "Saturday too.");
    expect((await ownerShop.readNote("shared/Deliveries.md")).content).toContain("Saturday too.");
    expect(await code(scoutIn(shop).writeNote("people/private-notes.md", "x"))).toBe(403);
    expect(await code(scoutIn(shop).writeNote(`agents/${scout.id}/x.md`, "x"))).toBe(403);
    // and the home vault didn't get it
    expect(await code(owner.readNote("shared/Deliveries.md"))).toBe(404);
  });

  it("keeps what it read there apart from a note by the same name at home", async () => {
    const p = "shared/Hours.md";
    await owner.writeNote(p, "# Hours\n\nHome opens at 8.\n");
    await ownerShop.writeNote(p, "# Hours\n\nThe shop opens at 10.\n");
    await scoutIn(shop).readNote(p);
    await scout.api.readNote(p);
    // nobody changed either one, so both are saved
    expect(await code(scoutIn(shop).writeNote(p, "# Hours\n\nThe shop opens at 11.\n"))).toBe(200);
    expect(await code(scout.api.writeNote(p, "# Hours\n\nHome opens at 9.\n"))).toBe(200);
    // a real change is still noticed, whatever it read at home since
    await ownerShop.writeNote(p, "# Hours\n\nThe shop is closed on Sunday.\n");
    await scout.api.readNote(p);
    expect(await code(scoutIn(shop).writeNote(p, "# Hours\n\nThe shop opens at 12.\n"))).toBe(409);
    expect((await ownerShop.readNote(p)).content).toContain("closed on Sunday");
  });

  it("still only covers that workspace", async () => {
    expect(await code(scoutIn(other).send(shopGeneral, "x"))).toBe(403);
    expect(await code(quiet.api.inWorkspace(shop).send(shopGeneral, "x"))).toBe(403);
  });

  it("can be turned back down to read, which stops posting at once", async () => {
    await owner.request("POST", `/api/agents/${scout.id}/grants`, { workspaceId: shop, access: "read" });
    expect(await code(scoutIn(shop).send(shopGeneral, "x"))).toBe(403);
    expect(await code(scoutIn(shop).writeNote("shared/Deliveries.md", "x"))).toBe(403);
    expect((await scoutIn(shop).readNote("shared/Deliveries.md")).content).toContain("Friday");
  });
});

describe("taking a grant back", () => {
  it("stops the same token on its very next request, from either side", async () => {
    await owner.request("POST", `/api/agents/${scout.id}/grants`, { workspaceId: shop, access: "edit" });
    const there = scoutIn(shop);
    expect(await code(there.channels())).toBe(200);
    // the other workspace's owner takes it back
    await ownerShop.request("DELETE", `/api/agents/${scout.id}/grants/${shop}`);
    expect(await code(there.channels())).toBe(403);
    expect(await code(there.readNote("shared/Suppliers.md"))).toBe(403);
    expect(await code(there.send(shopGeneral, "after revoke"))).toBe(403);
    expect(await scout.api.otherWorkspaces()).toEqual([]);
    // and the agent's own workspace's owner can too
    await owner.request("POST", `/api/agents/${scout.id}/grants`, { workspaceId: shop, access: "read" });
    expect(await code(there.channels())).toBe(200);
    await owner.request("DELETE", `/api/agents/${scout.id}/grants/${shop}`);
    expect(await code(there.channels())).toBe(403);
  });

  it("stops a save it has already asked for", async () => {
    await owner.request("POST", `/api/agents/${scout.id}/grants`, { workspaceId: shop, access: "edit" });
    const vault = hub.vault(shop);
    for (const [now, level] of [["taken back", null], ["turned down to read", "read"]] as const) {
      await owner.request("POST", `/api/agents/${scout.id}/grants`, { workspaceId: shop, access: "edit" });
      const read = vault.read.bind(vault);
      const spy = vi.spyOn(vault, "read").mockImplementationOnce(async (at) => {
        if (level) await owner.request("POST", `/api/agents/${scout.id}/grants`, { workspaceId: shop, access: level });
        else await ownerShop.request("DELETE", `/api/agents/${scout.id}/grants/${shop}`);
        return read(at);
      });
      expect(await code(scoutIn(shop).writeNote("shared/Too late.md", "# Too late\n\nWaffles.\n")), now).toBe(403);
      expect(spy, now).toHaveBeenCalled();
      spy.mockRestore();
      expect(vault.has("shared/Too late.md"), now).toBe(false);
    }
    await owner.request("DELETE", `/api/agents/${scout.id}/grants/${shop}`);
  });

  it("keeps who wrote the visitor's old messages, without letting it back in", async () => {
    const homeName = hub.store.workspace(home)!.name;
    const told = vi.spyOn(hub, "broadcast");
    await owner.request("POST", `/api/agents/${scout.id}/grants`, { workspaceId: shop, access: "edit" });
    // both sides hear that who's visiting changed, so an open Shop reloads its names
    expect(told.mock.calls.filter(([, e]) => (e as { type: string }).type === "grants_changed").map(([w]) => w).sort()).toEqual([home, shop].sort());
    const posted = await scoutIn(shop).send(shopGeneral, "Before the grant went");
    told.mockClear();
    await ownerShop.request("DELETE", `/api/agents/${scout.id}/grants/${shop}`);
    expect(told.mock.calls.filter(([, e]) => (e as { type: string }).type === "grants_changed").map(([w]) => w).sort()).toEqual([home, shop].sort());
    told.mockRestore();
    // no longer let in, and not one of Shop's agents
    expect(await ownerShop.request("GET", "/api/workspace/agent-grants")).toEqual([]);
    expect((await ownerShop.request("GET", "/api/agents")).map((a: { id: string }) => a.id)).not.toContain(scout.id);
    // its message is still there, and still says who wrote it and where it's from
    expect(hub.store.message(posted.id)!.author).toEqual({ kind: "agent", id: scout.id });
    expect(await ownerShop.request("GET", "/api/workspace/visitor-names")).toEqual([{ agentId: scout.id, name: "Scout", handle: "scout", appearance: null, fromWorkspace: { id: home, name: homeName } }]);
    // the name lets it do nothing
    expect(await code(scoutIn(shop).channels())).toBe(403);
    // only people read names; Home (which it never visited) has none; agents can't ask
    expect(await owner.request("GET", "/api/workspace/visitor-names")).toEqual([]);
    expect(await code(scout.api.request("GET", "/api/workspace/visitor-names"))).toBe(403);
  });

  it("is refused to someone who owns neither side", async () => {
    await owner.request("POST", `/api/agents/${scout.id}/grants`, { workspaceId: shop, access: "read" });
    expect(await code(member.request("DELETE", `/api/agents/${scout.id}/grants/${shop}`))).toBe(403);
    expect(await code(scoutIn(shop).channels())).toBe(200);
    await owner.request("DELETE", `/api/agents/${scout.id}/grants/${shop}`);
  });
});

describe("closed notes, with an agent let in", () => {
  const rule = (path: string, subject: object, level: string) => ownerShop.request("PUT", "/api/access", { path, subject, level });
  const agents = { kind: "all_agents" };
  let clerk: { id: string; api: WispClient }; // Shop's own agent, with the visitor's handle

  beforeAll(async () => {
    const a = await ownerShop.request("POST", "/api/agents", { handle: "scout", name: "Clerk", harness: "custom", greet: "later" });
    clerk = { id: a.id, api: new WispClient({ url, token: (await ownerShop.request("POST", `/api/agents/${a.id}/token`)).token }) };
  });

  it("names no note in shared/ that a visitor couldn't open, also when none is let in yet", async () => {
    const about = (title: string, more: string) => `# ${title}\n\nThe harbour contract with Northwind needs signing by the quarterly review${more}.\n`;
    await ownerShop.writeNote("deals/Harbour contract.md", about("Harbour contract", ""));
    for (const who of [agents, { kind: "guests" }]) await rule("deals", who, "read");
    await ownerShop.writeNote("shared/Quarterly review.md", "# Quarterly review\n\nHeld in March.\n");
    expect(hub.store.agentGrants(shop)).toEqual([]);
    await clerk.api.writeNote("shared/Dock errands.md", about("Dock errands", ", so ring the lawyers about it tomorrow morning"));
    const [line] = (await ownerShop.readNote("shared/Dock errands.md")).content.match(/^Related: .*$/m) ?? [];
    expect(line).toContain("[[Quarterly review]]");
    expect(line).not.toContain("Harbour contract");
  });

  it("goes by who the visitor is, not by its handle, when it makes a note under a used name", async () => {
    await owner.request("POST", `/api/agents/${scout.id}/grants`, { workspaceId: shop, access: "edit" });
    await rule("shared/board", agents, "none");
    await ownerShop.writeNote("shared/board/Plan.md", "# Plan\n\nThe first one.\n");
    await rule("shared/board/Plan.md", agents, "edit");
    await rule("shared/board/Plan.md", { kind: "agent", id: clerk.id }, "edit");
    await ownerShop.request("DELETE", "/api/vault/note?path=" + encodeURIComponent("shared/board/Plan.md"));
    // what lets the visitor make it stays, or it couldn't go on with its own note
    await scoutIn(shop).writeNote("shared/board/Plan.md", "# Plan\n\nAnother one.\n");
    await scoutIn(shop).appendNote("shared/board/Plan.md", "And more.");
    expect((await scoutIn(shop).readNote("shared/board/Plan.md")).content).toContain("And more.");
    await owner.request("DELETE", `/api/agents/${scout.id}/grants/${shop}`);
  });

  describe("closed to members and moved into shared/", () => {
    const members = { kind: "members" };
    const move = (from: string, to: string, folder = false) => ownerShop.request("POST", "/api/vault/move", { from, to, folder });
    const get = (route: string) => code(scoutIn(shop).request("GET", route));
    /** Nothing a visitor may ask for gives it the note, or its name. */
    const hidden = async (p: string, words: string) => {
      const q = encodeURIComponent(p);
      expect(await get(`/api/vault/note?path=${q}`), `read ${p}`).toBe(403);
      expect(await get(`/api/vault/note?path=${encodeURIComponent(p.toUpperCase().replace(/\.MD$/, ".md"))}`), `read ${p} in capitals`).toBe(403);
      expect((await scoutIn(shop).request("GET", "/api/vault/notes")).map((n: { path: string }) => n.path)).not.toContain(p);
      expect((await scoutIn(shop).search(words)).map((h) => h.path)).not.toContain(p);
      expect(await code(scoutIn(shop).writeNote(p, "changed")), `write ${p}`).toBe(403);
      expect(await code(scoutIn(shop).appendNote(p, "more")), `add to ${p}`).toBe(403);
      for (const route of ["history", "blame", "mentions", "at"]) expect(await get(`/api/vault/${route}?path=${q}&rev=HEAD`), route).toBe(403);
      for (const route of ["/api/vault/graph", "/api/vault/changes", `/api/vault/resolve?target=${q}`, `/api/access?path=${q}`]) expect(await get(route), route).toBe(403);
      // the workspace's own agents still can
      expect((await clerk.api.readNote(p)).content).toContain(words);
    };

    beforeAll(async () => {
      await owner.request("POST", `/api/agents/${scout.id}/grants`, { workspaceId: shop, access: "edit" });
    });
    afterAll(async () => {
      await owner.request("DELETE", `/api/agents/${scout.id}/grants/${shop}`);
    });

    it("stays hidden from a visitor there, by every name it gets, until it's open to members", async () => {
      await ownerShop.writeNote("plans/Wages.md", "# Wages\n\nThe bakers get a zephyrine raise.\n");
      await rule("plans/Wages.md", members, "none");
      await rule("plans/Wages.md", agents, "edit");
      await move("plans/Wages.md", "shared/Wages.md");
      await hidden("shared/Wages.md", "zephyrine");
      await move("shared/Wages.md", "shared/Pay.md");
      await hidden("shared/Pay.md", "zephyrine");
      await move("shared/Pay.md", "shared/money/Pay.md");
      await hidden("shared/money/Pay.md", "zephyrine");
      // out and in again
      await move("shared/money/Pay.md", "plans/Pay.md");
      await rule("plans/Pay.md", agents, "edit");
      await move("plans/Pay.md", "shared/Wages.md");
      await hidden("shared/Wages.md", "zephyrine");
      await rule("shared/Wages.md", members, "read");
      expect((await scoutIn(shop).readNote("shared/Wages.md")).content).toContain("zephyrine");
    });

    it("stays hidden when the folder it's in moves there", async () => {
      await ownerShop.writeNote("talks/Merger.md", "# Merger\n\nWith the quixotic mill.\n");
      await ownerShop.writeNote("talks/Rivals.md", "# Rivals\n\nThe borogove bakery.\n");
      await rule("talks", members, "none");
      await rule("talks", agents, "read");
      await rule("talks/Rivals.md", agents, "edit");
      // as the app does it: what's set on the folder first, then note by note
      await rule("shared/talks", members, "none");
      await rule("shared/talks", agents, "read");
      for (const n of ["Merger.md", "Rivals.md"]) await move(`talks/${n}`, `shared/talks/${n}`, true);
      await hidden("shared/talks/Merger.md", "quixotic");
      await hidden("shared/talks/Rivals.md", "borogove");
    });

    it("isn't named by a note next to it that the visitor can open", async () => {
      await ownerShop.writeNote("plans/Layoffs.md", "# Layoffs\n\nSee [[Rota]].\n");
      await rule("plans/Layoffs.md", members, "none");
      await rule("plans/Layoffs.md", agents, "read");
      await ownerShop.writeNote("shared/Rota.md", "# Rota\n\nWho works when.\n");
      await move("plans/Layoffs.md", "shared/Layoffs.md");
      expect((await clerk.api.request("GET", "/api/vault/note?path=shared/Rota.md")).backlinks).toEqual(["shared/Layoffs.md"]);
      expect((await scoutIn(shop).request("GET", "/api/vault/note?path=shared/Rota.md")).backlinks).toEqual([]);
    });

    it("keeps its name closed to the visitor once it's gone", async () => {
      await ownerShop.request("DELETE", "/api/vault/note?path=" + encodeURIComponent("shared/Layoffs.md"));
      expect(await code(scoutIn(shop).writeNote("shared/Layoffs.md", "# Layoffs\n"))).toBe(403);
    });

    describe("at the moment it's moved there", () => {
      /** A closed note at plans/, and the move that brings it to `to`. */
      const closing = async (to: string) => {
        const from = to.replace("shared/", "plans/");
        await ownerShop.writeNote(from, "---\ntags: [vorpal]\n---\n# Takeover\n\nThe slithy bakery is bought in March with [[Snark]].\n");
        await rule(from, members, "none");
        await rule(from, agents, "edit");
        return () => move(from, to);
      };
      /** `step` of saving a note, with the move getting in once just before it. */
      const during = (step: "read" | "making", moving: () => Promise<unknown>) => {
        const vault = hub.vault(shop);
        const real = vault[step].bind(vault) as (...a: unknown[]) => unknown;
        const put = (f: unknown) => Object.assign(vault, { [step]: f });
        put(async (...a: unknown[]) => {
          put(real);
          const r = step === "making" ? await real(...a) : undefined;
          await moving();
          return step === "making" ? r : real(...a);
        });
      };
      const answer = (p: Promise<unknown>) => p.then((r) => JSON.stringify(r), (e: Error & { status?: number }) => `${e.status} ${e.message}`);
      const told = /vorpal|Takeover|slithy|Snark/i;

      it("isn't added to, nor told about, by a visitor adding to a new note of that name", async () => {
        during("read", await closing("shared/Log.md"));
        const said = await answer(scoutIn(shop).appendNote("shared/Log.md", "A line."));
        expect(said).toMatch(/^403 /);
        expect(said).not.toMatch(told);
        expect((await ownerShop.readNote("shared/Log.md")).content).toMatch(/slithy[^]*\]\]\.\n$/);
      });

      it("isn't replaced by a visitor's or a member's new note of that name", async () => {
        const join = await ownerShop.request("POST", "/api/members", { email: "s@example.com", name: "Sam", password: "password123", role: "member" }).then(() => login("s@example.com"));
        for (const [name, save] of [["Fresh", (p: string) => scoutIn(shop).writeNote(p, "# Mine\n\nSomething else.\n")], ["Typed", (p: string) => join.writeNote(p, "# Mine\n")], ["More", (p: string) => join.appendNote(p, "Mine.")]] as const) {
          const p = `shared/${name}.md`;
          during("making", await closing(p));
          expect(await answer(save(p)), name).toMatch(/^403 /);
          expect((await ownerShop.readNote(p)).content, name).toContain("slithy");
        }
      });

      it("isn't named as saying the same already", async () => {
        during("read", await closing("shared/Same.md"));
        const said = await answer(scoutIn(shop).writeNote("shared/Guess.md", "# Takeover\n\nThe slithy bakery is bought in March with someone.\n"));
        expect(said).toContain("shared/Guess.md");
        expect(said).not.toContain("Same");
      });

      it("leaves an ordinary note that got the name first as it is, too", async () => {
        await ownerShop.writeNote("plans/Open.md", "# Open\n\nFor everyone.\n");
        during("making", () => move("plans/Open.md", "shared/Open.md"));
        expect(await answer(clerk.api.writeNote("shared/Open.md", "# Mine\n\nQuite another thing.\n"))).toMatch(/^409 /);
        expect((await ownerShop.readNote("shared/Open.md")).content).toContain("For everyone.");
      });
    });

    it("doesn't let a visitor make a note in a closed folder because an earlier one there was open", async () => {
      await rule("shared/desk", members, "none");
      await ownerShop.writeNote("shared/desk/News.md", "# News\n");
      await rule("shared/desk/News.md", members, "edit");
      expect((await scoutIn(shop).readNote("shared/desk/News.md")).content).toContain("News");
      await ownerShop.request("DELETE", "/api/vault/note?path=" + encodeURIComponent("shared/desk/News.md"));
      const before = hub.store.accessRules(shop).length;
      // the one it read is gone, it hears; writing it anew on purpose is what it may not
      for (const no of [404, 403]) expect(await code(scoutIn(shop).writeNote("shared/desk/News.md", "# Mine\n"))).toBe(no);
      expect(hub.store.accessRules(shop)).toHaveLength(before); // and nothing has changed by asking
      expect(await code(ownerShop.readNote("shared/desk/News.md"))).toBe(404);
    });

    it("gets a visitor the chats without what the agents there are told, or the secret link that starts a team", async () => {
      const settings = hub.store.channel(shopGeneral)!.settings;
      hub.store.updateChannel(shopGeneral, { settings: { ...settings, instructions: "Never mention the mimsy deal", team: { nodes: [], edges: [], steps: [{ id: "s1", kind: "hook", label: "When called", x: 0, y: 0, hookToken: "whk_topsecret" }] } as never } });
      const chats = (api: WispClient) => api.request("GET", "/api/channels").then((r) => JSON.stringify(r));
      expect(await chats(ownerShop)).toMatch(/mimsy.*whk_topsecret/);
      expect(await chats(scoutIn(shop))).toContain('"orders"');
      expect(await chats(scoutIn(shop))).not.toMatch(/mimsy|whk_topsecret/);
      hub.store.updateChannel(shopGeneral, { settings });
    });

    it("isn't shown by what this workspace's agents did in a chat", async () => {
      const author = { kind: "agent" as const, id: clerk.id };
      const parts = [{ type: "tool_call" as const, name: "memory_read", input: { path: "shared/talks/Merger.md" }, output: "With the quixotic mill." }, { type: "apple_read" as const, app: "messages" as const, text: "Read your last 5 texts with Tove" }, { type: "computer" as const, computerId: "cmp_1", request: "Sign in to Gimble" }, { type: "notice" as const, text: "Took a while" }, { type: "screen" as const, picks: [{ id: "p1", n: 1, name: "Vorpal field", text: "Vorpal" }] as never }, { type: "lesson" as const, name: "Expenses", recordingPath: "agents/x/Bandersnatch.md" }, { type: "wrapup" as const, did: "Filed it", saved: "Jabberwock terms", next: "" }];
      const root = hub.store.insertMessage({ channelId: shopGeneral, author, body: "I read up on it", parts });
      hub.store.insertMessage({ channelId: shopGeneral, threadId: root.id, author, body: "And again", parts });
      for (const q of ["", "?latest=1", `?thread=${root.id}`]) {
        const seen = JSON.stringify(await scoutIn(shop).request("GET", `/api/channels/${shopGeneral}/messages${q}`));
        expect(seen).toContain("Took a while");
        expect(seen).toContain("Filed it");
        expect(seen).not.toMatch(/quixotic|Merger|Tove|Gimble|Vorpal|Bandersnatch|Jabberwock/);
      }
      expect(JSON.stringify(await ownerShop.request("GET", `/api/channels/${shopGeneral}/messages`))).toContain("quixotic");
    });
  });
});

describe("the agent's own tools", () => {
  const connect = async (api: WispClient) => {
    const server = await createWispMcp(api);
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    const mcp = new Client({ name: "test", version: "0" });
    await mcp.connect(b);
    const call = async (name: string, args: Record<string, unknown>) => {
      const r = (await mcp.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
      return { text: r.content.map((c) => c.text).join("\n"), error: !!r.isError };
    };
    return { tools: (await mcp.listTools()).tools.map((t) => t.name), call };
  };

  it("has no other-workspace tools without a grant", async () => {
    const { tools } = await connect(quiet.api);
    expect(tools.filter((t) => t.startsWith("workspace"))).toEqual([]);
  });

  it("reads and posts through the grant, and stops when it's taken back", async () => {
    await owner.request("POST", `/api/agents/${scout.id}/grants`, { workspaceId: shop, access: "edit" });
    const { tools, call } = await connect(scout.api);
    expect(tools).toEqual(expect.arrayContaining(["workspaces_list", "workspace_chat_read", "workspace_chat_send", "workspace_memory_search", "workspace_memory_read", "workspace_memory_write"]));
    expect((await call("workspace_chat_read", { workspace: "Shop" })).text).toContain('"orders"');
    expect((await call("workspace_chat_read", { workspace: "Shop", channel: "orders" })).text).toContain("Order 42 ships Friday");
    expect((await call("workspace_memory_read", { workspace: "shop", path: "shared/Suppliers.md" })).text).toContain("Flour from Millers");
    expect((await call("workspace_chat_send", { workspace: "Shop", channel: "orders", message: "From the tools" })).text).toMatch(/Posted .* to #orders in Shop/);
    expect((await call("workspace_memory_write", { workspace: "Shop", path: "shared/Tools.md", content: "# Tools\n" })).text).toBe("Saved shared/Tools.md in Shop.");
    // a workspace it wasn't let into
    const nope = await call("workspace_chat_read", { workspace: "Other", channel: "secret-plans" });
    expect(nope.error).toBe(true);
    expect(nope.text).toMatch(/haven't been let into "Other"/);
    // taken back mid-session: the next call is refused
    await ownerShop.request("DELETE", `/api/agents/${scout.id}/grants/${shop}`);
    const after = await call("workspace_chat_read", { workspace: "Shop", channel: "orders" });
    expect(after.error).toBe(true);
  });
});
