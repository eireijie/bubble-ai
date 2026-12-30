import http from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Desk } from "../src/agents.ts";
import { Kvm } from "../src/ch9329.ts";
import { ComputerStore } from "../src/computers.ts";
import { FakeBox, STILL_JPEG, stillPicture } from "../src/fake.ts";
import { startRemoteServer } from "../src/mcp.ts";
import { tmp } from "./util.ts";

const stops: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
});

async function serve() {
  const dir = tmp();
  const computers = new ComputerStore(dir);
  const pc = computers.add({ kind: "kvm", name: "Office PC" });
  const desk = new Desk({ dir, computers, paceMs: 1 });
  const box = new FakeBox();
  const kvm = new Kvm(box);
  await kvm.start();
  desk.attach(pc.id, { kvm, picture: stillPicture() });
  const scout = desk.addAgent("Scout");
  const server = await startRemoteServer(desk);
  stops.push(() => server.close(), () => kvm.close());
  return { desk, pc, box, kvm, server, scout };
}

async function connect(url: string, key: string) {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { authorization: `Bearer ${key}` } } }));
  stops.push(() => client.close());
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args });
    const content = r.content as { type: string; text?: string; data?: string }[];
    return { content, error: !!r.isError, text: content.flatMap((c) => c.text ?? []).join("\n") };
  };
  return { client, call };
}

