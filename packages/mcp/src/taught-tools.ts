import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { TaughtWork } from "@bubble-ai/core";
import type { WispClient } from "@bubble-ai/sdk";

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
type Safe = <A>(fn: (a: A) => Promise<{ content: Content[] }>) => (a: A) => Promise<{ content: Content[]; isError?: boolean }>;
type Work = Extract<TaughtWork, { taskId: string }>;

const said = (t: string) => ({ content: [{ type: "text" as const, text: t }] });

/**
 * Tools for a request about a taught task (core taught.ts): hand in the plan, or say how trying it
 * went. The shapes here stay loose on purpose: Bubble AI checks everything and answers with what's
 * wrong in plain sentences, so it can be put right.
 */
export function registerTaughtTools(server: McpServer, client: WispClient, work: Work, safe: Safe) {
  if (work.what === "plan") {
    server.registerTool(
      "taught_plan",
      {
        description: `Hand in your plan for "${work.name}", the task ${work.person} showed you, as a whole. ${work.saves ? "Once it passes its checks it's saved as your skill." : `${work.person} reads it, changes what they like and saves it; handing it in doesn't save it.`}`,
        inputSchema: {
          name: z.string().describe("short, like 'File expenses'"),
          description: z.string().optional().describe("what it's for, one line"),
          says: z.array(z.string()).optional().describe("what they might say to have it done"),
          inputs: z
            .array(z.object({ key: z.string().describe("written {{key}} in the steps"), label: z.string(), kind: z.enum(["text", "date", "number", "choice", "file"]).optional(), example: z.string().optional().describe("what it was when they showed it"), usual: z.string().optional().describe("used when nobody says"), choices: z.array(z.string()).optional() }))
            .optional()
            .describe("what changes from one time to the next; never a password, PIN, code or card"),
          steps: z
            .array(z.object({ id: z.string().optional(), say: z.string().describe("one plain sentence"), when: z.string().optional(), check: z.string().optional().describe("how you know it worked"), otherwise: z.enum(["ask", "again", "skip", "stop"]).optional(), final: z.boolean().optional().describe("sends, buys, deletes or changes something for good"), instead: z.string().optional().describe("a faster way through a connected app"), from: z.array(z.string()).optional().describe("ids of the recorded steps it came from") }))
            .describe("in order"),
          result: z.string().optional().describe("what you hand over at the end"),
          needs: z.array(z.string()).optional().describe("apps and connected services"),
          logins: z.array(z.string()).optional().describe("sign-ins, by their Vault name"),
          runs: z.enum(["own", "mine"]).optional().describe("mine: only together on their own computer"),
        },
      },
      safe(async (plan) => {
        const r = await client.handInPlan(work.taskId, plan);
        if (r.saved) return said(`Handed in and saved as your skill /${r.saved}. Tell ${work.person} in a sentence or two what you learned, and anything you're unsure of.`);
        if (r.notSaved) return said(`Handed in, but not saved: ${r.notSaved} Tell ${work.person}.`);
        return said(`Handed in. Tell ${work.person} in a sentence or two that it's ready to read, and anything you're unsure of.`);
      }),
    );
    return;
  }
  server.registerTool(
    "taught_done",
    {
      description: `Say how your try of "${work.name}" went, when you're done or stuck: whether it worked, and one line for each step you did.`,
      inputSchema: {
        ok: z.boolean(),
        note: z.string().optional().describe("anything they should know"),
        steps: z.array(z.object({ id: z.string(), ok: z.boolean(), why: z.string().optional().describe("when it didn't work, in one line") })),
      },
    },
    safe(async (report) => {
      await client.taughtDone(work.taskId, work.tryId!, report);
      return said("Noted. Now tell them how it went in a sentence or two.");
    }),
  );
}
