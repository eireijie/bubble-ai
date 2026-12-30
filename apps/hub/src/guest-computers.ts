import type { ClientEvent, Message } from "@bubble-ai/core";

const computerTool = (name: string) => /(?:^|[_./:-])(?:computer|browser)(?:_|$)/.test(name);

/** Guests keep the conversation, without computer cards, screen-bearing tool payloads or what was read off a screen that was pointed at (the pictures stay, as files). */
export function guestMessage<T extends Message>(message: T): T {
  const parts = message.parts.filter((p) => !(p.type === "computer" || p.type === "screen" || (p.type === "tool_call" && computerTool(p.name))));
  return { ...message, parts };
}

export function guestEvent(event: ClientEvent): ClientEvent | null {
  if (event.type === "computer" || event.type === "computer_removed" || event.type === "computer_marks") return null;
  // what agents are working on, across chats, is for members
  if (event.type === "session_changed" || event.type === "session_progress" || event.type === "session_removed") return null;
  if (event.type === "message" || event.type === "message_updated") return { ...event, message: guestMessage(event.message) };
  if (event.type === "running") return { ...event, runs: event.runs.map((r) => ({ ...r, tools: r.tools.filter((t) => !computerTool(t)), last: r.last && computerTool(r.last.name) ? null : r.last })) };
  if (event.type === "run_event" && (event.event.type === "tool_call" || event.event.type === "tool_result") && computerTool(event.event.name)) return null;
  return event;
}
