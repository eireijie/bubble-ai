/**
 * The message boxes on screen now. A chat with a thread open has two, and a keyboard shortcut of the
 * + menu acts in only one.
 */
export type BoxKind = "chat" | "new" | "thread";

export interface OpenBox {
  /** its draft's key */
  key: string;
  kind: BoxKind;
  /** its root, to see where the keyboard is and whether it's on screen */
  el: () => HTMLElement | null;
}

const boxes = new Set<OpenBox>();

export function addBox(box: OpenBox): () => void {
  boxes.add(box);
  return () => void boxes.delete(box);
}

const onScreen = (b: OpenBox) => (b.el()?.getClientRects().length ?? 0) > 0;
const ORDER: BoxKind[] = ["thread", "chat", "new"];

/** Where a shortcut acts: the box with the keyboard, else the open thread's, else the chat's (one you can see first). */
export function actingBox(focused: Element | null): OpenBox | undefined {
  const all = [...boxes];
  return all.find((b) => focused && b.el()?.contains(focused)) ?? all.sort((a, b) => Number(!onScreen(a)) - Number(!onScreen(b)) || ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind))[0];
}
