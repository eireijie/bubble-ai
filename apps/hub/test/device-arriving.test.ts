import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { WispClient } from "@bubble-ai/sdk";
import { buildHub } from "../src/app.ts";

let dir: string;
let token: string;
let built: Awaited<ReturnType<typeof buildHub>>;
let owner: WispClient;
let url: string;

async function start() {
  built = await buildHub({ dataDir: path.join(dir, "hub"), setupCode: false });
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  url = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  if (token) owner = new WispClient({ url, token });
}
/** A device calls in, and is known once its hello was handled. */
async function callIn(deviceToken: string, name: string) {
  const ws = new WebSocket(url.replace("http", "ws") + "/ws/node", { headers: { authorization: `Bearer ${deviceToken}` } });
  await new Promise<void>((resolve, reject) => {
    ws.on("message", (raw) => {
      if (JSON.parse(raw.toString()).type !== "welcome") return;
      ws.send(JSON.stringify({ type: "hello", nodeName: name, agents: [] }));
      resolve();
    });
    ws.on("error", reject);
  });
  for (let i = 0; i < 100 && !(await nodes()).find((n) => n.name === name)?.lastSeen; i++) await new Promise((r) => setTimeout(r, 20));
  return ws;
}
type Node = { id: string; name: string; online: boolean; arriving?: boolean; lastSeen: string | null };
const nodes = () => owner.request("GET", "/api/nodes") as Promise<Node[]>;
const node = async (name: string) => (await nodes()).find((n) => n.name === name)!;
const status = async (id: string) => ((await owner.request("GET", "/api/agents")) as { id: string; status: string }[]).find((a) => a.id === id)!.status;

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-arriving-"));
  await start();
  const setup = await (await fetch(url + "/api/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "me@example.com", name: "Me", password: "password123", features: "everything" }) })).json();
  token = setup.token;
  owner = new WispClient({ url, token });
});
afterAll(async () => {
  await built.app.close();
  await fs.rm(dir, { recursive: true, force: true });
});

describe("devices right after the hub starts", () => {
  it("are still arriving, not offline, until they call in or the wait is over", async () => {
    const mac = await owner.request("POST", "/api/nodes", { name: "Mac" });
    const pc = await owner.request("POST", "/api/nodes", { name: "PC" });
    await owner.request("POST", "/api/nodes", { name: "Never connected" });
    const onMac = await owner.request("POST", "/api/agents", { name: "Ada", handle: "ada", harness: "codex", nodeId: mac.node.id, greet: "later" });
    const onPc = await owner.request("POST", "/api/agents", { name: "Pip", handle: "pip", harness: "codex", nodeId: pc.node.id, greet: "later" });
    // a device that isn't there while the hub runs is offline at once, as ever
    expect(await status(onMac.id)).toBe("offline");
    await callIn(mac.token, "Mac");
    await callIn(pc.token, "PC");

    await built.app.close();
    await start();
    expect(await node("Mac")).toMatchObject({ online: false, arriving: true });
    expect((await node("Never connected")).arriving).toBeUndefined();
    expect(await status(onMac.id)).toBe("online");

    const ws = await callIn(mac.token, "Mac");
    expect(await node("Mac")).toMatchObject({ online: true });
    expect((await node("Mac")).arriving).toBeUndefined();

    // the wait ends: whoever is missing is offline, whoever is here stays
    (built.hub as unknown as { stopExpecting(): void }).stopExpecting();
    expect((await node("PC")).arriving).toBeUndefined();
    expect(await status(onPc.id)).toBe("offline");
    expect(await status(onMac.id)).toBe("online");

    // and one that goes away later is offline straight away
    ws.close();
    for (let i = 0; i < 100 && (await node("Mac")).online; i++) await new Promise((r) => setTimeout(r, 20));
    expect(await status(onMac.id)).toBe("offline");
  });
});
