/** A note saving itself the way a doc in Files does (files/doc/saver.ts), so two writers' words are both kept. */
import { api, getToken } from "../../api.ts";
import { draftKeyFor, readDraft, writeDraft } from "../files/doc/drafts.ts";
import { Saver, type Draft, type SaverIo } from "../files/doc/saver.ts";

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
  /** somebody moved or renamed it: it's read and saved by this name from now on */
  moved?(to: string): void;
  /** whether what isn't saved yet could be kept on this device */
  persisted?(ok: boolean): void;
}

const url = (path: string) => `/api/vault/note?path=${encodeURIComponent(path)}`;

/** The notes open in this window. */
export const openNotes = new Set<Saver>();

/** Save what was just typed in the notes open here. Before one moves: saved under its old name afterwards, those words would be refused. */
export const saveOpenNotes = () => Promise.all([...openNotes].map((s) => s.flush()));

/** Move or rename a note, with what was just typed in it. */
export async function moveNote(from: string, to: string) {
  await saveOpenNotes();
  await api("POST", "/api/vault/move", { from, to });
}

const keyFor = (workspaceId: string | null, userId: string | null, path: string) => (userId && workspaceId ? draftKeyFor(userId, `note:${JSON.stringify([workspaceId, path])}`) : null);

/** What each open note here keeps its unsaved words under. */
const keptUnder = new WeakMap<Saver, () => string | null>();
/** The windows of this browser share what's kept, so they ask each other: words one of them still has in hand are its own to save. */
const windows = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("wisp.notes");
(windows as { unref?(): void } | null)?.unref?.(); // (in a test, it doesn't keep Node waiting)
windows?.addEventListener("message", ({ data }: MessageEvent<{ ask?: string }>) => {
  if (data.ask && [...openNotes].some((s) => s.dirty && keptUnder.get(s)?.() === data.ask)) windows.postMessage({ mine: data.ask });
});
function inHandElsewhere(key: string): Promise<boolean> {
  if (!windows) return Promise.resolve(false);
  return new Promise((done) => {
    const end = (mine: boolean) => {
      clearTimeout(timer);
      windows.removeEventListener("message", heard);
      done(mine);
    };
    const heard = ({ data }: MessageEvent<{ mine?: string }>) => data.mine === key && end(true);
    const timer = setTimeout(end, 200, false);
    windows.addEventListener("message", heard);
    windows.postMessage({ ask: key });
  });
}

/** What's kept on this device for this note at this moment. */
export const keptNow = (workspaceId: string | null, userId: string | null, path: string): Draft | null => {
  const key = keyFor(workspaceId, userId, path);
  return key ? readDraft(key) : null;
};

/**
 * What was typed in this note on this device and never saved, unless another window is at it. `before`: what was kept
 * when the note was asked for. A save that's still on its way when somebody comes back to the note takes the words away
 * with its answer, and the note as it was read may not have them yet.
 */
export async function keptFor(workspaceId: string | null, userId: string | null, path: string, before: Draft | null = null): Promise<Draft | null> {
  const key = keyFor(workspaceId, userId, path);
  const kept = key ? (readDraft(key) ?? before) : null;
  return kept && !(await inHandElsewhere(key!)) ? kept : null;
}

/** A deleted note as this device knew it, for showing what was typed in it: to the saver nothing has changed since. */
export const asItWas = (kept: Draft) => ({ content: kept.base, version: kept.version, updatedAt: kept.saved ?? 0 });

/** Where the note went that had this name, or null when it's gone or nobody can say. */
const whereTo = (path: string, headers?: Record<string, string>) =>
  api<{ path: string | null; here?: boolean }>("GET", `/api/vault/moved?path=${encodeURIComponent(path)}`, undefined, { headers }).then((r) => ({ to: r.path, gone: !r.path && !r.here }), () => ({ to: null, gone: false }));

/** What's kept for notes that are gone, and when that turned out: not asked about with every note that's opened. */
const gone = new Map<string, number>();

