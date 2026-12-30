/**
 * Pictures of picks, in this window's memory: an address to show each by until it's sent (made from
 * its bytes, revoked when the pick goes), the upload when the message is sent, and the hub's copies of
 * what was sent. Nothing here is ever stored.
 */
import { useEffect, useState } from "react";
import type { ScreenPick } from "@bubble-ai/core";
import { api, fileUrl, uploadFile } from "../../api.ts";
import type { PickedThing } from "../../desktop.ts";
import type { HeldPicks } from "../../desktopLaunch.ts";
import { canRefreshComputer, refreshComputerPick } from "../pointing/refresh.ts";
import { joinDrafts, pictureName, screenPick, type DraftPick, type EditPicks, type PickedDraft } from "./pickText.ts";

const jpeg = (bytes: Uint8Array) => new Blob([bytes as BlobPart], { type: "image/jpeg" });

/** A pick as it arrives, with an address to show its picture by. */
const draftPick = ({ pick, image, around }: PickedThing): DraftPick => ({ ...pick, ...(image ? { image, url: URL.createObjectURL(jpeg(image)) } : {}), ...(around ? { around } : {}) });

/** A pick as another window's message box takes it. */
export const pickedThing = (p: DraftPick): PickedThing => ({ pick: screenPick(p), ...(p.image ? { image: p.image } : {}), ...(p.around ? { around: p.around } : {}) });

/** Picks that won't be sent from here: their pictures' addresses go (the bytes go with them), and any uploads are taken back. */
export function dropPicks(picks: readonly DraftPick[]) {
  for (const p of picks) {
    if (p.url) URL.revokeObjectURL(p.url);
    takeBack([p.fileId, p.aroundFileId]);
  }
}

/** Newly pointed at, and typed then, after what's in the box. Past nine picks are left out, and `full` says so. */
export function arrive(draft: Pick<PickedDraft, "text" | "picks">, held: HeldPicks): { text: string; picks: DraftPick[]; full: boolean } {
  const incoming = held.picks.map(draftPick);
  const next = joinDrafts(draft, { text: held.text, follows: held.follows, picks: incoming });
  dropPicks(incoming.filter((p) => p.url && !next.picks.some((x) => x.url === p.url)));
  return { text: next.text, picks: next.picks, full: next.dropped.length > 0 };
}

/** A whole app is found again by its app's id, selected text by its app; the rest have one place. */
const findable = (p: DraftPick) => (p.kind === "app" ? !!p.app?.id : p.kind === "text" ? !!p.app : true);

/** Something that can be found again: on this Mac, by a desktop app that can take it again, or on an agent's computer that's on now. */
export const canRefresh = (p: DraftPick) => canRefreshComputer(p) || (p.on.kind === "mine" && findable(p) && !!window.wispDesktop?.point?.refresh);

/** What the box says when it isn't there any more. */
const gone = (p: DraftPick) =>
  p.kind === "text" ? `Nothing is selected in ${p.app!.name} any more.` : p.kind === "app" ? `${p.app!.name} isn't on the screen any more.` : `${p.name} isn't where it was. Point at it again.`;

/** The same thing as it is now: a new picture and new words, under the same number and name. */
export async function refreshPick(p: DraftPick, edit: EditPicks) {
  const now = await (p.on.kind === "computer" ? refreshComputerPick(screenPick(p)) : window.wispDesktop!.point!.refresh!(p.id)).catch(() => null);
  if (now === false) return;
  edit((d) => {
    // looking again takes seconds on an agent's computer: it was taken out meanwhile, or is going as it was
    // (the sent message shows that very picture)
    if (d.sending || (d.picks && !d.picks.some((x) => x.id === p.id))) return {};
    if (!now) return { error: gone(p) };
    return {
      error: null,
      picks: (d.picks ?? []).map((x) => {
        if (x.id !== p.id) return x;
        if (x.url) URL.revokeObjectURL(x.url);
        // an agent's computer says the whole pick anew; its number and name may have changed here meanwhile
        const pick = x.on.kind === "computer" ? { ...(now.pick as ScreenPick), n: x.n, name: x.name } : { ...screenPick(x), ...now.pick };
        return draftPick({ pick, image: now.image, around: now.around });
      }),
    };
  });
}

/** A pick's picture still here, for saving it before it's sent. */
export const heldImage = (pick: DraftPick): Blob | undefined => pick.image && jpeg(pick.image);

/** Pictures of a message that didn't go: off the server again, without waiting (the bytes are still here for the next try). */
export function takeBack(ids: readonly (string | undefined)[]) {
  for (const id of ids) if (id) void api("DELETE", `/api/files/${encodeURIComponent(id)}`).catch(() => {});
}

