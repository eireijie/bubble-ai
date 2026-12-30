/**
 * A sentence while it's being edited in place: words as text, each pill a span that isn't editable
 * and carries the stored blank (`data-raw`). These read that back, and say where a selection is in the
 * stored sentence. Only the few things of the DOM they need, so they can be tried without one.
 */
export interface NodeLike {
  nodeType: number;
  nodeName: string;
  textContent: string | null;
  childNodes: ArrayLike<NodeLike>;
  getAttribute?(name: string): string | null;
}

const TEXT = 3;
const rawOf = (n: NodeLike): string | null => (n.nodeType === TEXT ? null : (n.getAttribute?.("data-raw") ?? null));
const children = (n: NodeLike) => Array.from(n.childNodes);

/** The stored sentence: typed words as they are, each pill as its blank; whatever else a browser wraps them in is looked through. */
export function readSay(root: NodeLike): string {
  if (root.nodeType === TEXT) return root.textContent ?? "";
  const raw = rawOf(root);
  if (raw !== null) return raw;
  return children(root).map(readSay).join("");
}

const has = (n: NodeLike, target: NodeLike): boolean => n === target || children(n).some((c) => has(c, target));

/**
 * The offset in the stored sentence of a DOM boundary (`node`, `offset`); null when it isn't in the
 * editor. Inside a pill counts as before it at its start, else after it.
 */
export function rawOffset(root: NodeLike, node: NodeLike, offset: number): number | null {
  if (root === node) {
    if (root.nodeType === TEXT) return offset;
    if (rawOf(root) !== null) return offset > 0 ? readSay(root).length : 0;
    return children(root)
      .slice(0, offset)
      .reduce((n, c) => n + readSay(c).length, 0);
  }
  if (rawOf(root) !== null) return has(root, node) ? (offset > 0 ? readSay(root).length : 0) : null;
  let before = 0;
  for (const child of children(root)) {
    if (has(child, node)) {
      const inner = rawOffset(child, node, offset);
      return inner === null ? null : before + inner;
    }
    before += readSay(child).length;
  }
  return null;
}
