import { describe, expect, it } from "vitest";
import { actionTitle, classifyCall, classifyHttp, classifyTool, deviceLocalUrl, describeArgs, quoteIn, resolveHubMarkers, usesHubMarkers, HUB_MARKER, RUN_MARKER, TOKEN_MARKER } from "../src/action-gate.ts";

describe("sorting tool calls", () => {
  it("lets reads and drafts through and checks every commit", () => {
    expect(classifyTool("mcp__gmail__search_emails").kind).toBe("read");
    expect(classifyTool("gmail.list_threads").kind).toBe("read");
    expect(classifyTool("create_draft").kind).toBe("prepare");
    expect(classifyTool("gmail_send_email")).toMatchObject({ kind: "commit", category: "send" });
    expect(classifyTool("slack_send_message")).toMatchObject({ kind: "commit", category: "post" });
    expect(classifyTool("delete_file")).toMatchObject({ kind: "commit", category: "delete" });
    expect(classifyTool("stripe_create_refund")).toMatchObject({ kind: "commit", category: "spend" });
  });

  it("checks a tool it can't place, unless the app says it only reads", () => {
    expect(classifyTool("frobnicate_widget")).toMatchObject({ kind: "commit", category: "change" });
    expect(classifyTool("frobnicate_widget", { readOnlyHint: true }).kind).toBe("read");
    // a destructive hint wins over a harmless-sounding name
    expect(classifyTool("tidy_inbox", { destructiveHint: true })).toMatchObject({ kind: "commit", category: "delete" });
  });

  it("looks inside Composio's multi-execute", () => {
    const args = { tools: [{ tool_slug: "GMAIL_FETCH_EMAILS", arguments: {} }, { tool_slug: "GMAIL_SEND_EMAIL", arguments: { recipient_email: "a@b.co" } }] };
    expect(classifyCall("COMPOSIO_MULTI_EXECUTE_TOOL", args)).toMatchObject({ kind: "commit", category: "send", tool: "GMAIL_SEND_EMAIL" });
    expect(classifyCall("COMPOSIO_SEARCH_TOOLS", {}).kind).toBe("read");
  });

  it("treats GET as a read and other methods as commits", () => {
    expect(classifyHttp("GET", "/v1/charges").kind).toBe("read");
    expect(classifyHttp("POST", "/v1/refunds")).toMatchObject({ kind: "commit", category: "spend" });
    expect(classifyHttp("DELETE", "/v1/customers/1")).toMatchObject({ kind: "commit", category: "delete" });
  });
});

describe("quotes", () => {
  it("finds the person's words despite spacing, case and curly quotes", () => {
    const said = "Can you  email Bob the Q3 numbers? Don’t cc anyone.";
    expect(quoteIn("email bob the Q3 numbers", said)).toBe(true);
    expect(quoteIn("don't cc anyone.", said)).toBe(true);
  });

  it("rejects words that aren't there, and quotes too short to mean anything", () => {
    expect(quoteIn("email Alice the Q3 numbers", "email Bob the Q3 numbers")).toBe(false);
    expect(quoteIn("ok", "ok go ahead")).toBe(false);
  });
});

describe("cards", () => {
  it("shows the fields and the body of the saved call", () => {
    const d = describeArgs({ to: "bob@example.com", subject: "Q3", body: "Numbers attached.", thread_id: "t1" });
    expect(d.body).toEqual({ key: "body", text: "Numbers attached." });
    expect(d.fields.map((f) => f.value)).toContain("bob@example.com");
  });
});

describe("titles", () => {
  it("name what the action is for, so two calls of one tool never read the same", () => {
    expect(actionTitle("Mail", "send_email", "Send", { to: "bob@example.com", body: "hi" })).toBe("Send: Mail · send email · bob@example.com");
    expect(actionTitle("Mail", "send_email", "Send", { to: "eve@example.com" })).not.toBe(actionTitle("Mail", "send_email", "Send", { to: "bob@example.com" }));
    expect(actionTitle("Mail", "send_email", "Send")).toBe("Send: Mail · send email");
  });
});

describe("connectors through the hub", () => {
  it("fills in the hub's address, the agent's token and the run on the device", () => {
    const spec = { name: "mail", kind: "mcp-http" as const, url: `${HUB_MARKER}/mcp/agents/a1/connectors/c1`, headers: { Authorization: TOKEN_MARKER, "x-wisp-run": RUN_MARKER } };
    expect(usesHubMarkers(spec)).toBe(true);
    expect(resolveHubMarkers(spec, { hub: "http://10.0.0.2:4747/", token: "wr_agent_x", runId: "run_1" })).toEqual({
      ...spec,
      url: "http://10.0.0.2:4747/mcp/agents/a1/connectors/c1",
      headers: { Authorization: "Bearer wr_agent_x", "x-wisp-run": "run_1" },
    });
    expect(usesHubMarkers({ url: "https://mcp.example.com", headers: { Authorization: "Bearer real" } })).toBe(false);
  });

  it("keeps apps on the device's own network direct", () => {
    for (const u of ["http://localhost:3000", "http://127.0.0.1:9000/mcp", "http://192.168.1.4/mcp", "http://printer.local", "http://[::1]:80", "http://100.100.1.2"]) expect(deviceLocalUrl(u)).toBe(true);
    for (const u of ["https://mcp.notion.com/mcp", "https://8.8.8.8/mcp"]) expect(deviceLocalUrl(u)).toBe(false);
  });
});

describe("actionHeadline", () => {
  it("leads with what happens and to whom", async () => {
    const { actionHeadline } = await import("../src/action-gate.ts");
    expect(actionHeadline({ via: "mcp", connectorName: "Mail", tool: "send_email", args: { to: "bob@example.com", body: "hi" }, verb: "Send", category: "send" })).toEqual({ title: "Send email to bob@example.com", source: "Mail · send_email", button: "Send" });
    expect(actionHeadline({ via: "http", connectorName: "Fakepay", tool: "POST /v1/refunds", args: { method: "POST", path: "/v1/refunds", body: { charge: "ch_9", amount: 250000 } }, verb: "Pay", category: "spend" })).toMatchObject({ title: "Refund ch_9", button: "Refund" });
    expect(actionHeadline({ via: "local", connectorName: "Files", tool: "delete_file", args: { path: "/Projects/old-site" }, verb: "Delete", category: "delete" }).title).toBe("Delete file /Projects/old-site");
    expect(actionHeadline({ via: "mcp", connectorName: "Slack", tool: "slack_message", args: { channel: "#general" }, verb: "Post", category: "post" }).title).toBe("Post message to #general");
  });
});
