import { ModPackage, type InstalledMod, type ModCapability, type ModOutput } from "@bubble-ai/core";

/** What a small tool may do with your notes, in plain words. The order is how the rows are listed. */
export const CAN: [ModCapability, string][] = [
  ["memory.search", "Search your notes"],
  ["memory.read", "Read your notes"],
  ["memory.write", "Change your notes"],
];

/** The example someone can add with one tap: small, harmless, and easy to change. */
export const EXAMPLE: ModPackage = {
  format: "bubble-mod",
  apiVersion: 1,
  id: "community.focus-counter",
  name: "Focus counter",
  publisher: "Bubble AI",
  version: "1.0.0",
  description: "Counts the focus sessions you finish.",
  capabilities: [],
  code: '(input) => { const count = Number(input.state || 0) + (input.event === "done" ? 1 : 0); return { title: "A little progress, every day", text: count + " focus sessions completed", state: count, actions: [{id:"done",label:"Finished a session"}] }; }',
};

export type ToolIcon = "wheat" | "timer" | "notes" | "calculator" | "calendar" | "mail" | "money" | "list" | "chart" | "search" | "map" | "music" | "heart" | "puzzle" | "wrench" | "star" | "flag" | "leaf" | "cup" | "gem" | "shapes";

const WORDS: [RegExp, ToolIcon][] = [
  [/\b(flour|bread|bake|baking|recipe|dough|wheat)\w*/i, "wheat"],
  [/\b(timer?|clock|countdown|focus|minute|stopwatch|pomodoro)\w*/i, "timer"],
  [/\b(calculat|convert|sum|math|percent)\w*/i, "calculator"],
  [/\b(note|journal|diary|write|writing|draft)\w*/i, "notes"],
  [/\b(calendar|date|schedule|day|week)\w*/i, "calendar"],
  [/\b(mail|letter|message|reply)\w*/i, "mail"],
  [/\b(money|budget|price|invoice|cost|tip|tax)\w*/i, "money"],
  [/\b(list|todo|task|check|habit)\w*/i, "list"],
  [/\b(chart|graph|stat|count|track)\w*/i, "chart"],
  [/\b(find|search|lookup)\w*/i, "search"],
  [/\b(map|place|route|travel|trip)\w*/i, "map"],
  [/\b(music|song|chord|play)\w*/i, "music"],
  [/\b(health|sleep|water|walk|mood)\w*/i, "heart"],
];
const SPARE: ToolIcon[] = ["puzzle", "wrench", "star", "flag", "leaf", "cup", "gem", "shapes"];

/**
 * An icon for each tool, from what its name (then its line) says it's about. No two in the list get
 * the same one while there are spares; a tool keeps its icon as long as the list above it stays.
 */
export function toolIcons(tools: { id: string; name: string; description: string }[]): Map<string, ToolIcon> {
  const used = new Set<ToolIcon>();
  const out = new Map<string, ToolIcon>();
  for (const t of tools) {
    const said = [...WORDS.filter(([re]) => re.test(t.name)), ...WORDS.filter(([re]) => re.test(t.description))].map(([, i]) => i);
    const icon = said.find((i) => !used.has(i)) ?? SPARE.find((i) => !used.has(i)) ?? said[0] ?? "puzzle";
    used.add(icon);
    out.set(t.id, icon);
  }
  return out;
}

/** The most a package file may weigh. */
export const MAX_FILE = 80_000;

/** A pasted or picked package, or why it can't be used, in words anyone can act on. */
export function readPackage(text: string): { pkg: ModPackage } | { problem: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { problem: text.trim() ? "That isn't a whole tool. Copy all of it, from the first { to the last }." : "Paste a tool here first." };
  }
  const parsed = ModPackage.safeParse(raw);
  if (parsed.success) return { pkg: parsed.data };
  if (!raw || typeof raw !== "object" || (raw as { format?: unknown }).format !== "bubble-mod") return { problem: "That isn't a Bubble tool." };
  const issue = parsed.error.issues[0];
  return { problem: `Something in it isn't right: ${issue.path.join(".") || "the file"} (${issue.message.toLowerCase()}).` };
}

/** Whether what a tool says fits beside its button ("6 bags"), or needs lines of its own. */
export const shortText = (text: string) => text.length <= 48 && !text.includes("\n");

/** Who made it. Nobody checks these, and the page says so; the example is ours. */
export function madeBy(pkg: Pick<ModPackage, "id" | "publisher" | "code">): { text: string; checked: boolean } {
  return pkg.id === EXAMPLE.id && pkg.code === EXAMPLE.code ? { text: "An example from Bubble AI.", checked: true } : { text: `Made by ${pkg.publisher}. Nobody has checked it.`, checked: false };
}

export type { InstalledMod, ModCapability, ModOutput, ModPackage };
