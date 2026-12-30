/**
 * What an agent reads or types through a person's screen tools isn't kept (screen-events.ts), tried
 * on the events each AI app really sends: its lines go through the app's own parser first.
 */
import { describe, expect, it } from "vitest";
import { codexServerEvent, newServerRunState, parseAcpUpdate, parseClaudeLine, parseCodexLine, type AdapterEvent } from "@bubble-ai/adapters";
import { lookText, seeText, type AgentEvent } from "@bubble-ai/core";
import { NOT_KEPT, ScreenEvents, screenTool } from "../src/screen-events.ts";

const S = "zq-SECRET-7731";
const LOOK = lookText({ ok: true, look: 3, app: "Numbers", window: { title: S }, elements: [{ n: 1, role: "text box", name: S, depth: 1, value: S }] });
const SEE = seeText({ ok: true, see: 4, app: "Mail", window: { title: "Inbox" }, words: `Code ${S}`, elements: [] });
const content = (text: string) => ({ content: [{ type: "text", text }, { type: "image", data: "aGVsbG8=", mimeType: "image/jpeg" }] });
/** The arguments of a step that types, of one that fills, and of marks: everything in them but where and what kind has to go. */
const FILL = { app: "Numbers", do: "fill", look: 3, n: 1, text: S };
const KEYS = { app: "Numbers", do: "key", keys: S };
const MARKS = { marks: [{ kind: "box", at: { see: 4, n: 1 }, label: S }], step: { n: 1, of: 2 } };

function run(events: AdapterEvent[], mac = true, screen = new ScreenEvents()) {
  const out = events.map((e) => screen.clean("run_1", e as AgentEvent, mac));
  return { out, text: JSON.stringify(out) };
}
const calls = (out: AgentEvent[]) => out.flatMap((e) => (e.type === "tool_call" ? [{ name: e.name, input: e.input }] : []));
const results = (out: AgentEvent[]) => out.flatMap((e) => (e.type === "tool_result" ? [{ name: e.name, output: e.output }] : []));

const claude = () => {
  const names = new Map<string, string>();
  return (content: unknown[], type = "assistant") => parseClaudeLine({ type, message: { content } }, names);
};
const use = (id: string, name: string, input: unknown) => ({ type: "tool_use", id, name, input });
const answered = (id: string, text: string) => ({ type: "tool_result", tool_use_id: id, content: [{ type: "text", text }, { type: "image", source: {} }] });

