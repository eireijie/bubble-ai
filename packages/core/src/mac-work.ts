/**
 * Working together on a person's own Mac: they start it at that Mac, in Bubble AI's Mac app, and
 * allow each app there with a click. The agent then reads one app's window and fills, presses and
 * types in it, without the pointer and without bringing it to the front. The Mac app decides what
 * is allowed (apps/desktop/src/hands.cjs); the hub only passes requests along, for the one agent,
 * chat and person it was started for.
 */
import { z } from "zod";

/** An app as the agent names it: "Numbers", or its bundle id. */
const APP = z.string().trim().min(1).max(200);
const NUM = z.number().int().min(1).max(5000);
const LOOK = z.number().int().min(1);
const TEXT = z.string().max(20_000);

export const MacRequest = z.discriminatedUnion("op", [
  z.object({ op: z.literal("apps") }),
  z.object({ op: z.literal("look"), app: APP, picture: z.boolean().optional() }),
  z.object({ op: z.literal("press"), app: APP, look: LOOK, n: NUM }),
  z.object({ op: z.literal("fill"), app: APP, look: LOOK, n: NUM, text: TEXT }),
  z.object({ op: z.literal("type"), app: APP, look: LOOK.optional(), n: NUM.optional(), text: TEXT.min(1) }),
  z.object({ op: z.literal("key"), app: APP, keys: z.string().min(1).max(40) }),
  z.object({ op: z.literal("menu"), app: APP, path: z.array(z.string().min(1).max(200)).min(1).max(5) }),
  z.object({ op: z.literal("scroll"), app: APP, look: LOOK.optional(), n: NUM.optional(), direction: z.enum(["up", "down", "left", "right"]), pages: z.number().min(0.1).max(20).optional() }),
]);
export type MacRequest = z.infer<typeof MacRequest>;

/** One thing in a window. `n` is how the next request names it. */
export const MacElement = z.object({
  n: z.number().int(),
  role: z.string().max(60),
  name: z.string().max(500),
  depth: z.number().int(),
  value: z.string().max(4000).optional(),
  edit: z.boolean().optional(),
  press: z.boolean().optional(),
  off: z.boolean().optional(),
  selected: z.boolean().optional(),
  focused: z.boolean().optional(),
  hidden: z.boolean().optional(),
});
export type MacElement = z.infer<typeof MacElement>;

export const MacAnswer = z.object({
  ok: z.boolean(),
  /** why not, in a sentence the agent can act on */
  error: z.string().max(1500).optional(),
  code: z.string().max(40).optional(),
  apps: z.array(z.object({ name: z.string().max(200), allowed: z.boolean(), front: z.boolean().optional() })).max(200).optional(),
  look: z.number().int().optional(),
  app: z.string().max(200).optional(),
  window: z.object({ title: z.string().max(1000) }).passthrough().optional(),
  sheet: z.string().max(500).optional(),
  elements: z.array(MacElement).max(1000).optional(),
  cut: z.boolean().optional(),
  value: z.string().max(4000).optional(),
  /** the window as a JPEG, base64: only when the Mac lets Bubble AI take pictures */
  image: z.string().max(4_000_000).optional(),
});
export type MacAnswer = z.infer<typeof MacAnswer>;

/** Words on a button or menu command that buys, sends, publishes or removes something. */
const FINAL = /\b(buy|purchase|pay|payment|check ?out|order now|place (?:your |my |the )?order|complete (?:your |the )?(?:order|purchase|booking)|confirm|donate|subscribe|unsubscribe|send|sends|post|publish|tweet|submit|transfer|withdraw|deposit|book now|reserve|delete|erase|remove|discard|empty trash|move to trash|deactivate|close account|cancel (?:order|subscription|booking|account)|sign (?:document|contract)|agree|accept|approve|authori[sz]e|deploy|merge|release|format|reset|log out|sign out)\b/i;
/** Apps where Enter sends what was typed. */
const ENTER_SENDS = /messages|mail|outlook|slack|discord|whatsapp|telegram|signal|messenger|teams|zoom|skype|wechat|line|chatgpt|claude/i;

/**
 * Does this step do something that can't be taken back? `name` is what the thing it presses says.
 * It then needs its person's yes first (hub mac-work.ts), whatever the agent was told or thinks.
 */
export function isFinalStep(r: MacRequest, name: string, app: string): boolean {
  if (r.op === "press") return FINAL.test(name);
  if (r.op === "menu") return FINAL.test(r.path.at(-1) ?? "");
  // sending by shortcut: cmd+enter anywhere, and Mail's own
  if (r.op === "key" && /cmd|command|meta/i.test(r.keys) && /enter|return/i.test(r.keys)) return true;
  const enter = r.op === "key" && /(?:^|\+)\s*(?:enter|return)$/i.test(r.keys.trim());
  if (enter || (r.op === "type" && /[\r\n]/.test(r.text))) return ENTER_SENDS.test(app);
  return r.op === "key" && /^(?:cmd|command)\+shift\+d$/i.test(r.keys.replace(/\s/g, "")) && /mail/i.test(app);
}

/** A window as the agent reads it: a line per thing, numbered the way press and fill take it. */
export function lookText(a: MacAnswer): string {
  const quote = (s: string) => JSON.stringify(s);
  const all = a.elements ?? [];
  const least = Math.min(...all.map((e) => e.depth), 99);
  const lines = all.map((e) => {
    const marks = [e.value !== undefined ? `= ${quote(e.value)}` : "", e.off ? "(greyed out)" : "", e.selected ? "(selected)" : "", e.focused ? "(typing goes here)" : "", e.hidden ? "(scrolled out of view)" : "", !e.press && !e.edit && e.role !== "text" && e.role !== "heading" && e.role !== "password box" ? "(can't be pressed)" : ""].filter(Boolean);
    return `${"  ".repeat(Math.min(8, Math.max(0, Math.round((e.depth - least) / 3))))}${e.n} ${e.role}${e.name ? ` ${quote(e.name)}` : ""}${marks.length ? ` ${marks.join(" ")}` : ""}`;
  });
  return [
    `Look ${a.look} at ${a.app}, window ${quote(a.window?.title ?? "")}${a.sheet ? `. A sheet is open over it: ${quote(a.sheet)}` : ""}`,
    ...(lines.length ? lines : ["Nothing in it can be read. It may draw its window as one picture; ask your person to do this part."]),
    ...(a.cut ? ["There's more than fits here. Scroll, or narrow it down in the app."] : []),
  ].join("\n");
}
