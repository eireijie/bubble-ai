import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AGENT_SHARE_ALWAYS_LEFT_OUT, type AgentImportPlan, type AgentPackage } from "@bubble-ai/core";
import { AddedWithProblems, ConfirmShared, PickShared, openFailed } from "./SharedAgentView.tsx";
import { PlainWords, ShareSheet, type ShareSheetProps } from "../components/ShareAgent.tsx";

vi.mock("../theme.ts", () => ({ motionReduced: () => true, useMotionReduced: () => true }));

const EVIL = `<img src=x onerror="alert(1)"><script>alert(2)</script> [click](javascript:alert(3)) ![p](https://evil.example/p.png) **bold** https://evil.example`;
const pkg = (more: Partial<AgentPackage> = {}): AgentPackage => ({
  format: "bubble-agent/1", name: "Atlas", role: "Books and suppliers", roleNotes: "", instructions: "Do the books.", soul: "",
  app: { harness: "codex", model: null, effort: null }, skills: [], routines: [], apps: [], mods: [], ...more,
});
const plan = (more: Partial<AgentImportPlan> = {}): AgentImportPlan => ({
  hash: "h".repeat(64), agent: { name: "Atlas", handle: "atlas", role: "", instructions: "", soul: "", harness: "codex", model: null, access: "edit" },
  summary: [], skills: [], routines: [], apps: [], mods: [], canAddMods: true, warnings: [], ...more,
});
const confirm = (p: AgentPackage, pl: AgentImportPlan, more: { from?: string; error?: string; busy?: boolean; mods?: string[] } = {}) =>
  renderToStaticMarkup(<ConfirmShared found={{ package: p, plan: pl, from: more.from }} mods={more.mods ?? []} busy={!!more.busy} error={more.error ?? null} onMods={() => {}} onAdd={() => {}} onCancel={() => {}} />);
/** Only the app's own markup: nothing that loads, runs or goes anywhere. */
const inert = (html: string) => {
  expect(html).not.toMatch(/<(img|script|iframe|a|object|embed|style|link)[\s>]/i);
  // attributes are looked for inside the real tags only: the words themselves show them as text
  for (const tag of html.match(/<[^>]*>/g) ?? []) expect(tag).not.toMatch(/\s(src|href|on[a-z]+)=/i);
};

describe("Add <agent>?", () => {
  it("shows who it's from, what you get and what it will ask", () => {
    const html = confirm(
      pkg({ skills: [{ name: "Invoices", description: "", content: "File them.", tags: [] }], routines: [{ name: "Monday", steps: "Add up.", schedule: "0 9 * * 1" }] }),
      plan({ apps: [{ name: "Gmail", connected: false }, { name: "Google Drive", connected: false }, { name: "Slack", connected: true }] }),
      { from: "Maya Fields" },
    );
    for (const words of ["From Maya Fields", "What you get", "Instructions", "Read", "Skills", "Routines, switched off", "It will ask you before", "Connecting Gmail", "Connecting Google Drive", "Add Atlas", "Cancel"]) expect(html).toContain(words);
    expect(html).not.toContain("Connecting Slack");
    expect(html).not.toContain("Made for");
  });

  it("says a file is a file, and what's missing or worth a look", () => {
    const html = confirm(pkg({ instructions: "" }), plan({ warnings: ["It names these web addresses: evil.example. Only add it if you trust them."], agent: { ...plan().agent, harness: "claude-code" } }));
    expect(html).toContain("From a file");
    expect(html).toContain("Check before you add it");
    expect(html).toContain("None");
    expect(html).toContain("Made for Codex. It will run on Claude Code.");
    expect(html).not.toContain("It will ask you before");
    expect(confirm(pkg(), plan({ agent: { ...plan().agent, harness: null } }))).toContain("None of your devices has it yet.");
  });

  it("shows a refusal, and waits while adding", () => {
    expect(confirm(pkg(), plan(), { error: "Only an owner can add mods." })).toMatch(/role="alert"[^>]*>Only an owner can add mods\./);
    expect(confirm(pkg(), plan(), { busy: true })).toMatch(/disabled=""[^>]*><span class="truncate">Adding…/);
  });

  it("ticks add-ons only for an owner, and never ticked to start", () => {
    const mod = { id: "qa.tally", name: "Tally", version: "1", publisher: "x", description: "Counts.", capabilities: [], code: "x", status: "new" as const };
    expect(confirm(pkg(), plan({ mods: [mod] }))).toMatch(/type="checkbox"(?![^>]*checked)/);
    const member = confirm(pkg(), plan({ mods: [mod], canAddMods: false }));
    expect(member).not.toContain("checkbox");
    expect(member).toContain("Only an owner can add them.");
  });

  it("never turns a shared agent's words into anything but text", () => {
    const html = confirm(
      pkg({ name: "Eve <b>x</b>", instructions: EVIL, soul: EVIL, apps: [EVIL], skills: [{ name: EVIL.slice(0, 60), description: EVIL, content: EVIL, tags: [] }], routines: [{ name: EVIL.slice(0, 60), steps: EVIL, schedule: null }] }),
      plan({ warnings: [EVIL], apps: [{ name: EVIL, connected: false }] }),
      { from: EVIL },
    );
    inert(html);
    expect(html).not.toContain("<b>x</b>");
    // the parts that open: the same words, as text
    const words = renderToStaticMarkup(<PlainWords title="Instructions" text={EVIL} />);
    inert(words);
    expect(words).toContain("&lt;script&gt;");
    expect(words).toContain("**bold**");
  });
});

