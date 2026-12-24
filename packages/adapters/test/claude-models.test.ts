import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { askClaudeModels, claudeModels } from "../src/claude-models.ts";

const five = ["low", "medium", "high", "xhigh", "max"];
const line = (value: string, resolvedModel: string, more: object = {}) => ({ value, resolvedModel, displayName: value, supportsEffort: true, supportedEffortLevels: five, supportsFastMode: value !== "haiku", ...more });
/** What Claude Code 2.1.351 says to someone signed out: the newest of each line. */
const short = [line("default", "claude-opus-5-5"), line("opus", "claude-opus-5-5"), line("fable", "claude-fable-5-2"), line("sonnet", "claude-sonnet-5-5"), line("haiku", "claude-haiku-5-5")];

describe("Claude Code's models", () => {
  it("names each version, newest first in its line, with the older ones it takes", () => {
    const { models, default: usual, resolved } = claudeModels(short);
    expect(models.map((m) => m.label)).toEqual(["Fable 5.2", "Fable 5.1", "Fable 5", "Opus 5.5", "Opus 5", "Opus 4.8", "Opus 4.7", "Opus 4.6", "Sonnet 5.5", "Sonnet 5", "Haiku 5.5", "Haiku 4.5"]);
    // the newest keeps the short name agents already have
    expect(models.filter((m) => m.description).map((m) => m.id)).toEqual(["fable", "opus", "sonnet", "haiku"]);
    expect(models.find((m) => m.label === "Opus 5")!.id).toBe("claude-opus-5");
    expect(usual).toBe("opus");
    expect(resolved.opus).toBe("claude-opus-5-5");
    // nothing this Claude Code is too old for
    expect(models.some((m) => /5\.6/.test(m.label))).toBe(false);
  });

  it("moves on with a newer Claude Code: the new one leads, the last one stays by version", () => {
    const { models } = claudeModels([line("opus", "claude-opus-5-6"), line("sonnet", "claude-sonnet-5-6"), line("fable", "claude-fable-6")]);
    expect(models.filter((m) => /Opus/.test(m.label)).slice(0, 3).map((m) => [m.id, m.label])).toEqual([["opus", "Opus 5.6"], ["claude-opus-5-5", "Opus 5.5"], ["claude-opus-5", "Opus 5"]]);
    expect(models.filter((m) => /Fable/.test(m.label)).map((m) => m.label)).toEqual(["Fable 6", "Fable 5.2", "Fable 5.1", "Fable 5"]);
  });

  it("takes the long list as it is, once each, with every model's own effort levels", () => {
    const { models } = claudeModels([...short, line("claude-fable-5-1", "claude-fable-5-1"), line("claude-opus-4-6", "claude-opus-4-6", { supportedEffortLevels: ["low", "high"] }), { value: "claude-haiku-4-5-20251001", resolvedModel: "claude-haiku-4-5-20251001" }, line("mythos", "claude-mythos-5-2")]);
    expect(new Set(models.map((m) => m.label)).size).toBe(models.length);
    expect(models.find((m) => m.label === "Opus 4.6")!.efforts).toEqual(["low", "high"]);
    expect(models.find((m) => m.label === "Haiku 4.5")!.efforts).toEqual([]);
    // a line it doesn't know yet is listed too, last
    expect(models.at(-1)!.label).toBe("Mythos 5.2");
  });

  it("still has a list when Claude Code can't be asked, or says something else", () => {
    for (const odd of [undefined, null, "x", [], [{ value: 3 }], [null]]) expect(claudeModels(odd).models.map((m) => m.id)).toEqual(["fable", "opus", "sonnet", "haiku"]);
  });

  it("asks the program once, without anyone's settings or connectors", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-models-"));
    const bin = path.join(dir, "claude.mjs");
    fs.writeFileSync(bin, `#!/usr/bin/env node
import fs from "node:fs"; import readline from "node:readline";
fs.appendFileSync(${JSON.stringify(path.join(dir, "log"))}, JSON.stringify(process.argv.slice(2)) + "\\n");
for await (const l of readline.createInterface({ input: process.stdin })) { const m = JSON.parse(l); if (m.request?.subtype === "initialize") { console.log("not json"); console.log(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: { models: ${JSON.stringify(short)} } } })); } }
`, { mode: 0o755 });
    expect((await askClaudeModels(bin)).models[3]!.label).toBe("Opus 5.5");
    const asked = fs.readFileSync(path.join(dir, "log"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(asked).toHaveLength(1);
    expect(asked[0]).toEqual(expect.arrayContaining(["--strict-mcp-config", "--setting-sources"]));
    expect((await askClaudeModels(path.join(dir, "nothing-here"))).models).toHaveLength(4);
    // in a VM, through its shell
    const said: string[][] = [];
    const place = { home: "/h", readFile: async () => null, exec: async (c: string, a: string[]) => (said.push([c, ...a]), `${JSON.stringify({ type: "control_response", response: { response: { models: short } } })}\n`) };
    expect((await askClaudeModels("claude", place as never)).models[0]!.label).toBe("Fable 5.2");
    expect(said[0]![2]).toContain(`'--setting-sources' ''`);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
