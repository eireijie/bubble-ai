import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("../src/theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false, THEMES: [], useAppearance: () => ({ resolvedMode: "light" }) }));

const { Button, CopyBlock, copyLabel, copyOutcome } = await import("../src/components/ui.tsx");

describe("Button", () => {
  it("is a plain button unless it says submit, so one in a form never submits by accident", () => {
    expect(renderToStaticMarkup(createElement(Button, null, "Cancel"))).toContain('type="button"');
    expect(renderToStaticMarkup(createElement(Button, { type: "submit" }, "Save"))).toContain('type="submit"');
    expect(renderToStaticMarkup(createElement(Button, { type: "submit" }, "Save"))).not.toContain('type="button"');
  });
});

describe("CopyBlock", () => {
  it("renders a real, non-submitting Copy button", () => {
    const html = renderToStaticMarkup(createElement(CopyBlock, { text: "abc" }));
    expect(html).toMatch(/<button[^>]*type="button"/);
    expect(html).toContain(">Copy<");
  });
  it("says Copied when it worked and Failed when it didn't", async () => {
    expect(copyLabel("idle")).toBe("Copy");
    expect(copyLabel("copied")).toBe("Copied");
    expect(copyLabel("failed")).toBe("Failed");
    expect(await copyOutcome(async () => {})).toBe("copied");
    expect(await copyOutcome(() => Promise.reject(new Error("blocked")))).toBe("failed");
  });
});
