import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("../src/theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false, THEMES: [], useAppearance: () => ({ resolvedMode: "light" }) }));

const { Modal } = await import("../src/components/ui.tsx");
const { ConfirmDialog } = await import("../src/components/InboxParts.tsx");

describe("Modal height", () => {
  it("is capped in dvh, so a phone's moving address bar can't push Close off screen", () => {
    const html = renderToStaticMarkup(createElement(Modal, { title: "T", onClose: () => {} }, "x"));
    expect(html).toContain("max-h-[calc(92dvh-var(--wc-h))]");
    expect(html).not.toContain("92vh");
  });
});

describe("ConfirmDialog", () => {
  const html = renderToStaticMarkup(createElement(ConfirmDialog, { title: "Merge?", body: "long ".repeat(500), confirm: "Merge", onConfirm: () => {}, onClose: () => {} }));
  it("keeps its card inside the screen", () => {
    expect(html).toMatch(/role="alertdialog"[^>]*class="[^"]*max-h-full/);
  });
  it("scrolls the body while Keep and Confirm stay in view", () => {
    expect(html).toMatch(/<p class="[^"]*min-h-0[^"]*flex-1[^"]*overflow-y-auto[^"]*">long/);
    // both buttons come after the scrolling body, outside it
    expect(html.indexOf("</p>")).toBeLessThan(html.indexOf("Merge</button>"));
  });
});

describe("MemoryDialog height", () => {
  it("is capped in dvh like Modal, so its buttons stay above a phone's browser bars", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("../src/views/memory/parts.tsx", import.meta.url), "utf8");
    expect(src).toContain("max-h-[94dvh]!");
    expect(src).not.toMatch(/max-h-\[\d+vh\]!/);
  });
});
