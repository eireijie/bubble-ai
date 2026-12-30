import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildHub } from "../src/app.ts";
import { issueToken } from "../src/auth.ts";
import type { Hub } from "../src/hub.ts";

/** A hub with an owner, two members, a guest and two agents, for the drive tests. */
export async function driveHub() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-drive-"));
  const built = await buildHub({ dataDir: dir, setupCode: false });
  const hub: Hub = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  const base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;

  const call = async <T = any>(token: string, method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; data: T; headers: Headers; bytes: Buffer }> => {
    const raw = body instanceof Uint8Array;
    const res = await fetch(base + url, {
      method,
      headers: { ...(body !== undefined ? { "content-type": raw ? "application/octet-stream" : "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
      body: body === undefined ? undefined : raw ? (body as unknown as BodyInit) : JSON.stringify(body),
    });
    const bytes = Buffer.from(await res.arrayBuffer());
    let data: any = bytes.toString("utf8");
    try {
      data = JSON.parse(data);
    } catch {}
    return { status: res.status, data: data as T, headers: res.headers, bytes };
  };

  const owner: string = (await call("", "POST", "/api/setup", { email: "me@example.com", name: "Olive", password: "password123", features: "everything", workspaceName: "Lab" })).data.token;
  await call(owner, "PUT", "/api/features", { invite: true });
  const join = async (name: string, role: "member" | "guest") => {
    const { code } = (await call(owner, "POST", "/api/invites", { role })).data;
    const r = (await call("", "POST", "/api/invites/accept", { code, email: `${name}@example.com`, name, password: "password123" })).data;
    const me = (await call(r.token, "GET", "/api/me")).data;
    return { token: r.token as string, id: me.user.id as string };
  };
  const me = (await call(owner, "GET", "/api/me")).data;
  const ownerId: string = me.user.id;
  const workspaceId: string = me.workspace.id;
  const mem = await join("mem", "member");
  const pat = await join("pat", "member");
  const guest = await join("gus", "guest");

  const agent = async (handle: string) => {
    const a = (await call(owner, "POST", "/api/agents", { handle, name: handle[0].toUpperCase() + handle.slice(1), harness: "custom", greet: "later" })).data;
    /** a token works for whoever made it when the agent isn't on a request */
    const token = async (by = ownerId) => issueToken(hub.store.db, "agent", a.id, workspaceId, "test", by);
    return { id: a.id as string, token };
  };
  const scout = await agent("scout");
  const helper = await agent("helper");

  const upload = (token: string, folder: string, name: string, data: Uint8Array | string, query = "") =>
    call(token, "POST", `/api/drive/upload?path=${encodeURIComponent(folder)}${query}`, Buffer.from(data as Uint8Array), { "x-filename": encodeURIComponent(name) });

  return {
    dir,
    hub,
    base,
    call,
    upload,
    owner,
    ownerId,
    workspaceId,
    mem,
    pat,
    guest,
    scout,
    helper,
    /** stop the hub but keep its data folder */
    stop: () => built.app.close(),
    close: async () => {
      await built.app.close();
      await fs.rm(dir, { recursive: true, force: true });
    },
  };
}

export type DriveHub = Awaited<ReturnType<typeof driveHub>>;
