import { describe, expect, it } from "vitest";
import { compare, itemsOf, partial, readOnlyTool, runnerCall, textLines, toolLabel } from "../src/mcp-watch.ts";

/**
 * Watching any connected app (mcp-watch.ts), the parts with no app in them: which tools Bubble AI
 * may call on its own (only ones that read), reading items out of whatever an app answers, and
 * telling new and changed items from ones it already saw.
 */

const text = (v: unknown) => ({ content: [{ type: "text", text: typeof v === "string" ? v : JSON.stringify(v) }] });
const at = new Date("2026-11-30T12:00:00Z");

describe("only tools that read", () => {
  it("goes by the name when the app says nothing", () => {
    for (const name of ["list_issues", "GMAIL_FETCH_EMAILS", "searchFiles", "get-messages", "linear.listMyIssues", "read_inbox", "query"]) expect(readOnlyTool({ name }).ok, name).toBe(true);
    for (const name of ["send_email", "create_issue", "GMAIL_SEND_EMAIL", "deleteFile", "update_status", "get_or_create_user", "post_message", "archive_thread", "mark_read"]) expect(readOnlyTool({ name }).ok, name).toBe(false);
    // no word that says it reads: Bubble AI can't tell, so no
    expect(readOnlyTool({ name: "issues" })).toEqual({ ok: false, why: expect.stringMatching(/can't tell/) });
  });

  it("takes the app's own word (readOnlyHint), unless the name says it writes", () => {
    expect(readOnlyTool({ name: "issues", annotations: { readOnlyHint: true } }).ok).toBe(true);
    expect(readOnlyTool({ name: "list_issues", annotations: { readOnlyHint: false } }).ok).toBe(false);
    expect(readOnlyTool({ name: "list_issues", annotations: { destructiveHint: true } }).ok).toBe(false);
    expect(readOnlyTool({ name: "delete_issue", annotations: { readOnlyHint: true } }).ok).toBe(false);
  });

  it("a tool that runs other tools (Composio's) passes only when what it runs reads", () => {
    const run = { name: "COMPOSIO_MULTI_EXECUTE_TOOL" };
    expect(readOnlyTool(run, { tools: [{ tool_slug: "GMAIL_FETCH_EMAILS", arguments: { max_results: 10 } }] }).ok).toBe(true);
    expect(readOnlyTool(run, { tools: [{ tool_slug: "GMAIL_FETCH_EMAILS" }, { tool_slug: "GMAIL_SEND_EMAIL" }] }).ok).toBe(false);
    expect(readOnlyTool(run, {})).toEqual({ ok: false, why: expect.stringMatching(/runs other tools/) });
    expect(readOnlyTool({ name: "call_tool" }, { name: "list_issues" }).ok).toBe(true);
    expect(toolLabel("COMPOSIO_MULTI_EXECUTE_TOOL", { tools: [{ tool_slug: "GMAIL_FETCH_EMAILS" }] })).toBe("gmail fetch emails");
    // Composio marks its runner as changing things (it can run anything): what it's asked to run decides
    const marked = { name: "COMPOSIO_MULTI_EXECUTE_TOOL", annotations: { readOnlyHint: false, destructiveHint: true } };
    expect(readOnlyTool(marked, { tools: [{ tool_slug: "GMAIL_FETCH_EMAILS" }] }).ok).toBe(true);
    expect(readOnlyTool(marked, { tools: [{ tool_slug: "GMAIL_SEND_EMAIL" }] }).ok).toBe(false);
    expect(readOnlyTool(marked, {}).ok).toBe(false);
  });

  it("asks a runner to run a tool the app doesn't list itself", () => {
    const runner = { name: "COMPOSIO_MULTI_EXECUTE_TOOL", inputSchema: { type: "object", required: ["tools", "sync_response_to_workbench"], properties: { tools: { type: "array", items: { type: "object", properties: { tool_slug: { type: "string" }, arguments: { type: "object" } } } }, sync_response_to_workbench: { type: "boolean" } } } };
    expect(runnerCall([{ name: "COMPOSIO_SEARCH_TOOLS" }, runner], "GMAIL_FETCH_EMAILS", { max_results: 5 })).toEqual({ tool: "COMPOSIO_MULTI_EXECUTE_TOOL", args: { tools: [{ tool_slug: "GMAIL_FETCH_EMAILS", arguments: { max_results: 5 } }], sync_response_to_workbench: false } });
    expect(runnerCall([{ name: "COMPOSIO_SEARCH_TOOLS" }], "GMAIL_FETCH_EMAILS", {})).toBeNull();
    expect(runnerCall([{ name: "run_report", inputSchema: { type: "object", properties: { id: { type: "string" } } } }], "x", {})).toBeNull();
  });
});

describe("reading items out of an answer", () => {
  it("finds the main list however deep the app wraps it (Composio's runner)", () => {
    const answer = text({
      successful: true,
      log_id: "log_123",
      data: {
        results: [
          {
            response: {
              successful: true,
              data: {
                messages: [
                  { messageId: "m1", threadId: "t1", subject: "Invoice overdue", sender: "Acme Billing <billing@acme.com>", messageTimestamp: "2026-11-30T10:00:00Z", messageText: "Your invoice #42 is overdue", labelIds: ["INBOX", "UNREAD"] },
                  { messageId: "m2", threadId: "t2", subject: "Lunch?", sender: "Sam", messageTimestamp: "2026-11-30T11:00:00Z", messageText: "Free at noon?", labelIds: ["INBOX"] },
                ],
              },
            },
            tool_slug: "GMAIL_FETCH_EMAILS",
          },
        ],
      },
    });
    const items = itemsOf(answer);
    expect(items.map((i) => i.id)).toEqual(["m1", "m2"]);
    expect(items[0]).toMatchObject({ title: "Invoice overdue", actor: "Acme Billing <billing@acme.com>", preview: "Your invoice #42 is overdue", happenedAt: "2026-11-30T10:00:00.000Z" });
  });

  it("reads structured answers, plain lists, plain text, and an empty list", () => {
    expect(itemsOf({ structuredContent: { issues: [{ id: "ENG-1", title: "Fix login", url: "https://x.dev/ENG-1", assignee: "me", updatedAt: "2026-11-30T09:00:00Z", creator: { name: "Ana" } }] } })[0]).toMatchObject({ id: "ENG-1", title: "Fix login", url: "https://x.dev/ENG-1", actor: "Ana" });
    // an issue's own labels are part of it, however many there are; a runner's one result only wraps the list
    expect(itemsOf(text({ issues: [{ id: 1, title: "A", labels: [{ id: 9, name: "bug" }, { id: 8, name: "ui" }, { id: 7, name: "p1" }] }] })).map((i) => i.title)).toEqual(["A"]);
    expect(itemsOf(text({ data: { results: [{ tool_slug: "GMAIL_FETCH_EMAILS", response: { data: { messages: [{ messageId: "m1", subject: "Only one" }] } } }] } })).map((i) => i.id)).toEqual(["m1"]);
    expect(itemsOf(text(["report-q3.pdf", "notes.md"])).map((i) => i.title)).toEqual(["report-q3.pdf", "notes.md"]);
    expect(itemsOf(text("Order 1001 paid by Kim\nOrder 1002 refunded\n\n3 minutes ago")).map((i) => i.title)).toEqual(["Order 1001 paid by Kim", "Order 1002 refunded"]);
    expect(itemsOf(text({ data: { messages: [] }, log_id: "x" }))).toEqual([]);
    // an answer that only says it worked has nothing in it
    expect(itemsOf(text({ successful: true, error: null, log_id: "y" }))).toEqual([]);
    expect(textLines("a\nhello there\nhello there")).toEqual(["hello there"]);
  });
});

describe("a cut-down answer", () => {
  it("knows Composio's preview of a long answer from a whole one", () => {
    const preview = text({ successful: true, data: { results: [{ tool_slug: "GMAIL_FETCH_EMAILS", response: { successful: true, data_preview: { messages: [{ messageId: "m1", subject: "Hi", labelIds: ["UNREAD", "...2 more items"] }, "...49 more items"] } } }] } });
    expect(partial(preview)).toBe(true);
    expect(partial(text({ messages: [{ id: "a", tags: ["x", "...3 more items"] }] }))).toBe(true);
    expect(partial(text({ data: { results: [{ response: { data: { messages: [{ messageId: "m1", subject: "...and 2 more things to do" }] } } }] } }))).toBe(false);
    expect(partial(text("...49 more items"))).toBe(false);
    expect(partial(text({ messages: [{ id: "a", lines: ["Hi", "...3 more items in your cart"] }] }))).toBe(false);
    expect(partial(text({ successful: true, data: { messages: [{ messageId: "m1" }] }, data_preview: null }))).toBe(false);
    expect(partial({ structuredContent: { issues: [{ id: 1 }] } })).toBe(false);
  });
});

describe("telling what's new", () => {
  const issues = (...xs: [string, string, string?][]) => itemsOf(text({ issues: xs.map(([id, title, status = "open"]) => ({ id, title, status })) }));

  it("learns what's there first, then hands on what's new or changed, once", () => {
    const first = compare({}, issues(["1", "Fix login"], ["2", "Dark mode"]), "linear", at);
    expect(first.events).toEqual([]);
    const second = compare(first.state, issues(["3", "Crash on save"], ["1", "Fix login", "done"], ["2", "Dark mode"]), "linear", at);
    expect(second.events.map((e) => [e.kind, e.itemId, e.title])).toEqual([
      ["new", "linear/3", "Crash on save"],
      ["changed", "linear/1", "Fix login"],
    ]);
    expect(second.events[0].happenedAt).toBe(at.toISOString());
    // the same answer again is nothing new; an item that drops off the page and comes back isn't new either
    expect(compare(second.state, issues(["3", "Crash on save"], ["1", "Fix login", "done"]), "linear", at).events).toEqual([]);
    expect(compare(second.state, issues(["3", "Crash on save"], ["1", "Fix login", "done"], ["2", "Dark mode"]), "linear", at).events).toEqual([]);
  });

  it("an app whose ids change by themselves is caught instead of waking the agent every time", () => {
    const noisy = () => itemsOf(text({ rows: Array.from({ length: 12 }, () => ({ id: Math.random().toString(36), title: "same row" })) }));
    let s = compare({}, noisy(), "x", at).state;
    const once = compare(s, noisy(), "x", at);
    expect(once.events.length).toBe(12);
    const twice = compare(once.state, noisy(), "x", at);
    expect(twice).toMatchObject({ events: [], unstable: true });
  });
});

describe("watchWords", () => {
  it("names a watch by its app and what it tells about", async () => {
    const { watchWords } = await import("../src/watches.ts");
    expect(watchWords({ service: "mcp", label: "Inbox: list messages" })).toEqual({ app: "Inbox", what: "Messages change" });
    expect(watchWords({ service: "mcp", label: "Composio: gmail fetch emails" }, "Composio")).toEqual({ app: "Composio", what: "Gmail emails change" });
    expect(watchWords({ service: "mcp", label: "Tracker: list" })).toEqual({ app: "Tracker", what: "Changes" });
    expect(watchWords({ service: "gmail", label: "My inbox" }, "Gmail")).toEqual({ app: "Gmail", what: "New email" });
  });
});
