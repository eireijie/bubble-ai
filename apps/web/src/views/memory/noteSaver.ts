/** A note saving itself the way a doc in Files does (files/doc/saver.ts), so two writers' words are both kept. */
import { api, getToken } from "../../api.ts";
import { draftKeyFor, readDraft, writeDraft } from "../files/doc/drafts.ts";
import { Saver, type SaverIo } from "../files/doc/saver.ts";

export interface NoteText {
  content: string;
  version?: number;
  updatedAt?: number;
}

export interface NoteSaverOn<N> {
  /** the note as the server has it now */
  read(note: N): void;
  /** what was typed reached the server */
  wrote(): void;
  apply(text: string): void;
  state: SaverIo["state"];
  settled?: SaverIo["settled"];
  /** the server no longer has this note */
  gone?(): void;
  /** whether what isn't saved yet could be kept on this device */
  persisted?(ok: boolean): void;
}

const url = (path: string) => `/api/vault/note?path=${encodeURIComponent(path)}`;

/** The notes open in this window. */
export const openNotes = new Set<Saver>();

/** Move or rename a note, with what was just typed in it: saved under its old name afterwards, those words would be refused. */
export async function moveNote(from: string, to: string) {
  await Promise.all([...openNotes].map((s) => s.flush()));
  await api("POST", "/api/vault/move", { from, to });
}

/** `first`: the note as it was just read. Without a workspace and a person, nothing typed here is kept (read only). */
export function noteSaver<N extends NoteText>(workspaceId: string | null, path: string, userId: string | null, first: N, on: NoteSaverOn<N>): Saver {
  // Every workspace can have a note by this name. So what's kept says whose it is, and it's saved with the sign-in it
  // was opened with: leaving for another workspace, here or in another window, replaces the one the page uses.
  const key = userId && workspaceId ? draftKeyFor(userId, `note:${JSON.stringify([workspaceId, path])}`) : null;
  const token = getToken();
  const headers = token ? { authorization: `Bearer ${token}` } : undefined;
  return new Saver(
    {
      save: async (text, version) => {
        // a short save still arrives when the page is closed under it
        const note = await api<{ version: number; updatedAt: number }>("PUT", "/api/vault/note", { path, content: text, version }, { keepalive: text.length < 20_000, headers });
        on.wrote();
        return { version: note.version, saved: note.updatedAt };
      },
      load: async () => {
        const note = await api<N>("GET", url(path), undefined, { headers }).catch((e: { status?: number }) => {
          if (e.status === 404) on.gone?.();
          throw e;
        });
        // their words mustn't replace a line with a word half typed in it
        await on.settled?.();
        on.read(note);
        return { text: note.content, version: note.version!, saved: note.updatedAt };
      },
      keep: (draft) => {
        if (!key) return;
        const ok = writeDraft(key, draft);
        on.persisted?.(ok);
      },
      apply: on.apply,
      state: on.state,
      settled: on.settled,
      noun: "note",
      delay: 1200,
    },
    { text: first.content, version: first.version!, saved: first.updatedAt },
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
  // changed on both sides of it: stay on the same line. Lines can be alike (an empty "- [ ]"), so it's
  // the one with the most unchanged lines around it, and of those the nearest
  const was = before.split("\n");
  const now = after.split("\n");
  const row = before.slice(0, at).split("\n").length - 1;
  const column = at - (before.lastIndexOf("\n", at - 1) + 1);
  const around = (from: number, to: number) => {
    let n = 0;
    while (from > n && was[from - n - 1] === now[to - n - 1]) n++;
    let m = 0;
    while (from + m + 1 < was.length && was[from + m + 1] === now[to + m + 1]) m++;
    return n + m;
  };
  const find = (from: number) => {
    let best = -1;
    let most = -1;
    now.forEach((line, to) => {
      if (line !== was[from]) return;
      const n = around(from, to);
      if (n > most || (n === most && Math.abs(to - from) < Math.abs(best - from))) [best, most] = [to, n];
    });
    return best;
  };
  // its own line changed: as far below the nearest one above it that didn't
  let known = row;
  while (known > 0 && find(known) < 0) known--;
  const line = Math.min(Math.max(find(known), 0) + row - known, now.length - 1);
  return now.slice(0, line).reduce((n, l) => n + l.length + 1, 0) + Math.min(column, now[line]!.length);
}
