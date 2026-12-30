import { expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildHub } from "../src/app.ts";

it("omits personal computers from file places while keeping VM browsing", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-file-places-"));
  const { app, hub } = await buildHub({ dataDir: dir, setupCode: false });
  try {
    const setup = await app.inject({ method: "POST", url: "/api/setup", payload: { email: "me@example.com", name: "Me", password: "password123", workspaceName: "Lab" } });
    const headers = { authorization: `Bearer ${setup.json().token}` };
    const me = (await app.inject({ url: "/api/me", headers })).json();
    const workspaceId = me.workspace?.id ?? me.workspaceId;
    const node = hub.store.createNode(workspaceId, "Linux desktop", me.user.id);
    for (const kind of ["device", "vm"]) hub.store.db.prepare("INSERT INTO computers (id, workspace_id, name, kind, node_id, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(kind, workspaceId, kind, kind, node.id, new Date().toISOString());
    const res = await app.inject({ url: "/api/drive/places", headers });
    expect(res.statusCode).toBe(200);
    expect(res.json().places).toEqual([
      { kind: "drive", id: "drive", name: "Files", list: "/api/drive", access: "edit" },
      { kind: "computer", id: "vm", name: "vm", list: "/api/computers/vm/files", access: "edit", online: false },
    ]);
    expect((await app.inject({ url: "/api/computers/device/files", headers })).statusCode).toBe(410);
  } finally { await app.close(); await fs.rm(dir, { recursive: true, force: true }); }
});
