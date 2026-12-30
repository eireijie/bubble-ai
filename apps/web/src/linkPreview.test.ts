import { describe, expect, it, vi } from "vitest";
import { linkPreviews, titleFromUrl } from "./linkPreview.ts";

vi.mock("./theme.ts", () => ({ motionReduced: () => false }));
const { inviteCode } = await import("./orgs.ts");
const { watchedAgent } = await import("./views/computerState.ts");

describe("link cards", () => {
  it("builds a title and domain from the link, and shows pictures on top", () => {
    const p = linkPreviews("see https://www.example.com/blog/how-we-ship-fast. and https://cdn.example.org/a/cat.png too");
    expect(p).toEqual([
      { url: "https://www.example.com/blog/how-we-ship-fast", domain: "example.com", title: "How we ship fast" },
      { url: "https://cdn.example.org/a/cat.png", domain: "cdn.example.org", title: "Cat", image: "https://cdn.example.org/a/cat.png" },
    ]);
  });
  it("leaves out GitHub PRs and issues (they have their own card), repeats, local links, and stops at two", () => {
    expect(linkPreviews("https://github.com/a/b/pull/3 http://localhost:5861/x https://a.com https://a.com https://b.com https://c.com").map((p) => p.domain)).toEqual(["a.com", "b.com"]);
  });
  it("falls back to the site's name", () => {
    expect(titleFromUrl(new URL("https://news.site.com/12345"))).toBe("News.site.com");
  });
});

describe("links with a stray percent sign", () => {
  it.each([
    ["https://shop.example.com/deals/50%off", "50%off"],
    ["https://a.com/x/100%", "100%"],
    ["https://a.com/x/%off", "%off"],
    ["https://a.com/x/%E0%A4%A", "%E0%A4%A"],
    ["https://a.com/x/%%20", "%%20"],
    ["https://a.com/x/summer%20sale", "Summer sale"],
    ["https://a.com/x/caf%C3%A9-menu", "Café menu"],
    ["https://a.com/x/café-menu", "Café menu"],
  ])("makes a card for %s", (url, title) => {
    expect(linkPreviews(`see ${url}`).map((p) => p.title)).toEqual([title]);
  });
  it("shows a one-character name as the site's name", () => {
    expect(linkPreviews("https://a.com/%").map((p) => p.title)).toEqual(["A.com"]);
  });
  it("opens a live view address and reads a pasted invite as written", () => {
    expect(watchedAgent("#/computers/c1/watch/50%off")).toBe("50%off");
    expect(watchedAgent("#/computers/c1/watch/a%20b")).toBe("a b");
    expect(inviteCode("https://x.test/#/join/50%off")).toBe("50%off");
    expect(inviteCode("50%")).toBe("50%");
  });
});