describe("what was read or typed on their screen", () => {
  it("leaves nothing of it from Claude Code, whatever order the answers come in", () => {
    const line = claude();
    const events = [
      ...line([use("a", "mcp__wisp__mac_look", { app: "Numbers", picture: true }), use("b", "mcp__wisp__mac_do", FILL), use("c", "mcp__wisp__screen_see", { part: { x: 0, y: 0, width: 1, height: 1 } }), use("d", "mcp__wisp__screen_show", MARKS), use("e", "mcp__wisp__screen_clear", {})]),
      ...line([answered("d", "It's on their screen."), answered("c", SEE), answered("a", LOOK), answered("b", `Done. It now says "${S}".\n${LOOK}`), answered("e", "Cleared.")], "user"),
    ];
    const { out, text } = run(events);
    expect(text).not.toContain(S);
    expect(calls(out)).toEqual([
      { name: "mcp__wisp__mac_look", input: { app: "Numbers" } },
      { name: "mcp__wisp__mac_do", input: { app: "Numbers", do: "fill" } },
      { name: "mcp__wisp__screen_see", input: {} },
      { name: "mcp__wisp__screen_show", input: {} },
      { name: "mcp__wisp__screen_clear", input: {} },
    ]);
    expect(results(out).map((r) => r.output)).toEqual(Array(5).fill(NOT_KEPT));
  });

  it("finds them behind use_tool, by the name in its arguments, and names the result the same", () => {
    const line = claude();
    const events = [...line([use("a", "mcp__wisp__use_tool", { name: "mac_do", arguments: FILL }), use("b", "mcp__wisp__use_tool", { name: "mcp__wisp__screen_see" })]), ...line([answered("a", LOOK), answered("b", SEE)], "user")];
    const { out, text } = run(events);
    expect(text).not.toContain(S);
    expect(calls(out).map((c) => c.name)).toEqual(["mcp__wisp__mac_do", "mcp__wisp__screen_see"]);
    expect(results(out)).toEqual([{ name: "mcp__wisp__mac_do", output: NOT_KEPT }, { name: "mcp__wisp__screen_see", output: NOT_KEPT }]);
  });

  it("from Codex's app server and from codex exec", () => {
    const st = newServerRunState();
    const item = (method: string, tool: string, args: unknown, more: object = {}) => codexServerEvent({ method, params: { item: { type: "mcpToolCall", id: tool, server: "wisp", tool, arguments: args, ...more } } }, st);
    const exec = (type: string, tool: string, args: unknown, more: object = {}) => parseCodexLine({ type, item: { type: "mcp_tool_call", id: tool, server: "wisp", tool, arguments: args, ...more } });
    const events = [
      ...item("item/started", "screen_see", { picture: true }),
      ...item("item/completed", "screen_see", { picture: true }, { result: content(SEE) }),
      ...item("item/started", "mac_do", KEYS),
      ...item("item/completed", "mac_do", KEYS, { error: { message: `no key ${S}` } }),
      ...exec("item.started", "screen_show", MARKS),
      ...exec("item.completed", "screen_show", MARKS, { result: content("It's on their screen.") }),
      ...exec("item.started", "mac_look", { app: "Mail" }),
      ...exec("item.completed", "mac_look", { app: "Mail" }, { result: content(LOOK) }),
    ];
    const { out, text } = run(events);
    expect(text).not.toContain(S);
    expect(calls(out)).toEqual([{ name: "wisp.screen_see", input: {} }, { name: "wisp.mac_do", input: { app: "Numbers", do: "key" } }, { name: "wisp.screen_show", input: {} }, { name: "wisp.mac_look", input: { app: "Mail" } }]);
    expect(results(out).map((r) => r.output)).toEqual(Array(4).fill(NOT_KEPT));
  });

  it("from the apps that speak ACP, however they name the tool", () => {
    const tools = new Map<string, string>();
    const titles: [string, Record<string, unknown>, unknown][] = [
      ["mcp__wisp__mac_do", { kind: "other" }, FILL],
      ["wisp/mac_do", { kind: "edit" }, KEYS],
      ["mac_look (wisp MCP Server)", { kind: "read" }, { app: "Numbers" }],
      ["wisp_screen_show", { kind: "other" }, MARKS],
      ["Look at the screen", { _meta: { toolName: "mcp__wisp__screen_see" } }, { picture: true }],
      ["Tool: wisp/mac_do", { kind: "execute" }, { server: "wisp", tool: "mac_do", arguments: FILL }],
      ["wisp: mac look", { kind: "read" }, { app: "Numbers" }],
      // names none of them: the arguments still say what it is
      ["Put the total in", { kind: "edit" }, FILL],
      ["Point at it", { kind: "other" }, MARKS],
    ];
    const events = titles.flatMap(([title, more, rawInput], i) => [
      ...parseAcpUpdate({ sessionUpdate: "tool_call", toolCallId: `t${i}`, title, status: "pending", rawInput, ...more }, tools),
      ...parseAcpUpdate({ sessionUpdate: "tool_call_update", toolCallId: `t${i}`, status: i % 2 ? "failed" : "completed", rawOutput: content(i % 3 ? LOOK : SEE) }, tools),
    ]);
    const { out, text } = run(events);
    expect(text).not.toContain(S);
    expect(results(out).map((r) => r.output)).toEqual(Array(titles.length).fill(NOT_KEPT));
    for (const c of calls(out)) expect(Object.keys(c.input as object).filter((k) => !["app", "do", "forget"].includes(k))).toEqual([]);
  });

  it("an answer that arrives without its call is dropped where the request had their Mac", () => {
    // Claude Code calls it "tool" when it hasn't seen the call; an ACP app may only have the update
    const events = [...claude()([answered("gone", `${S} without a header`)], "user"), ...parseAcpUpdate({ sessionUpdate: "tool_call_update", toolCallId: "x", title: "Fill it", status: "completed", rawOutput: { text: S } }, new Map())];
    expect(run(events).text).not.toContain(S);
    // the tools' own answers are known by their first lines, whoever's run it is
    expect(run(claude()([answered("gone", LOOK)], "user"), false).text).not.toContain(S);
    expect(run(claude()([answered("gone", SEE)], "user"), false).text).not.toContain(S);
    // and by name, without the call, in an app whose answers carry it
    expect(run(parseCodexLine({ type: "item.completed", item: { type: "mcp_tool_call", server: "wisp", tool: "mac_look", result: { text: S } } }), false).text).not.toContain(S);
  });

  it("leaves every other tool as it was", () => {
    const line = claude();
    const events = [
      ...line([use("a", "mcp__wisp__memory_search", { query: "launch" }), use("b", "Bash", { command: "ls" }), use("c", "mcp__wisp__computer_screenshot", {}), use("d", "mcp__shop__use_tool", { name: "find", arguments: { q: "screens" } })]),
      ...line([answered("a", "found"), answered("b", "a.txt"), answered("c", "ok"), answered("d", "none")], "user"),
    ];
    for (const mac of [true, false]) expect(run(events, mac).out).toEqual(events);
    // without their Mac, an answer nobody asked for is kept as before
    const alone = claude()([answered("gone", "plain words")], "user");
    expect(run(alone, false).out).toEqual(alone);
    expect([screenTool("mcp__wisp__screen_zoom"), screenTool("computer_screen_size"), screenTool("mac_document"), screenTool("screenshot")]).toEqual(["screen_zoom", null, null, null]);
  });
});
