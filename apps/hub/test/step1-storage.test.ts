import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openDb } from "../src/db.ts";
import { Store } from "../src/store.ts";

let dir: string;
const stores: Store[] = [];
const open = (file: string) => {
  const s = new Store(openDb(file));
  stores.push(s);
  return s;
};
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "bubble-step1-db-")); });
afterEach(() => {
  // Windows doesn't delete a database that's open
  for (const s of stores.splice(0)) if (s.db.open) s.db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("workspace kind, device kind and grants storage", () => {
  it("migrates a database from before kinds: oldest personal, rest business, rows untouched", () => {
    const file = path.join(dir, "old.db");
    const first = open(file);
    const a = first.createWorkspace("Mine");
    const b = first.createWorkspace("Acme");
    const c = first.createWorkspace("Beta");
    const user = first.createUser("a@b.c", "A", "x");
    const node = first.createNode(a.id, "laptop", user.id);
    // back to the old shape
    first.db.exec("ALTER TABLE workspaces DROP COLUMN kind; ALTER TABLE nodes DROP COLUMN kind; DROP TABLE agent_workspace_grants;");
    first.db.close();

    const s = open(file);
    expect(s.workspace(a.id)!.kind).toBe("personal");
    expect(s.workspace(b.id)!.kind).toBe("business");
    expect(s.workspace(c.id)!.kind).toBe("business");
    expect(s.workspace(b.id)!.name).toBe("Acme");
    expect(s.node(node.id)).toMatchObject({ name: "laptop", kind: null });
    expect(s.db.prepare("SELECT COUNT(*) AS n FROM agent_workspace_grants").get()).toEqual({ n: 0 });
    // a second open changes nothing
    s.setWorkspaceKind(b.id, "personal");
    s.db.close();
    expect(open(file).workspace(b.id)!.kind).toBe("personal");
  });

  it("reads an unset kind from the oldest-workspace rule", () => {
    const s = open(path.join(dir, "n.db"));
    const a = s.createWorkspace("First");
    const b = s.createWorkspace("Second");
    expect(s.workspace(a.id)!.kind).toBe("personal");
    expect(s.workspace(b.id)!.kind).toBe("business");
    expect(s.workspace(s.createWorkspace("Third", "personal").id)!.kind).toBe("personal");
  });

  it("stores a device kind", () => {
    const s = open(path.join(dir, "d.db"));
    const w = s.createWorkspace("W");
    const u = s.createUser("a@b.c", "A", "x");
    const n = s.createNode(w.id, "box", u.id);
    s.setNodeKind(n.id, "compute");
    expect(s.node(n.id)!.kind).toBe("compute");
    expect(s.nodes(w.id)[0].kind).toBe("compute");
    s.setNodeKind(n.id, null);
    expect(s.node(n.id)!.kind).toBeNull();
  });

  it("records, upserts, lists and revokes agent grants, and checks reach", () => {
    const s = open(path.join(dir, "g.db"));
    const w1 = s.createWorkspace("One");
    const w2 = s.createWorkspace("Two");
    const u = s.createUser("a@b.c", "A", "x");
    for (const w of [w1, w2]) s.addMember(w.id, u.id, "owner");
    const agent = s.createAgent({ workspaceId: w1.id, handle: "scout", name: "Scout", harness: "claude-code" });
    expect(s.agentCanReachWorkspace(agent.id, w1.id, "edit")).toBe(true);
    expect(s.agentCanReachWorkspace(agent.id, w2.id, "read")).toBe(false);
    s.grantAgent(agent.id, w2.id, "read", u.id);
    expect(s.agentCanReachWorkspace(agent.id, w2.id, "read")).toBe(true);
    expect(s.agentCanReachWorkspace(agent.id, w2.id, "edit")).toBe(false);
    s.grantAgent(agent.id, w2.id, "edit", u.id);
    expect(s.agentGrants(w2.id)).toHaveLength(1);
    expect(s.grantsOfAgent(agent.id)[0]).toMatchObject({ access: "edit", workspaceId: w2.id });
    expect(s.agentCanReachWorkspace(agent.id, w2.id, "edit")).toBe(true);
    // only while whoever let it in owns both
    for (const w of [w1, w2]) {
      s.addMember(w.id, u.id, "member");
      expect(s.agentCanReachWorkspace(agent.id, w2.id, "read")).toBe(false);
      s.addMember(w.id, u.id, "owner");
      expect(s.agentCanReachWorkspace(agent.id, w2.id, "read")).toBe(true);
    }
    s.revokeAgentGrant(agent.id, w2.id);
    expect(s.agentGrants(w2.id)).toEqual([]);
    expect(s.agentCanReachWorkspace("nope", w1.id, "read")).toBe(false);
  });
});
