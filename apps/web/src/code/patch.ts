/** A branch's patch, as the review shows it. */

/** Git's quoting of a name with quotes, backslashes or control characters (and, by default, any beyond ASCII, as bytes). */
function unquote(s: string): string {
  if (!s.startsWith('"')) return s;
  const plain: Record<string, string> = { a: "\x07", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v" };
  return s.slice(1, -1).replace(/((?:\\[0-7]{3})+)|\\(.)/g, (_m, bytes: string | undefined, c: string) => {
    if (!bytes) return plain[c] ?? c;
    return new TextDecoder().decode(new Uint8Array(bytes.slice(1).split("\\").map((o) => parseInt(o, 8))));
  });
}

const QUOTED = /"(?:\\.|[^"\\])*"/.source;

/** The file a "diff --git a/x b/y" line is about: y. */
function named(head: string): string {
  const both = new RegExp(`^(?:${QUOTED}|a/.*?) (${QUOTED})$`).exec(head) ?? new RegExp(`^${QUOTED} (b/.*)$`).exec(head);
  if (both) return unquote(both[1]).slice(2);
  // "a/x b/x": a name can hold " b/" itself, so the same name twice is looked for first
  const half = (head.length - 1) / 2;
  const [a, b] = [head.slice(2, half), head.slice(half + 3)];
  return a === b ? b : head.slice(head.lastIndexOf(" b/") + 3);
}

/** "diff --git a/x b/x" chunks, by file: each from its first hunk, with what's said before it that matters. */
export function splitPatch(patch: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  let cur: string[] | null = null;
  let hunks = false;
  for (const line of patch.split("\n")) {
    if (line.startsWith("diff --git ")) {
      cur = [];
      hunks = false;
      out.set(named(line.slice("diff --git ".length)), cur);
      continue;
    }
    if (!cur) continue;
    const to = !hunks && /^(?:rename|copy) to (.*)$/.exec(line);
    // a rename says its new name outright
    if (to) {
      for (const [name, lines] of out) if (lines === cur) out.delete(name);
      out.set(unquote(to[1]), cur);
    }
    hunks ||= line.startsWith("@@");
    // in a hunk, "--- x" is a removed line, not the header it looks like
    if (hunks || !/^(index |--- |\+\+\+ |new file mode|deleted file mode|similarity index|(rename|copy) (from|to) )/.test(line)) cur.push(line);
  }
  return out;
}
