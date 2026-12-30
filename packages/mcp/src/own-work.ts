import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { WispClient } from "@bubble-ai/sdk";

type Result = { content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[]; isError?: boolean };

interface Helpers {
  text: (t: string) => Result;
  safe: <A>(fn: (a: A) => Promise<Result>) => (a: A) => Promise<Result>;
}

/** A task done beside the chat, on the agent's own computer (hub own-work.ts). */
export function registerOwnWork(server: McpServer, client: WispClient, { text, safe }: Helpers) {
  server.registerTool(
    "work_on_my_own",
    {
      description:
        "Do a task beside this chat, on your own computer, so they aren't kept waiting: when they say \"do that on your computer instead\", or it'll take a long while. It starts with only your task and the files and things pointed at in their message, so say all it needs. The result comes back to this chat by itself.",
      inputSchema: { task: z.string().min(1).max(8000).describe("the whole task, in your words") },
    },
    safe(async ({ task }: { task: string }) => text((await client.workOnMyOwn(task)).message)),
  );
}
