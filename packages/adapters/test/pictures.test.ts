import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  ACP_KEEP_OPEN,
  AcpLiveSession,
  ClaudeLiveSession,
  NO_PICTURE,
  STOPPED_BEFORE,
  acpAdapter,
  claudeCode,
  codex,
  modelIsBlind,
  parseCodexCatalog,
  pictureRefused,
  promptWithPictures,
  writeLockWorks,
  type AdapterEvent,
  type RunInput,
  type RunPicture,
} from "../src/index.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const CLAUDE = path.join(here, "fake-claude.mjs");
const CODEX = path.join(here, "fake-codex-app-server.mjs");
const ACP = path.join(here, "fake-acp-live.mjs");
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "pictures-"));

const receipt: RunPicture = { fileId: "file_1", name: "receipt.png", mime: "image/png", data: "UkVDRUlQVA==" };
const button: RunPicture = { fileId: "file_2", name: "[1] Refresh data", mime: "image/jpeg", data: "QlVUVE9O" };
const ASKED = "What's this?\n[Attached: receipt.png (file id file_1; open it with file_view)]\n[Attached: notes.pdf (file id file_9; open it with file_view)]";
const input = (more: Partial<RunInput> = {}): RunInput => ({ prompt: ASKED, cwd, images: [receipt, button], ...more });
/** Start the stand-in instead of the app, on any platform. */
const instead = (script: string): RunInput["launch"] => (l) => ({ ...l, command: process.execPath, args: [script, ...l.args] });
const said = (events: AdapterEvent[], type: string) => events.flatMap((e) => (e.type === type ? [(e as { text: string }).text] : []));

afterEach(() => {
  for (const k of ["FAKE_CLAUDE_PICTURES", "FAKE_ACP_PICTURES", "FAKE_CODEX_MODE"]) delete process.env[k];
});

describe("what the prompt says about a picture", () => {
  it("a shown one needs no file_view, and everything else stays a file to open", () => {
    const p = promptWithPictures(ASKED, [receipt, button]);
    expect(p).toContain("[Attached: receipt.png (file id file_1)]");
    expect(p).toContain("[Attached: notes.pdf (file id file_9; open it with file_view)]");
    expect(p).toMatch(/You can see these pictures, in this order, shown with this message: receipt\.png \(file id file_1\); \[1\] Refresh data \(file id file_2\)\./);
    expect(promptWithPictures(ASKED, [])).toBe(ASKED);
  });

  it("tells a picture turned down from any other failure, and a blind model from a bad picture", () => {
    for (const m of ["API Error: 400 this model does not support image input", "No endpoints found that support image input", "Llama-3 is not a multimodal model", "This model only accepts text-only input for image requests", "this model is missing data required for image input"])
      expect([m, pictureRefused(m), modelIsBlind(m)]).toEqual([m, true, true]);
    for (const m of ["Could not process image", "image exceeds 5 MB maximum", "The image format image/heic is not supported", "413 request entity too large"]) expect([m, pictureRefused(m), modelIsBlind(m)]).toEqual([m, true, false]);
    for (const m of ["overloaded", "OAuth session expired", "429 rate limited", "claude stopped (code 1)"]) expect([m, pictureRefused(m)]).toEqual([m, false]);
  });

  it("Codex's own list says which models see pictures", () => {
    const list = parseCodexCatalog(JSON.stringify({ models: [{ slug: "sees", input_modalities: ["text", "image"] }, { slug: "blind", input_modalities: ["text"] }, { slug: "unknown" }] }));
    expect(list.map((m) => m.images)).toEqual([true, false, undefined]);
  });
});

describe("Claude Code", () => {
  const live = () => ClaudeLiveSession.start({ prompt: "", cwd }, { command: process.execPath, prefixArgs: [CLAUDE], closeMs: 1000 });

  it("gets them in the message itself, pictures first, in a kept process and in a one-off run", async () => {
    const s = await live();
    try {
      const shown = JSON.parse((await s.turn(input(), () => {})).finalText);
      expect(shown.pictures).toEqual(["image/png:UkVDRUlQVA==", "image/jpeg:QlVUVE9O"]);
      expect(shown.last).toBe("text");
      expect(shown.heard).toContain("You can see these pictures");
      // the next message has none and is plain words again
      const plain = JSON.parse((await s.turn(input({ images: undefined, prompt: "And now?" }), () => {})).finalText);
      expect(plain).toMatchObject({ heard: "And now?", pid: shown.pid });
      expect(plain.pictures).toBeUndefined();
    } finally {
      await s.close();
    }
    const once = JSON.parse((await claudeCode.run(input({ launch: instead(CLAUDE) }), () => {})).finalText);
    expect(once.pictures).toHaveLength(2);
  });

  it("a '/' command goes exactly as typed, without them", async () => {
    const s = await live();
    try {
      expect(JSON.parse((await s.turn(input({ prompt: "/compact" }), () => {})).finalText)).toMatchObject({ heard: "/compact" });
    } finally {
      await s.close();
    }
  });

  it("one the API turns down is a status, not a line of the answer", async () => {
    process.env.FAKE_CLAUDE_PICTURES = "refused";
    const s = await live();
    const events: AdapterEvent[] = [];
    try {
      await s.turn(input(), (e) => events.push(e));
    } finally {
      await s.close();
    }
    expect(said(events, "status")).toEqual([NO_PICTURE]);
    expect(said(events, "text").join("")).not.toContain("API Error");
  });

  it("when it can't answer at all, nothing is written and the error says why", async () => {
    process.env.FAKE_CLAUDE_PICTURES = "broken";
    const events: AdapterEvent[] = [];
    await expect(claudeCode.run(input({ launch: instead(CLAUDE) }), (e) => events.push(e))).rejects.toThrow("does not support image input");
    expect(said(events, "text")).toEqual([]);
  });
});

