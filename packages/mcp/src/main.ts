#!/usr/bin/env -S npx tsx
import { readFileSync } from "node:fs";
import { envVar } from "@bubble-ai/core";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { WispClient } from "@bubble-ai/sdk";
import { createWispMcp } from "./server.ts";

/**
 * wisp-mcp: stdio MCP server.
 *   BUBBLE_URL    hub URL (default http://localhost:4747)
 *   BUBBLE_TOKEN  agent token, or node token together with BUBBLE_AGENT
 *   BUBBLE_AGENT  agent id when using a node token
 *   BUBBLE_RUN    the request this server works on (set by the device for each run)
 *   BUBBLE_RUN_FILE  a file holding the request it works on now, read on every call, instead of
 *                 BUBBLE_RUN. A harness process kept between messages (a live Claude Code session)
 *                 keeps this server too, and the device rewrites the file each turn.
 *   BUBBLE_TOOLS  "lean" for a harness that can't look tools up by itself: the everyday ones, and
 *                 more_tools / use_tool for the rest (see lean.ts)
 */
const url = envVar("URL") ?? "http://localhost:4747";
const token = envVar("TOKEN");
if (!token) {
  console.error("wisp-mcp: set BUBBLE_TOKEN (create one in Bubble AI under Agent → Connect)");
  process.exit(1);
}

const runFile = envVar("RUN_FILE");
// with a run file, its id only: BUBBLE_RUN would name the first turn's run, long finished
const runId = runFile ? () => currentRun(runFile) : envVar("RUN");
const server = await createWispMcp(new WispClient({ url, token, agentId: envVar("AGENT"), runId }), { run: !!runId, lean: envVar("TOOLS") === "lean" });

function currentRun(file: string): string | undefined {
  try {
    return readFileSync(file, "utf8").trim() || undefined;
  } catch {
    return undefined;
  }
}
await server.connect(new StdioServerTransport());
