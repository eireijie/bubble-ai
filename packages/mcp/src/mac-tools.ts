import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { MARK_KINDS, lookText, macAllows, oneLine, quoted, seeText, type MacAnswer, type MacMode, type MacRequest, type ScreenMark } from "@bubble-ai/core";
import type { WispClient } from "@bubble-ai/sdk";

type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };
type Safe = <A>(fn: (a: A) => Promise<{ content: Content[] }>) => (a: A) => Promise<{ content: Content[]; isError?: boolean }>;

/** After a step the app needs a moment before its window says what happened. */
const SETTLE_MS = 350;
/** For a step that left its window reading just as before. Without it an agent takes the step for lost and does it again. */
const UNCHANGED = "Done, once. Nothing in the window reads differently yet, which can be normal or take a moment. Don't do it again because of that: look again, or tell them.";
/** The same where there's no earlier look to compare with, as when a step is the first thing in a turn. */
const UNSURE = "Done, once. If nothing in the window reads differently yet, that can be normal or take a moment: don't do it again because of that.";

/** What ended a wait, in words the agent can go on from. */
const AFTER = {
  changed: "They did something and the screen changed: look again.",
  next: "They pressed Next.",
  timeout: "Nothing happened for 45 seconds: ask if they need help, or wait again.",
} as const;

const PART = z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() });
const SPOT = z.object({
  see: z.number().int().optional().describe("a see's number, with n or part"),
  look: z.number().int().optional().describe("or a look's number, with n"),
  n: z.number().int().optional().describe("a numbered thing there"),
  part: PART.optional().describe("or a place in that see's picture, 0 to 1"),
  pick: z.string().optional().describe("or the id of something they pointed at"),
});

function markAt(s: z.infer<typeof SPOT>): ScreenMark["at"] {
  if (s.pick !== undefined) return { pick: s.pick };
  if (s.see !== undefined && s.n !== undefined) return { see: s.see, n: s.n };
  if (s.see !== undefined && s.part) return { see: s.see, part: s.part };
  if (s.look !== undefined && s.n !== undefined) return { look: s.look, n: s.n };
  throw new Error("Say where: see and n (a numbered thing), see and part (a place in that picture), look and n, or pick.");
}

/**
 * Tools for a person's screen and apps while they share their Mac with the agent (core mac-work.ts):
 * only those the way they're on allows. `mode` null: an older page, which only works in apps.
 */
