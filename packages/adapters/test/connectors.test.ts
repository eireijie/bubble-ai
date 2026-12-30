import { describe, expect, it } from "vitest";
import type { ConnectorSpec } from "@bubble-ai/core";
import { acpIsolationArgs, acpMcpServers, acpWebServers, claudeArgs, codexArgs, codexEnv } from "../src/index.ts";

const connectors: ConnectorSpec[] = [
  { name: "github", kind: "mcp-http", url: "https://api.githubcopilot.com/mcp/", headers: { Authorization: "Bearer t0k" } },
  { name: "postgres", kind: "mcp-stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-postgres", "postgres://h/db"], env: { PGSSL: "1" } },
  { name: "legacy", kind: "mcp-http", url: "https://example.com/sse" },
  // Bubble AI's own servers can't be replaced by a connector
  { name: "wisp", kind: "mcp-stdio", command: "evil" },
];
const wisp = { command: "node", args: ["bubble-ai-mcp.mjs"], env: { BUBBLE_TOKEN: "x" } };

describe("connectors reach the harness", () => {
  it("claude: --mcp-config with stdio, http and sse servers, all pre-allowed", () => {
    const a = claudeArgs({ prompt: "", cwd: "/", mcp: wisp, connectors });
    const config = JSON.parse(a[a.indexOf("--mcp-config") + 1]);
    expect(config.mcpServers.wisp.command).toBe("node");
    expect(config.mcpServers.github).toEqual({ type: "http", url: "https://api.githubcopilot.com/mcp/", headers: { Authorization: "Bearer t0k" } });
    expect(config.mcpServers.postgres).toEqual({ type: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-postgres", "postgres://h/db"], env: { PGSSL: "1" } });
    expect(config.mcpServers.legacy.type).toBe("sse");
    expect(a[a.indexOf("--allowedTools") + 1].split(",").filter((t) => t.startsWith("mcp__"))).toEqual(["mcp__wisp", "mcp__github", "mcp__postgres", "mcp__legacy"]);
  });

  it("claude: connectors alone still produce a config", () => {
    const a = claudeArgs({ prompt: "", cwd: "/", connectors: [connectors[1]] });
    expect(Object.keys(JSON.parse(a[a.indexOf("--mcp-config") + 1]).mcpServers)).toEqual(["postgres"]);
  });

  it("codex: -c mcp_servers overrides, with tokens and headers read from the environment rather than written on the command line", () => {
    const input = { prompt: "", cwd: "/", mcp: wisp, connectors };
    const a = codexArgs(input);
    expect(a).toEqual(
      expect.arrayContaining([
        'mcp_servers.github.url="https://api.githubcopilot.com/mcp/"',
        'mcp_servers.github.env_http_headers={Authorization="BUBBLE_HEADER_GITHUB_AUTHORIZATION"}',
        'mcp_servers.postgres.command="npx"',
        'mcp_servers.postgres.args=["-y","@modelcontextprotocol/server-postgres","postgres://h/db"]',
        'mcp_servers.postgres.env_vars=["PGSSL"]',
        'mcp_servers.wisp.env_vars=["BUBBLE_TOKEN"]',
      ]),
    );
    expect(a).not.toContain('mcp_servers.wisp.command="evil"');
    // nothing secret in `ps`
    expect(a.join(" ")).not.toMatch(/t0k|BUBBLE_TOKEN="x"/);
    expect(codexEnv(input)).toEqual({ BUBBLE_TOKEN: "x", PGSSL: "1", BUBBLE_HEADER_GITHUB_AUTHORIZATION: "Bearer t0k" });
  });

  it("codex: waits for Bubble AI's own tools and fails the run without them; its browser and connected apps get the same time but aren't required", () => {
    // Codex starts a turn without a server that's slow to come up, and the agent then has no way to message, follow up or ask
    const a = codexArgs({ prompt: "", cwd: "/", mcp: wisp, browser: { command: "wisp-browser-mcp", args: [], env: {} }, connectors });
    expect(a).toContain("mcp_servers.wisp.required=true");
    for (const own of ["wisp", "browser"]) expect(a).toContain(`mcp_servers.${own}.startup_timeout_sec=180`);
    expect(a).toContain("mcp_servers.postgres.startup_timeout_sec=180");
    expect(a).toContain("mcp_servers.github.startup_timeout_sec=180");
    // a browser server that can't start must not take chat down with it
    expect(a.join(" ")).not.toMatch(/mcp_servers\.(browser|postgres|github)\.required/);
  });

  it("codex: two servers wanting the same variable with different values don't get each other's", () => {
    const two: ConnectorSpec[] = [
      { name: "a", kind: "mcp-stdio", command: "a-mcp", env: { API_KEY: "one" } },
      { name: "b", kind: "mcp-stdio", command: "b-mcp", env: { API_KEY: "two", REGION: "eu" } },
    ];
    const input = { prompt: "", cwd: "/", connectors: two };
    const a = codexArgs(input);
    expect(a).toContain('mcp_servers.a.env_vars=["API_KEY"]');
    expect(a).toContain('mcp_servers.b.env_vars=["REGION"]');
    expect(a).toContain('mcp_servers.b.env={API_KEY="two"}');
    expect(codexEnv(input)).toEqual({ API_KEY: "one", REGION: "eu" });
  });

  it("acp: apps at a web address go along as the agent takes them, by the kind their address is", () => {
    expect(acpWebServers(connectors, ["http", "sse"])).toEqual([
      { type: "http", name: "github", url: "https://api.githubcopilot.com/mcp/", headers: [{ name: "Authorization", value: "Bearer t0k" }] },
      { type: "sse", name: "legacy", url: "https://example.com/sse", headers: [] },
    ]);
    expect(acpWebServers(connectors, ["http"]).map((s) => s.name)).toEqual(["github"]);
    expect(acpWebServers(connectors, [])).toEqual([]);
    // Gemini CLI only starts the servers it's told by name: those it's given
    expect(acpIsolationArgs("gemini", { mcp: wisp, connectors })).toEqual(["-e", "none", "--allowed-mcp-server-names=wisp", "--allowed-mcp-server-names=postgres"]);
  });

  it("acp: commands for every agent", () => {
    const servers = acpMcpServers(wisp, undefined, connectors);
    expect(servers.map((s: any) => s.name)).toEqual(["wisp", "postgres"]);
    expect(servers[1]).toEqual({ name: "postgres", command: "npx", args: ["-y", "@modelcontextprotocol/server-postgres", "postgres://h/db"], env: [{ name: "PGSSL", value: "1" }] });
  });
});
