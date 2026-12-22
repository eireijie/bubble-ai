import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { WispClient } from "@bubble-ai/sdk";
import { CUSTOM_WIDGET_KINDS, WIDGET_CONTENT, WIDGET_LIMITS, type CustomWidget } from "@bubble-ai/core";

type Result = { content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[]; isError?: boolean };

interface Helpers {
  text: (t: string) => Result;
  safe: <A>(fn: (a: A) => Promise<Result>) => (a: A) => Promise<Result>;
  channel: (ref: string) => Promise<{ id: string; name: string }>;
}

const NOT_SHOWN = "Saved, but it isn't showing: they have no Bubble AI widget on their iPhone. Tell them that, not that it's on their phone";

/** One widget as a line: what it shows now. */
export function widgetLine(w: CustomWidget): string {
  const shows =
    w.kind === "number" ? `${w.value}${w.caption ? ` (${w.caption})` : ""}`
    : w.kind === "progress" ? `${w.current} of ${w.total}${w.unit ? ` ${w.unit}` : ""}`
    : w.kind === "list" ? w.items.map((i) => `${i.done ? "✓ " : ""}${i.label}${i.value ? ` ${i.value}` : ""}`).join("; ")
    : w.kind === "note" ? w.text
    : `until ${w.until}`;
  return `${w.key} · ${w.kind} · "${w.title}": ${shows} · updated ${w.updatedAt}`;
}

/**
 * Widgets on the person's iPhone that an agent fills in. The hub decides who it's for (whoever the
 * agent is working for), keeps each agent to its own, and enforces the limits.
 */
export function registerWidgetTools(server: McpServer, client: WispClient, { text, safe, channel }: Helpers) {
  server.registerTool(
    "widget_set",
    {
      description:
        "Put a small widget on the iPhone Home Screen of the person you're working for, or update it: for something they want to glance at (\"keep an eye on my flour stock on my phone\", a countdown, a score, a short checklist). Same key = same widget, so update it in place. Keep it current from your routines and background checks by calling this again, without posting a chat message about the update. kind decides the fields: number {value, caption?, progress? 0-1 draws a ring}, progress {current, total, unit?}, list {items: [{label, value?, done?}]}, note {text}, countdown {until: ISO time with offset}. They add it to their screen themselves. Never put secrets in one; it shows on a locked phone.",
      inputSchema: {
        key: z.string().describe("your short name for it, e.g. flour-stock"),
        kind: z.enum(CUSTOM_WIDGET_KINDS),
        title: z.string().describe(`up to ${WIDGET_LIMITS.title} characters`),
        value: z.string().optional().describe(`number: up to ${WIDGET_LIMITS.value} characters, e.g. 62%`),
        caption: z.string().optional(),
        progress: z.number().optional(),
        current: z.number().optional(),
        total: z.number().optional(),
        unit: z.string().optional(),
        items: z.array(z.object({ label: z.string(), value: z.string().optional(), done: z.boolean().optional() })).optional().describe(`up to ${WIDGET_LIMITS.rows}`),
        text: z.string().optional().describe(`note: up to ${WIDGET_LIMITS.note} characters`),
        until: z.string().optional(),
        chat: z.string().optional().describe("the chat tapping it opens; left out, this one"),
        stale_after_minutes: z.number().int().optional().describe("show it as out of date if you haven't updated it by then"),
      },
    },
    safe(async ({ key, chat, stale_after_minutes, ...fields }: { key: string; chat?: string; stale_after_minutes?: number; [field: string]: unknown }) => {
      const given = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
      const parsed = WIDGET_CONTENT.safeParse(given);
      if (!parsed.success) throw new Error(parsed.error.issues.map((i) => (i.code === "unrecognized_keys" ? `a ${String(fields.kind)} widget has no ${i.keys.join(", ")}` : `${i.path.join(".")}: ${i.message}`)).join("; "));
      const channelId = chat ? (await channel(chat)).id : undefined;
      const { widget, onPhone } = await client.setWidget({ key, content: parsed.data, ...(channelId ? { channelId } : {}), ...(stale_after_minutes ? { staleAfterMinutes: stale_after_minutes } : {}) });
      return text(`${onPhone ? "On their phone" : NOT_SHOWN}: ${widgetLine(widget)}`);
    }),
  );

  server.registerTool(
    "widget_list",
    { description: "The widgets you made for the person you're working for, and what each shows now.", inputSchema: {} },
    safe(async () => {
      const r = await client.widgets();
      const lines = r.widgets.map(widgetLine).join("\n") || "You have no widgets for them.";
      return text(r.off ? `They turned your widgets off, so these don't show.\n${lines}` : r.widgets.length && !r.onPhone ? `${NOT_SHOWN}:\n${lines}` : lines);
    }),
  );

  server.registerTool(
    "widget_remove",
    { description: "Take one of your widgets off the person's phone, when it's no longer useful or they ask.", inputSchema: { key: z.string() } },
    safe(async ({ key }: { key: string }) => {
      const found = (await client.widgets()).widgets.find((w) => w.key === key || w.id === key);
      if (!found) throw new Error(`you have no widget "${key}"`);
      await client.removeWidget(found.id);
      return text(`Removed "${found.title}".`);
    }),
  );
}
