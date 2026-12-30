import { z } from "zod";
import type { ChatBackground } from "@bubble-ai/core";
import type { FileRecord, Store } from "./store.ts";

/** Photos a chat background may be: the image types the browser shows inline (api.ts INLINE_FILE). */
const BACKGROUND_IMAGE = /^image\/(png|jpeg|gif|webp|avif|bmp)$/;

/** A chat background as the web app sends it (AgentSettings.background, UserPrefs.background). */
export const CHAT_BACKGROUND = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("none") }).strict(),
  z.object({ kind: z.literal("color"), color: z.string().regex(/^#[0-9a-fA-F]{6}$/, "must be a #rrggbb color") }).strict(),
  // only a hub file: no outside addresses, so a background never loads anything from elsewhere
  z.object({ kind: z.literal("photo"), url: z.string().regex(/^\/api\/files\/[A-Za-z0-9_-]{1,64}$/, "must be an uploaded file (/api/files/<id>)") }).strict(),
]);

const picture = (url: string | null | undefined) => (url?.startsWith("/api/files/") ? url.slice("/api/files/".length) : undefined);
const behind = (bg: ChatBackground | undefined) => (bg?.kind === "photo" ? picture(bg.url) : undefined);

/** The pictures everybody in this organization is shown: people's own, agents' faces, and what's behind agents' chats. */
export function sharedPictures(store: Store, workspaceId: string): Set<string> {
  const ids = [
    ...store.members(workspaceId).map((m) => picture(m.photo)),
    ...store.agents(workspaceId).flatMap((a) => [picture(a.settings.appearance?.photo), behind(a.settings.background)]),
  ];
  return new Set(ids.filter((id): id is string => !!id));
}

/**
 * The files people and agents use as chat backgrounds in this organization. They aren't files
 * anyone shared, so the file lists (GET /api/files, an agent's Library) leave them out: someone's
 * own wallpaper doesn't show up in everyone's files.
 */
export function backgroundFileIds(store: Store, workspaceId: string): Set<string> {
  // a person's picture isn't a shared file either
  const ids = sharedPictures(store, workspaceId);
  for (const m of store.members(workspaceId)) {
    const own = behind(store.prefs(m.id).background);
    if (own) ids.add(own);
  }
  return ids;
}

/**
 * Why this background can't be saved in this organization, or null when it can. A photo must be an
 * image uploaded to the same organization and not tied to one chat (a chat's files are only for
 * the people in it; a background is shown to everyone who opens the agent's chat). `mayOpen`:
 * whoever picks it has to be able to open it, since from then on everybody can.
 */
export function backgroundProblem(store: Store, workspaceId: string, bg: ChatBackground, mayOpen?: (f: FileRecord) => boolean): string | null {
  if (bg.kind !== "photo") return null;
  const f = store.file(bg.url.slice("/api/files/".length));
  if (!f || f.workspaceId !== workspaceId || (mayOpen && !mayOpen(f))) return "background: that photo isn't uploaded here";
  // (what an agent sends in a chat it made for them: whoever may open it can pick it)
  if (f.channelId && f.uploaderKind !== "agent") return "background: upload the photo on its own, not into a chat";
  if (!BACKGROUND_IMAGE.test(f.mime)) return "background: pick a photo (PNG, JPEG, GIF, WebP, AVIF or BMP)";
  return null;
}

/**
 * Why this photo can't be an agent's face (its bubble look's "Photo", board 12), or null when it can.
 * The same rules as a chat background: an image uploaded here on its own, not into a chat.
 */
export function lookPhotoProblem(store: Store, workspaceId: string, url: string, mayOpen?: (f: FileRecord) => boolean): string | null {
  return backgroundProblem(store, workspaceId, { kind: "photo", url }, mayOpen)?.replace(/^background:/, "appearance.photo:") ?? null;
}

/** A person's picture (PATCH /api/me): a hub file, like an agent's face. */
export const PERSON_PHOTO = z.string().regex(/^\/api\/files\/[A-Za-z0-9_-]{1,64}$/, "must be an uploaded file (/api/files/<id>)");

/**
 * Why this photo can't be a person's picture in this organization, or null when it can. The same
 * rules as an agent's face: an image uploaded here on its own, not into a chat.
 */
export function personPhotoProblem(store: Store, workspaceId: string, url: string, mayOpen?: (f: FileRecord) => boolean): string | null {
  return backgroundProblem(store, workspaceId, { kind: "photo", url }, mayOpen)?.replace(/^background:/, "photo:") ?? null;
}

/**
 * A person's picture as this organization sees it: shown only while its file is here (someone in
 * two organizations set it in the other one, or the file is gone), else null and their initials show.
 */
export function photoHere(store: Store, workspaceId: string, url: string | null | undefined): string | null {
  return url && !personPhotoProblem(store, workspaceId, url) ? url : null;
}
