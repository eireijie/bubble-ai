/** Obsidian-flavoured markdown helpers. */

export interface ParsedNote {
  frontmatter: Record<string, string | string[]>;
  body: string;
  links: string[]; // wikilink targets, normalized (no alias/heading, no .md)
  tags: string[];
  title: string;
}

export function parseNote(path: string, raw: string): ParsedNote {
  let frontmatter: ParsedNote["frontmatter"] = {};
  let body = raw;
  const fm = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (fm) {
    frontmatter = parseFrontmatter(fm[1]);
    body = raw.slice(fm[0].length);
  }
  const links = new Set<string>();
  // [[vault://password/…]] names a Vault item (indexed as a ref), not a note
  const add = (target: string) => void (/^\s*vault:\/\//i.test(target) || links.add(normalizeTarget(target)));
  // like Obsidian, a [[link]] inside code is an example, not a link
  for (const m of withoutCode(body).matchAll(/!?\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g)) add(m[1]);
  // links in front matter (`related: ["[[acme]]"]`) count too, as they do in Obsidian
  // (a target never starts with "[", so YAML like `[[[a]], [[b]]]` still finds a and b)
  for (const m of (fm?.[1] ?? "").matchAll(/\[\[([^[\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g)) add(m[1]);
  const tags = new Set<string>();
  for (const m of body.replace(/```[\s\S]*?```/g, "").matchAll(/(^|\s)#([\w/-]+)/g)) if (/[^\d\W]/.test(m[2])) tags.add(m[2]); // "#1001" is an order number, not a tag
  const fmTags = frontmatter.tags;
  for (const t of Array.isArray(fmTags) ? fmTags : fmTags ? [fmTags] : []) tags.add(t);

  const heading = body.match(/^#\s+(.+)$/m)?.[1];
  const title = (typeof frontmatter.title === "string" && frontmatter.title) || heading || basename(path);
  return { frontmatter, body, links: [...links], tags: [...tags], title };
}

/** Minimal YAML subset: `key: value`, `key: [a, b]`, and `- item` lists. */
function parseFrontmatter(src: string): ParsedNote["frontmatter"] {
  const out: ParsedNote["frontmatter"] = {};
  let listKey: string | null = null;
  for (const line of src.split(/\r?\n/)) {
    const item = line.match(/^\s*-\s+(.*)$/);
    if (item && listKey) {
      (out[listKey] as string[]).push(unquote(item[1]));
      continue;
    }
    const kv = line.match(/^([\w-]+):\s*(.*)$/);
    if (!kv) continue;
    const [, key, value] = kv;
    if (value === "") {
      out[key] = [];
      listKey = key;
    } else if (value.startsWith("[") && value.endsWith("]") && !/^\[\[[^\]]*\]\]$/.test(value)) {
      // a list, but not a single [[link]]
      out[key] = value.slice(1, -1).split(",").map((s) => unquote(s.trim())).filter(Boolean);
      listKey = null;
    } else {
      out[key] = unquote(value);
      listKey = null;
    }
  }
  return out;
}

function unquote(s: string) {
  return s.replace(/^["']|["']$/g, "");
}

/** The text with fenced and inline code taken out. */
export function withoutCode(text: string): string {
  return text.replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "");
}

export function normalizeTarget(target: string): string {
  return target.trim().replace(/\.md$/i, "").toLowerCase();
}

/** A looser key for matching a [[link]] the way people type it: case, spaces, dashes and underscores don't matter. */
export function linkKey(target: string): string {
  return normalizeTarget(target)
    .split("/")
    .map((s) => s.replace(/[\s_-]+/g, " ").trim())
    .join("/");
}

/**
 * Rewrite the targets of [[links]] (and ![[embeds]]) outside code, keeping any #heading and
 * |alias. `to` gets the target as written and returns the new one, or null to leave it.
 */
export function rewriteLinks(text: string, to: (target: string) => string | null): string {
  const code = /```[\s\S]*?```|`[^`\n]*`/g;
  const relink = (part: string) =>
    part.replace(/(!?\[\[)([^[\]|#\n]+)((?:#[^\]|\n]*)?(?:\|[^\]\n]*)?\]\])/g, (whole, open: string, target: string, rest: string) => {
      const next = to(target.trim());
      return next === null ? whole : `${open}${next}${rest}`;
    });
  let out = "";
  let last = 0;
  for (const m of text.matchAll(code)) {
    out += relink(text.slice(last, m.index)) + m[0];
    last = m.index! + m[0].length;
  }
  return out + relink(text.slice(last));
}

export function basename(path: string): string {
  return path.split("/").pop()!.replace(/\.md$/i, "");
}
