import { MAX_RUN_IMAGES, pickFiles, type Agent, type Message, type ModelProvider, type RunImage, type ScreenPick } from "@bubble-ai/core";
import type { Hub } from "./hub.ts";
import type { Store } from "./store.ts";

/** A bigger file isn't fetched for a turn; the agent can still open it. */
const MAX_FILE_BYTES = 30 * 1024 * 1024;
/** What a device can show, or turn into something it can (an iPhone's HEIC, on a Mac). */
const PICTURE = /^image\/(png|jpe?g|gif|webp|hei[cf])$/i;

type Said = Pick<Message, "parts">;
const picksOf = (m: Said): ScreenPick[] => m.parts.flatMap((p) => (p.type === "screen" ? p.picks : []));

/**
 * The pictures a turn shows the model: what the person pointed at in the message that set it off,
 * then in the ones folded into it (newest first), then pictures attached the same way. What's around
 * a pick is only worth a place when it's the only one; it stays a file otherwise.
 */
export function runImages(store: Pick<Store, "file">, workspaceId: string, trigger: Said, folded: Said[] = []): RunImage[] {
  const messages = [trigger, ...[...folded].reverse()];
  const picks = messages.flatMap(picksOf);
  const wanted: { fileId: string; name: string }[] = [];
  for (const p of picks) if (p.fileId) wanted.push({ fileId: p.fileId, name: `[${p.n}] ${p.name}` });
  if (picks.length === 1 && picks[0].aroundFileId) wanted.push({ fileId: picks[0].aroundFileId, name: `what's around [${picks[0].n}]` });
  // a pick's pictures are file parts of its message too
  const pointed = new Set(pickFiles(picks));
  for (const m of messages) for (const p of m.parts) if (p.type === "file" && !pointed.has(p.fileId)) wanted.push({ fileId: p.fileId, name: p.name });
  const out = new Map<string, RunImage>();
  for (const w of wanted) {
    if (out.size >= MAX_RUN_IMAGES) break;
    const f = out.has(w.fileId) ? undefined : store.file(w.fileId);
    if (f && f.workspaceId === workspaceId && PICTURE.test(f.mime) && f.size <= MAX_FILE_BYTES) out.set(f.id, { fileId: f.id, name: w.name.slice(0, 300), mime: f.mime, size: f.size });
  }
  return [...out.values()];
}

/** Providers whose own model list says which models see pictures; the others don't, so they aren't asked. */
const LISTS_PICTURES = new Set<ModelProvider>(["openrouter", "mistral"]);

/** False only when a list says this model takes no pictures; one nobody describes is sent them, and its device copes if it won't have them. */
export async function seesPictures(hub: Hub, agent: Agent, connectionId: string | null, model: string | null | undefined): Promise<boolean> {
  const catalog = hub.catalogFor(agent);
  const id = model ?? catalog?.defaultModel;
  const provider = connectionId ? hub.models.row(connectionId)?.provider : undefined;
  // an address of the person's own can serve anything under any name
  if (!id || provider === "custom") return true;
  const listed = connectionId && provider && LISTS_PICTURES.has(provider) ? await hub.models.models(connectionId, catalog).catch(() => []) : (catalog?.models ?? []);
  // OpenCode and Pi name a connection's model "provider/model"
  return (listed.find((m) => m.id === id) ?? listed.find((m) => id === `${provider}/${m.id}`))?.images !== false;
}
