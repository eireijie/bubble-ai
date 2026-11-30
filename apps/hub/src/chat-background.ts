import { z } from "zod";
import type { ChatBackground } from "@bubble-ai/core";
import type { Store } from "./store.ts";

/** Photos a chat background may be: the image types the browser shows inline (api.ts INLINE_FILE). */
const BACKGROUND_IMAGE = /^image\/(png|jpeg|gif|webp|avif|bmp)$/;

/** A chat background as the web app sends it (AgentSettings.background, UserPrefs.background). */
export const CHAT_BACKGROUND = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("none") }).strict(),
  z.object({ kind: z.literal("color"), color: z.string().regex(/^#[0-9a-fA-F]{6}$/, "must be a #rrggbb color") }).strict(),
  // only a hub file: no outside addresses, so a background never loads anything from elsewhere
  z.object({ kind: z.literal("photo"), url: z.string().regex(/^\/api\/files\/[A-Za-z0-9_-]{1,64}$/, "must be an uploaded file (/api/files/<id>)") }).strict(),
]);

/**
 * The files people and agents use as chat backgrounds in this organization. They aren't files
 * anyone shared, so the file lists (GET /api/files, an agent's Library) leave them out: someone's
 * own wallpaper doesn't show up in everyone's files.
 */
export function backgroundFileIds(store: Store, workspaceId: string): Set<string> {
  const ids = new Set<string>();
  const add = (bg: ChatBackground | undefined) => bg?.kind === "photo" && ids.add(bg.url.slice("/api/files/".length));
  for (const m of store.members(workspaceId)) {
    add(store.prefs(m.id).background);
    // a person's picture isn't a shared file either
    if (m.photo?.startsWith("/api/files/")) ids.add(m.photo.slice("/api/files/".length));
  }
  for (const a of store.agents(workspaceId)) {
    add(a.settings.background);
    const face = a.settings.appearance?.photo;
    if (face) ids.add(face.slice("/api/files/".length));
  }
  return ids;
}

/**
 * Why this background can't be saved in this organization, or null when it can. A photo must be an
 * image uploaded to the same organization and not tied to one chat (a chat's files are only for
 * the people in it; a background is shown to everyone who opens the agent's chat).
 */
export function backgroundProblem(store: Store, workspaceId: string, bg: ChatBackground): string | null {
  if (bg.kind !== "photo") return null;
  const f = store.file(bg.url.slice("/api/files/".length));
  if (!f || f.workspaceId !== workspaceId) return "background: that photo isn't uploaded here";
  if (f.channelId) return "background: upload the photo on its own, not into a chat";
  if (!BACKGROUND_IMAGE.test(f.mime)) return "background: pick a photo (PNG, JPEG, GIF, WebP, AVIF or BMP)";
  return null;
}

/**
 * Why this photo can't be an agent's face (its bubble look's "Photo", board 12), or null when it can.
 * The same rules as a chat background: an image uploaded here on its own, not into a chat.
 */
export function lookPhotoProblem(store: Store, workspaceId: string, url: string): string | null {
  return backgroundProblem(store, workspaceId, { kind: "photo", url })?.replace(/^background:/, "appearance.photo:") ?? null;
}

/** A person's picture (PATCH /api/me): a hub file, like an agent's face. */
export const PERSON_PHOTO = z.string().regex(/^\/api\/files\/[A-Za-z0-9_-]{1,64}$/, "must be an uploaded file (/api/files/<id>)");

/**
 * Why this photo can't be a person's picture in this organization, or null when it can. The same
 * rules as an agent's face: an image uploaded here on its own, not into a chat.
 */
export function personPhotoProblem(store: Store, workspaceId: string, url: string): string | null {
  return backgroundProblem(store, workspaceId, { kind: "photo", url })?.replace(/^background:/, "photo:") ?? null;
}

/**
 * A person's picture as this organization sees it: shown only while its file is here (someone in
 * two organizations set it in the other one, or the file is gone), else null and their initials show.
 */
export function photoHere(store: Store, workspaceId: string, url: string | null | undefined): string | null {
  return url && !personPhotoProblem(store, workspaceId, url) ? url : null;
}
