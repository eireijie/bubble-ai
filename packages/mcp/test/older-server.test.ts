import { expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { WispClient } from "@bubble-ai/sdk";
import { createWispMcp } from "../src/server.ts";

/** What only a server from 0.1.24 on knows. */
const NEWER = /^(?:session|widget|mod|drive|pdf)_|^(?:bubble_guide|work_on_my_own|full_access_request|problem_report)$/;

/** The names of the tools an agent gets on a server that answers this to the one question about it. */
async function tools(answer: () => Response | Promise<Response>, lean = false) {
  const asked: string[] = [];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const fetch = (async (url: string) => {
    const at = new URL(url).pathname;
    asked.push(at);
    if (at === "/api/me") return json({ kind: "agent", agent: { id: "agt_1", handle: "scout", settings: {} }, workspace: { id: "ws_1", name: "Home" } });
    return at === "/api/drive/agent" ? answer() : json({ error: "not found" }, 404);
  }) as unknown as typeof globalThis.fetch;
  const [a, b] = InMemoryTransport.createLinkedPair();
  await (await createWispMcp(new WispClient({ url: "http://hub.test", token: "t", fetch }), { run: true, askFull: true, lean })).connect(a);
  const mcp = new Client({ name: "test", version: "0" });
  await mcp.connect(b);
  const list = (await mcp.listTools()).tools;
  await mcp.close();
  return { names: list.map((t) => t.name), shelf: list.find((t) => t.name === "more_tools")?.description ?? "", asked };
}
const notFound = () => new Response(JSON.stringify({ error: "not found" }), { status: 404 });

it("a server from before 0.1.24 has nothing for the newer tools to ask, so its agents aren't offered them", async () => {
  const { names, asked } = await tools(notFound);
  expect(names.filter((n) => NEWER.test(n))).toEqual([]);
  expect(names).toEqual(expect.arrayContaining(["chat_send", "memory_read", "task_delegate", "file_upload"]));
  // one question finds that out
  expect(asked.filter((at) => /^\/api\/(?:drive|sessions|widgets|mods|guide|work\/own|full-access)/.test(at))).toEqual(["/api/drive/agent"]);
  // nor on the shelf of an app that gets the short list
  const { shelf } = await tools(notFound, true);
  expect(shelf).toContain("watch_start");
  expect(shelf).not.toMatch(/session_list|widget_set|bubble_guide|mod_run|work_on_my_own|drive_move/);
});

it("a server that knows them, or one that only answers late, badly or not at all, still has them", async () => {
  const answers = {
    knows: () => new Response(JSON.stringify({ pdf: false })),
    late: () => new Promise<Response>((r) => setTimeout(() => r(new Response(JSON.stringify({ pdf: false }))), 50)),
    broken: () => new Response("Bad gateway", { status: 502 }),
    refused: () => new Response(JSON.stringify({ error: "forbidden" }), { status: 403 }),
    gone: () => Promise.reject(new TypeError("fetch failed")),
  };
  for (const [how, answer] of Object.entries(answers)) {
    const { names } = await tools(answer);
    expect(names, how).toEqual(expect.arrayContaining(["session_list", "session_stop", "widget_set", "bubble_guide", "mod_check", "mod_run", "work_on_my_own", "full_access_request", "drive_list", "drive_write"]));
  }
});
