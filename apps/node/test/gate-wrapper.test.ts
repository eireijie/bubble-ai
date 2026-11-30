import { describe, expect, it } from "vitest";
import { GateRelay } from "../src/gate-wrapper.ts";

/** bubble-ai-gate between a harness and a local app: what reaches the app, and what the harness hears. */
function relay(check: (body: any) => Promise<{ allow: boolean; text?: string }>) {
  const toApp: string[] = [];
  const toHarness: string[] = [];
  const asked: any[] = [];
  const r = new GateRelay({ hub: "", token: "", runId: "run_1", connectorId: "conn_1", check: (b) => (asked.push(b), check(b)) }, (l) => toApp.push(l), (l) => toHarness.push(l));
  return { r, toApp, toHarness, asked };
}

const call = (id: number, name: string, args: unknown = {}) => JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });

describe("bubble-ai-gate", () => {
  it("passes the handshake and lists through, and learns the app's hints", async () => {
    const { r, toApp, toHarness, asked } = relay(async () => ({ allow: true }));
    await r.fromHarness(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }));
    expect(toApp).toHaveLength(1);
    r.fromApp(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { tools: [{ name: "read_file", annotations: { readOnlyHint: true } }] } }));
    expect(toHarness).toHaveLength(1);
    await r.fromHarness(call(2, "read_file", { path: "a" }));
    expect(asked[0]).toMatchObject({ connectorId: "conn_1", tool: "read_file", hints: { readOnlyHint: true } });
    expect(toApp).toHaveLength(2);
  });

  it("answers a held call itself; the app never sees it", async () => {
    const { r, toApp, toHarness } = relay(async () => ({ allow: false, text: "Not done yet: waiting for Me." }));
    await r.fromHarness(call(7, "delete_file", { path: "/important" }));
    expect(toApp).toHaveLength(0);
    expect(JSON.parse(toHarness[0])).toEqual({ jsonrpc: "2.0", id: 7, result: { content: [{ type: "text", text: "Not done yet: waiting for Me." }], isError: false } });
  });

  it("runs nothing when the hub can't be asked", async () => {
    const { r, toApp, toHarness } = relay(async () => {
      throw new Error("offline");
    });
    await r.fromHarness(call(3, "send_message"));
    expect(toApp).toHaveLength(0);
    expect(toHarness[0]).toContain("couldn't check this (offline)");
  });
});

describe("bubble-ai-gate as a VM gets it", () => {
  it("runs as one file with plain node: a held call never reaches the app, an allowed one does", async () => {
    const { spawn } = await import("node:child_process");
    const fs = await import("node:fs/promises");
    const http = await import("node:http");
    const os = await import("node:os");
    const path = await import("node:path");
    const readline = await import("node:readline");
    const { gateBundle } = await import("../src/vm-tools.ts");
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-gate-vm-"));
    const bundle = await gateBundle();
    await fs.writeFile(path.join(dir, "gate.mjs"), bundle.code);
    // a local app that answers every call with what it was asked
    await fs.writeFile(path.join(dir, "app.mjs"), `import readline from "node:readline";
readline.createInterface({ input: process.stdin }).on("line", (l) => { const m = JSON.parse(l); process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: "app ran " + m.params.name }] } }) + "\\n"); });`);
    const checks: any[] = [];
    const hubServer = http.createServer(async (req, res) => {
      let b = "";
      for await (const c of req) b += c;
      const body = JSON.parse(b);
      checks.push({ ...body, auth: req.headers.authorization, run: req.headers["x-wisp-run"] });
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body.tool === "delete_file" ? { allow: false, text: "Not done yet: waiting for Me." } : { allow: true }));
    });
    await new Promise<void>((r) => hubServer.listen(0, "127.0.0.1", r));
    const hub = `http://127.0.0.1:${(hubServer.address() as { port: number }).port}`;
    const child = spawn(process.execPath, [path.join(dir, "gate.mjs"), process.execPath, path.join(dir, "app.mjs")], { env: { ...process.env, BUBBLE_URL: hub, BUBBLE_TOKEN: "wr_agent_t", BUBBLE_RUN: "run_9", BUBBLE_GATE_CONNECTOR: "conn_9" }, stdio: ["pipe", "pipe", "inherit"] });
    const lines: any[] = [];
    readline.createInterface({ input: child.stdout! }).on("line", (l) => lines.push(JSON.parse(l)));
    child.stdin!.write(call(1, "delete_file", { path: "/x" }) + "\n");
    child.stdin!.write(call(2, "read_file", { path: "/y" }) + "\n");
    for (let i = 0; i < 200 && lines.length < 2; i++) await new Promise((r) => setTimeout(r, 25));
    child.kill();
    hubServer.close();
    await fs.rm(dir, { recursive: true, force: true });
    expect(lines.find((l) => l.id === 1).result.content[0].text).toBe("Not done yet: waiting for Me.");
    expect(lines.find((l) => l.id === 2).result.content[0].text).toBe("app ran read_file");
    expect(checks[0]).toMatchObject({ connectorId: "conn_9", tool: "delete_file", auth: "Bearer wr_agent_t", run: "run_9" });
  }, 30_000);
});
