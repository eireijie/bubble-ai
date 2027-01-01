// A second click in onboarding doesn't do the same thing twice. (The hub itself refuses a second hello.)
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("../src/theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false, useIsDark: () => false, subscribeAppearance: () => () => {} }));
vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
import { StartStep } from "../src/views/onboarding/BubbleSetup.tsx";

describe("onboarding's Continue", () => {
  const draw = (busy: boolean) => renderToStaticMarkup(createElement(StartStep, { name: "Juno", path: "simple", onPath: () => {}, onNext: () => {}, busy }));
  const go = (html: string) => /<button[^>]*ob-primary[^>]*>/.exec(html)![0];
  it("can't be pressed while the next step is being started", () => {
    expect(go(draw(true))).toContain("disabled");
    expect(go(draw(false))).not.toContain("disabled");
  });
  it("is given that by the page, and both steps return while busy", () => {
    const src = readFileSync(new URL("../src/views/WelcomeView.tsx", import.meta.url), "utf8");
    expect(src).toMatch(/<StartStep [^>]*busy=\{busy\}/);
    expect(src).toMatch(/const startNext = \(\) => \{\s*if \(busy\) return;/);
    expect(src).toMatch(/const saveYours = async \(\) => \{\s*if \(busy\) return;/);
  });
  it("remembers what another AI knew only once, unless it was changed", () => {
    const src = readFileSync(new URL("../src/views/WelcomeView.tsx", import.meta.url), "utf8");
    expect(src).toMatch(/known\.trim\(\) && known\.trim\(\) !== kept/);
  });
});
