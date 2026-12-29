import { afterAll, beforeAll, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";

let dir: string;
let built: Awaited<ReturnType<typeof buildHub>>;
let hub: Hub;
let owner = "";
const api = async (method: string, url: string, body?: unknown) => {
  const r = await built.app.inject({ method: method as never, url, headers: owner ? { authorization: `Bearer ${owner}` } : {}, ...(body === undefined ? {} : { payload: body as never }) });
  expect(r.statusCode, r.body).toBeLessThan(300);
  return r.json() as any;
};

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-memchanged-"));
  built = await buildHub({ dataDir: dir, setupCode: false });
  hub = built.hub;
  owner = (await api("POST", "/api/setup", { email: "o@example.test", name: "Olive", password: "Synthetic-1234!", features: "everything" })).token;
});
afterAll(async () => {
  await built.app.close();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

it("tells an agent which matching note someone else changed since it last spoke in this chat", async () => {
  const ada = await api("POST", "/api/agents", { name: "Ada", handle: "ada", harness: "codex", greet: "later" });
  const ws = hub.store.agent(ada.id)!.workspaceId;
  const me = (await api("GET", "/api/me")).user.id as string;
  const dm = hub.store.dmChannel(ws, me, ada.id).id;
  const vault = hub.vault(ws);
  const by = (name: string) => ({ name, email: "x@agents.wisp" });
  const ask = async () => {
    const m = hub.postMessage({ channelId: dm, threadId: null, author: { kind: "user", id: me }, body: "When do the flour orders close?", route: false });
    return (await hub.buildPrompt(ada.id, dm, null, m.id)) as string;
  };
  const past = async (file: string) => fs.utimes(path.join(vault.root, file), new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));

  await vault.write("shared/flour.md", "# Flour\n\nFlour orders close Wednesday.\n", by("@ada"), "note");
  // its first words here: nothing earlier to be out of date
  expect(await ask()).not.toContain("since you last spoke");
  hub.postMessage({ channelId: dm, threadId: null, author: { kind: "agent", id: ada.id }, body: "Wednesday.", route: false });

  // what it saved itself isn't news to it
  await vault.write("shared/flour.md", "# Flour\n\nFlour orders close Wednesday at 3.\n", by("@ada"), "note");
  expect(await ask()).not.toContain("since you last spoke");

  await vault.write("shared/flour.md", "# Flour\n\nFlour orders close Tuesday at noon.\n", by("@bo"), "note");
  const said = await ask();
  expect(said).toContain("- shared/flour.md (Flour), changed by @bo since you last spoke here. It now says: Flour orders close Tuesday at noon.");
  expect(said).toContain("go by the note, not by what was said earlier in this chat");

  // once it has spoken again, the change is old news
  await past("shared/flour.md");
  hub.postMessage({ channelId: dm, threadId: null, author: { kind: "agent", id: ada.id }, body: "Tuesday at noon.", route: false });
  expect(await ask()).not.toContain("since you last spoke");
});

it("doesn't quote a closed note that got the matching one's name while it was being read", async () => {
  const bea = await api("POST", "/api/agents", { name: "Bea", handle: "bea", harness: "codex", greet: "later" });
  const ws = hub.store.agent(bea.id)!.workspaceId;
  const me = (await api("GET", "/api/me")).user.id as string;
  const dm = hub.store.dmChannel(ws, me, bea.id).id;
  const vault = hub.vault(ws);
  hub.postMessage({ channelId: dm, threadId: null, author: { kind: "agent", id: bea.id }, body: "Hello.", route: false });
  await vault.write("shared/rent.md", "# Rent\n\nThe rent is due on the first.\n", { name: "@bo", email: "bo@agents.wisp" }, "note");
  const m = hub.postMessage({ channelId: dm, threadId: null, author: { kind: "user", id: me }, body: "When is the rent due?", route: false });
  const read = vault.read.bind(vault);
  let swapped = false;
  const spy = vi.spyOn(vault, "read").mockImplementation(async (at) => {
    if (at !== "shared/rent.md" || swapped) return read(at);
    swapped = true;
    await fs.writeFile(path.join(vault.root, at), "# Rent\n\nThe landlord wants to sell.\n");
    hub.store.setAccessRule(ws, { path: at, subject: { kind: "all_agents" }, level: "none", createdBy: { kind: "user", id: me } });
    return read(at);
  });
  const said = (await hub.buildPrompt(bea.id, dm, null, m.id)) as string;
  spy.mockRestore();
  expect(swapped).toBe(true);
  expect(said).not.toContain("landlord");
  // nor is it named, with what the earlier one said
  expect(said).not.toContain("shared/rent.md");
});
