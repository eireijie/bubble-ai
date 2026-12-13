/** How close to the end still counts as "following the latest message". */
export const NEAR_BOTTOM_PX = 48;

export function distanceFromBottom(el: { scrollHeight: number; scrollTop: number; clientHeight: number }): number {
  return el.scrollHeight - el.scrollTop - el.clientHeight;
}

/** The reader is at the latest messages, close enough that new content should stay in view. */
export function isNearBottom(el: { scrollHeight: number; scrollTop: number; clientHeight: number }, slack = NEAR_BOTTOM_PX): boolean {
  return distanceFromBottom(el) <= slack;
}

/**
 * Older messages were inserted above. Keep the same lines on screen.
 * `prev` is the scroller's height and scrollTop from before the insert.
 */
export function scrollAfterPrepend(prev: { height: number; top: number }, scrollHeight: number): number {
  return prev.top + (scrollHeight - prev.height);
}

/**
 * Whether a layout or resize may move the scroller to the latest message.
 * A finger, wheel, or momentum scroll owns the position until it settles.
 * Sending a message is the exception: that should come into view.
 */
export function shouldFollowLatest(o: { pinned: boolean; interacting: boolean; sentByMe?: boolean }): boolean {
  if (o.sentByMe) return true;
  return o.pinned && !o.interacting;
}

/**
 * Scroll offset that places a target (a "new messages" divider) `inset` px below the
 * scroller's top edge. `targetTop` and `scrollerTop` are viewport coordinates.
 */
export function scrollTopForTarget(scrollTop: number, scrollerTop: number, targetTop: number, inset: number): number {
  return Math.max(0, scrollTop + targetTop - scrollerTop - inset);
}

/**
 * Opening a chat: the new-messages line sits a little below the header so the last message
 * you had read is still on screen. `aligned` is the offset that puts that line at the header.
 */
export function openUnreadScrollTop(aligned: number, clientHeight: number): number {
  const reveal = Math.min(160, Math.max(72, clientHeight * 0.28));
  return Math.max(0, aligned - reveal);
}
