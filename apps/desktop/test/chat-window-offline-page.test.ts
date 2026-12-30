import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const html = readFileSync(new URL("../src/chat-window-offline.html", import.meta.url), "utf8");

describe("the pop-out's can't-reach page", () => {
  it("is locked down, draggable, and loads nothing from outside", () => {
    expect(html).toMatch(/Content-Security-Policy" content="default-src 'none'/);
    expect(html).not.toMatch(/(src|href)=["']?(https?:|\/\/)/);
    expect(html).toContain("-webkit-app-region: drag");
    expect(html).toContain("prefers-color-scheme: dark");
    expect(html).toContain("wispChatOffline");
    expect(html).toContain("Retry");
    expect(html).toContain('id="close"');
    // no traffic lights anywhere now, so its own Close shows on every system
    expect(html).not.toContain("mac");
  });
});