export function registerMacTools(server: McpServer, client: WispClient, person: string, safe: Safe, mode: MacMode | null) {
  /** The next step there; `waited` says when their Mac held it until they stopped using that app. */
  const ask = async (request: MacRequest): Promise<{ a: MacAnswer; waited: string }> => {
    const a = await client.mac(request);
    // names and words in any of this came off their screen: none of them may start a line of its own
    if (!a.ok) throw new Error(oneLine(a.error ?? "") || "That didn't work on their Mac.");
    return { a, waited: a.code === "waited" ? `They were using ${oneLine(a.app ?? ("app" in request ? request.app : "that window"))}, so this waited until they stopped.\n` : "" };
  };
  const result = (text: string, image?: string) => ({ content: [...(image ? [{ type: "image" as const, data: image, mimeType: "image/jpeg" }] : []), { type: "text" as const, text }] });
  /** Each app's window as it was last given here: the look's number, and what it read without that number. */
  const given = new Map<string, { look?: number; reads: string }>();
  /** `note` hears whether the window reads as it did the last time it was given, null when that can't be said: it never was, or it wasn't the look a step named (`from`). */
  const look = async (app: string, note: (same: boolean | null) => string = () => "", picture = false, from?: number) => {
    const { a, waited } = await ask({ op: "look", app, picture });
    const name = a.app ?? app, before = given.get(name), reads = lookText({ ...a, look: 0 });
    given.set(name, { look: a.look, reads });
    const said = note(before && (from === undefined || before.look === from) ? before.reads === reads : null);
    return result(`${waited}${said ? `${said}\n` : ""}${lookText(a)}`, a.image);
  };

  if (mode) {
    server.registerTool(
      "screen_see",
      {
        description: `See what ${person} shares from their Mac now: its words and numbered things, their pointer, what changed lately, and what was said in its sound, if shared. picture when how it looks matters; part to see a piece closer (0 to 1); forget when they ask you to.`,
        inputSchema: { picture: z.boolean().optional(), part: PART.optional(), forget: z.boolean().optional() },
      },
      safe(async ({ picture, part, forget }) => {
        const { a, waited } = await ask({ op: "see", ...(picture ? { picture } : {}), ...(part ? { part } : {}), ...(forget ? { forget } : {}) });
        return forget ? result("Their Mac cleared what it kept of the last few minutes, and the words it sent ahead of their message are gone. What they sent you in a message stays until they delete that message, and your app may still remember what you saw.") : result(`${waited}${seeText(a)}`, a.image);
      }),
    );
  }
  if (mode && macAllows(mode, "mark")) {
    server.registerTool(
      "screen_show",
      {
        description: `Point at or draw on ${person}'s screen; it replaces what's drawn. differ pairs two that aren't the same. wait answers once the screen changes or they press Next.`,
        inputSchema: {
          marks: z.array(z.object({ kind: z.enum(MARK_KINDS), at: SPOT, from: SPOT.optional().describe("where an arrow starts"), and: SPOT.optional().describe("differ: the other thing"), label: z.string().optional().describe("a few words beside it") })).min(1).max(8),
          step: z.object({ n: z.number().int(), of: z.number().int() }).optional().describe("step n of m"),
          wait: z.boolean().optional(),
        },
      },
      safe(async ({ marks, step, wait }) => {
        const drawn: ScreenMark[] = marks.map((m) => ({ kind: m.kind, at: markAt(m.at), ...(m.from ? { from: markAt(m.from) } : {}), ...(m.and ? { and: markAt(m.and) } : {}), ...(m.label ? { label: m.label } : {}) }));
        const { a, waited } = await ask({ op: "mark", marks: drawn, ...(step ? { step } : {}), ...(wait ? { wait } : {}) });
        const left = a.skipped ? ` Their app can't draw ${a.skipped === 1 ? "one of them" : `${a.skipped} of them`} yet: say that part in words.` : "";
        return result(`${waited}${a.after ? AFTER[a.after] : "It's on their screen."}${left}`);
      }),
    );
    server.registerTool("screen_clear", { description: "Take your marks off their screen." }, safe(async () => (await ask({ op: "clear" }), result("Cleared."))));
  }
  if (mode && !macAllows(mode, "press")) return;

  server.registerTool(
    "mac_look",
    {
      description: `Read one app's window on ${person}'s Mac as numbered lines (buttons, boxes, text). When they say where something is ("in Orders", "on my sheet"), that's the app: look at it straight away, by the name they used; their Mac asks them to allow it the first time, and you're told if it isn't open. Set picture when how it looks matters.`,
      inputSchema: { app: z.string().describe('the app\'s name as they said it, e.g. "Numbers"'), picture: z.boolean().optional() },
    },
    safe(async ({ app, picture }) => look(app, undefined, !!picture)),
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
      const { a: done, waited } = await ask(request);
      await new Promise((r) => setTimeout(r, SETTLE_MS));
      // a fill says what its box says now, and scrolling on does no harm; other steps done twice can add or send twice
      const did = done.value !== undefined ? `Done. It now says ${quoted(done.value)}.` : null;
      try {
        return await look(a.app, (same) => `${waited}${did ?? (same === false || a.do === "scroll" ? "Done." : same ? UNCHANGED : UNSURE)}`, false, a.look);
      } catch (e) {
        // the step itself went through: told only that the look failed, an agent would do it again
        return result(`${waited}${did ?? "Done, once."} But the window can't be read now: ${oneLine((e as Error).message)} Don't do that step again unless a new look shows it didn't happen.`);
      }
    }),
  );
}
