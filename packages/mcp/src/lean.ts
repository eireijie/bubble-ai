import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

type Result = { content: { type: "text"; text: string }[]; isError?: boolean };
type Run = (args: Record<string, unknown>, extra: unknown) => Promise<Result>;

/**
 * The tools nearly every chat uses. A harness that can't look tools up by itself (Codex and Claude
 * Code can) puts every tool it's given in front of the model with every message, and all of Bubble
 * AI's together are about 13,000 tokens. It gets these, plus `more_tools` and `use_tool` for the rest.
 */
const CORE = new Set([
  "chat_send",
  "chat_read",
  "chat_status",
  "message_person",
  "memory_search",
  "memory_read",
  "memory_write",
  "memory_remember",
  "drive_list",
  "drive_read",
  "drive_write",
  "file_upload",
  "task_delegate",
  "task_update",
  "approval_request",
  "followup_set",
  "computer_screenshot",
  "computer_click",
  "computer_type",
  "computer_key",
  "computer_scroll",
  "computer_open",
  "computer_ask_human",
  // there only while a person shares their Mac, live: finding one on the shelf would be a long silence
  "screen_see",
  "screen_show",
  "screen_clear",
  "mac_look",
  "mac_do",
  // asked for mid-conversation ("do that on your computer instead")
  "work_on_my_own",
]);

/**
 * Keep every tool but the core ones on a shelf, reached by name. Call before registering any tool;
 * the returned function adds the two tools that open the shelf, once everything is on it.
 */
export function shelveTools(server: McpServer): () => void {
  const shelf = new Map<string, { description: string; shape: z.ZodRawShape; run: Run }>();
  const register = server.registerTool.bind(server) as (name: string, config: unknown, run: unknown) => unknown;
  server.registerTool = ((name: string, config: { description?: string; inputSchema?: z.ZodRawShape }, run: Run) => {
    if (CORE.has(name)) return register(name, config, run);
    const tool = { description: config.description ?? "", shape: config.inputSchema ?? {}, run };
    shelf.set(name, tool);
    // what a caller may do with a tool it registered: take it away again (PDF tools without the converter), or put it back
    const off = () => void shelf.delete(name);
    return { disable: off, remove: off, enable: () => void shelf.set(name, tool) };
  }) as unknown as McpServer["registerTool"];

  return () => {
    const names = [...shelf.keys()].sort();
    if (!names.length) return;
    const text = (t: string, isError = false): Result => ({ content: [{ type: "text", text: t }], ...(isError ? { isError } : {}) });
    register(
      "more_tools",
      {
        description: `The rest of Bubble AI's tools, kept out of the way until needed. When your instructions name a tool you don't see, or a job needs one, get what it does and takes here, then call it with use_tool: ${names.join(", ")}.`,
        inputSchema: { names: z.array(z.string()).min(1).max(12).describe("the tools you want to know about") },
      },
      async ({ names: asked }: { names: string[] }) =>
        text(
          asked
            .map((n) => {
              const t = shelf.get(own(n));
              return t ? `${own(n)}(${signature(t.shape)})\n${t.description}` : `${n}: there's no such tool on the shelf${CORE.has(own(n)) ? "; you have it already, call it directly" : ""}.`;
            })
            .join("\n\n"),
        ),
    );
    register(
      "use_tool",
      {
        description: "Call one of the tools listed in more_tools (look it up there first, so you know what it takes).",
        inputSchema: { name: z.string(), arguments: z.record(z.unknown()).optional().describe("what the tool takes, as more_tools shows it") },
      },
      async ({ name, arguments: args }: { name: string; arguments?: Record<string, unknown> }, extra: unknown) => {
        const t = shelf.get(own(name));
        if (!t) return text(`There's no tool "${name}" here.${CORE.has(own(name)) ? " You have it already: call it directly." : " more_tools lists them."}`, true);
        const parsed = z.object(t.shape).safeParse(args ?? {});
        if (!parsed.success) return text(`${own(name)} didn't run: ${parsed.error.issues.map((i) => `${i.path.join(".") || "arguments"}: ${i.message}`).join("; ")}.\nIt takes: ${own(name)}(${signature(t.shape)})`, true);
        return t.run(parsed.data, extra);
      },
    );
  };
}

/** "mcp__wisp__watch_start" or "wisp.watch_start" → "watch_start". Hermes's service says "mcp__editor_wisp_1a2b3c4d__watch_start" */
const own = (name: string) => name.trim().replace(/^(?:mcp__)?(?:editor_)?(?:wisp|warren)(?:_[0-9a-f]{8})?(?:__|[./:])/, "");

/** What a tool takes, in a line a model reads at a fraction of the size of its JSON Schema: `channel: string, limit?: number — how many`. */
export function signature(shape: z.ZodRawShape): string {
  const fields = Object.entries(shape).map(([key, type]) => {
    const about = describe(type);
    return `${key}${type.isOptional() ? "?" : ""}: ${typeText(type)}${about ? ` /* ${about} */` : ""}`;
  });
  return fields.length ? `{ ${fields.join(", ")} }` : "";
}

/** A field's own description, or the one inside its optional/default wrapper. */
function describe(t: z.ZodTypeAny): string {
  for (let at: z.ZodTypeAny | undefined = t; at; at = at._def.innerType) if (at.description) return at.description;
  return "";
}

function typeText(t: z.ZodTypeAny): string {
  const d = t._def;
  switch (d.typeName) {
    case "ZodOptional":
    case "ZodDefault":
      return typeText(d.innerType);
    case "ZodNullable":
      return `${typeText(d.innerType)} | null`;
    case "ZodEffects":
      return typeText(d.schema);
    case "ZodString":
      return "string";
    case "ZodNumber":
      return "number";
    case "ZodBoolean":
      return "boolean";
    case "ZodEnum":
      return (d.values as string[]).map((v) => JSON.stringify(v)).join(" | ");
    case "ZodLiteral":
      return JSON.stringify(d.value);
    case "ZodArray":
      return `[${typeText(d.type)}]`;
    case "ZodRecord":
      return `{ [key]: ${typeText(d.valueType)} }`;
    case "ZodUnion":
    case "ZodDiscriminatedUnion":
      return [...(Array.isArray(d.options) ? d.options : d.options.values())].map((o: z.ZodTypeAny) => typeText(o)).join(" | ");
    case "ZodObject":
      return signature((t as z.ZodObject<z.ZodRawShape>).shape);
    default:
      return "any";
  }
}
