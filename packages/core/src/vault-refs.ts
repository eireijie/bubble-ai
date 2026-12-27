/**
 * Cross-links between Vault notes, files and passwords. Everything that can be linked has one
 * canonical address, `vault://<kind>/<id>`, written the same way by the hub, the web app and in notes:
 *   vault://note/<path, each segment URL-encoded>   vault://file/<fileId>   vault://password/<itemId>
 * A reference names an item; it never carries anything from inside it (a password's value stays sealed).
 */
export type VaultRefKind = "note" | "file" | "password";
export interface VaultRef {
  kind: VaultRefKind;
  id: string;
}

/** One linked item as the Vault shows it: a name and a small label, never a secret. */
export interface LinkedItem {
  ref: string;
  kind: VaultRefKind;
  id: string;
  title: string;
  subtitle: string | null;
  /** "link": joined by hand. "text": written as a vault:// address inside a note. */
  via: "link" | "text";
  /** the item is gone (deleted since it was linked) */
  missing?: boolean;
}

/** Everything joined to one item: where it points and what points at it. */
export interface VaultLinks {
  ref: string;
  item: LinkedItem;
  linked: LinkedItem[];
  backlinks: LinkedItem[];
}

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const RAW = /^[A-Za-z0-9\-_.!~*'()%]+$/;
// a ref in running text stops at whitespace, closing brackets and quotes; trailing sentence punctuation isn't part of it
const FIND = /vault:\/\/(?:note|file|password)\/[^\s)\]>"'`|]+/g;

/** encodeURIComponent plus the marks Markdown and plain text trip over: ! ' ( ) * */
const encode = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());

export function formatVaultRef(kind: VaultRefKind, id: string): string {
  return kind === "note" ? "vault://note/" + id.split("/").map(encode).join("/") : `vault://${kind}/${encode(id)}`;
}

/** A note path made safe to name: no control characters, no empty/./.. segments, not absolute, ends in .md. */
function cleanNotePath(p: string): string | null {
  // eslint-disable-next-line no-control-regex
  if (!p || /[\u0000-\u001f\u007f\\]/.test(p) || p.startsWith("/")) return null;
  const segs = p.split("/");
  if (segs.some((s) => s === "" || s === "." || s === ".." || s.trim() === "")) return null;
  return p.toLowerCase().endsWith(".md") ? p : p + ".md";
}

/** The item a canonical `vault://` address names, or null for anything else (including look-alikes and unsafe paths). */
export function parseVaultRef(s: string): VaultRef | null {
  if (typeof s !== "string") return null;
  const m = /^vault:\/\/(note|file|password)\/(.+)$/.exec(s.trim());
  if (!m) return null;
  const kind = m[1] as VaultRefKind;
  const rest = m[2];
  if (!RAW.test(rest.replace(/\//g, ""))) return null;
  try {
    if (kind === "note") {
      const segs = rest.split("/").map((seg) => decodeURIComponent(seg));
      // an encoded slash would name a different note than the path it hides in
      if (segs.some((seg) => seg.includes("/"))) return null;
      const id = cleanNotePath(segs.join("/"));
      return id ? { kind, id } : null;
    }
    if (rest.includes("/")) return null;
    const id = decodeURIComponent(rest);
    return ID.test(id) ? { kind, id } : null;
  } catch {
    return null;
  }
}

/** Every distinct, valid reference in a piece of Markdown (bare, <autolink> or [label](vault://…)), canonical and in order. */
export function findVaultRefs(markdown: string): string[] {
  const out = new Set<string>();
  for (const m of markdown.matchAll(FIND)) {
    const parsed = parseVaultRef(m[0].replace(/[.,;:!?]+$/, ""));
    if (parsed) out.add(formatVaultRef(parsed.kind, parsed.id));
  }
  return [...out];
}
