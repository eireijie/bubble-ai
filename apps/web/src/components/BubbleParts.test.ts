import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cleanLook, defaultAppearance, newBubbleLook, shuffleBubbleLook, type GhostAppearance } from "@bubble-ai/core/src/appearance.ts";
import { Bubble, bubbleParts } from "./Bubble.tsx";
import { withParts } from "../views/LookEditor.tsx";
import { harnessChoices } from "../views/AgentSettings.tsx";

vi.mock("../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false }));

const html = (look: Partial<GhostAppearance> & { color: string }, size = 120) => renderToStaticMarkup(createElement(Bubble, { look, size, seed: "nova" }));

describe("what a bubble wears", () => {
  it("draws eyes and motion only for looks saved with parts", () => {
    // an old look (a ghost's leftovers) keeps showing plain eyes
    const old = defaultAppearance("nova");
    const plain = html(old);
    expect(plain).toContain("bub-eyes-dots");
    // the same look from the editor shows all of it
    const dressed = html({ ...old, parts: true, eyes: "happy", motion: "sway" });
    expect(dressed).toContain("bub-eyes-happy");
    expect(dressed).toContain("bub-m-sway");
    expect(dressed).not.toMatch(/mouth|bub-tile/);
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

  it("starts new agents round and plain, and no look has a mouth any more", () => {
    expect(newBubbleLook(() => 0)).toMatchObject({ bubble: "round", parts: true, eyes: "dots", motion: "float" });
    for (let i = 0; i < 50; i++) expect(shuffleBubbleLook()).not.toHaveProperty("mouth");
    expect(cleanLook({ color: "#fff", mouth: "smile", eyes: "dots" })).toEqual({ color: "#fff", eyes: "dots" });
  });

  it("opens an old look in the editor as it looks today", () => {
    const old = defaultAppearance("nova");
    const ready = withParts(old, "nova");
    expect(ready.parts).toBe(true);
    expect(bubbleParts(ready)).toEqual({ eyes: "dots", motion: "float" });
    // a look already from the editor is left as it is
    const mine = { ...newBubbleLook(), eyes: "wink" as const };
    expect(withParts(mine)).toEqual(mine);
  });
});

describe("motion parts", () => {
  it("gives every bubble the small glass bubbles of the working looks, in their own colour, and the svg for rings and a pencil", () => {
    const small = renderToStaticMarkup(createElement(Bubble, { look: { color: "#7fb0ff" }, size: 36, seed: "nova" }));
    // five parts and the plain dot the body becomes
    expect(small.match(/class="bub-dot"/g)?.length).toBe(6);
    expect(small).toContain("--bub-c:#7fb0ff");
    expect(small.match(/class="bub-ring-p"/g)?.length).toBe(3);
    expect(small).toContain("bub-pencil");
    // big ones (and heroes) get the looks too
    expect(html({ color: "#7fb0ff" }, 128)).toContain("bub-dot");
    expect(renderToStaticMarkup(createElement(Bubble, { look: { color: "#7fb0ff" }, size: 72, hero: true }))).toContain("bub-dot");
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
