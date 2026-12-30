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

it("doesn't quote a matching note that's closed to the agent while it looks at who changed it", async () => {
  const cy = await api("POST", "/api/agents", { name: "Cy", handle: "cy", harness: "codex", greet: "later" });
  const ws = hub.store.agent(cy.id)!.workspaceId;
  const me = (await api("GET", "/api/me")).user.id as string;
  const dm = hub.store.dmChannel(ws, me, cy.id).id;
  const vault = hub.vault(ws);
  await vault.write("shared/yeast.md", "# Yeast\n\nThe yeast supplier is Marlowe.\n", { name: "@bo", email: "x@agents.wisp" }, "note");
  hub.postMessage({ channelId: dm, threadId: null, author: { kind: "agent", id: cy.id }, body: "Hello.", route: false });
  await fs.utimes(path.join(vault.root, "shared/yeast.md"), new Date(Date.now() + 60_000), new Date(Date.now() + 60_000));
  const ask = async () => {
    const m = hub.postMessage({ channelId: dm, threadId: null, author: { kind: "user", id: me }, body: "Who is the yeast supplier?", route: false });
    return (await hub.buildPrompt(cy.id, dm, null, m.id)) as string;
  };
  expect(await ask()).toContain("Marlowe");
  const real = vault.history.bind(vault);
  const spy = vi.spyOn(vault, "history").mockImplementation(async (at, ...more) => {
    const got = await real(at, ...more);
    if (at === "shared/yeast.md") await api("PUT", "/api/access", { path: at, subject: { kind: "all_agents" }, level: "none" });
    return got;
  });
  const said = await ask();
  expect(spy.mock.calls.map(([at]) => at)).toContain("shared/yeast.md");
  spy.mockRestore();
  expect(said).not.toMatch(/yeast\.md|Marlowe/);
});