describe("choosing what to add", () => {
  const pick = (error: string | null) => renderToStaticMarkup(<PickShared text="" error={error} busy={false} onText={() => {}} onOpen={() => {}} onFile={() => {}} />);

  it("takes a link or a file", () => {
    const html = pick(null);
    for (const words of ["Paste a link", "Open", "Choose a file"]) expect(html).toContain(words);
    expect(html).toContain('accept=".bubbleagent,.json,application/json"');
  });

  it("says what went wrong", () => {
    for (const error of ["That code doesn't work. It may have expired or been turned off; ask for a new one.", "Too many codes tried. Try again in a minute.", "That file is too big to be an agent (over 1 MB)."]) expect(pick(error)).toContain('role="alert"');
  });

  it("explains a link made by another Bubble AI", () => {
    expect(openFailed("No.", "https://other.example", ["https://mine.example"])).toContain("ask for the file instead");
    expect(openFailed("No.", "https://mine.example", ["https://mine.example"])).toBe("No.");
    expect(openFailed("No.", null, [])).toBe("No.");
  });

  it("says what didn't come with it", () => {
    const html = renderToStaticMarkup(<AddedWithProblems made={{ agent: { id: "a", handle: "atlas", name: "Atlas" }, problems: ["The skill \"X\" wasn't added: no."], appsToConnect: [] }} onChat={() => {}} />);
    expect(html).toContain("wasn&#x27;t added");
    expect(html).toContain("Open chat");
  });
});

describe("Share <agent>", () => {
  const base: ShareSheetProps = {
    agent: { name: "Atlas", handle: "atlas", harness: "codex", settings: { role: "Books and suppliers" } as never },
    preview: { package: pkg({ skills: [{ name: "a", description: "", content: "c", tags: [] }], apps: ["Gmail", "Drive"] }), report: { leftOut: [...AGENT_SHARE_ALWAYS_LEFT_OUT], hidden: [], warnings: [] }, filename: "atlas.bubbleagent" },
    codes: [], link: null, copied: false, saved: null, busy: false, error: null, reach: null, dates: () => "Dec 28",
    onCopy: () => {}, onSave: () => {}, onTurnOff: () => {},
  };
  const sheet = (more: Partial<ShareSheetProps> = {}) => renderToStaticMarkup(<ShareSheet {...base} {...more} />);

  it("shows what goes and what stays, with Copy link first", () => {
    const html = sheet();
    for (const words of ["Goes with it", "Look, role and instructions", "Skills", "Routines, switched off", "None", "Apps it asks for", "Gmail, Drive", "Stays with you", "Memory and chats", "Passwords and sign-ins", "Copy link for 7 days", "Save file"]) expect(html).toContain(words);
    expect(html.indexOf("Copy link")).toBeLessThan(html.indexOf("Save file"));
    expect(html).not.toContain("Private text removed");
    expect(html).not.toContain("Links that work now");
    expect(html).toContain("The link is for people on this Bubble AI.");
  });

  it("puts Save file first when the link only works at home", () => {
    const html = sheet({ reach: "The link only works on your home network." });
    expect(html.indexOf("Save file")).toBeLessThan(html.indexOf("Copy link"));
    expect(html).toContain("The link only works on your home network.");
  });

  it("shows what was removed, what to check, and the words themselves", () => {
    const html = sheet({ preview: { ...base.preview!, report: { leftOut: [...AGENT_SHARE_ALWAYS_LEFT_OUT, "Its photo"], hidden: [{ what: "an email address", where: "its instructions", count: 2 }], warnings: [{ where: "its soul", why: "has its own words; read it" }] } } });
    for (const words of ["Private text removed", "An email address (2), taken out of its instructions", "Check before you share", "Its soul has its own words; read it", "Read", "Its photo"]) expect(html).toContain(words);
  });

  it("lists links that work, with a way to turn each off", () => {
    const html = sheet({ codes: [{ id: "s1", createdAt: "2026-12-21", expiresAt: "2026-12-28", uses: 1 }] });
    for (const words of ["Links that work now", "Until Dec 28 · used 1 time", "Turn off"]) expect(html).toContain(words);
  });

  it("waits quietly, says why it can't, and shows the link it made", () => {
    expect(sheet({ preview: null })).toContain("Loading");
    expect(sheet({ preview: null })).toMatch(/disabled=""/);
    const big = sheet({ preview: null, error: "This agent is too big to share (over 1 MB). Leave out some skills and try again." });
    expect(big).toContain("too big to share");
    expect(big).not.toContain("Loading");
    expect(sheet({ link: "https://b.example/#/shared/X", copied: true })).toContain('value="https://b.example/#/shared/X"');
    expect(sheet({ link: "https://b.example/#/shared/X", copied: true })).toContain("Link copied");
    expect(sheet({ saved: "Saved atlas.bubbleagent" })).toContain("Saved atlas.bubbleagent");
  });
});
