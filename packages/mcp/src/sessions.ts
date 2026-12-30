import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { WispClient } from "@bubble-ai/sdk";
import { SESSION_STATES, type Session } from "@bubble-ai/core";

type Result = { content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[]; isError?: boolean };

interface Helpers {
  text: (t: string) => Result;
  safe: <A>(fn: (a: A) => Promise<Result>) => (a: A) => Promise<Result>;
}

/** One session as a few lines an agent can act on. */
export function sessionLines(s: Session): string {
  const where = s.channelName ? (s.dm ? ` in a DM` : ` in #${s.channelName}`) : "";
  const head = `${s.id} · @${s.agentHandle} · ${s.state}${where}${s.background ? " (its own check)" : ""}`;
  const detail = [s.asked && `asked: ${s.asked}`, s.step && `now: ${s.step}`, s.note, `${s.app.label}${s.app.model ? ` (${s.app.model})` : ""}${s.device ? ` on ${s.device.name}${s.device.online ? "" : " (offline)"}` : ""}`, `last activity ${s.lastActivityAt}`].filter(Boolean);
  const subs = s.subAgents.map((a) => `    sub-agent ${a.name}: ${a.state}${a.task ? `, ${a.task}` : ""}`);
  return [head, `  ${detail.join(" · ")}`, ...subs].join("\n");
}

export function registerSessionTools(server: McpServer, client: WispClient, { text, safe }: Helpers) {
  server.registerTool(
    "session_list",
    {
      description: "What you, and the agents you made, are working on or last did: one line per chat, with state, what was asked, the current step and sub-agents. Working ones come first.",
      inputSchema: { state: z.enum(SESSION_STATES).optional(), limit: z.number().int().min(1).max(100).optional() },
    },
    safe(async ({ state, limit }: { state?: (typeof SESSION_STATES)[number]; limit?: number }) => {
      const r = await client.sessions({ state, limit: limit ?? 20 });
      if (!r.sessions.length) return text(state ? `No ${state} sessions.` : "No sessions.");
      return text([...r.sessions.map(sessionLines), ...(r.total > r.sessions.length ? [`…and ${r.total - r.sessions.length} more.`] : [])].join("\n"));
    }),
  );

  server.registerTool(
    "session_stop",
    {
      description: "Stop a session of yours or of an agent you made (an id from session_list), with its sub-agents. Not the one you're working in now: end your reply to finish that.",
      inputSchema: { session_id: z.string().max(400) },
    },
    safe(async ({ session_id }: { session_id: string }) => text((await client.stopSession(session_id)).message)),
  );
}
