import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { lookText, type MacAnswer, type MacRequest } from "@bubble-ai/core";
import type { WispClient } from "@bubble-ai/sdk";

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
type Safe = <A>(fn: (a: A) => Promise<{ content: Content[] }>) => (a: A) => Promise<{ content: Content[]; isError?: boolean }>;

/** After a step the app needs a moment before its window says what happened. */
const SETTLE_MS = 350;

/** Tools for working in the apps on a person's own Mac, while they're on a call with the agent there (core mac-work.ts). */
export function registerMacTools(server: McpServer, client: WispClient, person: string, safe: Safe) {
  const ask = async (request: MacRequest): Promise<MacAnswer> => {
    const a = await client.mac(request);
    if (!a.ok) throw new Error(a.error ?? "That didn't work on their Mac.");
    return a;
  };
  const look = async (app: string, note = "", picture = false) => {
    const a = await ask({ op: "look", app, picture });
    const content: Content[] = [{ type: "text", text: `${note ? `${note}\n` : ""}${lookText(a)}` }];
    if (a.image) content.unshift({ type: "image", data: a.image, mimeType: "image/jpeg" });
    return { content };
  };

  server.registerTool(
    "mac_apps",
    { description: `The apps on ${person}'s Mac they've allowed you to use so far. Which others are open is theirs to tell you.`, inputSchema: {} },
    safe(async () => {
      const apps = (await ask({ op: "apps" })).apps ?? [];
      return { content: [{ type: "text", text: apps.length ? apps.map((a) => a.name).join("\n") : `None yet. Look at the one ${person} named and they'll be asked to allow it.` }] };
    }),
  );
  server.registerTool(
    "mac_look",
    {
      description: `Read one app's window on ${person}'s Mac as numbered lines (buttons, boxes, text). The first time you use an app, ${person} is asked to allow it, so say why out loud first. Set picture when how it looks matters.`,
      inputSchema: { app: z.string().describe('the app\'s name, e.g. "Numbers"'), picture: z.boolean().optional() },
    },
    safe(async ({ app, picture }) => look(app, "", !!picture)),
  );
  server.registerTool(
    "mac_do",
    {
      description: [
        `One step in an app on ${person}'s Mac; you get the window back afterwards. ${person} keeps the pointer and keyboard.`,
        "press: a button, link, row or checkbox (n). fill: replace what a box says (n, text). type: add text where typing goes, or in box n. key: Enter, Tab, Escape or a shortcut such as cmd+s. menu: a menu command by its path, [\"File\", \"Export as PDF…\"]. scroll: direction, pages, and n for what to scroll.",
        `The last step of anything that buys, sends, posts, deletes or can't be undone: ${person}'s Mac asks them to allow that very step, so say out loud what it will do first. If they say not now, stop and ask what they'd like.`,
        "n and look come from the latest look.",
      ].join(" "),
      inputSchema: {
        app: z.string(),
        do: z.enum(["press", "fill", "type", "key", "menu", "scroll"]),
        look: z.number().int().optional().describe("the look n is from"),
        n: z.number().int().optional(),
        text: z.string().optional(),
        keys: z.string().optional(),
        path: z.array(z.string()).optional(),
        direction: z.enum(["up", "down", "left", "right"]).optional(),
        pages: z.number().optional(),
      },
    },
    safe(async (a) => {
      const missing = (what: string) => new Error(`${a.do} needs ${what}.`);
      const at = () => { if (a.look === undefined || a.n === undefined) throw missing("look and n, from the latest look"); return { look: a.look, n: a.n }; };
      const maybe = a.look !== undefined && a.n !== undefined ? { look: a.look, n: a.n } : {};
      let request: MacRequest;
      if (a.do === "press") request = { op: "press", app: a.app, ...at() };
      else if (a.do === "fill") { if (a.text === undefined) throw missing("text"); request = { op: "fill", app: a.app, ...at(), text: a.text }; }
      else if (a.do === "type") { if (!a.text) throw missing("text"); request = { op: "type", app: a.app, ...maybe, text: a.text }; }
      else if (a.do === "key") { if (!a.keys) throw missing("keys"); request = { op: "key", app: a.app, keys: a.keys }; }
      else if (a.do === "menu") { if (!a.path?.length) throw missing("path"); request = { op: "menu", app: a.app, path: a.path }; }
      else { if (!a.direction) throw missing("direction"); request = { op: "scroll", app: a.app, ...maybe, direction: a.direction, ...(a.pages ? { pages: a.pages } : {}) }; }
      const done = await ask(request);
      await new Promise((r) => setTimeout(r, SETTLE_MS));
      return look(a.app, done.value !== undefined ? `Done. It now says ${JSON.stringify(done.value)}.` : "Done.");
    }),
  );
}
