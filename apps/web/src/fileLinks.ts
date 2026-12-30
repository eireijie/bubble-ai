/**
 * Links in a chat to a file or a note ("[Plan.pdf](shared/Plan.pdf)"). Followed by the browser, a
 * relative address or a made-up scheme loads a page from the server over the app, so every link that
 * isn't a web, mail, phone or in-app address is read here as a path and opened inside Bubble AI.
 * Nothing here decides who may open what: the server answers that when the file or note is asked for.
 */
import { href, type Route } from "./router.ts";

/** Whose folders "me/" and "person/" are in one message ("agents/<id>", "people/<id>"); unset: not known. */
export interface FileOwners {
  me?: string;
  person?: string;
  /** the names of the files on the message itself */
  attached?: string[];
}

/** A web, mail or phone address, or one of the app's own (#/...). */
export const isAddress = (link: string) => /^((https?|ftp):\/\/|mailto:|tel:|sms:|[\\/]{2}|\/?#\/)/i.test(link.replace(/[\t\n\r]/g, "").trim());

export interface FileRef {
  /** where it may be in Files or the Vault, likeliest first */
  paths: string[];
  /** the names an attachment of the message may have */
  names: string[];
  /** an attachment's own address (/api/files/<id>) */
  fileId?: string;
}

const SPACES = new Set(["shared", "person", "me", "people", "agents", "teams"]);

/** Names and paths are compared as the drive does: capitals and the two ways to write an accent don't count. */
const same = (s: string) => s.normalize("NFC").toLowerCase();

function decode(s: string): string {
  // a % that's part of the name ("100% done.pdf") leaves it as written
  try {
    const out = decodeURIComponent(s);
    encodeURIComponent(out);
    return out;
  } catch {
    return s;
  }
}

export function parseFileRef(link: string, who: FileOwners): FileRef {
  let s = link.trim();
  const scheme = /^(bubble-file|file|sandbox):(\/\/)?/i.exec(s);
  if (scheme) {
    s = s.slice(scheme[0].length);
    // bubble-file: is only ever a path in Files, however many slashes it came with
    if (scheme[1]!.toLowerCase() === "bubble-file") s = s.replace(/^\/+/, "");
  }
  // "report.md:12" and "report.md#L12" are a line in report.md, "report.md#Goals" a heading
  // (a name may really end that way, so both count)
  const whole = s;
  s = s.replace(/(:\d+(:\d+)?|#L\d+(-L?\d+)?|(?<=\.[a-z0-9]{1,8})#[^./\\]*)$/i, "");
  const forms = [...new Set([decode(s), s, decode(whole)])];
  const names = [...new Set(forms.map((f) => same(f.split(/[\\/]/).filter(Boolean).pop() ?? "")).filter(Boolean))];
  const paths: string[] = [];
  for (const form of forms) {
    // a path from the top of the agent's computer, or its home folder, is no path in Files
    const parts = form.replace(/^(\.\/)+/, "").split("/").filter((p) => p && p !== ".");
    if (parts[0]?.toLowerCase() === "files") parts.shift();
    const space = parts[0]?.toLowerCase() ?? "";
    if (!SPACES.has(space) || parts.includes("..")) continue;
    parts.shift();
    const root = space === "me" ? who.me : space === "person" ? who.person : space === "shared" ? space : parts[0] && `${space}/${parts.shift()}`;
    if (root) paths.push([root, ...parts].join("/"));
  }
  const fileId = /^\/?api\/files\/([\w-]+)$/.exec(s)?.[1];
  return { paths: [...new Set(paths)], names, ...(fileId ? { fileId } : {}) };
}

/** The link's own address, always in the app: the path in Files when it says one, else just Files (the click looks further). */
export function fileAddress(link: string, who: FileOwners): string {
  const path = parseFileRef(link, who).paths[0];
  try {
    if (path) return href({ view: "files", path });
  } catch {
    // half of a two-part character: no address can hold it
  }
  return href({ view: "files", path: null });
}

export interface Lookup {
  /** the item in Files at a path, as the server answers it for this reader */
  info(path: string): Promise<{ path: string }>;
  /** the Vault's notes this reader can see */
  notes(): Promise<{ path: string }[]>;
  agents: { id: string; handle: string }[];
}

/** `several`: more than one attachment has the name, and nothing else says which is meant */
export type Found<F> = { file: F } | { route: Route } | { several: true } | null;

/** What a link means: a file on its own message, else one in Files, else a note in the Vault. */
export async function findFile<F extends { fileId: string; name: string }>(link: string, who: FileOwners, attached: F[], look: Lookup): Promise<Found<F>> {
  const ref = parseFileRef(link, who);
  const byName = attached.filter((f) => ref.names.includes(same(f.name)));
  const file = attached.find((f) => f.fileId === ref.fileId) ?? (byName.every((f) => f.fileId === byName[0]!.fileId) ? byName[0] : undefined);
  if (file) return { file };
  const none = byName.length ? ({ several: true } as const) : null;
  for (const path of ref.paths) {
    // a top folder is a place, not an item the server can say anything about
    if (path === "shared" || /^(people|agents|teams)\/[^/]+$/.test(path)) return { route: { view: "files", path } };
    try {
      return { route: { view: "files", path: (await look.info(path)).path } };
    } catch (e) {
      // not there, or not theirs to open: it may still be a note
      if (![400, 403, 404].includes((e as { status?: number }).status ?? 0)) throw e;
    }
  }
  if (!ref.paths.length) return none;
  const notes = await look.notes();
  for (const path of ref.paths) {
    // the Vault knows agents by id only
    const want = same(path.replace(/^agents\/@?([^/]+)/i, (m, who: string) => {
      const agent = look.agents.find((a) => a.handle.toLowerCase() === who.toLowerCase());
      return agent ? `agents/${agent.id}` : m;
    }));
    const note = notes.find((n) => same(n.path) === want || same(n.path) === `${want}.md`);
    if (note) return { route: { view: "vault", path: note.path } };
  }
  return none;
}