/** The same for a note that isn't open here: what was typed in it and never saved goes along. */
export async function follow(workspaceId: string | null, userId: string | null, path: string): Promise<string | null> {
  const { to, gone: lost } = await whereTo(path);
  const kept = to && (await keptFor(workspaceId, userId, path));
  const [was, now] = [path, to ?? path].map((p) => keyFor(workspaceId, userId, p)!);
  if (lost && was) gone.set(was, Date.now());
  if (kept && !readDraft(now) && writeDraft(now, kept)) writeDraft(was, null);
  return to;
}

/**
 * Words kept on this device by a name their note doesn't have any more get the one it has now. Asked whenever a note is
 * opened (`open`, by its own name), so they're found however somebody gets to it.
 */
export async function followKept(workspaceId: string | null, userId: string | null, open: string) {
  if (!workspaceId || !userId) return;
  const mine = draftKeyFor(userId, "note:");
  const kept = Object.keys(globalThis.localStorage ?? {}).filter((key) => key.startsWith(`${mine}[`) && Date.now() - (gone.get(key) ?? 0) > 5 * 60_000).map((key) => JSON.parse(key.slice(mine.length)) as [string, string]);
  await Promise.all(kept.filter(([workspace, path]) => workspace === workspaceId && path !== open).map(([, path]) => follow(workspaceId, userId, path)));
}

/** `first`: the note as it was just read. `kept`: what was typed in it here before (keptFor). Without a workspace and a person, nothing typed here is kept (read only). */
export function noteSaver<N extends NoteText>(workspaceId: string | null, path: string, userId: string | null, first: N, on: NoteSaverOn<N>, kept: Draft | null = null): Saver {
  // Every workspace can have a note by this name. So what's kept says whose it is, and it's saved with the sign-in it
  // was opened with: leaving for another workspace, here or in another window, replaces the one the page uses.
  let at = path;
  let key = keyFor(workspaceId, userId, path);
  const token = getToken();
  const headers = token ? { authorization: `Bearer ${token}` } : undefined;
  /** what's under our key is ours: another window's stays */
  let ours = !!kept;
  const keep = (draft: Draft | null) => {
    if (!key || (!draft && !ours)) return true;
    ours = !!draft;
    return writeDraft(key, draft);
  };
  /** Ask for the note by the name it has, and once more by its new one when somebody moved it meanwhile. */
  const asked = async <T>(ask: () => Promise<T>): Promise<T> => {
    try {
      return await ask();
    } catch (e) {
      const to = (e as { status?: number }).status === 404 ? (await whereTo(at, headers)).to : null;
      if (!to) throw e;
      const words = key && ours ? readDraft(key) : null;
      keep(null);
      [at, key] = [to, keyFor(workspaceId, userId, to)];
      if (words) keep(words);
      on.moved?.(to);
      return ask();
    }
  };
  const saver = new Saver(
    {
      save: async (text, version) => {
        // a short save still arrives when the page is closed under it
        const note = await asked(() => api<{ version: number; updatedAt: number }>("PUT", "/api/vault/note", { path: at, content: text, version }, { keepalive: text.length < 20_000, headers }));
        on.wrote();
        return { version: note.version, saved: note.updatedAt };
      },
      load: async () => {
        const note = await asked(() => api<N>("GET", url(at), undefined, { headers })).catch((e: { status?: number }) => {
          if (e.status === 404) on.gone?.();
          throw e;
        });
        // their words mustn't replace a line with a word half typed in it
        await on.settled?.();
        on.read(note);
        return { text: note.content, version: note.version!, saved: note.updatedAt };
      },
      keep: (draft) => {
        const ok = keep(draft);
        if (key) on.persisted?.(ok);
      },
      apply: on.apply,
      state: on.state,
      settled: on.settled,
      noun: "note",
      delay: 1200,
    },
    { text: first.content, version: first.version!, saved: first.updatedAt },
    kept,
  );
  keptUnder.set(saver, () => key);
  return saver;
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
