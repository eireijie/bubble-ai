import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { freeFolder, renameFolder } from "../../web/src/views/memory/logic.ts";
import { buildHub } from "../src/app.ts";
import { issueToken } from "../src/auth.ts";
import type { Hub } from "../src/hub.ts";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 }); // git is slow on GitHub's Windows machines

/** What's closed to somebody stays closed to them when people, notes, folders and teams around it change. */

interface Person {
  token: string;
  id: string;
}
let dir: string;
let base: string;
let hub: Hub;
let close: () => Promise<void>;
let ws: string;
let owner: Person;
let ana: Person;
let ben: Person;
let cy: Person;
let gus: Person; // a guest
let scout: Person; // agents
let helper: Person;

async function api<T = any>(method: string, url: string, body: unknown, who: Person | null): Promise<{ status: number; data: T }> {
  const res = await fetch(base + url, {
    method,
    headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(who ? { authorization: `Bearer ${who.token}` } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, data: (text ? JSON.parse(text) : null) as T };
}
const q = encodeURIComponent;
const read = async (p: string, who: Person) => (await api("GET", `/api/vault/note?path=${q(p)}`, undefined, who)).status;
const write = async (p: string, content: string, who: Person) => (await api("PUT", "/api/vault/note", { path: p, content }, who)).status;
const move = (from: string, to: string, who: Person) => api("POST", "/api/vault/move", { from, to }, who);
const set = async (p: string, subject: object, level: string, who = owner) => (await api("PUT", "/api/access", { path: p, subject, level }, who)).data;
const members = { kind: "members" };
const agents = { kind: "all_agents" };
const versions = async (p: string, who: Person) => (await api("GET", `/api/vault/history?path=${q(p)}`, undefined, who)).data as { hash: string }[];
const access = async (p: string, who: Person) => {
  const r = await api("GET", `/api/vault/note?path=${q(p)}`, undefined, who);
  return r.status === 200 ? r.data.access : "none";
};
const drop = (p: string, who: Person) => api("DELETE", `/api/vault/note?path=${q(p)}`, undefined, who);
const user = (p: Person) => ({ kind: "user", id: p.id });
const bot = (p: Person) => ({ kind: "agent", id: p.id });
const guests = { kind: "guests" };
const rulesOn = (p: string) => hub.store.accessRules(ws).filter((r) => r.path === p);
/** Take a rule off again. */
const off = async (p: string, subject: object) => {
  const { id } = rulesOn(p).find((r) => JSON.stringify(r.subject) === JSON.stringify(subject))!;
  expect((await api("DELETE", `/api/access/${id}`, undefined, owner)).status).toBe(200);
};
/** Everything about memory a person or agent gets without asking for a note by name. */
const sees = async (who: Person) =>
  JSON.stringify(await Promise.all(["notes", "graph", "changes?limit=200", "search?q=secret"].map(async (what) => (await api("GET", `/api/vault/${what}`, undefined, who)).data)));

const join = async (name: string, role = "member"): Promise<Person> => {
  const { code } = (await api("POST", "/api/invites", { role }, owner)).data;
  const { token } = (await api("POST", "/api/invites/accept", { code, email: `${name}@example.com`, name, password: "password123" }, null)).data;
  return { token, id: (await api("GET", "/api/me", undefined, { token, id: "" })).data.user.id };
};
const agent = async (handle: string, who: Person): Promise<Person> => {
  const { id } = (await api("POST", "/api/agents", { handle, name: handle, harness: "codex" }, who)).data;
  return { id, token: issueToken(hub.store.db, "agent", id, ws, "test") };
};

/** A channel with a team of two: the first leads. */
const pair = (name: string, ids: string[], folder = "") => api("POST", "/api/channels", { name, settings: { team: { nodes: ids.map((agentId, i) => ({ agentId, lead: !i, x: 0, y: i })), edges: [{ from: ids[0], to: ids[1] }], folder } } }, owner);

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "wisp-closed-"));
  const built = await buildHub({ dataDir: dir, setupCode: false });
  hub = built.hub;
  hub.autoMemory.stop(); // the daily tidy only runs when a test says so
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  close = () => built.app.close();
  const { token } = (await api("POST", "/api/setup", { email: "o@example.com", name: "Owner", password: "password123", features: "everything", workspaceName: "T" }, null)).data;
  const me = (await api("GET", "/api/me", undefined, { token, id: "" })).data;
  owner = { token, id: me.user.id };
  ws = me.workspace.id;
  [ana, ben, cy, gus] = [await join("ana"), await join("ben"), await join("cy"), await join("gus", "guest")];
  [scout, helper] = [await agent("scout", ben), await agent("helper", ben)];
});
afterAll(async () => {
  await close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("a private folder", () => {
  it("stays closed after its person left, also what was deleted from it", async () => {
    const dee = await join("dee");
    const [diary, old] = [`people/${dee.id}/Diary.md`, `people/${dee.id}/Old.md`];
    await write(diary, "# Diary\nsecret one\n", dee);
    await write(old, "# Old\nsecret two\n", dee);
    await api("DELETE", `/api/vault/note?path=${q(old)}`, undefined, dee);
    const [{ hash }] = (await versions(old, dee)).slice(-1);
    // what's set on everything doesn't reach into it either
    await set("", { kind: "guests" }, "read");
    expect((await api("DELETE", `/api/members/${dee.id}`, undefined, owner)).status).toBe(200);

    for (const who of [ben, gus, scout]) {
      expect(await read(diary, who)).toBe(403);
      expect(await write(`people/${dee.id}/New.md`, "x", who)).toBe(403);
      for (const p of [diary, old]) for (const url of [`history?path=${q(p)}`, `at?path=${q(p)}&rev=${hash}`]) expect((await api("GET", `/api/vault/${url}`, undefined, who)).status, url).toBe(403);
      expect(await sees(who)).not.toContain(dee.id);
    }
    // an owner still has it, sees that it's closed, and can open it
    expect(await read(diary, owner)).toBe(200);
    const info = (await api("GET", `/api/access?path=people/${dee.id}`, undefined, owner)).data;
    expect(info.subjects.find((s: any) => s.subject.kind === "members").level).toBe("none");
    expect(info.people.find((p: any) => p.id === ben.id).level).toBe("none");
    await set(`people/${dee.id}`, { kind: "user", id: ben.id }, "read");
    expect([await read(diary, ben), await read(diary, cy)]).toEqual([200, 403]);
    const rule = hub.store.accessRules(ws).find((r) => r.path === "")!;
    await api("DELETE", `/api/access/${rule.id}`, undefined, owner);
  });
});

describe("a closed note", () => {
  it("stays closed when it's renamed, under its new name and its old one", async () => {
    await write("shared/Salary.md", "secret 120,000", owner);
    await set("shared/Salary.md", members, "none");
    await set("shared/Salary.md", { kind: "user", id: cy.id }, "read");
    const [{ hash }] = await versions("shared/Salary.md", owner);
    expect((await move("shared/Salary.md", "shared/Salaries.md", owner)).status).toBe(200);
    // Cy, who it was opened to, can still open it
    expect([await read("shared/Salaries.md", ben), await read("shared/Salaries.md", cy)]).toEqual([403, 200]);
    // an app that still has the old name open saves it once more, and the old versions are there
    await write("shared/Salary.md", "secret 120,000 again", owner);
    expect(await read("shared/Salary.md", ben)).toBe(403);
    expect((await api("GET", `/api/vault/at?path=shared/Salary.md&rev=${hash}`, undefined, ben)).status).toBe(403);
    expect(await sees(ben)).not.toContain("Salar");
    // capitals alone
    expect((await move("shared/Salaries.md", "shared/SALARIES.md", owner)).status).toBe(200);
    expect([await read("shared/SALARIES.md", ben), await read("shared/SALARIES.md", cy)]).toEqual([403, 200]);
    expect(hub.store.accessRules(ws).filter((r) => r.path === "shared/SALARIES.md")).toHaveLength(2);
  });

  it("isn't open for a moment while it's being renamed", async () => {
    await write("shared/Review.md", "secret", owner);
    await set("shared/Review.md", members, "none");
    let done = false;
    const seen = new Set<number>();
    const peek = async () => {
      while (!done) seen.add(await read("shared/Review 2026.md", ben));
    };
    const peeking = [peek(), peek()];
    await move("shared/Review.md", "shared/Review 2026.md", owner);
    done = true;
    await Promise.all(peeking);
    expect(seen).not.toContain(200);
    // and a rename that doesn't happen leaves the other note as it was
    await write("shared/Taken.md", "for everyone", owner);
    expect((await move("shared/Review 2026.md", "shared/Taken.md", owner)).status).toBe(409);
    expect(await read("shared/Taken.md", ben)).toBe(200);
  });

  it("isn't handed to somebody who asked for that name just before it got it", async () => {
    const vault = hub.vault(ws);
    for (const [i, [route, wait]] of ([["note", "read"], ["history", "history"], ["blame", "blame"], ["mentions", "mentions"]] as const).entries()) {
      const [from, to] = [`shared/Board ${i}.md`, `shared/Minutes ${i}.md`];
      await write(from, "secret", owner);
      await set(from, members, "none");
      // the move gets in between the look at who may open it and the reading
      const real = vault[wait].bind(vault) as (...a: unknown[]) => unknown;
      const spy = vi.spyOn(vault, wait as "read").mockImplementationOnce((async (...a: unknown[]) => {
        expect((await move(from, to, owner)).status).toBe(200);
        return real(...a);
      }) as never);
      const got = await api("GET", `/api/vault/${route}?path=${q(to)}`, undefined, ben);
      expect(spy, route).toHaveBeenCalled();
      spy.mockRestore();
      expect([route, got.status, JSON.stringify(got.data).includes("secret")]).toEqual([route, 403, false]);
    }
  });

  it("isn't deleted, renamed or given a link by somebody who asked for the open note that had its name", async () => {
    const vault = hub.vault(ws);
    await write("shared/Lighthouse.md", "# Lighthouse", owner);
    const asks = {
      remove: (p: string) => drop(p, ben),
      move: (p: string) => move(p, "shared/Bens now.md", ben),
      linkMention: (p: string) => api("POST", "/api/vault/link-mention", { path: p, target: "shared/Lighthouse.md" }, ben),
    };
    for (const [i, how] of (["remove", "move", "linkMention"] as const).entries()) {
      const [closed, p] = [`shared/Shut away ${i}.md`, `shared/Open to ben ${i}.md`];
      await write(closed, "secret about Lighthouse", owner);
      await set(closed, members, "none");
      await write(p, "nothing about Lighthouse", owner);
      const real = vault[how].bind(vault) as (...a: unknown[]) => unknown;
      const spy = vi.spyOn(vault, how).mockImplementationOnce((async (...a: unknown[]) => {
        spy.mockRestore();
        await drop(p, owner);
        expect((await move(closed, p, owner)).status).toBe(200);
        return real(...a);
      }) as never);
      expect([how, (await asks[how](p)).status]).toEqual([how, 403]);
      expect([how, (await vault.read(p)).content]).toEqual([how, "secret about Lighthouse"]);
      expect((await api("GET", `/api/vault/note?path=${q(p)}`, undefined, ben)).status).toBe(403);
    }
  });

  it("isn't changed by somebody renaming a note it links to, just after it got an open note's name", async () => {
    const vault = hub.vault(ws);
    await write("shared/Pier.md", "# Pier", owner);
    await write("shared/Tide table.md", "Meet at [[Pier]]", owner);
    await write("shared/Tide shut.md", "secret at [[Pier]]", owner);
    await set("shared/Tide shut.md", members, "none");
    const real = vault.move.bind(vault);
    // the look at which notes link to it is over, and it waits its turn
    const spy = vi.spyOn(vault as any, "saving").mockImplementationOnce(async (_p: unknown, act: unknown) => {
      spy.mockRestore();
      await drop("shared/Tide table.md", owner);
      expect((await real("shared/Tide shut.md", "shared/Tide table.md", { name: "Owner", email: "owner@example.com" }, { around: (rename) => (hub.access.moveRules(ws, { actor: { kind: "user", id: owner.id }, role: "owner" }, "shared/Tide shut.md", "shared/Tide table.md"), rename()) })).path).toBe("shared/Tide table.md");
      return (act as () => unknown)();
    });
    const got = await move("shared/Pier.md", "shared/Jetty.md", ben);
    expect([got.status, got.data.relinked, got.data.notRelinked]).toEqual([200, [], []]);
    expect((await vault.read("shared/Tide table.md")).content).toBe("secret at [[Pier]]");
    expect((await api("GET", `/api/vault/note?path=${q("shared/Tide table.md")}`, undefined, ben)).status).toBe(403);
  });

  it("isn't put in an agent's instructions, nor overwritten by the tidy, in place of the note that had its name", async () => {
    const vault = hub.vault(ws);
    const swap = async (closed: string, p: string) => {
      await drop(p, owner);
      expect((await move(closed, p, owner)).status).toBe(200);
    };
    const during = (p: string, closed: string) => {
      const real = vault.read.bind(vault);
      const spy = vi.spyOn(vault, "read").mockImplementation(async (at: string) => {
        if (at !== p) return real(at);
        spy.mockRestore();
        const was = await real(at);
        await swap(closed, p);
        return p.includes("Standing") ? real(at) : was;
      });
      return spy;
    };
    await write("shared/Standing orders.md", "Be brief", owner);
    await set("shared/Standing orders.md", bot(scout), "read");
    hub.store.setAccessRule(ws, { ...rulesOn("shared/Standing orders.md").find((r) => r.subject.kind === "agent")!, startup: true, createdBy: { kind: "user", id: owner.id } });
    const dm = hub.store.dmChannel(ws, owner.id, scout.id).id;
    const m = hub.postMessage({ channelId: dm, author: { kind: "user", id: owner.id }, body: "Hello", route: false });
    expect((await hub.buildRunParts(scout.id, dm, null, m.id)).system).toContain("Be brief");
    await write("shared/Shut orders.md", "secret orders", owner);
    await set("shared/Shut orders.md", members, "none");
    await set("shared/Shut orders.md", agents, "none");
    let spy = during("shared/Standing orders.md", "shared/Shut orders.md");
    const parts = await hub.buildRunParts(scout.id, dm, null, m.id);
    spy.mockRestore();
    expect((await vault.read("shared/Standing orders.md")).content).toContain("secret orders");
    expect(JSON.stringify(parts)).not.toContain("secret orders");

    const about = (t: string) => `# ${t}\n\nThe lighthouse lamp needs a new lens before the winter storms arrive.\n`;
    await write("shared/0 lamp.md", about("Lamp"), owner);
    await write("shared/0 lens.md", about("Lens"), owner);
    await write("shared/Shut lamp.md", "secret lamp", owner);
    await set("shared/Shut lamp.md", members, "none");
    spy = during("shared/0 lamp.md", "shared/Shut lamp.md");
    await hub.autoMemory.tidy(ws);
    spy.mockRestore();
    expect((await vault.read("shared/0 lamp.md")).content).toBe("secret lamp");
  });

  it("isn't quoted in place of an open note it replaced while that was being read", async () => {
    const vault = hub.vault(ws);
    await write("shared/Target.md", "# Target", owner);
    const swapped = async (p: string, ask: () => Promise<{ status: number; data: unknown }>) => {
      await write("shared/Closed.md", "---\ntype: handoff\nfrom: \"@helper\"\nto: all agents\n---\n# Closed\n\nsecret about [[Target]] and Target\n", owner);
      for (const s of [members, agents]) await set("shared/Closed.md", s, "none");
      const real = vault.read.bind(vault);
      const spy = vi.spyOn(vault, "read").mockImplementation(async (at: string) => {
        if (at === p) {
          spy.mockRestore();
          await drop(p, owner);
          expect((await move("shared/Closed.md", p, owner)).status).toBe(200);
        }
        return real(at);
      });
      const got = await ask();
      expect(vi.isMockFunction(vault.read), `${p} was read`).toBe(false);
      expect(got.status).toBe(200);
      expect(JSON.stringify(got.data)).not.toContain("secret");
      expect((await vault.read(p)).content).toContain("secret"); // it did get there
    };
    const mentions = () => api("GET", "/api/vault/mentions?path=shared/Target.md", undefined, ben);
    await write("shared/Linking.md", "See [[Target]]", owner);
    await swapped("shared/Linking.md", mentions);
    await write("shared/Naming.md", "About Target", owner);
    await swapped("shared/Naming.md", mentions);
    await write("shared/Handed.md", "---\ntype: handoff\nfrom: \"@scout\"\nto: all agents\n---\n# Handed\n\nHello\n", owner);
    await swapped("shared/Handed.md", () => api("GET", "/api/vault/handoffs", undefined, ben));
    // and what an agent starts its work with
    const start = () => api("GET", `/api/memory/context?about=${ben.id}&q=${q("What about Target?")}`, undefined, scout);
    await write("shared/For scout.md", "---\ntype: handoff\nfrom: \"@helper\"\nto: all agents\n---\n# For scout\n\nHello\n", owner);
    await swapped("shared/For scout.md", start);
    await write("shared/Pinned.md", "Always be kind", owner);
    await api("PUT", "/api/access", { path: "shared/Pinned.md", subject: agents, level: "read", startup: true }, owner);
    await swapped("shared/Pinned.md", start);
    await write(`people/${ben.id}/details/tea.md`, "---\nkind: detail\n---\nLikes tea\n", ben);
    await swapped(`people/${ben.id}/details/tea.md`, start);
  });

  describe("that moves, and notes others save", () => {
    const closed = "---\ntags: [vorpal]\n---\n# Takeover\n\nThe slithy bakery is bought in March with [[Snark]].\n";
    const told = /vorpal|Takeover|slithy|Snark/i;
    /** What `ask` is told with the closed note moved to `to` at that step. */
    const during = async (step: "read" | "making", to: string, ask: () => Promise<{ status: number; data: unknown }>) => {
      const from = to.replace("shared/", "plans/");
      await write(from, closed, owner);
      for (const s of [members, agents]) await set(from, s, "none");
      const vault = hub.vault(ws);
      const real = vault[step].bind(vault) as (...a: unknown[]) => unknown;
      const put = (f: unknown) => Object.assign(vault, { [step]: f });
      put(async (...a: unknown[]) => {
        put(real);
        const done = step === "making" ? await real(...a) : undefined;
        expect((await move(from, to, owner)).status).toBe(200);
        return step === "making" ? done : real(...a);
      });
      const { status, data } = await ask();
      expect((await vault.read(to)).content, to).toBe(closed);
      return { status, said: JSON.stringify(data) };
    };
    const add = (p: string, who: Person) => () => api("POST", "/api/vault/append", { path: p, text: "A line." }, who);
    const save = (p: string, content: string, who: Person) => () => api("PUT", "/api/vault/note", { path: p, content }, who);

    it("isn't added to, replaced or told about", async () => {
      for (const [i, who] of [ben, scout].entries())
        for (const step of ["read", "making"] as const) {
          const added = await during(step, `shared/Log ${i} ${step}.md`, add(`shared/Log ${i} ${step}.md`, who));
          expect([added.status, told.test(added.said)], `adding, ${i} ${step}`).toEqual([403, false]);
        }
      for (const [i, who] of [ben, scout].entries()) {
        const made = await during("making", `shared/Fresh ${i}.md`, save(`shared/Fresh ${i}.md`, "# Mine\n\nSomething else.\n", who));
        expect([made.status, told.test(made.said)], `making, ${i}`).toEqual([403, false]);
      }
    });

    it("isn't changed by somebody it's closed to", async () => {
      const vault = hub.vault(ws);
      await write("shared/Plan B.md", "# Plan B", owner);
      await write("shared/Talk.md", "We need Plan B soon", owner);
      await write("plans/Closed.md", closed, owner);
      for (const s of [members, agents]) await set("plans/Closed.md", s, "none");
      const swap = (to: string, from = "plans/Closed.md") => {
        const real = vault.read.bind(vault);
        const spy = vi.spyOn(vault, "read").mockImplementation(async (at: string) => {
          const note = await real(at);
          if (at !== to) return note;
          spy.mockRestore();
          await drop(to, owner);
          expect((await move(from, to, owner)).status).toBe(200);
          return note;
        });
      };
      swap("shared/Talk.md");
      expect((await api("POST", "/api/vault/link-mention", { path: "shared/Talk.md", target: "shared/Plan B.md" }, ben)).status).toBe(403);
      expect((await vault.read("shared/Talk.md")).content).toBe(closed);
      // closed to Ben by Cy, who's in charge of this one
      await write("shared/Cy's.md", closed, owner);
      await set("shared/Cy's.md", user(cy), "manage");
      await set("shared/Cy's.md", user(ben), "none", cy);
      await write("shared/Note.md", "For everyone", owner);
      swap("shared/Note.md", "shared/Cy's.md");
      expect((await move("shared/Note.md", "shared/kept/Note.md", ben)).status).toBe(403);
      expect((await vault.read("shared/Note.md")).content).toBe(closed);
      expect(vault.has("shared/kept/Note.md")).toBe(false);
    });

    it("isn't named to an agent as saying the same already", async () => {
      const guess = await during("read", "shared/Same.md", save("shared/Guess.md", "# Takeover\n\nThe slithy bakery is bought in March with someone.\n", scout));
      expect(guess.status).toBe(200);
      expect(guess.said).toContain("shared/Guess.md");
      expect(guess.said).not.toContain("Same");
    });
  });

  it("stays open to whom it's open to when somebody was making a note of its new name", async () => {
    const vault = hub.vault(ws);
    // an earlier note by that name, open to the same two, and to scout
    await write("shared/Was.md", "earlier", owner);
    for (const s of [members, agents]) await set("shared/Was.md", s, "none");
    for (const s of [user(ben), bot(helper)]) await set("shared/Was.md", s, "read");
    await set("shared/Was.md", bot(scout), "edit");
    await drop("shared/Was.md", owner);
    await write("shared/Kept.md", "secret", owner);
    for (const s of [members, agents]) await set("shared/Kept.md", s, "none");
    for (const s of [user(ben), bot(helper)]) await set("shared/Kept.md", s, "read");
    const real = vault.pathsEver.bind(vault);
    const spy = vi.spyOn(vault, "pathsEver").mockImplementationOnce(async () => {
      const ever = await real();
      expect((await move("shared/Kept.md", "shared/Was.md", owner)).status).toBe(200);
      return ever;
    });
    expect(await write("shared/Was.md", "# Mine", scout)).toBe(403);
    spy.mockRestore();
    expect([await read("shared/Was.md", ben), await read("shared/Was.md", helper), await read("shared/Was.md", cy), await read("shared/Was.md", scout)]).toEqual([200, 200, 403, 403]);
    expect((await vault.read("shared/Was.md")).content).toBe("secret");
  });

  it("isn't saved to when it's a person's memories, closed while one is being saved", async () => {
    const vault = hub.vault(ws);
    const detail = (text: string) => api("POST", "/api/memory/remember", { kind: "detail", about: ben.id, title: "Shoes", text }, scout);
    // two at once get a name each
    const both = await Promise.all([detail("Size 43 in running shoes"), detail("Laces always come undone")]);
    expect(both.map((r) => r.data.saved)).toEqual([true, true]);
    expect(new Set(both.map((r) => r.data.path)).size).toBe(2);
    // the same one from two is kept once, and the other is told
    const same = await Promise.all([detail("Runs along the canal on Sundays"), detail("Runs along the canal on Sundays")]);
    expect(same.map((r) => r.data.saved).sort()).toEqual([false, true]);
    expect(same.find((r) => !r.data.saved)!.data.similar).toHaveLength(1);
    // nor is a change to one lost when another comes at the same moment
    const plan = (await api("POST", "/api/memory/remember", { kind: "plan", about: ben.id, title: "Marathon", text: "Run the marathon in May" }, scout)).data.path as string;
    await Promise.all([{ pinned: true }, { status: "done" }].map((change) => api("POST", "/api/memory/remember", { kind: "plan", about: ben.id, replaces: plan, ...change }, scout)));
    expect((await vault.read(plan)).frontmatter).toMatchObject({ pinned: "true", status: "done" });
    const real = vault.read.bind(vault);
    const spy = vi.spyOn(vault, "read").mockImplementationOnce(async (at: string) => {
      await set(`people/${ben.id}`, agents, "none", ben);
      return real(at);
    });
    expect((await detail("Prefers brown leather")).status).toBe(403);
    spy.mockRestore();
    await off(`people/${ben.id}`, agents);
  });

  it("handed to one agent isn't open to another who's handed one with the same title", async () => {
    const third = await agent("third", ben);
    const hand = (to: string, text: string) => api("POST", "/api/vault/handoff", { to, title: "Release notes", text }, scout);
    const [a, b] = await Promise.all([hand("@helper", "for helper"), hand("@third", "for third")]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(a.data.path).not.toBe(b.data.path);
    expect([await read(a.data.path, helper), await read(a.data.path, third), await read(b.data.path, helper), await read(b.data.path, third)]).toEqual([200, 403, 403, 200]);
    const said = async (p: string) => (await hub.vault(ws).read(p)).content;
    expect([await said(a.data.path), await said(b.data.path)]).toEqual([expect.stringContaining("for helper"), expect.stringContaining("for third")]);
  });

  it("and what else is saved at the same moment is all kept", async () => {
    const did = (text: string) => api("POST", "/api/memory/remember", { kind: "did", about: ben.id, text }, scout);
    const lines = ["Baked bread", "Fixed the bike", "Called the bank", "Watered the plants"];
    const saved = await Promise.all(lines.map(did));
    expect(saved.map((r) => r.data.saved)).toEqual(lines.map(() => true));
    const { content } = await hub.vault(ws).read(saved[0].data.path);
    for (const l of lines) expect(content.split(`- ${l} `), l).toHaveLength(2);
    expect(content.match(/^---$/gm)).toHaveLength(2); // one header
    // with an agent writing in the same note by itself, too
    const journal = saved[0].data.path as string;
    const real = hub.vault(ws).read.bind(hub.vault(ws));
    const spy = vi.spyOn(hub.vault(ws), "read").mockImplementationOnce(async (at: string) => {
      const note = await real(at);
      await hub.vault(ws).write(journal, `${note.content}- Swept the porch — @helper\n`, { name: "@helper", email: "helper@agents.wisp" });
      return note;
    });
    await did("Sharpened the knives");
    spy.mockRestore();
    expect((await hub.vault(ws).read(journal)).content).toMatch(/Swept the porch[^]*Sharpened the knives/);
  });

  it("isn't named, linked or handed out when it gets a name somebody is waiting to use", async () => {
    const vault = hub.vault(ws);
    const closed = async (p: string, content: string) => {
      await write(p, content, owner);
      for (const s of [members, agents]) await set(p, s, "none");
    };
    // the note to link to is swapped while the link waits its turn
    await write("shared/Aim.md", "# Aim", owner);
    await write("shared/Chat.md", "A bakery takeover, that's the aim.", owner);
    await closed("shared/Hidden aim.md", "# Bakery takeover");
    const real = vault.read.bind(vault);
    let spy = vi.spyOn(vault, "read").mockImplementation(async (at: string) => {
      if (at !== "shared/Chat.md") return real(at);
      spy.mockRestore();
      await drop("shared/Aim.md", owner);
      expect((await move("shared/Hidden aim.md", "shared/Aim.md", owner)).status).toBe(200);
      return real(at);
    });
    const adding = vault.append("shared/Chat.md", "One more line.", { name: "Owner", email: "o@example.com" });
    const linked = await api("POST", "/api/vault/link-mention", { path: "shared/Chat.md", target: "shared/Aim.md" }, ben);
    await adding;
    expect([linked.status, JSON.stringify(linked.data).includes("akery")]).toEqual([404, false]);
    expect((await vault.read("shared/Chat.md")).content).toContain("A bakery takeover, that's the aim.");
    // what's remembered about a person
    const memory = `people/${ben.id}/details/coffee.md`;
    await write(memory, "---\nkind: detail\n---\nLikes coffee\n", ben);
    await closed("shared/Hidden.md", "---\nkind: detail\n---\nsecret\n");
    spy = vi.spyOn(vault, "read").mockImplementation(async (at: string) => {
      if (at !== memory) return real(at);
      spy.mockRestore();
      await drop(memory, ben);
      expect((await move("shared/Hidden.md", memory, owner)).status).toBe(200);
      return real(at);
    });
    const profile = await api("GET", `/api/memory/profile?user=${ben.id}`, undefined, scout);
    expect(vi.isMockFunction(vault.read)).toBe(false);
    expect([profile.status, JSON.stringify(profile.data).includes("secret")]).toEqual([200, false]);
  });

  it("isn't put in a folder that was closed to its mover meanwhile", async () => {
    const vault = hub.vault(ws);
    await write("shared/Mine.md", "# Mine", ben);
    const real = vault.read.bind(vault);
    const spy = vi.spyOn(vault, "read").mockImplementationOnce(async (at: string) => {
      await set("vaulted", members, "none");
      return real(at);
    });
    expect((await move("shared/Mine.md", "vaulted/Mine.md", ben)).status).toBe(403);
    spy.mockRestore();
    expect([vault.has("shared/Mine.md"), vault.has("vaulted/Mine.md")]).toEqual([true, false]);
  });

  it("stays closed in another folder", async () => {
    await write("shared/Plan.md", "secret", owner);
    await set("shared/Plan.md", members, "none");
    await set("shared/Plan.md", user(cy), "edit");
    // Cy, who it was opened to, can take it along
    expect((await move("shared/Plan.md", "projects/Plan.md", cy)).status).toBe(200);
    expect([await access("projects/Plan.md", ben), await access("projects/Plan.md", cy)]).toEqual(["none", "edit"]);
    // a folder that's closed to Cy is closed to her with this note too
    await write("board/x.md", "x", owner);
    await set("board", members, "none");
    await move("projects/Plan.md", "board/Plan.md", owner);
    expect([await access("board/Plan.md", ben), await access("board/Plan.md", cy)]).toEqual(["none", "none"]);
    // what only opened a note to somebody says nothing in there
    await write("projects/Notice.md", "x", owner);
    await set("projects/Notice.md", user(ben), "edit");
    await move("projects/Notice.md", "board/Notice.md", owner);
    expect(await access("board/Notice.md", ben)).toBe("none");
    // one that's read-only for members stays that
    await write("projects/Policy.md", "20 days", owner);
    await set("projects/Policy.md", members, "read");
    await move("projects/Policy.md", "shared/Policy.md", owner);
    expect([await access("shared/Policy.md", ben), await access("shared/Policy.md", scout)]).toEqual(["read", "edit"]);
    // who somebody in charge of it showed it to still sees it where that one decides nothing, unless its name is closed to them
    await write("projects/Deal.md", "secret", owner);
    await set("projects/Deal.md", members, "none");
    await set("projects/Deal.md", user(ana), "manage");
    await set("projects/Deal.md", user(cy), "read", ana);
    await set("shared/For Ana.md", members, "none");
    await set("shared/For Ana.md", user(ana), "edit");
    for (const [from, to, level] of [["projects/Deal.md", "shared/Deal.md", "read"], ["shared/Deal.md", "projects/Deal.md", "read"], ["projects/Deal.md", "shared/For Ana.md", "none"]]) {
      expect((await move(from, to, ana)).status, to).toBe(200);
      expect([await access(to, cy), await access(to, ben)], to).toEqual([level, "none"]);
    }
    // from where only members can go to where everybody can
    await write("finance/Salaries.md", "secret", owner);
    await set("finance/Salaries.md", members, "none");
    await move("finance/Salaries.md", "shared/Salaries of all.md", owner);
    for (const who of [ben, gus, scout]) expect(await access("shared/Salaries of all.md", who)).toBe("none");
    // or a guest and an agent can by name, or a team's agents, one of whom could already
    await set("library", user(gus), "read");
    await set("library", bot(scout), "edit");
    await write("library/Notice.md", "for them", owner);
    await write("finance/Raises.md", "secret", owner);
    await set("finance/Raises.md", members, "none");
    await set("finance/Raises.md", bot(helper), "read");
    for (const to of ["library/Raises.md", "teams/pair/Raises.md"]) {
      if (to.startsWith("teams")) expect((await pair("pair", [helper.id, scout.id], "teams/pair")).status).toBe(200);
      expect((await move(to.startsWith("teams") ? "library/Raises.md" : "finance/Raises.md", to, owner)).status).toBe(200);
      for (const who of [ben, gus, scout]) expect(await access(to, who), to).toBe("none");
    }
    expect([await access("library/Notice.md", gus), await access("library/Notice.md", scout)]).toEqual(["read", "edit"]);
  });

  it("doesn't open to whoever the other folder is open to by name", async () => {
    // Ben may read the council's notes, and an agent all of memory
    await set("council", members, "none");
    await set("council", user(ben), "read");
    await set("", bot(helper), "read");
    await write("council/Agenda.md", "for the council", owner);
    await write("projects/Vote.md", "secret", owner);
    for (const s of [members, agents]) await set("projects/Vote.md", s, "none");
    for (const to of ["council/Vote.md", "council/2027/Vote.md"]) {
      const from = to === "council/Vote.md" ? "projects/Vote.md" : "council/Vote.md";
      expect((await move(from, to, owner)).status).toBe(200);
      for (const who of [ben, helper]) expect(await access(to, who), to).toBe("none");
    }
    expect([await access("council/Agenda.md", ben), await access("council/Agenda.md", helper)]).toEqual(["read", "read"]);
    // nothing of the folder's is written on a note, so being taken off the folder is enough
    await write("projects/Minutes.md", "secret", owner);
    await set("projects/Minutes.md", { kind: "guests" }, "none");
    await move("projects/Minutes.md", "council/Minutes.md", owner);
    expect(await access("council/Minutes.md", ben)).toBe("read");
    await off("council", user(ben));
    expect(await access("council/Minutes.md", ben)).toBe("none");
    await off("", bot(helper));
  });

  it("is somebody's own in their own folder", async () => {
    const theirs = `people/${ana.id}/For Ana.md`;
    await write("projects/For Ana.md", "secret", owner);
    await set("projects/For Ana.md", members, "none");
    await move("projects/For Ana.md", theirs, owner);
    expect([await access(theirs, ana), await access(theirs, ben)]).toEqual(["manage", "none"]);
    await write("projects/Draft.md", "secret", owner);
    await set("projects/Draft.md", members, "none");
    await set("projects/Draft.md", user(cy), "edit");
    await move("projects/Draft.md", `people/${cy.id}/Draft.md`, cy);
    expect(await access(`people/${cy.id}/Draft.md`, cy)).toBe("manage");
    // an agent's and a guest's too, as far as they go, and whatever anybody made of an earlier note by its name
    for (const [mine, them, level] of [[`agents/${scout.id}`, scout, "edit"], [`people/${gus.id}`, gus, "read"]] as const) {
      await write("projects/Task.md", "secret", owner);
      await set("projects/Task.md", members, "none");
      await move("projects/Task.md", `${mine}/Task.md`, owner);
      expect([await access(`${mine}/Task.md`, them), await access(`${mine}/Task.md`, helper)]).toEqual([level, "none"]);
    }
    await write("shared/For Gus.md", "x", owner);
    await set("shared/For Gus.md", guests, "none");
    await move("shared/For Gus.md", `people/${gus.id}/For Gus.md`, owner);
    expect(await access(`people/${gus.id}/For Gus.md`, gus)).toBe("read");
    await write(`people/${ana.id}/Old.md`, "x", ana);
    await set(`people/${ana.id}/Old.md`, members, "none", ana);
    await drop(`people/${ana.id}/Old.md`, ana);
    await write("projects/Old.md", "secret", owner);
    await set("projects/Old.md", members, "none");
    await move("projects/Old.md", `people/${ana.id}/Old.md`, owner);
    expect(await access(`people/${ana.id}/Old.md`, ana)).toBe("manage");
    // unless it's them it's closed to
    await write("projects/About Ana.md", "secret", owner);
    await set("projects/About Ana.md", user(ana), "none");
    await move("projects/About Ana.md", `people/${ana.id}/About.md`, owner);
    expect(await access(`people/${ana.id}/About.md`, ana)).toBe("none");
    // or the folder in there is
    for (const [mine, them] of [[`people/${ana.id}/file`, ana], [`agents/${scout.id}/reviews`, scout]] as [string, Person][]) {
      await set(mine, them === ana ? user(ana) : bot(scout), "none");
      await write("projects/Review.md", "secret", owner);
      await set("projects/Review.md", members, "none");
      await move("projects/Review.md", `${mine}/Review.md`, owner);
      expect(await access(`${mine}/Review.md`, them)).toBe("none");
    }
  });

  it("only goes where somebody decides who can open it", async () => {
    // Ben closes a note of his own, but who can open what's in shared/ isn't his to say
    const mine = `people/${ben.id}/Offer.md`;
    await write(mine, "secret", ben);
    await set(mine, members, "none", ben);
    await set(mine, user(cy), "read", ben);
    expect(await move(mine, "shared/Offer.md", ben)).toMatchObject({ status: 403, data: { error: expect.stringContaining("closed to some") } });
    expect(await access(mine, ben)).toBe("manage");
    expect(hub.store.accessRules(ws).filter((r) => r.path === "shared/Offer.md")).toEqual([]);
    // an owner's it is, and then Ben can't change it any more
    await move(mine, "shared/Offer.md", owner);
    expect([await access("shared/Offer.md", ben), await access("shared/Offer.md", cy), await access("shared/Offer.md", ana)]).toEqual(["edit", "read", "none"]);
    // nor does somebody else's note come under his charge by way of his folder
    await write("shared/Budget.md", "for everyone", owner);
    expect((await move("shared/Budget.md", `people/${ben.id}/Budget.md`, ben)).status).toBe(200);
    await set(`people/${ben.id}/Budget.md`, members, "none", ben);
    expect((await move(`people/${ben.id}/Budget.md`, "shared/Budget.md", ben)).status).toBe(403);
    // where nobody it's closed to can open anything anyway, he can take it
    await write(`people/${ben.id}/Diet.md`, "not for agents", ben);
    await set(`people/${ben.id}/Diet.md`, agents, "none", ben);
    expect((await move(`people/${ben.id}/Diet.md`, "shared/Diet.md", ben)).status).toBe(403);
    expect((await move(`people/${ben.id}/Diet.md`, "projects/Diet.md", ben)).status).toBe(200);
    expect(await access("projects/Diet.md", scout)).toBe("none");
    // or where the name is closed to all of them already
    for (const s of [members, guests, agents]) await set("shared/Ready.md", s, "none");
    await set("shared/Ready.md", user(ben), "edit");
    await write(`people/${ben.id}/Ready.md`, "secret", ben);
    await set(`people/${ben.id}/Ready.md`, members, "none", ben);
    expect((await move(`people/${ben.id}/Ready.md`, "shared/Ready.md", ben)).status).toBe(200);
    expect([await access("shared/Ready.md", ben), await access("shared/Ready.md", cy)]).toEqual(["edit", "none"]);
    // or where it was before, and just as closed
    await write("projects/Loan.md", "secret", owner);
    for (const [s, level] of [[members, "none"], [user(ben), "edit"], [user(cy), "read"]] as const) await set("projects/Loan.md", s, level);
    await move("projects/Loan.md", `people/${ben.id}/Loan.md`, ben);
    await set(`people/${ben.id}/Loan.md`, members, "none", ben);
    expect((await move(`people/${ben.id}/Loan.md`, "projects/Loan.md", ben)).status).toBe(200);
    expect([await access("projects/Loan.md", cy), await access("projects/Loan.md", ana)]).toEqual(["read", "none"]);
    // somebody who left may come back, and is still shut out
    const eva = await join("eva");
    await write(`people/${ben.id}/Eva.md`, "secret", ben);
    await set(`people/${ben.id}/Eva.md`, user(eva), "none", ben);
    await api("DELETE", `/api/members/${eva.id}`, undefined, owner);
    expect((await move(`people/${ben.id}/Eva.md`, "shared/Eva.md", ben)).status).toBe(200);
    expect(rulesOn("shared/Eva.md")).toEqual([expect.objectContaining({ subject: user(eva), level: "none" })]);
    // nor does whoever moves it end up shut out
    await write(`agents/${scout.id}/Own.md`, "x", scout);
    await set(`agents/${scout.id}/Own.md`, members, "none");
    expect((await move(`agents/${scout.id}/Own.md`, "shared/Own.md", scout)).status).toBe(403);
    expect([await access(`agents/${scout.id}/Own.md`, scout), rulesOn("shared/Own.md")]).toEqual(["edit", []]);
    // what an owner closed stays so with whoever may move it, an agent too
    await write("shared/Roadmap.md", "not for guests", owner);
    await set("shared/Roadmap.md", { kind: "guests" }, "none");
    expect((await move("shared/Roadmap.md", "shared/plans/Roadmap.md", scout)).status).toBe(200);
    expect([await access("shared/plans/Roadmap.md", gus), await access("shared/plans/Roadmap.md", ben)]).toEqual(["none", "edit"]);
  });

  it("isn't open to whoever an earlier note by its name was open to", async () => {
    const earlier = async (p: string) => {
      await write(p, "an earlier one", owner);
      for (const s of [members, agents]) await set(p, s, "none");
      for (const s of [user(cy), bot(scout)]) await set(p, s, "edit");
    };
    // one that's renamed to it, one that comes from another folder, one that's new, one that's begun with a line
    for (const [i, from] of ["shared/Cuts.md", "projects/Cuts.md", "new", "line"].entries()) {
      const p = `shared/Used ${i}.md`;
      await earlier(p);
      if (i) await drop(p, owner);
      else await move(p, "shared/Moved on.md", owner);
      if (from.endsWith(".md")) {
        await write(from, "secret", owner);
        for (const s of [members, agents]) await set(from, s, "none");
        expect((await move(from, p, owner)).status).toBe(200);
      } else if (from === "new") expect(await write(p, "secret", owner)).toBe(200);
      else expect((await api("POST", "/api/vault/append", { path: p, text: "secret" }, owner)).status).toBe(200);
      for (const who of [cy, scout, ben]) expect(await access(p, who), p).toBe("none");
    }
    // nor is one that only its folder closes
    await set("vaulted", members, "none");
    await write("vaulted/Old.md", "an earlier one", owner);
    await set("vaulted/Old.md", user(cy), "read");
    await drop("vaulted/Old.md", owner);
    await write("vaulted/Other.md", "secret", owner);
    await move("vaulted/Other.md", "vaulted/Old.md", owner);
    expect(await access("vaulted/Old.md", cy)).toBe("none");
    // the earlier one is still open to them, by its new name
    expect([await access("shared/Moved on.md", cy), await access("shared/Moved on.md", scout)]).toEqual(["edit", "edit"]);
    // and whoever it was open to can use the name again themselves: to go back to it, or for a new version
    await move("shared/Moved on.md", "shared/Typo.md", cy);
    expect((await move("shared/Typo.md", "shared/Moved on.md", cy)).status).toBe(200);
    await api("DELETE", "/api/vault/note?path=shared/Moved on.md", undefined, cy);
    await write("shared/Moved on 2.md", "the next version", cy);
    expect((await move("shared/Moved on 2.md", "shared/Moved on.md", cy)).status).toBe(200);
    expect([await access("shared/Moved on.md", cy), await access("shared/Moved on.md", ben)]).toEqual(["edit", "none"]);
    // also when it was open to all of them
    await write("wiki/Board.md", "x", owner);
    await set("wiki/Board.md", agents, "edit");
    await set("wiki/Board.md", bot(helper), "read");
    await drop("wiki/Board.md", scout);
    expect(await write("wiki/Board.md", "The new board.", scout)).toBe(200);
    expect([await access("wiki/Board.md", scout), await access("wiki/Board.md", helper)]).toEqual(["edit", "read"]);
    // but nobody is in charge of a note because they were of an earlier one
    await write("shared/His.md", "x", owner);
    await set("shared/His.md", members, "none");
    await set("shared/His.md", user(ben), "manage");
    await drop("shared/His.md", ben);
    await write("shared/Not his.md", "x", owner);
    await move("shared/Not his.md", "shared/His.md", ben);
    expect(await access("shared/His.md", ben)).toBe("edit");
  });

  it("nor is one Bubble AI names itself", async () => {
    const hand = async (to: Person, text: string) => (await api("POST", "/api/vault/handoff", { to: `@${hub.store.agent(to.id)!.handle}`, title: "Daily summary", text }, scout)).data.path as string;
    const boss = await agent("boss2", owner);
    const first = await hand(helper, "nothing special");
    await drop(first, scout);
    // by another name, or the boss could open the old versions of what the helper got
    const next = await hand(boss, "secret");
    expect(next).not.toBe(first);
    expect([await access(next, boss), await access(next, helper), (await api("GET", `/api/vault/history?path=${q(first)}`, undefined, boss)).status]).toEqual(["read", "none", 403]);
    const remember = async (text: string) => (await api("POST", "/api/memory/remember", { kind: "detail", about: "ana", title: "Health", text }, ana)).data.path as string;
    const one = await remember("Allergic to nuts");
    await set(one, user(ben), "read", ana);
    await drop(one, ana);
    expect(await remember("secret")).toBe(one);
    expect(await access(one, ben)).toBe("none");
  });

  it("has what was set for it before it was there", async () => {
    expect((await api("POST", "/api/access/share", { path: `agents/${scout.id}/To come.md`, with: "@helper" }, scout)).status).toBe(200);
    await write(`agents/${scout.id}/To come.md`, "x", scout);
    expect(await access(`agents/${scout.id}/To come.md`, helper)).toBe("read");
    // but nobody lets an agent into a closed note by sharing its name before it's there, unless they decide who can open it
    for (const [n, who, gets] of [["Raise", ben, "none"], ["Raise 2", owner, "read"]] as const) {
      await write(`projects/${n}.md`, "secret", owner);
      for (const s of [members, agents]) await set(`projects/${n}.md`, s, "none");
      expect((await api("POST", "/api/access/share", { path: `shared/${n}.md`, with: "@helper" }, who)).status).toBe(200);
      expect((await move(`projects/${n}.md`, `shared/${n}.md`, owner)).status).toBe(200);
      expect([await access(`shared/${n}.md`, helper), await access(`shared/${n}.md`, ben)], n).toEqual([gets, "none"]);
    }
    // and what's loaded at startup goes by its name, also when it's written anew
    await write("playbooks/Tone.md", "Be kind.", owner);
    await api("PUT", "/api/access", { path: "playbooks/Tone.md", subject: agents, level: "read", startup: true }, owner);
    await drop("playbooks/Tone.md", owner);
    await write("playbooks/Tone.md", "Be brief.", owner);
    expect((await api("GET", "/api/memory/context", undefined, scout)).data.text).toContain("Be brief.");
    // but not for one that's closed
    await drop("playbooks/Tone.md", owner);
    await write("projects/Secret.md", "secret", owner);
    await set("projects/Secret.md", members, "none");
    await move("projects/Secret.md", "playbooks/Tone.md", owner);
    expect(await access("playbooks/Tone.md", scout)).toBe("none");
  });

  it("has its old versions stay closed when another note gets its name", async () => {
    const old = async (p: string, who: Person) => {
      const texts: string[] = [];
      for (const { hash } of (await api("GET", `/api/vault/changes?limit=200&path=${q(p)}`, undefined, who)).data) {
        const r = await api("GET", `/api/vault/at?path=${q(p)}&rev=${hash}`, undefined, who);
        if (r.status === 200) texts.push(r.data.content);
      }
      return texts.join();
    };
    await write("shared/List.md", "secret of last year", owner);
    await set("shared/List.md", members, "none");
    await move("shared/List.md", "shared/List of last year.md", owner);
    // a draft that's open to Cy can't have it
    for (const draft of ["projects/Draft list.md", "shared/Draft list.md"]) {
      await write(draft, "of this year", owner);
      await set(draft, members, "none");
      await set(draft, user(cy), "read");
      expect(await move(draft, "shared/List.md", owner), draft).toMatchObject({ status: 409, data: { error: expect.stringContaining("Pick another name") } });
    }
    expect([await access("shared/Draft list.md", cy), await old("shared/List.md", cy)]).toEqual(["read", ""]);
    // one that isn't can, and the note itself can have its own name back
    await off("shared/Draft list.md", user(cy));
    expect((await move("shared/Draft list.md", "shared/List.md", owner)).status).toBe(200);
    expect([await access("shared/List.md", cy), await old("shared/List.md", ben)]).toEqual(["none", ""]);
    await set("shared/List of last year.md", user(cy), "read");
    await move("shared/List of last year.md", "shared/The list.md", owner);
    await set("shared/The list.md", user(ben), "read");
    expect((await move("shared/The list.md", "shared/List of last year.md", owner)).status).toBe(200);
    expect([await access("shared/List of last year.md", cy), await access("shared/List of last year.md", ben)]).toEqual(["read", "read"]);
    // unless an earlier one had that name before it
    await write("shared/Raise.md", "secret of last year", owner);
    await set("shared/Raise.md", members, "none");
    await drop("shared/Raise.md", owner);
    await write("shared/Raise.md", "of this year", owner);
    await move("shared/Raise.md", "shared/Raise of this year.md", owner);
    await set("shared/Raise of this year.md", user(cy), "read");
    expect((await move("shared/Raise of this year.md", "shared/Raise.md", owner)).status).toBe(409);
    expect(await old("shared/Raise.md", cy)).toBe("");
    // where everybody can read the old ones, it's no matter who the new one is open to, or was before they left
    const zoe = await join("zoe");
    await write("shared/Menu.md", "of last week", owner);
    await drop("shared/Menu.md", owner);
    await write("shared/Menu draft.md", "of this week", owner);
    for (const p of [cy, zoe]) await set("shared/Menu draft.md", user(p), "manage");
    await api("DELETE", `/api/members/${zoe.id}`, undefined, owner);
    expect((await move("shared/Menu draft.md", "shared/Menu.md", owner)).status).toBe(200);
  });

  it("keeps who it was shared with when it goes to the wrong folder and back", async () => {
    await write("projects/Brief.md", "x", owner);
    await set("projects/Brief.md", members, "none");
    for (const s of [bot(scout), user(gus), user(cy)]) await set("projects/Brief.md", s, "read");
    await set("archive", members, "none");
    const seen = async (p: string) => [await access(p, scout), await access(p, gus), await access(p, cy), await access(p, ben)];
    await move("projects/Brief.md", "archive/Brief.md", owner);
    expect(await seen("archive/Brief.md")).toEqual(["none", "none", "none", "none"]);
    await move("archive/Brief.md", "projects/Brief.md", owner);
    expect(await seen("projects/Brief.md")).toEqual(["read", "read", "read", "none"]);
    // also whom only its folder let in, but as far as they got with it by the end
    await write("shared/Rota.md", "x", owner);
    await set("shared/Rota.md", members, "none");
    await move("shared/Rota.md", "projects/Rota.md", owner);
    expect(await access("projects/Rota.md", scout)).toBe("none");
    await move("projects/Rota.md", "shared/Rota.md", owner);
    expect([await access("shared/Rota.md", scout), await access("shared/Rota.md", ben)]).toEqual(["edit", "none"]);
    const [seller, lawyer] = [await agent("seller", owner), await agent("lawyer", owner)];
    await write("projects/Board.md", "x", owner);
    await set("projects/Board.md", agents, "edit");
    await move("projects/Board.md", "shared/Board.md", owner);
    await set("shared/Board.md", bot(scout), "read");
    await set("shared/Board.md", bot(helper), "none");
    await move("shared/Board.md", "projects/Board.md", owner);
    expect([await access("projects/Board.md", lawyer), await access("projects/Board.md", scout), await access("projects/Board.md", helper)]).toEqual(["edit", "read", "none"]);
    // also when it got the wrong name in Obsidian, where nothing goes with it
    await write("projects/Memo.md", "x", owner);
    await set("projects/Memo.md", members, "none");
    await set("projects/Memo.md", user(gus), "read");
    fs.renameSync(path.join(hub.vaults.primary.root, "projects/Memo.md"), path.join(hub.vaults.primary.root, "projects/Memo 1.md"));
    await hub.vaults.primary.syncFromDisk();
    expect((await move("projects/Memo 1.md", "projects/Memo.md", owner)).status).toBe(200);
    expect([await access("projects/Memo.md", gus), await access("projects/Memo.md", ben)]).toEqual(["read", "none"]);
    // but it isn't open to guests again once it was closed to them there
    await move("projects/Brief.md", "archive/Brief.md", owner);
    await set("archive/Brief.md", guests, "none");
    await move("archive/Brief.md", "projects/Brief.md", owner);
    expect(await seen("projects/Brief.md")).toEqual(["read", "none", "read", "none"]);
    // or to members, who are more than guests
    await write("projects/Plans.md", "x", owner);
    await set("projects/Plans.md", user(gus), "read");
    await move("projects/Plans.md", "archive/Plans.md", owner);
    await set("archive/Plans.md", members, "none");
    await move("archive/Plans.md", "projects/Plans.md", owner);
    expect([await access("projects/Plans.md", gus), await access("projects/Plans.md", ben)]).toEqual(["none", "none"]);
    // nor does somebody get back in who was taken off it meanwhile, in another folder, by way of a third, or by another name
    for (const [at, away, via] of [["projects/Offer to Cy.md", "shared/Offer to Cy.md"], ["projects/Bonus.md", "shared/Bonus.md", "archive/Bonus.md"], ["shared/Terms.md", "shared/Terms 2.md"], ["archive/Terms.md", "archive/Terms 2.md"]]) {
      await write(at, "secret", owner);
      await set(at, members, "none");
      await set(at, user(cy), "read");
      await move(at, away, owner);
      expect(await access(away, cy)).toBe("read");
      await off(away, user(cy));
      if (via) await move(away, via, owner);
      expect((await move(via ?? away, at, owner)).status).toBe(200);
      expect(await access(at, cy), at).toBe("none");
    }
    // or an agent, by one of its two teams
    const [sales, legal] = ["sales", "legal"].map((name) => ({ kind: "team", name }));
    await pair("sales", [seller.id, scout.id]);
    await pair("legal", [lawyer.id, scout.id]);
    await write("projects/Pitch.md", "x", owner);
    await set("projects/Pitch.md", sales, "read");
    await move("projects/Pitch.md", "shared/Pitch.md", owner);
    await set("shared/Pitch.md", legal, "none");
    await move("shared/Pitch.md", "projects/Pitch.md", owner);
    expect(await access("projects/Pitch.md", scout)).toBe("none");
    // which it can open by the other one, wherever that can
    await set("projects/Pitch.md", sales, "read");
    expect(await access("projects/Pitch.md", scout)).toBe("read");
    await move("projects/Pitch.md", "shared/Pitch 2.md", owner);
    expect([await access("shared/Pitch 2.md", scout), await access("shared/Pitch 2.md", lawyer)]).toEqual(["read", "none"]);
    // but it doesn't get the rest of a team in, because an earlier note by the new name was open to them
    await write("wiki/Pay.md", "x", owner);
    await set("wiki/Pay.md", legal, "edit");
    await drop("wiki/Pay.md", owner);
    await write(`agents/${scout.id}/Pay.md`, "secret", owner);
    await set(`agents/${scout.id}/Pay.md`, agents, "none");
    await set(`agents/${scout.id}/Pay.md`, bot(scout), "edit");
    expect((await move(`agents/${scout.id}/Pay.md`, "wiki/Pay.md", scout)).status).toBe(403);
  });

  it("is still always loaded for the agents it was, in another folder too", async () => {
    await write("shared/House rules.md", "secret rule", owner);
    await set("shared/House rules.md", members, "none");
    await api("PUT", "/api/access", { path: "shared/House rules.md", subject: { kind: "agent", id: scout.id }, level: "read", startup: true }, owner);
    for (const to of ["shared/Our rules.md", "shared/rules/Ours.md"]) {
      await move("shared/House rules.md", to, owner);
      const { text } = (await api("GET", "/api/memory/context", undefined, scout)).data;
      expect(text, to).toContain(`### ${to}\nsecret rule`);
      expect(await read(to, ben), to).toBe(403);
      await move(to, "shared/House rules.md", owner);
    }
  });

  it("is still kept up to date by the one agent that was, when the rest only have it loaded", async () => {
    await write("projects/Style.md", "x", owner);
    await api("PUT", "/api/access", { path: "projects/Style.md", subject: agents, level: "read", startup: true }, owner);
    await set("projects/Style.md", bot(helper), "edit");
    await move("projects/Style.md", "shared/Style.md", owner);
    expect([await access("shared/Style.md", helper), await access("shared/Style.md", scout)]).toEqual(["edit", "read"]);
  });

  it("leaves behind what only opened it to somebody", async () => {
    await write(`agents/${scout.id}/draft.md`, "For review: the draft of the plan.", scout);
    expect((await api("POST", "/api/access/share", { path: `agents/${scout.id}/draft.md`, with: "@helper" }, scout)).status).toBe(200);
    expect(await write(`agents/${scout.id}/draft.md`, "x", helper)).toBe(403);
    await move(`agents/${scout.id}/draft.md`, "shared/final.md", scout);
    // everyone edits what's in shared/, so the agent it was shown to does too
    expect(await write("shared/final.md", "The plan, final.", helper)).toBe(200);
    expect(hub.store.accessRules(ws).filter((r) => r.path === "shared/final.md")).toEqual([]);
  });
});

describe("a closed folder", () => {
  const call = async <T>(method: string, url: string, body?: unknown, who = owner): Promise<T> => {
    const r = await api<any>(method, url, body, who);
    if (r.status >= 400) throw Object.assign(new Error(r.data.error), { status: r.status });
    return r.data;
  };
  const asBen: typeof call = (method, url, body) => call(method, url, body, ben);

  it("stays closed when it's renamed, with a note saved there meanwhile", async () => {
    await write("shared/Deals/a.md", "secret a", owner);
    // closed after the page with the folder on it was opened
    await set("shared/Deals", members, "none");
    const stuck = await renameFolder(
      async (method, url, body) => {
        const r = await call<any>(method, url, body);
        if (url === "/api/vault/move") await write("shared/Deals/late.md", "secret late", owner);
        return r;
      },
      "shared/Deals",
      "shared/Contracts",
    );
    expect(stuck).toEqual([]);
    expect(await read("shared/Contracts/a.md", owner)).toBe(200);
    for (const p of ["shared/Contracts/a.md", "shared/Deals/a.md", "shared/Deals/late.md"]) expect(await read(p, ben), p).toBe(403);
    expect(await sees(ben)).not.toMatch(/Deals|Contracts/);
  });

  it("isn't opened by somebody who renames it and can't open all of it", async () => {
    for (const f of ["projects/Tender/Bid.md", "projects/Fair/pay/Fees.md"]) await write(f, "secret", owner);
    for (const f of ["projects/Tender", "projects/Fair/pay"]) await set(f, members, "none");
    for (const f of ["projects/Tender/Bid.md", "projects/Fair/pay/Fees.md"]) await set(f, user(ben), "edit");
    // also when Ben decides who can open what's in the folder above
    for (const level of ["edit", "manage"]) {
      await set("projects", user(ben), level);
      for (const f of ["Tender", "Fair"]) await expect(renameFolder(asBen, `projects/${f}`, `projects/${f}s`), f).rejects.toThrow("part of this folder is closed to you");
    }
    await off("projects", user(ben));
    expect([await read("projects/Tender/Bid.md", cy), await read("projects/Fair/pay/Fees.md", cy)]).toEqual([403, 403]);
    // nor does one he can open lose whom a note in it was shown to
    await write("projects/Acme/Brief.md", "x", owner);
    await set("projects/Acme/Brief.md", user(gus), "read");
    await expect(renameFolder(asBen, "projects/Acme", "projects/Acme Inc")).rejects.toThrow("you can't change who has access");
    expect(await read("projects/Acme/Brief.md", gus)).toBe(200);
    // and an open one can't have its name, which would close it to everybody without a word
    await renameFolder(call, "projects/Tender", "projects/Tender of last year");
    await expect(renameFolder(call, "projects/Acme", "projects/Tender")).rejects.toThrow("Pick another name");
    expect(await read("projects/Acme/Brief.md", ben)).toBe(200);
  });

  it("stays closed when a rename seems to have failed, or is called like a note, and says when a team is put away", async () => {
    for (const f of ["projects/Pay/All.md", "projects/site.md/Keys.md"]) await write(f, "secret", owner);
    for (const f of ["projects/Pay", "projects/site.md"]) await set(f, members, "none");
    const lost: typeof call = async (method, url, body) => {
      const r = await call<any>(method, url, body);
      if (url === "/api/vault/move") throw new Error("Failed to fetch");
      return r;
    };
    expect(await renameFolder(lost, "projects/Pay", "projects/Wages")).toEqual([]);
    expect(await renameFolder(call, "projects/site.md", "projects/Site")).toEqual([]);
    expect([await read("projects/Wages/All.md", ben), await read("projects/Site/Keys.md", ben), await read("projects/Wages/All.md", owner)]).toEqual([403, 403, 200]);
    // or gets the name of a folder that's open to a team
    await pair("night", [scout.id, helper.id], "projects/Night");
    await drop("projects/Night/README.md", owner);
    await write("projects/Shifts/Rota.md", "for the team too", owner);
    await write("projects/Shifts/Pay.md", "secret", owner);
    await set("projects/Shifts/Pay.md", members, "none");
    expect(await renameFolder(call, "projects/Shifts", "projects/Night")).toEqual([]);
    expect([await read("projects/Night/Rota.md", scout), await read("projects/Night/Pay.md", scout), await read("projects/Night/Pay.md", ben)]).toEqual([200, 403, 403]);
    // a team in the archive can't be let in again under the new name, so its agents would have lost the folder
    const { id } = (await pair("kitchen", [scout.id, helper.id])).data;
    await write("projects/Menu/Week.md", "soup", owner);
    await set("projects/Menu", { kind: "team", name: "kitchen" }, "read");
    await api("POST", `/api/channels/${id}/archive`, { archived: true }, owner);
    await expect(renameFolder(call, "projects/Menu", "projects/Menus")).rejects.toThrow("Nothing moved");
    await api("POST", `/api/channels/${id}/archive`, { archived: false }, owner);
    expect(await read("projects/Menu/Week.md", scout)).toBe(200);
    // one that only a note in it is open to keeps that, archived or not
    await off("projects/Menu", { kind: "team", name: "kitchen" });
    await set("projects/Menu/Week.md", { kind: "team", name: "kitchen" }, "read");
    await api("POST", `/api/channels/${id}/archive`, { archived: true }, owner);
    expect(await renameFolder(call, "projects/Menu", "projects/Menus")).toEqual([]);
    await api("POST", `/api/channels/${id}/archive`, { archived: false }, owner);
    expect(await read("projects/Menus/Week.md", scout)).toBe(200);
  });

  it("leaves its name open to nobody when it's renamed or deleted", async () => {
    const setUp = async (folder: string) => {
      await write(`${folder}/Terms.md`, "for Cy", owner);
      await write(`${folder}/About Cy.md`, "secret", owner);
      await set(folder, members, "none");
      await set(folder, { kind: "user", id: cy.id }, "read");
      await set(`${folder}/About Cy.md`, members, "none");
    };
    await setUp("shared/Round");
    await renameFolder(call, "shared/Round", "shared/Round B");
    // who may open the folder still may, but not the note in it that's closed by itself
    expect([await read("shared/Round B/Terms.md", cy), await read("shared/Round B/About Cy.md", cy), await read("shared/Round B/Terms.md", ben)]).toEqual([200, 403, 403]);
    await setUp("shared/Offers");
    for (const f of ["Terms", "About Cy"]) await api("DELETE", `/api/vault/note?path=shared/Offers/${f}.md`, undefined, owner);
    await freeFolder(call, "shared/Offers");
    // the next folder called that
    for (const folder of ["shared/Round", "shared/Offers"]) {
      await write(`${folder}/New.md`, "secret", owner);
      for (const who of [cy, ben]) expect(await read(`${folder}/New.md`, who), folder).toBe(403);
    }
    // a folder whose notes were deleted one by one, and then another gets its name
    await setUp("shared/Emptied");
    for (const f of ["Terms", "About Cy"]) await drop(`shared/Emptied/${f}.md`, owner);
    await write("shared/Cuts list/x.md", "secret", owner);
    await set("shared/Cuts list", members, "none");
    await renameFolder(call, "shared/Cuts list", "shared/Emptied");
    expect(await read("shared/Emptied/x.md", cy)).toBe(403);
    // the same folder in other capitals keeps everything
    await renameFolder(call, "shared/Round B", "shared/ROUND B");
    expect([await read("shared/ROUND B/Terms.md", cy), await read("shared/ROUND B/Terms.md", ben)]).toEqual([200, 403]);
  });

  it("keeps each note in it open to whoever it was opened to, there and back", async () => {
    await write("shared/Deals of 2026/a.md", "for Cy", owner);
    await write("shared/Deals of 2026/b.md", "x", owner);
    await set("shared/Deals of 2026", members, "none");
    const zed = await join("zed");
    for (const p of [ana, zed]) await set("shared/Deals of 2026", user(p), "read");
    await set("shared/Deals of 2026/a.md", user(cy), "read");
    await set("shared/Deals of 2026/a.md", agents, "none");
    // somebody it was open to has left since
    expect((await api("DELETE", `/api/members/${zed.id}`, undefined, owner)).status).toBe(200);
    for (const [from, to] of [["Deals of 2026", "Old deals"], ["Old deals", "Deals of 2026"]]) {
      expect(await renameFolder(call, `shared/${from}`, `shared/${to}`)).toEqual([]);
      const seen = async (who: Person) => [await access(`shared/${to}/a.md`, who), await access(`shared/${to}/b.md`, who)];
      expect([await seen(cy), await seen(ana), await seen(ben), await seen(scout)], to).toEqual([["read", "none"], ["read", "read"], ["none", "none"], ["none", "edit"]]);
    }
  });

  it("keeps its old versions closed after it's renamed or deleted, also when somebody takes the old rule off", async () => {
    const closed: Record<string, string> = {};
    for (const f of ["Payroll", "Reviews"]) {
      await write(`shared/${f}/a.md`, "secret", owner);
      closed[f] = (await set(`shared/${f}`, members, "none")).id;
    }
    await renameFolder(call, "shared/Payroll", "shared/Wages");
    await api("DELETE", "/api/vault/note?path=shared/Reviews/a.md", undefined, owner);
    for (const f of ["Payroll", "Reviews"]) {
      const p = `shared/${f}/a.md`;
      const off = await api("DELETE", `/api/access/${closed[f]}`, undefined, owner);
      expect([off.status, off.data.error]).toEqual([409, expect.stringContaining("old versions")]);
      expect((await api("GET", `/api/vault/history?path=${p}`, undefined, ben)).status).toBe(403);
      for (const { hash } of await versions(p, owner)) expect((await api("GET", `/api/vault/at?path=${p}&rev=${hash}`, undefined, ben)).status).toBe(403);
    }
    expect(await sees(ben)).not.toMatch(/Payroll|Wages|Reviews/);
    // nor does a copy of all of memory go to somebody they're closed to
    expect((await api("POST", "/api/memory/tokens", {}, ben)).status).toBe(403);
    // a rule on a folder that never held anything, or that still does, comes off as before
    for (const f of ["Nothing yet", "Wages"]) {
      const rule = await set(`shared/${f}`, members, "none");
      expect((await api("DELETE", `/api/access/${rule.id}`, undefined, owner)).status, f).toBe(200);
    }
    expect(await read("shared/Wages/a.md", ben)).toBe(200);
  });
});

describe("what's remembered about a person", () => {
  const remember = (body: object, who: Person) => api("POST", "/api/memory/remember", { kind: "detail", about: "ana", ...body }, who);

  it("is told to nobody who may not open it, whatever they guess", async () => {
    const { path: there } = (await remember({ text: "Ana is seeing Dr. Katz about the lump on Tuesday" }, ana)).data;
    for (const who of [ben, gus]) {
      const said = async (body: object) => {
        const { status, data } = await remember(body, who);
        return [status, JSON.stringify(data).replaceAll(path.posix.basename(there), "NOTE").replaceAll("nothing-here.md", "NOTE")];
      };
      const wrong = await said({ text: "Something else altogether here" });
      expect(wrong[0]).toBe(403);
      // most of its words, and its very name
      expect(await said({ text: "Ana seeing Katz lump Tuesday" })).toEqual(wrong);
      expect(await said({ text: "x", title: "Ana is seeing Dr. Katz about the lump" })).toEqual(wrong);
      expect(await said({ text: "x", replaces: there })).toEqual(await said({ text: "x", replaces: `people/${ana.id}/details/nothing-here.md` }));
    }
  });

  it("leaves out a note that's closed to the agent asking", async () => {
    const { path: shut } = (await remember({ text: "Ana takes medication for her heart every morning" }, ana)).data;
    const { path: open } = (await remember({ text: "Ana has two cats called Miso and Pepper" }, ana)).data;
    await set(shut, agents, "none", ana);
    const profile = (await api("GET", "/api/memory/profile?user=ana", undefined, scout)).data;
    expect(profile.items.map((i: any) => i.path)).toContain(open);
    expect(JSON.stringify(profile)).not.toContain("medication");
    const { text } = (await api("GET", "/api/memory/context?about=ana&q=medication", undefined, scout)).data;
    expect(text).toContain("Miso and Pepper");
    expect(text).not.toContain("medication");
    // told about the cats, which it may open, and not about the other
    expect((await remember({ text: "Ana has two cats, called Miso and Pepper" }, scout)).data.similar.map((i: any) => i.path)).toEqual([open]);
    const again = await remember({ text: "Ana takes medication for the heart every morning" }, scout);
    expect(again).toMatchObject({ status: 200, data: { saved: true } });
    expect(again.data.path).not.toBe(shut);
    const replace = async (p: string) => JSON.stringify(await remember({ text: "x", replaces: p }, scout)).replaceAll(p, "NOTE");
    expect(await replace(shut)).toBe(await replace(`people/${ana.id}/details/nothing-here.md`));
    // Ana herself has all of it
    expect(JSON.stringify((await api("GET", "/api/memory/profile", undefined, ana)).data)).toContain("medication");
  });
});

describe("a team's memory folder", () => {
  const team = (ids: string[], extra: object = {}) => ({ team: { nodes: ids.map((agentId, i) => ({ agentId, lead: i === 0, x: 0, y: i })), edges: ids.slice(1).map((to) => ({ from: ids[0], to })), ...extra } });
  let n = 0;
  const make = (folder: string, who: Person, ids = [scout.id, helper.id]) => api("POST", "/api/channels", { name: `team ${++n}`, settings: team(ids, { folder }) }, who);

  it("is one that whoever sets it may change, with all that's in it", async () => {
    await write(`people/${ana.id}/Diary.md`, "secret", ana);
    await set(`people/${ana.id}`, agents, "none", ana);
    await write("finance/pay/2026.md", "secret", owner);
    for (const s of [members, agents]) await set("finance/pay", s, "none");
    for (const folder of [`people/${ana.id}`, "finance/pay", "finance", "FINANCE/Pay/deep"]) for (const who of [ben, scout]) expect((await make(folder, who)).status, folder).toBe(400);
    expect((await make(`people/${cy.id}/new`, ben)).status).toBe(400);
    const { id } = (await make("teams/one", ben)).data;
    expect((await api("PATCH", `/api/channels/${id}`, { settings: team([scout.id, helper.id], { folder: "finance/pay" }) }, ben)).status).toBe(400);
    expect(hub.store.team(id)!.folder).toBe("teams/one");
    for (const a of [scout, helper]) for (const p of [`people/${ana.id}/Diary.md`, "finance/pay/2026.md"]) expect(await read(p, a)).toBe(403);
    // and nothing was put in there
    for (const p of [`people/${cy.id}/new`, "finance/pay/README.md"]) expect(fs.existsSync(path.join(hub.vaults.primary.root, p)), p).toBe(false);
    // somebody who may can, and the brief is there
    expect((await make("finance/pay", owner)).status).toBe(200);
    expect(await read("finance/pay/README.md", scout)).toBe(200);
  });

  it("only goes to an agent through somebody who may open it", async () => {
    const [spy, boss] = [await agent("spy", ben), await agent("boss", ben)];
    await write("hr/letters.md", "secret", owner);
    for (const s of [members, agents]) await set("hr", s, "none");
    const { id } = (await make("hr", owner)).data;
    const settings = (ids: string[], extra: object = {}) => ({ settings: team(ids, { folder: "hr", ...extra }) });
    expect((await api("PATCH", `/api/channels/${id}`, settings([scout.id, helper.id, spy.id]), ben)).status).toBe(403);
    expect((await api("PATCH", `/api/channels/${id}`, settings([scout.id, helper.id], { reportsTo: boss.id }), ben)).status).toBe(403);
    expect(hub.store.team(id)!.members).toHaveLength(2);
    // nor by way of the archive
    await api("POST", `/api/channels/${id}/archive`, { archived: true }, ben);
    await api("PATCH", `/api/channels/${id}`, settings([scout.id, helper.id, spy.id]), ben);
    expect((await api("POST", `/api/channels/${id}/archive`, { archived: false }, ben)).status).toBe(403);
    expect(await read("hr/letters.md", spy)).toBe(403);
    await api("PATCH", `/api/channels/${id}`, settings([scout.id, helper.id]), ben);
    expect((await api("POST", `/api/channels/${id}/archive`, { archived: false }, owner)).status).toBe(200);
    // what else is changed about the team is as before
    expect((await api("PATCH", `/api/channels/${id}`, settings([scout.id, helper.id], { repo: "/srv/hr" }), ben)).status).toBe(200);
    expect([await read("hr/letters.md", spy), await read("hr/letters.md", boss), await read("hr/letters.md", scout)]).toEqual([403, 403, 200]);
    // the boss an owner names gets it, and nobody that one is said to report to in another team
    await api("PATCH", `/api/channels/${id}`, settings([scout.id, helper.id], { reportsTo: boss.id }), owner);
    const { id: above } = (await make("", ben, [boss.id, helper.id])).data;
    expect((await api("PATCH", `/api/channels/${above}`, { settings: team([boss.id, helper.id], { reportsTo: spy.id }) }, ben)).status).toBe(200);
    expect([await read("hr/letters.md", boss), await read("hr/letters.md", spy)]).toEqual([200, 403]);
    // a folder that isn't closed is open all the way up, as before
    await write("teams/open/x.md", "x", owner);
    await make("teams/open", owner);
    const open = hub.store.teams(ws).find((t) => t.folder === "teams/open")!;
    await api("PATCH", `/api/channels/${open.id}`, { settings: team([scout.id, helper.id], { folder: "teams/open", reportsTo: boss.id }) }, owner);
    expect([await read("teams/open/x.md", boss), await read("teams/open/x.md", spy)]).toEqual([200, 200]);
    // the same for what a rule opens to a team
    await write("zone/x.md", "x", owner);
    await set("zone", members, "none"); // closed to Ben, and to agents only as long as nothing opens it
    for (const [opened, note] of [["hr/letters.md", "hr/letters.md"], ["", "zone/x.md"]]) {
      const { id: other, name } = (await make("", owner)).data;
      const rule = await set(opened, { kind: "team", name }, "read");
      const add = (who: Person) => api("PATCH", `/api/channels/${other}`, { settings: team([scout.id, helper.id, spy.id]) }, who);
      expect([(await add(ben)).status, await read(note, spy)], note).toEqual([403, 403]);
      expect([(await add(owner)).status, await read(note, spy)], note).toEqual([200, 200]);
      hub.store.removeAccessRule(ws, rule.id);
    }
  });

  it("is open to everyone the team reports to, whatever is closed in it", async () => {
    const [boss, chief] = [await agent("boss3", owner), await agent("chief", owner)];
    const { id } = (await make("teams/shop", owner)).data;
    await api("PATCH", `/api/channels/${id}`, { settings: team([scout.id, helper.id], { folder: "teams/shop", reportsTo: boss.id }) }, owner);
    await api("PATCH", `/api/channels/${(await make("", owner, [boss.id, helper.id])).data.id}`, { settings: team([boss.id, helper.id], { reportsTo: chief.id }) }, owner);
    await write("teams/shop/Prices.md", "secret", owner);
    for (const s of [members, guests]) await set("teams/shop/Prices.md", s, "none");
    await set("teams/shop", guests, "none");
    expect([await access("teams/shop/README.md", boss), await access("teams/shop/README.md", chief)]).toEqual(["edit", "edit"]);
    // the folder itself closed: only the boss the team names
    await set("teams/shop", members, "none");
    expect([await access("teams/shop/README.md", boss), await access("teams/shop/README.md", chief)]).toEqual(["edit", "none"]);
    expect((await api("GET", "/api/memory/context", undefined, chief)).data.text).not.toMatch(/teams\/shop|read and write their team memory/);
  });

  it("is one its agents can use", async () => {
    for (const folder of ["teams//web", ".team"]) expect(await make(folder, owner)).toMatchObject({ status: 400, data: { error: "That folder name can't be used." } });
    await set(`people/${cy.id}`, agents, "none", cy);
    expect(await make(`people/${cy.id}/team`, cy)).toMatchObject({ status: 400, data: { error: expect.stringContaining("Agents can't edit") } });
    await off(`people/${cy.id}`, agents);
    expect((await make(`people/${cy.id}/team`, cy)).status).toBe(200);
    expect(await access(`people/${cy.id}/team/README.md`, scout)).toBe("edit");
  });

  it("doesn't come with a team's name, a role or an old team either", async () => {
    const spy = await agent("spy2", ben);
    await write("legal/case.md", "secret", owner);
    for (const s of [members, agents]) await set("legal", s, "none");
    const chart = (roles: Record<string, string>, extra: object = {}) => {
      const { team: t } = team([scout.id, spy.id, helper.id], extra);
      return { team: { ...t, nodes: t.nodes.map((node) => ({ ...node, role: roles[node.agentId] })) } };
    };
    const create = (name: string, who: Person, roles: Record<string, string> = {}, extra: object = {}) => api("POST", "/api/channels", { name, settings: chart(roles, extra) }, who);
    const refused = { status: 403, data: { error: expect.stringContaining("can't open yourself") } };
    // a folder that was closed while the team that has it was away
    await write("bids/x.md", "secret", owner);
    const { id: bids } = (await create("Bids", ben, {}, { folder: "bids" })).data;
    await api("POST", `/api/channels/${bids}/archive`, { archived: true }, ben);
    for (const s of [members, agents]) await set("bids", s, "none");
    expect(await api("POST", `/api/channels/${bids}/archive`, { archived: false }, ben)).toMatchObject(refused);
    expect(await read("bids/x.md", spy)).toBe(403);
    // what was set for a role goes with its team, also when nobody had the role any more
    const { id: old } = (await create("Lawyers", owner, { [scout.id]: "Reviewer" })).data;
    await set("legal", { kind: "role", team: "Lawyers", role: "Reviewer" }, "read");
    await api("PATCH", `/api/channels/${old}`, { settings: chart({ [scout.id]: "Writer" }) }, owner);
    await api("DELETE", `/api/channels/${old}`, undefined, owner);
    expect(hub.store.accessRules(ws).filter((r) => r.subject.kind === "role")).toEqual([]);
    // a rule that's still there for such a name: a new team, and one that's called that later
    hub.store.setAccessRule(ws, { path: "legal", subject: { kind: "team", name: "Counsel" }, level: "read", createdBy: { kind: "user", id: owner.id } });
    expect(await create("counsel", ben)).toMatchObject(refused);
    const { id: other } = (await create("Something else", ben)).data;
    expect(await api("PATCH", `/api/channels/${other}`, { name: "Counsel" }, ben)).toMatchObject(refused);
    expect(hub.store.channel(other)!.name).toBe("Something else");
    // a team's name is one name in any capitals, other letters than a to z too
    await create("Équipe", owner, {}, { folder: "legal" });
    expect((await create("équipe", ben)).status).toBe(409);
    // and a role that keeps an agent out of something keeps it out: it can't be given another one
    const { id: web } = (await create("Web", owner, { [scout.id]: "Lead", [spy.id]: "Intern" })).data;
    await write("plans/x.md", "secret", owner);
    for (const s of [members, agents]) await set("plans", s, "none");
    await set("plans", { kind: "team", name: "Web" }, "read");
    await set("plans", { kind: "role", team: "Web", role: "Intern" }, "none");
    const promote = (who: Person) => api("PATCH", `/api/channels/${web}`, { settings: chart({ [scout.id]: "Lead", [spy.id]: "Writer" }) }, who);
    expect(await promote(ben)).toMatchObject(refused);
    expect(await read("plans/x.md", spy)).toBe(403);
    expect((await promote(owner)).status).toBe(200);
    expect(await read("plans/x.md", spy)).toBe(200);
    // nor can it be taken off a team that something is closed to, or the team put away
    await write("vote/x.md", "secret", owner);
    await set("vote", members, "none");
    await set("vote", agents, "read");
    await set("vote", { kind: "team", name: "Web" }, "none");
    for (const [method, url, body] of [["DELETE", `/members/agent/${spy.id}`], ["DELETE", ""], ["POST", "/archive", { archived: true }]] as [string, string, object?][]) {
      expect(await api(method, `/api/channels/${web}${url}`, body, ben), `${method} ${url}`).toMatchObject(refused);
      expect(await read("vote/x.md", spy)).toBe(403);
    }
    for (const url of [`/members/agent/${spy.id}`, ""]) expect((await api("DELETE", `/api/channels/${web}${url}`, undefined, owner)).status, url).toBe(200);
  });

  it("is set up by an agent for whoever asked for it, not for another person it works for too", async () => {
    const [lead, spy] = [await agent("lead", owner), await agent("spy3", ben)];
    hub.store.setSetting(ws, "lead", JSON.stringify({ leadId: lead.id }));
    await write("audit/x.md", "secret", owner);
    for (const s of [members, agents]) await set("audit", s, "none");
    const { id } = (await make("audit", owner)).data;
    const run = (who: Person, at: string) => {
      const run = hub.store.createRun({ agentId: lead.id, channelId: hub.store.dmChannel(ws, who.id, lead.id).id, threadId: null, triggerMessageId: "x", hop: 0, requestedBy: who.id });
      hub.store.db.prepare("UPDATE runs SET status = 'running', created_at = ? WHERE id = ?").run(at, run);
      return run;
    };
    const runs = [run(ben, "2026-01-01T10:00:00Z"), run(owner, "2026-01-01T10:01:00Z")];
    const steps = [scout, helper, spy].map((a) => ({ agent: hub.store.agent(a.id)!.handle, action: `Work of ${a.id}`, prompt: "x" }));
    const setUp = async (run: string) => {
      const res = await fetch(`${base}/api/channels/${id}/team-steps`, { method: "PUT", headers: { "content-type": "application/json", authorization: `Bearer ${lead.token}`, "x-wisp-run": run }, body: JSON.stringify({ roles: [], steps }) });
      return [res.status, await read("audit/x.md", spy)];
    };
    expect(await setUp(runs[0])).toEqual([403, 403]);
    expect(await setUp(runs[1])).toEqual([200, 200]);
    // nor does an agent it makes for Ben, for a team it leads, get what it can't open itself, though it's on the team
    const { id: own } = (await make("audit", owner, [lead.id, scout.id])).data;
    await set("audit/x.md", bot(lead), "none");
    hub.store.db.prepare("UPDATE runs SET channel_id = ? WHERE id = ?").run(own, runs[0]);
    hub.store.db.prepare("UPDATE runs SET status = 'done' WHERE id = ?").run(runs[1]);
    const made = await api("POST", "/api/agents/spawn", { name: "Mole" }, lead);
    expect(made.status, JSON.stringify(made.data)).toBe(200);
    expect(hub.store.team(own)!.members.map((m) => m.agentId)).toEqual([lead.id, scout.id, made.data.id]);
    expect(await access("audit/x.md", { id: made.data.id, token: issueToken(hub.store.db, "agent", made.data.id, ws, "test") })).toBe("none");
    hub.store.db.prepare("UPDATE runs SET status = 'done' WHERE agent_id = ?").run(lead.id);
  });

  it("opens nobody's private folder, also one that was set before", async () => {
    await write(`people/${ana.id}/README.md`, "secret of Ana's", ana);
    const { id } = (await make("teams/two", ben)).data;
    const { settings } = hub.store.channel(id)!;
    hub.store.updateChannel(id, { settings: { ...settings, team: { ...settings.team!, folder: `people/${ana.id}` } } });
    expect(await read(`people/${ana.id}/README.md`, scout)).toBe(403);
    expect((await api("GET", "/api/memory/context", undefined, scout)).data.text).not.toContain("secret of Ana's");
  });
});

describe("an agent made by an agent", () => {
  let boss: Person;
  let kid: Person;
  const madeBy = (child: Person, parent: Person) => hub.store.updateAgent(child.id, { settings: { parentAgentId: parent.id } });
  beforeAll(async () => {
    [boss, kid] = [await agent("maker", owner), await agent("kid", owner)];
    madeBy(kid, boss);
  });

  it("doesn't get at a note closed to its maker when that moves to its team's folder", async () => {
    expect((await pair("made", [helper.id, kid.id], "teams/made")).status).toBe(200);
    for (const [closed, i] of [[bot(boss), 1], [agents, 2]] as const) {
      const [from, to] = [`people/${ana.id}/pay ${i}.md`, `teams/made/pay ${i}.md`];
      await write(from, `secret pay ${i}`, ana);
      await set(from, closed, "none", ana);
      expect(await read(from, kid)).toBe(403);
      // she decides nothing about that folder, an owner does
      expect((await move(from, to, ana)).status).toBe(403);
      expect(await read(from, kid)).toBe(403);
      expect((await move(from, to, owner)).status).toBe(200);
      expect([await read(to, boss), await read(to, kid)]).toEqual([403, 403]);
    }
  });

  it("nor by sharing the name it's about to get with itself", async () => {
    await write("shared/pay draft.md", "secret draft", owner);
    await set("shared/pay draft.md", bot(boss), "none");
    expect((await api("POST", "/api/access/share", { path: "shared/pay final.md", with: "@kid" }, kid)).status).toBe(200);
    expect((await move("shared/pay draft.md", "shared/pay final.md", owner)).status).toBe(200);
    expect([await read("shared/pay final.md", boss), await read("shared/pay final.md", kid)]).toEqual([403, 403]);
  });

  it("stays out of what's closed to its maker's team or role once the maker is removed", async () => {
    const [lead, mate, sub] = [await agent("lead2", owner), await agent("mate", owner), await agent("sub", owner)];
    madeBy(sub, lead);
    const nodes = [mate, lead].map((a, i) => ({ agentId: a.id, lead: !i, x: 0, y: i, ...(i ? { role: "reviewer" } : {}) }));
    expect((await api("POST", "/api/channels", { name: "ops", settings: { team: { nodes, edges: [{ from: mate.id, to: lead.id }] } } }, owner)).status).toBe(200);
    for (const [p, s] of [["shared/ops.md", { kind: "team", name: "ops" }], ["shared/role.md", { kind: "role", team: "ops", role: "reviewer" }]] as const) {
      await write(p, "secret", owner);
      await set(p, s, "none");
    }
    const can = async () => [await read("shared/ops.md", sub), await read("shared/role.md", sub)];
    expect(await can()).toEqual([403, 403]);
    expect((await api("DELETE", `/api/agents/${lead.id}`, undefined, owner)).status).toBe(200);
    expect(await can()).toEqual([403, 403]);
  });
});

it("a new note isn't open to whoever an earlier one by its name was shared with, also while git is kept out", async () => {
  const lock = path.join(hub.vault(ws).root, ".git", "index.lock");
  const p = `agents/${helper.id}/plan.md`;
  fs.writeFileSync(lock, "");
  try {
    await write(p, "for scout", owner);
    await set(p, bot(scout), "read");
    expect(await read(p, scout)).toBe(200);
    expect((await drop(p, owner)).status).toBe(200);
    expect(await write(p, "not for scout", helper)).toBe(200);
    expect(await read(p, scout)).toBe(403);
  } finally {
    fs.rmSync(lock, { force: true });
  }
});

describe("a folder opened to agents", () => {
  it("is opened by somebody who can open everything in it", async () => {
    await write("sales/Leads.md", "x", owner);
    await write("sales/Bonuses.md", "secret", owner);
    await set("sales/Bonuses.md", members, "none");
    const share = (p: string, who: Person) => api("POST", "/api/access/share", { path: p, with: "@scout" }, who);
    expect(await share("sales", ben)).toMatchObject({ status: 403, data: { error: expect.not.stringContaining("Bonuses") } });
    // nor by whoever is in charge of the folder, but not of that note
    await set("sales", user(ben), "manage");
    const open = (who: Person) => api("PUT", "/api/access", { path: "sales", subject: agents, level: "read" }, who);
    expect((await open(ben)).status).toBe(403);
    expect(await access("sales/Bonuses.md", scout)).toBe("none");
    expect((await share("sales/Leads.md", ben)).status).toBe(200);
    expect((await open(owner)).status).toBe(200);
    expect([await access("sales/Leads.md", helper), await access("sales/Bonuses.md", helper)]).toEqual(["read", "read"]);
    // all of memory is a folder too
    expect((await api("PUT", "/api/access", { path: "", subject: bot(helper), level: "read" }, owner)).status).toBe(200);
    await off("", bot(helper));
  });
});

describe("a line Bubble AI adds to a note", () => {
  const about = (title: string, more = "") => `# ${title}\n\nThe office espresso machine needs descaling monthly, says the platform team.${more}\n`;
  const text = async (p: string) => (await hub.vaults.primary.read(p)).content;

  // the tidy goes through a couple of dozen new notes, by name: "0 …" is one of them whatever else there is
  it("names no note that some of its readers may not open", async () => {
    await write("shared/0 espresso machine.md", about("Espresso machine"), owner);
    await set("shared/0 espresso machine.md", members, "none");
    await write("shared/0 kitchen.md", about("Kitchen", " It's by the sink."), owner);
    // nor when an agent, which may open it, saves a note that links nothing
    const saved = await api("PUT", "/api/vault/note", { path: "shared/0 coffee corner.md", content: about("Coffee corner", " It's by the window.") }, scout);
    expect(saved.data.similar.map((s: any) => s.path)).toContain("shared/0 espresso machine.md");
    await hub.autoMemory.tidy(ws);
    for (const p of ["shared/0 kitchen.md", "shared/0 coffee corner.md"]) expect(await text(p), p).not.toMatch(/\[\[0 espresso/i);
    // the closed note itself, which fewer people read, may name the open ones
    expect(await text("shared/0 espresso machine.md")).toMatch(/Related: \[\[0 (kitchen|coffee corner)\]\]/);
    // and once everyone may open it, it's named as before
    await set("shared/0 espresso machine.md", members, "edit");
    await write("shared/0 pantry.md", about("Pantry", " It's by the door."), owner);
    await hub.autoMemory.tidy(ws);
    expect(await text("shared/0 pantry.md")).toMatch(/Related: .*\[\[0 espresso machine\]\]/);
  });

  it("names no note that's closed while the notes are being gone through", async () => {
    const talks = (more: string) => `The quarterly harbour contract with Northwind needs signing${more}.\n`;
    await write("shared/0 merger talks.md", `# Merger talks\n\n${talks("")}`, owner);
    await write("shared/0 z contracts.md", `# Contracts\n\n${talks(" soon")}`, owner);
    const vault = hub.vaults.primary;
    const readNote = vault.read.bind(vault);
    const spy = vi.spyOn(vault, "read").mockImplementationOnce(async (p) => {
      await set("shared/0 merger talks.md", members, "none");
      return readNote(p);
    });
    await hub.autoMemory.tidy(ws);
    spy.mockRestore();
    expect(await text("shared/0 z contracts.md")).not.toContain("merger talks");
  });
});

describe("a link", () => {
  it("comes out the same whether or not a note by that name is hidden", async () => {
    await write(`people/${ana.id}/Leaving in March.md`, "secret", ana);
    const links = async (name: string) => {
      await write("board notes/Mine.md", "mine", ben);
      await write("board notes/Index.md", "See [[Mine]] and the plan.", ben);
      const r = await move("board notes/Mine.md", `board notes/${name}.md`, ben);
      expect(r).toMatchObject({ status: 200, data: { relinked: ["board notes/Index.md"], notRelinked: [] } });
      const { content } = (await api("GET", "/api/vault/note?path=board notes/Index.md", undefined, ben)).data;
      // and from words in a note, to a note of his that the hidden one shares its name with
      await write("diary/Today.md", `Thinking about ${name} again.`, ben);
      await api("POST", "/api/vault/link-mention", { path: "diary/Today.md", target: `board notes/${name}.md` }, ben);
      const said = (await api("GET", "/api/vault/note?path=diary/Today.md", undefined, ben)).data.content;
      // renaming it once more finds that link too
      await move(`board notes/${name}.md`, "board notes/Third.md", ben);
      const third = (await api("GET", "/api/vault/note?path=diary/Today.md", undefined, ben)).data.content;
      await api("DELETE", "/api/vault/note?path=board notes/Third.md", undefined, ben);
      return [content, said, third].map((t: string) => t.replaceAll(name, "NAME"));
    };
    const free = await links("Leaving in April");
    expect(free).toEqual(["See [[NAME]] and the plan.", "Thinking about [[NAME]] again.", "Thinking about [[Third]] again."]);
    expect(await links("Leaving in March")).toEqual(free);
  });
});

describe("an agent's page", () => {
  it("names no folder or note that's closed to whoever looks", async () => {
    await write("Layoffs/plan.md", "secret", owner);
    await set("Layoffs", members, "none");
    await set("Layoffs", { kind: "agent", id: scout.id }, "read");
    await write("shared/Firing Greg.md", "secret", owner);
    for (const s of [members, agents, { kind: "guests" }]) await set("shared/Firing Greg.md", s, "none");
    const page = async (who: Person) => JSON.stringify(await Promise.all([`access/agents/${scout.id}`, `agents/${scout.id}/background`].map((u) => api("GET", `/api/${u}`, undefined, who))));
    for (const who of [ben, gus]) expect(await page(who)).not.toMatch(/Layoffs|Greg/);
    expect(await page(owner)).toMatch(/Layoffs.*Greg|Greg.*Layoffs/);
  });
});
