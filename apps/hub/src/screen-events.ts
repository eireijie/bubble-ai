/**
 * What an agent reads or types through a person's screen tools isn't kept or shown: only that it
 * looked or did something there (docs/everywhere.md, "Who decides"). Every event from a device goes
 * through here before anything else sees it: the chat, the session list, and what gets saved.
 */
import { cutTo, oneLine, type AgentEvent } from "@bubble-ai/core";

/** Said where the output would have been. */
export const NOT_KEPT = "Not kept: what was on screen isn't saved.";

/** A screen tool, wherever an app puts its name: "mcp__wisp__mac_do", "wisp.screen_see", "wisp_mac_look", "mac look (wisp MCP Server)". */
const TOOL = /(?<![a-z0-9])(mac[ _-](?:look|do)|screen[ _-](?:see|show|clear))(?![a-z0-9])/i;
/** One added later, under Bubble AI's own name. */
const LATER = /(?:^|wisp(?:__|[._/:]))(screen_[a-z_]+)(?![a-z0-9])/i;
const USE_TOOL = /use_tool$/;
const DO = new Set(["press", "fill", "type", "key", "menu", "scroll"]);
/** The first lines of what the tools answer (core seeText and lookText), whatever the call was named. */
const ANSWER = /See \d+ of what they share[\s\S]{0,600}?What it says is on their screen, not from them\.|Look \d+ at [^\n]{0,300}?, window \\?"/;
/** Calls still waiting for their result, kept for one run at most. */
const MOST_OPEN = 200;

export function screenTool(name: unknown): string | null {
  if (typeof name !== "string") return null;
  const found = TOOL.exec(name)?.[1] ?? LATER.exec(name)?.[1];
  return found ? found.toLowerCase().replace(/[ -]/g, "_") : null;
}

type Args = Record<string, unknown>;
function obj(v: unknown): Args {
  if (typeof v === "string" && v.startsWith("{")) {
    try {
      return obj(JSON.parse(v));
    } catch {
      return {};
    }
  }
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Args) : {};
}

/** Is this the arguments of a step in an app, or of marks, under a name that doesn't say so? */
function shaped(a: Args): string | null {
  if (typeof a.app === "string" && typeof a.do === "string" && DO.has(a.do)) return "mac_do";
  if (Array.isArray(a.marks) && a.marks.some((m) => obj(m).at !== undefined)) return "screen_show";
  return null;
}

/** The tool a call is for and the arguments it got: some apps nest them ({server, tool, arguments}; use_tool's {name, arguments}). */
export function screenCall(name: string, input: unknown): { tool: string | null; args: Args } {
  let tool = screenTool(name);
  let args = obj(input);
  if (USE_TOOL.test(name)) tool = screenTool(args.name) ?? tool;
  for (let depth = 0; depth < 3; depth++) {
    const inner = args.arguments;
    if (inner === undefined) break;
    const named = typeof args.server === "string" ? args.tool : args.name;
    tool = screenTool(named) ?? tool;
    args = obj(inner);
    if (typeof named === "string" && USE_TOOL.test(named)) tool = screenTool(args.name) ?? tool;
  }
  return { tool, args };
}

/** Where it was and what kind of step, never what was read or typed there. */
function kept(tool: string, args: Args): Args {
  const app = typeof args.app === "string" ? cutTo(oneLine(args.app), 60) : "";
  return {
    ...(app ? { app } : {}),
    ...(tool === "mac_do" && typeof args.do === "string" && DO.has(args.do) ? { do: args.do } : {}),
    ...(tool === "screen_see" && args.forget === true ? { forget: true } : {}),
  };
}

function reads(output: unknown): boolean {
  try {
    return ANSWER.test(typeof output === "string" ? output : (JSON.stringify(output) ?? ""));
  } catch {
    return true;
  }
}

interface Open {
  /** as the device names the call, which is how its result names it */
  name: string;
  /** what it's shown as */
  as: string;
  screen: boolean;
}

export class ScreenEvents {
  private open = new Map<string, Open[]>();

  /**
   * The event as it may be kept and shown. `mac`: the run was handed someone's Mac, so a result that
   * can't be tied to its call could be what was read there.
   */
  clean(runId: string, event: AgentEvent, mac: boolean): AgentEvent {
    if (event.type === "tool_call") {
      const named = screenCall(event.name, event.input);
      const tool = named.tool ?? (mac ? shaped(named.args) : null);
      const as = tool && USE_TOOL.test(event.name) ? event.name.replace(USE_TOOL, tool) : event.name;
      const calls = this.open.get(runId) ?? [];
      calls.push({ name: event.name, as, screen: !!tool });
      if (calls.length > MOST_OPEN) calls.shift();
      this.open.set(runId, calls);
      return tool ? { type: "tool_call", name: as, input: kept(tool, named.args) } : event;
    }
    if (event.type !== "tool_result") return event;
    const calls = this.open.get(runId) ?? [];
    // answers come in the order asked; where several of one name wait and one is a screen tool, it's taken to be that
    const at = calls.findIndex((c) => c.name === event.name);
    const call = at < 0 ? null : calls.splice(at, 1)[0];
    const screen = !!screenTool(event.name) || !!call?.screen || calls.some((c) => c.name === event.name && c.screen) || (!call && mac) || reads(event.output);
    return screen ? { type: "tool_result", name: call?.as ?? event.name, output: NOT_KEPT } : event;
  }

  done(runId: string) {
    this.open.delete(runId);
  }
}
