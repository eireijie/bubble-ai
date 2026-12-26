/** A note saving itself the way a doc in Files does (files/doc/saver.ts), so two writers' words are both kept. */
import { api, getToken } from "../../api.ts";
import { draftKeyFor, readDraft, writeDraft } from "../files/doc/drafts.ts";
import { Saver, type SaverIo } from "../files/doc/saver.ts";

export interface NoteText {
  content: string;
  version?: number;
}

export interface NoteSaverOn<N> {
  /** the note as the server has it now */
  read(note: N): void;
  /** this text reached the server */
  wrote(text: string): void;
  apply(text: string): void;
  state: SaverIo["state"];
  settled?: SaverIo["settled"];
  /** the server no longer has this note */
  gone?(): void;
  /** whether unsaved text could be kept on this device */
  persisted?(ok: boolean): void;
}

const url = (path: string) => `/api/vault/note?path=${encodeURIComponent(path)}`;

/** `first`: the note as it was just read. Without both workspace and user identity, no draft is kept or restored. */
export function noteSaver<N extends NoteText>(workspaceId: string | null, path: string, userId: string | null, first: N, on: NoteSaverOn<N>): Saver {
  // Keep the sign-in this note was opened with. Switching organizations replaces the stored token
  // before the old page unloads, and a flush must not write this draft into the new organization.
  const openedWith = getToken();
  const auth = openedWith ? { authorization: "Bearer " + openedWith } : undefined;
  const key = userId && workspaceId ? draftKeyFor(userId, `note:${JSON.stringify([workspaceId, path])}`) : null;
  return new Saver(
    {
      save: async (text, version) => {
        // a short save still arrives when the page is closed under it
        const saved = await api<{ version: number }>("PUT", "/api/vault/note", { path, content: text, version }, { keepalive: text.length < 20_000, headers: auth });
        on.wrote(text);
        return saved;
      },
      load: async () => {
        const note = await api<N>("GET", url(path), undefined, { headers: auth }).catch((e: { status?: number }) => {
          if (e.status === 404) on.gone?.();
          throw e;
        });
        // their words mustn't replace a line with a word half typed in it
        await on.settled?.();
        on.read(note);
        return { text: note.content, version: note.version! };
      },
      keep: (draft) => {
        if (key) {
          const ok = writeDraft(key, draft);
          on.persisted?.(ok);
        }
      },
      apply: on.apply,
      state: on.state,
      settled: on.settled,
      noun: "note",
      delay: 1200,
    },
    { text: first.content, version: first.version! },
    key ? readDraft(key) : null,
  );
}

/** Carry the cursor over to `next`, remembering where it landed so the update after this one starts there. */
export function followCaret(box: { text: string; at: [number, number] }, next: string): [number, number] {
  box.at = [moveCaret(box.text, next, box.at[0]), moveCaret(box.text, next, box.at[1])];
  box.text = next;
  return box.at;
}

/** Where the cursor belongs after someone else's words arrived around it. */
export function moveCaret(before: string, after: string, at: number): number {
  let start = 0;
  while (start < before.length && before[start] === after[start]) start++;
  if (at <= start) return at;
  let end = 0;
  while (end < before.length - start && end < after.length - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
  if (at >= before.length - end) return at + after.length - before.length;
  // changed on both sides of it: stay on the same line
  const from = before.lastIndexOf("\n", at - 1) + 1;
  const to = before.indexOf("\n", at);
  const line = before.slice(from, to < 0 ? before.length : to);
  const found = line ? after.indexOf(line) : -1;
  return found < 0 ? Math.min(at, after.length) : found + at - from;
}
