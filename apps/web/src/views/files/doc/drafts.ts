/** Text the server doesn't have yet, kept on this device per person and doc. */
import type { Draft } from "./saver.ts";

export const draftKeyFor = (userId: string, fileId: string) => `wisp.files.draft.${userId}.${fileId}`;

export function readDraft(key: string, store: Pick<Storage, "getItem"> | undefined = globalThis.localStorage): Draft | null {
  try {
    const d = JSON.parse(store?.getItem(key) ?? "null") as Draft | null;
    return d && typeof d.text === "string" && typeof d.base === "string" && typeof d.version === "number" ? d : null;
  } catch {
    return null;
  }
}

/** False when this device has no room (or won't keep anything): the person is told. */
export function writeDraft(key: string, draft: Draft | null, store: Pick<Storage, "setItem" | "removeItem"> | undefined = globalThis.localStorage): boolean {
  try {
    if (draft) store?.setItem(key, JSON.stringify(draft));
    else store?.removeItem(key);
    return true;
  } catch {
    return false;
  }
}