describe("Codex", () => {
  const run = async (more: Partial<RunInput> = {}) => {
    const events: AdapterEvent[] = [];
    const r = await codex.run(input({ launch: instead(CODEX), ...more }), (e) => events.push(e));
    return { ...JSON.parse(r.finalText), events };
  };

  it("gets them as image input, needing no file where it runs", async () => {
    process.env.FAKE_CODEX_MODE = "pictures";
    const r = await run();
    expect(r.pictures).toEqual(["data:image/png;base64,UkVDRUlQVA==", "data:image/jpeg;base64,QlVUVE9O"]);
    expect(r.order).toEqual(["image", "image", "text"]);
    expect(r.said).toContain("[Attached: receipt.png (file id file_1)]");
  });

  it("one that won't start a turn with a picture is asked again without, and it's said", async () => {
    process.env.FAKE_CODEX_MODE = "no-pictures";
    const r = await run();
    expect(r.pictures).toEqual([]);
    expect(r.said).toBe(ASKED);
    expect(said(r.events, "status")).toEqual([NO_PICTURE]);
  });
});

const LOCKS = process.platform !== "win32" && (await writeLockWorks());

describe("ACP apps", () => {
  const app = acpAdapter({ id: "acp:fake", label: "Fake", binary: process.execPath, args: [ACP] });

  it("get them only when they say they take pictures", async () => {
    const without = JSON.parse((await app.run(input(), () => {})).finalText);
    expect(without.pictures).toBeUndefined();
    expect(without.history).toEqual([ASKED]);
    const shown = JSON.parse((await app.run(input({ env: { FAKE_ACP_PICTURES: "1" } }), () => {})).finalText);
    expect(shown.pictures).toEqual(["image/png:UkVDRUlQVA==", "image/jpeg:QlVUVE9O"]);
    expect(shown.history[0]).toContain("You can see these pictures");
  });

  // an app held to its folder on a person's computer (write-lock.ts) hears the same as one that isn't
  it.skipIf(!LOCKS)("get them just the same behind the write lock, once or kept open", async () => {
    const env = { HERMES_HOME: cwd, FAKE_ACP_PICTURES: "1" };
    const held = input({ env, lock: { writable: [cwd, os.tmpdir()], parts: [], noLinks: [], keep: [], hidden: [], sockets: [], temp: cwd, shown: [process.execPath, here] } });
    const once = JSON.parse((await app.run(held, () => {})).finalText);
    expect(once.pictures).toEqual(["image/png:UkVDRUlQVA==", "image/jpeg:QlVUVE9O"]);
    const s = await AcpLiveSession.start("Fake", { command: process.execPath, args: [ACP] }, ACP_KEEP_OPEN.hermes, held);
    try {
      expect(JSON.parse((await s.turn(held, () => {})).finalText).pictures).toEqual(once.pictures);
    } finally {
      await s.close();
    }
  });

  it("Hermes, kept open: what was stopped is still explained in the first message without pictures", async () => {
    const env = { HERMES_HOME: cwd, FAKE_ACP_PICTURES: "1" };
    const s = await AcpLiveSession.start("Fake", { command: process.execPath, args: [ACP] }, ACP_KEEP_OPEN.hermes, input({ env }), { interruptMs: 500 });
    try {
      await s.turn(input({ env, prompt: "hello", images: undefined }), () => {});
      const stop = new AbortController();
      setTimeout(() => stop.abort(), 150);
      await expect(s.turn(input({ env, prompt: "hang", images: undefined, sessionId: s.sessionId, signal: stop.signal }), () => {})).rejects.toThrow("cancelled");
      const shown = JSON.parse((await s.turn(input({ env, sessionId: s.sessionId }), () => {})).finalText);
      expect(shown.pictures).toHaveLength(2);
      expect(shown.history.at(-1).startsWith("What's this?")).toBe(true);
      const next = JSON.parse((await s.turn(input({ env, prompt: "next", images: undefined, sessionId: s.sessionId }), () => {})).finalText);
      expect(next.history.at(-1)).toBe(`${STOPPED_BEFORE}next`);
    } finally {
      await s.close();
    }
  });
});