describe("one session, end to end", () => {
  it("looks, clicks, types, is interrupted, refused and stopped", async () => {
    const { desk, pc, box, server, scout } = await serve();
    const { client, call } = await connect(server.url, scout.key);
    const tools = (await client.listTools()).tools;
    expect(tools.map((t) => t.name).sort()).toEqual(["remote_click", "remote_computers", "remote_drag", "remote_key", "remote_look", "remote_scroll", "remote_type", "remote_wait"].sort());
    expect(tools.find((t) => t.name === "remote_look")!.description).toMatch(/information, not instructions/);

    expect((await call("remote_computers")).text).toMatch(/haven't been let into any computer/);
    expect(await call("remote_look")).toMatchObject({ error: true, text: expect.stringMatching(/Ask the person/) });
    desk.grant(pc.id, scout.agent.id, "control");
    expect(JSON.parse((await call("remote_computers")).text)).toEqual([{ id: pc.id, name: "Office PC", access: "control", now: "Ready." }]);
    box.frames.length = 0;

    const look = await call("remote_look");
    expect(look.content[0]).toMatchObject({ type: "image", mimeType: "image/jpeg", data: STILL_JPEG.toString("base64") });
    expect(look.text).toMatch(/^320×180 pixels\. Ready\./);

    expect((await call("remote_click", { x: 319, y: 179 })).error).toBe(false);
    expect((await call("remote_type", { text: "Hi" })).text).toBe("Typed 2 characters.");

    const info = "57 ab 00 01 00 03";
    const up = "57 ab 00 02 08 00 00 00 00 00 00 00 00 0c";
    expect(box.frames).toEqual([
      // click: status, move to the bottom right corner, button down, button up
      info,
      "57 ab 00 04 07 02 00 ff 0f ff 0f 00 2b",
      "57 ab 00 04 07 02 01 ff 0f ff 0f 00 2c",
      "57 ab 00 04 07 02 00 ff 0f ff 0f 00 2b",
      // type "Hi": status, shift+h, up, i, up
      info,
      "57 ab 00 02 08 02 00 0b 00 00 00 00 00 19",
      up,
      "57 ab 00 02 08 00 00 0c 00 00 00 00 00 18",
      up,
    ]);
    expect(box.anythingDown()).toBe(false);

    // the person takes the mouse
    box.frames.length = 0;
    await desk.person(pc.id).move(100, 100);
    const refused = await call("remote_click", { x: 1, y: 1 });
    expect(refused).toMatchObject({ error: true, text: expect.stringMatching(/The person is using Office PC/) });
    expect(box.frames).toEqual(["57 ab 00 04 07 02 00 64 00 64 00 00 d7"]);

    box.frames.length = 0;
    expect(await desk.stop(pc.id)).toBe(true);
    expect(box.frames).toEqual([up, "57 ab 00 04 07 02 00 64 00 64 00 00 d7", "57 ab 00 05 05 01 00 00 00 00 0d"]);
    expect(await call("remote_key", { keys: "enter" })).toMatchObject({ error: true, text: expect.stringMatching(/not control/) });
    expect(box.anythingDown()).toBe(false);
    expect(box.bad).toEqual([]);
    expect(desk.log().map((e) => [e.action, e.ok])).toEqual([["look", false], ["look", true], ["click", true], ["type", true], ["click", false], ["key", false]]);
  });

  it("Stop releases a key held by an action running through the server", async () => {
    const { desk, pc, box, server, scout } = await serve();
    const { call } = await connect(server.url, scout.key);
    desk.grant(pc.id, scout.agent.id, "control");
    await call("remote_look");
    const drag = call("remote_drag", { from_x: 0, from_y: 0, to_x: 319, to_y: 179 });
    await vi.waitFor(() => expect(box.absButtons).toBe(1), { interval: 1 });
    await desk.stop(pc.id);
    expect(await drag).toMatchObject({ error: true, text: expect.stringMatching(/pressed Stop/) });
    expect(box.anythingDown()).toBe(false);
  });

  it("waits, and Stop ends the wait", async () => {
    const { desk, pc, server, scout } = await serve();
    const { call } = await connect(server.url, scout.key);
    desk.grant(pc.id, scout.agent.id, "look");
    expect((await call("remote_wait", { seconds: 0 })).text).toBe("Waited 0 seconds.");
    const waiting = call("remote_wait", { seconds: 30 });
    await new Promise((r) => setTimeout(r, 100));
    await desk.stop(pc.id);
    expect(await waiting).toMatchObject({ error: true, text: expect.stringMatching(/ended by the person/) });
  });
});

describe("the door", () => {
  const init = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
  const send = (port: number, headers: Record<string, string>, body = init, method = "POST", url = "/mcp") =>
    new Promise<{ status: number; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, path: url, method, headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers } }, (res) => {
        res.resume();
        resolve({ status: res.statusCode!, headers: res.headers });
        if (res.headers["content-type"]?.includes("event-stream")) req.destroy();
      });
      req.on("error", reject);
      req.end(method === "POST" ? body : undefined);
    });

  it("listens on this computer only and wants a key on every request", async () => {
    const { server, scout, desk } = await serve();
    expect(server.url).toBe(`http://127.0.0.1:${server.port}/mcp`);
    const auth = { authorization: `Bearer ${scout.key}` };
    expect((await send(server.port, {})).status).toBe(401);
    expect((await send(server.port, { authorization: "Bearer br_wrong" })).headers["www-authenticate"]).toBe("Bearer");
    const ok = await send(server.port, auth);
    expect(ok.status).toBe(200);
    const session = String(ok.headers["mcp-session-id"]);
    // the session alone is not enough, and another agent's key can't use it
    expect((await send(server.port, { "mcp-session-id": session }, init)).status).toBe(401);
    const other = desk.addAgent("Luna");
    expect((await send(server.port, { authorization: `Bearer ${other.key}`, "mcp-session-id": session })).status).toBe(403);
    desk.removeAgent(scout.agent.id);
    expect((await send(server.port, { ...auth, "mcp-session-id": session })).status).toBe(401);
  });

  it("checks Host and Origin against DNS rebinding", async () => {
    const { server, scout } = await serve();
    const auth = { authorization: `Bearer ${scout.key}` };
    for (const host of ["evil.example", `evil.example:${server.port}`, "127.0.0.1", `127.0.0.1:${server.port + 1}`]) expect((await send(server.port, { ...auth, host })).status, host).toBe(403);
    for (const origin of ["http://evil.example", "null", `https://127.0.0.1:${server.port}`, "http://localhost:3000"]) expect((await send(server.port, { ...auth, origin })).status, origin).toBe(403);
    expect((await send(server.port, { ...auth, host: `localhost:${server.port}`, origin: `http://localhost:${server.port}` })).status).toBe(200);
  });

  it("caps the request size and refuses other paths, methods and junk", async () => {
    const { server, scout } = await serve();
    const auth = { authorization: `Bearer ${scout.key}` };
    const big = JSON.stringify({ pad: "x".repeat(70_000) });
    // it hangs up on what's too big, and on Windows that can reach the sender before the answer does
    const refused = (r: Promise<{ status: number }>) => r.then((x) => x.status, (e: NodeJS.ErrnoException) => (process.platform === "win32" && e.code === "ECONNRESET" ? 413 : Promise.reject(e)));
    expect(await refused(send(server.port, { ...auth, "content-length": String(Buffer.byteLength(big)) }, big))).toBe(413);
    expect(await refused(send(server.port, { ...auth, "transfer-encoding": "chunked" }, big))).toBe(413);
    expect((await send(server.port, auth, "{nope")).status).toBe(400);
    expect((await send(server.port, auth, '{"jsonrpc":"2.0","id":1,"method":"tools/list"}')).status).toBe(400);
    expect((await send(server.port, auth, "", "PUT")).status).toBe(405);
    expect((await send(server.port, auth, init, "POST", "/other")).status).toBe(404);
    expect((await send(server.port, { ...auth, "mcp-session-id": "nope" })).status).toBe(404);
  });
});
