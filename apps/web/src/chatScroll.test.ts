import { describe, expect, it } from "vitest";
import { isNearBottom, openUnreadScrollTop, scrollAfterPrepend, scrollTopForTarget, shouldFollowLatest } from "./chatScroll.ts";

describe("chat scroll", () => {
  it("treats the end of the list as the bottom, and a long way up as not", () => {
    expect(isNearBottom({ scrollHeight: 2000, scrollTop: 200, clientHeight: 480 })).toBe(false);
    expect(isNearBottom({ scrollHeight: 2000, scrollTop: 1480, clientHeight: 500 })).toBe(true);
    expect(isNearBottom({ scrollHeight: 800, scrollTop: 0, clientHeight: 800 })).toBe(true);
  });

  it("keeps the same lines on screen when older messages are added above", () => {
    expect(scrollAfterPrepend({ height: 1000, top: 200 }, 1300)).toBe(500);
    expect(scrollAfterPrepend({ height: 1000, top: 0 }, 1000)).toBe(0);
  });

  it("does not follow the latest message while the reader is scrolling, unless they just sent one", () => {
    expect(shouldFollowLatest({ pinned: true, interacting: true })).toBe(false);
    expect(shouldFollowLatest({ pinned: false, interacting: false })).toBe(false);
    expect(shouldFollowLatest({ pinned: true, interacting: false })).toBe(true);
    expect(shouldFollowLatest({ pinned: false, interacting: true, sentByMe: true })).toBe(true);
  });

  it("places the unread divider just under the header, and never scrolls above the start", () => {
    // divider is 900px below the scroller's top in the viewport; header covers 100px
    expect(scrollTopForTarget(400, 0, 900, 100)).toBe(1200);
    expect(scrollTopForTarget(0, 50, 40, 100)).toBe(0);
  });

  it("keeps the last read message on screen when opening at the new-messages line", () => {
    expect(openUnreadScrollTop(800, 700)).toBe(640);
    expect(openUnreadScrollTop(40, 700)).toBe(0);
  });
});
