import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { defaultAppearance, newBubbleLook, shuffleBubbleLook, type GhostAppearance } from "@bubble-ai/core/src/appearance.ts";
import { Bubble, bubbleParts } from "./Bubble.tsx";
import { withParts } from "../views/LookEditor.tsx";
import { harnessChoices } from "../views/AgentSettings.tsx";

vi.mock("../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false }));

const html = (look: Partial<GhostAppearance> & { color: string }, size = 120) => renderToStaticMarkup(createElement(Bubble, { look, size, seed: "nova" }));

describe("what a bubble wears", () => {
  it("draws eyes, mouth and motion only for looks saved with parts", () => {
    // an old look (a ghost's leftovers) keeps showing plain eyes and no mouth
    const old = { ...defaultAppearance("nova"), mouth: "smile" as const };
    const plain = html(old);
    expect(plain).not.toContain("bub-ink-line");
    expect(plain).toContain("bub-eyes-dots");
    // the same look from the editor shows all of it
    const dressed = html({ ...old, parts: true, eyes: "happy", motion: "sway" });
    expect(dressed).toContain("bub-ink-line");
    expect(dressed).toContain("bub-arc");
    expect(dressed).toContain("bub-m-sway");
  });

  it("draws nothing for a hat, or a thing to wear, a look saved long ago may still carry", () => {
    const out = html({ ...newBubbleLook(), hat: "crown", accessory: "glasses", bubble: "cluster", eyes: "sparkle" } as never);
    expect(out).not.toContain("bub-hat");
    expect(out).not.toContain("bub-wear");
    // a shape that is gone is round, an eye style that is gone is plain
    expect(out).toContain("bub-round");
    expect(out).toContain("bub-eyes-dots");
    expect(html({ ...newBubbleLook(), bubble: "double" } as never)).toContain("bub-round");
  });

  it("leaves a mouth off tiny bubbles", () => {
    const out = html({ ...newBubbleLook(), mouth: "smile" }, 16);
    expect(out).not.toContain("bub-ink-line");
  });

  it("starts new agents round, plain and without a mouth; shuffle never adds a mouth", () => {
    expect(newBubbleLook(() => 0)).toMatchObject({ bubble: "round", parts: true, eyes: "dots", mouth: "none", motion: "float" });
    for (let i = 0; i < 50; i++) expect(shuffleBubbleLook().mouth).toBe("none");
  });

  it("opens an old look in the editor as it looks today", () => {
    const old = defaultAppearance("nova");
    const ready = withParts(old, "nova");
    expect(ready.parts).toBe(true);
    expect(bubbleParts(ready)).toEqual({ eyes: "dots", mouth: "none", motion: "float" });
    // a look already from the editor is left as it is
    const mine = { ...newBubbleLook(), eyes: "wink" as const };
    expect(withParts(mine)).toEqual(mine);
  });
});

describe("motion parts", () => {
  it("gives small bubbles the three tiny bubbles they shrink into while working, in their own colour", () => {
    const small = renderToStaticMarkup(createElement(Bubble, { look: { color: "#7fb0ff" }, size: 36, seed: "nova" }));
    expect(small.match(/class="bub-dot"/g)?.length).toBe(3);
    expect(small).toContain("--bub-c:#7fb0ff");
    // big ones (and heroes) don't: they keep their face and idle
    expect(html({ color: "#7fb0ff" }, 128)).not.toContain("bub-dot");
    expect(renderToStaticMarkup(createElement(Bubble, { look: { color: "#7fb0ff" }, size: 72, hero: true }))).not.toContain("bub-dot");
  });
  it("carries the mouth in one piece that turns with the eyes", () => {
    const out = html({ ...newBubbleLook(), mouth: "smile" });
    const fw = out.indexOf('class="bub-fw"');
    expect(fw).toBeGreaterThan(-1);
    expect(out.indexOf("bub-ink-line", fw)).toBeGreaterThan(fw);
    expect(html({ ...newBubbleLook(), mouth: "none" })).not.toContain("bub-fw");
  });
});

describe("changing an agent's AI", () => {
  const agent = { harness: "codex", computerId: null, settings: {} };
  it("offers what is installed where it runs, and keeps its own", () => {
    expect(harnessChoices(agent, { harnesses: [{ id: "claude-code", version: null }, { id: "codex", version: null }, { id: "custom", version: null }] })).toEqual(["claude-code", "codex"]);
    expect(harnessChoices({ ...agent, harness: "hermes" }, { harnesses: [{ id: "codex", version: null }] })).toEqual(["codex", "hermes"]);
  });
  it("inside its own computer, offers what that computer has", () => {
    const inVm = { harness: "codex", computerId: "vm1", settings: { runIn: "computer" as const } };
    expect(harnessChoices(inVm, { harnesses: [], vmSignIns: { vm1: { "claude-code": true, codex: null } } })).toEqual(["claude-code", "codex"]);
    // not reported yet: the ones every computer comes with
    expect(harnessChoices(inVm, { harnesses: [] })).toEqual(["claude-code", "codex", "hermes", "kimi"]);
  });
});