/**
 * When a message is sent: up go its pictures. Answers with the picks as the message has them; if one
 * doesn't go up, the ones that did are taken back. The box's picks never hold their ids.
 */
export async function uploadPicks(picks: readonly DraftPick[], channelId: string): Promise<ScreenPick[]> {
  const went: string[] = [];
  const upload = async (bytes: Uint8Array, name: string) => {
    const { id } = await uploadFile(new File([jpeg(bytes)], name, { type: "image/jpeg" }), channelId);
    went.push(id);
    return id;
  };
  // all of them finish before any are taken back
  const results = await Promise.allSettled(
    picks.map(async (p) => {
      const fileId = p.image && (await upload(p.image, pictureName(p.name)));
      const aroundFileId = p.around && (await upload(p.around, pictureName(p.name, " (around)")));
      return screenPick({ ...p, ...(fileId ? { fileId } : {}), ...(aroundFileId ? { aroundFileId } : {}) });
    }),
  );
  const up = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
  if (up.length < results.length) {
    takeBack(went);
    throw new Error("A picture didn't upload.");
  }
  return up;
}

/** The hub's copies of sent pictures, by file id. */
const copies = new Map<string, string>();

/** Sent: the message shows these pictures at once, from the ones already here. */
export function keepSent(picks: readonly DraftPick[], uploaded: readonly ScreenPick[]) {
  for (const p of picks) {
    if (!p.url) continue;
    const file = uploaded.find((u) => u.id === p.id)?.fileId;
    if (file && !copies.has(file)) copies.set(file, p.url);
    else URL.revokeObjectURL(p.url);
  }
}

const pointingNow = new Set<string>();

/** A message box pointing begins from: `threadId` a thread's, or a new session's; `next` the number the next pick gets. */
interface PointFrom {
  channelId: string;
  agentId?: string;
  threadId?: string | "new";
  next: number;
}

const holding = new Map<string, PointFrom>();
/** A message box on screen holds something pointed at: the desktop app hears of the newest such, for its Point and Chat keys. Returns how to take it back. */
export function holdingBox(key: string, from: PointFrom): () => void {
  const tell = () => window.wispDesktop?.point?.holding?.([...holding.values()].at(-1) ?? null);
  holding.delete(key);
  holding.set(key, from);
  tell();
  return () => {
    holding.delete(key);
    tell();
  };
}

/** Point and Chat from a message box: what's picked comes back to it. */
export async function startPointing(options: PointFrom, failed: () => void) {
  const point = window.wispDesktop?.point;
  const box = `${options.channelId}/${options.threadId ?? ""}`;
  if (!point || pointingNow.has(box)) return;
  pointingNow.add(box);
  try {
    await point.start(options);
  } catch {
    failed();
  } finally {
    pointingNow.delete(box);
  }
}

/** The address of a pick's picture: the one made here, else the hub's copy. */
export function usePicture(pick: { url?: string; fileId?: string }): { url: string | undefined; failed: boolean } {
  const known = pick.url ?? (pick.fileId ? copies.get(pick.fileId) : undefined);
  const [fetched, setFetched] = useState<{ id: string; url?: string } | null>(null);
  useEffect(() => {
    const id = pick.fileId;
    if (known || !id) return;
    let live = true;
    fileUrl(id).then(
      (url) => {
        // another look at this picture got there first: keep one
        if (copies.has(id)) URL.revokeObjectURL(url);
        else copies.set(id, url);
        if (live) setFetched({ id, url: copies.get(id) });
      },
      () => live && setFetched({ id }),
    );
    return () => void (live = false);
  }, [pick.fileId, known]);
  const got = fetched?.id === pick.fileId ? fetched : null;
  return { url: known ?? got?.url, failed: !known && !!got && !got.url };
}

/**
 * Whether the desktop app here keeps pictures on this computer (Words only): then no pick has one, and
 * saying so on each would be noise. Null while it's asked (only when `ask`: something has none).
 */
export function useWordsOnly(ask: boolean): boolean | null {
  const [words, setWords] = useState<boolean | null>(typeof window !== "undefined" && window.wispDesktop?.settings ? null : false);
  useEffect(() => {
    const settings = window.wispDesktop?.settings;
    if (!ask || !settings) return;
    let live = true;
    const read = () => void settings.state().then((s) => live && setWords(s?.privacy?.pictures === "words"), () => live && setWords(false));
    read();
    const off = settings.onChange?.(read);
    return () => {
      live = false;
      off?.();
    };
  }, [ask]);
  return words;
}
