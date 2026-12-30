import fs from "node:fs";

/** What agents read to learn how Bubble AI works: markdown in apps/hub/guide, served to bubble_guide. */
export const GUIDE_TOPICS = ["overview", "agents", "chats", "memory", "files", "computers", "skills", "mods", "mod-examples"] as const;
export type GuideTopic = (typeof GUIDE_TOPICS)[number];

const read = (name: string) => fs.readFileSync(new URL(`../guide/${name}.md`, import.meta.url), "utf8");

/** One topic's text; "mods" comes with the examples, so the whole contract is one read. */
export function guideText(topic: GuideTopic): string {
  return topic === "mods" ? `${read("mods")}\n${read("mod-examples")}` : read(topic);
}
