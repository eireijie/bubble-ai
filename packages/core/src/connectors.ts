import { z } from "zod";
import { harnessInfo, harnessLabel } from "./harnesses.ts";
import type { WebAppKind } from "./types.ts";

/**
 * Connectors: things an agent can connect to. An MCP server it starts (stdio), an MCP server it
 * reaches over the network (http), or a secret it needs for a service (an API key in its
 * environment). A workspace adds connectors once and picks which agents get each.
 */

export type ConnectorKind = "mcp-stdio" | "mcp-http" | "secret";

/** A connector as the API returns it. Values in `env` and literal header values are masked. */
export interface Connector {
  id: string;
  workspaceId: string;
  /** shown to people; also the MCP server's name for the harness (slugged) */
  name: string;
  kind: ConnectorKind;
  /** the catalog entry it came from, if any */
  catalogId: string | null;
  command: string | null;
  args: string[];
  url: string | null;
  headers: Record<string, string>;
  /** variables and secrets; `{{KEY}}` in args, url and headers is replaced with these */
  env: Record<string, string>;
  enabled: boolean;
  /** remote servers people sign in to (OAuth): whether someone has; null when it doesn't ask */
  auth?: { required: boolean; signedIn: boolean; error: string | null } | null;
  agentIds: string[];
  /** on for every agent in the workspace, including ones made later */
  allAgents: boolean;
  /** a key ("secret"): the hosts agents may send it to with vault_fetch (its catalog entry's, plus any added) */
  hosts?: string[];
  /**
   * A key ("secret"): the agents that get it as plain text in their environment, because they have
   * no computer for vault_run and it names no host for vault_fetch. The app flags these: "This key is
   * visible to the agent". Every other agent with it uses it only through the Vault tools.
   */
  visibleTo?: string[];
  createdBy: string | null;
  createdAt: string;
  /**
   * A command that lives on one device (its id): it runs there, and agents on the owner's other
   * devices use its tools through the hub while that device is online. Null: it runs wherever the agent does.
   */
  nodeId?: string | null;
  /**
   * Apps linked inside an app hub like Composio, as last checked: `picked` false means none yet
   * (show "No apps picked yet · Pick apps"), true means some (`names`), null means it couldn't tell.
   * Only on connectors that have apps inside them.
   */
  linkedApps?: LinkedApps | null;
}

/** See Connector.linkedApps. */
export interface LinkedApps {
  picked: boolean | null;
  names: string[];
  /** where the person picks apps: the hub's own page (Composio's) */
  pickUrl: string;
  checkedAt: string;
}

/** A tool a device-local connector offers, as its device reported it. */
export interface DeviceTool {
  name: string;
  description: string;
  inputSchema?: Record<string, unknown>;
}

/** A device-local app as an agent sees it: where it lives and whether it can be used now. */
export interface DeviceApp {
  /** the connector's MCP name (slugged), what device_app_call takes */
  name: string;
  title: string;
  connectorId: string;
  nodeId: string;
  device: string;
  online: boolean;
  /** why it can't be used now, in words for the agent ("Sam's Mac is offline"), or null */
  unavailable: string | null;
  tools: DeviceTool[];
}

/** What travels to a device for one run: everything resolved, secrets included. */
export const ConnectorSpec = z.object({
  name: z.string().max(64),
  kind: z.enum(["mcp-stdio", "mcp-http", "secret"]),
  command: z.string().max(1000).optional(),
  args: z.array(z.string().max(4000)).max(100).optional(),
  url: z.string().max(2000).optional(),
  headers: z.record(z.string().max(8000)).optional(),
  env: z.record(z.string().max(8000)).optional(),
});
export type ConnectorSpec = z.infer<typeof ConnectorSpec>;

/** What masked secret values look like on read; sending one back means "unchanged". */
export const SECRET_MASK = "••••";

export function maskSecret(v: string): string {
  if (!v) return "";
  return v.length >= 12 ? `${SECRET_MASK}${v.slice(-4)}` : SECRET_MASK;
}

export const isMasked = (v: string) => v.startsWith(SECRET_MASK);

/** A connector's name as an MCP server name: lowercase letters, digits, dashes and underscores. */
export function connectorSlug(name: string): string {
  const s = name
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  // "wisp" and "browser" are the servers Bubble AI itself gives every agent
  return !s ? "connector" : s === "wisp" || s === "browser" ? `${s}-2` : s;
}

/** Replace `{{KEY}}` with the connector's own values (unknown keys are left as they are). */
export function fillTemplate(s: string, env: Record<string, string>): string {
  return s.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g, (m, k: string) => env[k] ?? m);
}

/**
 * Is this command one of Bubble AI's own apps that can't touch the computer (CONNECTOR_CATALOG,
 * `apiOnly`), as it ships it? Its command and arguments exactly, and only the values it asks for: any
 * other variable (NODE_OPTIONS) could make it run something else. A device starts these without
 * asking; the rest (files, Git, a browser, whatever somebody typed) take a yes there.
 */
export function builtInCommand(spec: Pick<ConnectorSpec, "command" | "args" | "env">): boolean {
  const env = spec.env ?? {};
  return CONNECTOR_CATALOG.some(
    (e) =>
      e.kind === "mcp-stdio" && !!e.apiOnly && e.command === spec.command && Object.keys(env).every((k) => e.fields?.some((f) => f.key === k)) &&
      JSON.stringify((e.args ?? []).map((a) => fillTemplate(a, env))) === JSON.stringify(spec.args ?? []),
  );
}

/** Variables that change what a program loads or runs when it starts, whatever they're called. */
const START_VARS = /^(?:NODE|LD|DYLD|BASH|GIT|SSH|NPM_CONFIG|ELECTRON|BUBBLE|WISP|WARREN)_(?!(?:(?:AUTH_)?TOKEN|API_KEY|PAT)$)/i;

/**
 * Is this the name of a key, and nothing else? Saved keys reach every program an agent's app starts,
 * and a variable can make one load a library or run something (NODE_OPTIONS, OPENSSL_CONF,
 * UV_FIND_LINKS…): too many, and new ones all the time, to list. So a device goes by what keys are
 * called, and by the names Bubble AI's own list asks for; others take a yes there.
 */
export const looksLikeKey = (name: string): boolean =>
  CONNECTOR_CATALOG.some((e) => e.kind === "secret" && e.fields.some((f) => f.key === name)) || /^(?:DATABASE_URL|PGPASSWORD|AWS_DEFAULT_REGION)$/.test(name) || (/(?:^|_)(?:KEY|TOKEN|SECRET|PASSWORD|PASS|PAT|DSN|KEY_ID|CLIENT_ID|ACCOUNT_ID|USERNAME)$/i.test(name) && !START_VARS.test(name));

/** How a harness talks to Bubble AI: from the harness list, "acp" for acp:<name> ones, else "mcp". */
function harnessProtocol(harnessId: string): "native" | "acp" | "mcp" {
  return harnessInfo(harnessId)?.protocol ?? (harnessId.startsWith("acp:") ? "acp" : "mcp");
}

/** How a remote server is spoken to: the older kind has an address that ends in /sse. */
export const webAppKind = (url: string): WebAppKind => (/\/sse\/?$/.test(url) ? "sse" : "http");

/**
 * Whether an agent on this harness can use a connector of this kind. Remote ("mcp-http") is the
 * default because connected apps people sign in to (Zapier, Notion…) are remote. An ACP harness says
 * itself whether it takes those: `webApps` (HarnessCatalog.webApps, where the agent runs).
 */
export function harnessSupportsConnectors(harnessId: string, kind: ConnectorKind = "mcp-http", webApps?: readonly WebAppKind[]): boolean {
  const protocol = harnessProtocol(harnessId);
  if (protocol === "native") return true;
  if (protocol === "acp") return kind !== "mcp-http" || !!webApps?.length;
  return false;
}

/** Why not, in plain words for the person ("Gemini CLI can't use connected apps yet"), or null when it can. */
export function connectorUnsupportedReason(harnessId: string, kind: ConnectorKind = "mcp-http", webApps?: readonly WebAppKind[]): string | null {
  if (harnessSupportsConnectors(harnessId, kind, webApps)) return null;
  const label = harnessLabel(harnessId);
  return harnessProtocol(harnessId) === "mcp" ? `${label} connects through bubble-ai-mcp, so it can't use connected apps here` : `${label} can't use connected apps yet`;
}

export const CONNECTOR_HELP = "Pick an agent that can use connected apps, or make one with Claude Code or Codex.";

/** One value a catalog connector asks for. */
export interface CatalogField {
  key: string;
  label: string;
  /** kept secret: masked once saved */
  secret?: boolean;
  optional?: boolean;
  placeholder?: string;
  hint?: string;
  /** where to get it */
  link?: string;
}

/** Who runs the sign-in page for a connector Bubble AI signs in to through its own app with that company. */
export type SignInProvider = "github" | "slack" | "google";

export const SIGN_IN_PROVIDERS: Record<SignInProvider, { name: string; authorize: string; token: string }> = {
  github: { name: "GitHub", authorize: "https://github.com/login/oauth/authorize", token: "https://github.com/login/oauth/access_token" },
  slack: { name: "Slack", authorize: "https://slack.com/oauth/v2_user/authorize", token: "https://slack.com/api/oauth.v2.user.access" },
  google: { name: "Google", authorize: "https://accounts.google.com/o/oauth2/v2/auth", token: "https://oauth2.googleapis.com/token" },
};

/**
 * Signing in with one click instead of pasting a key. Either way the connector it makes is the
 * company's own remote MCP server at `url`, and agents get the person's short-lived access token
 * with each run. The hub keeps the tokens; the browser only ever sees the sign-in page.
 */
export type CatalogSignIn =
  /** The server's own sign-in (MCP OAuth): it registers each hub by itself, so no app is needed.
   * Those pages only send people back to an https address or this computer (localhost);
   * `localOnly` ones only to this computer. */
  | { via: "mcp"; url: string; scope?: string; localOnly?: boolean }
  /** Through Bubble AI's own app with that company (see docs/sign-in.md). Scopes are read-only where the company offers them. */
  | { via: "app"; provider: SignInProvider; url: string; scopes: string[]; headers?: Record<string, string> };

export interface CatalogConnector {
  id: string;
  name: string;
  description: string;
  /**
   * A command that only talks to its own service or answers from itself: no files, programs or browser
   * on the computer. A device starts these without asking (builtInCommand); the others take a yes there.
   */
  apiOnly?: boolean;
  /** Lucide icon name */
  icon: string;
  category: "Code" | "Chat & docs" | "Work tracking" | "Data" | "Web & browser" | "Payments" | "Utilities" | "Cloud keys";
  kind: ConnectorKind;
  command?: string;
  args?: string[];
  url?: string;
  headers?: Record<string, string>;
  fields: CatalogField[];
  /** what's needed on the device besides the values (Node, uv, Docker, a sign-in) */
  needs?: string;
  docs?: string;
  /** one-click sign-in; the fields above are then the fallback (a key), if there are any */
  signIn?: CatalogSignIn;
  /** what signing in lets agents do, in a few plain words ("Reads repos, issues and pull requests") */
  signInReads?: string;
  /** always recommended: listed first with a "Recommended" mark, and in every set of apps an agent suggests; the line says why */
  recommended?: string;
  /** an app hub (Composio): the page where people pick the apps inside it */
  appsPage?: string;
  /** a key ("secret"): the API hosts it's for, so agents can use it with vault_fetch instead of having it in their environment */
  apiHosts?: string[];
}

/**
 * What a connected app does, in one short plain line for an agent's prompt ("Search and read
 * email."): its catalog line without the "through …'s own MCP server" part; null for custom ones.
 */
export function connectorDoes(catalogId: string | null | undefined): string | null {
  const d = catalogConnector(catalogId ?? "")?.description;
  if (!d) return null;
  const first = d.replace(/\s+/g, " ").trim().split(/(?<=\.)\s/)[0];
  const short = first.replace(/,\s*through [^.]*\./i, ".").replace(/\s*\([^)]*\)/g, "");
  return short.length > 140 ? `${short.slice(0, 139)}…` : short;
}

/** Popular MCP servers and keys people actually connect agents to. */
export const CONNECTOR_CATALOG: CatalogConnector[] = [
  {
    // Composio's own hosted MCP server (docs.composio.dev/docs/composio-connect): one connection for
    // hundreds of apps. Its sign-in is standard MCP OAuth (it registers each hub by itself), and each
    // app inside is signed in on Composio's page, so Bubble AI never sees a password.
    id: "composio",
    name: "Composio",
    description: "Hundreds of apps through one connection: Gmail, Slack, Notion, HubSpot, Salesforce and more. Each app signs in on Composio's own page.",
    icon: "Blocks",
    category: "Utilities",
    kind: "mcp-http",
    url: "https://connect.composio.dev/mcp",
    fields: [],
    docs: "https://docs.composio.dev/docs/composio-connect",
    signIn: { via: "mcp", url: "https://connect.composio.dev/mcp" },
    signInReads: "Uses the apps you connect in Composio",
    appsPage: "https://connect.composio.dev",
    recommended: "Use Composio for more apps and easy sign-in.",
  },
  {
    id: "github",
    name: "GitHub",
    description: "Issues, pull requests, code search and repos, through GitHub's own MCP server.",
    icon: "Github",
    category: "Code",
    kind: "mcp-http",
    url: "https://api.githubcopilot.com/mcp/",
    headers: { Authorization: "Bearer {{GITHUB_TOKEN}}" },
    fields: [{ key: "GITHUB_TOKEN", label: "Personal access token", secret: true, placeholder: "github_pat_…", link: "https://github.com/settings/personal-access-tokens" }],
    docs: "https://github.com/github/github-mcp-server",
    // GitHub's scopes can't be read-only for private repos, so the server's own read-only mode is
    // what keeps agents from changing anything
    signIn: { via: "app", provider: "github", url: "https://api.githubcopilot.com/mcp/", scopes: ["repo", "read:org", "read:user", "notifications"], headers: { "X-MCP-Readonly": "true" } },
    signInReads: "Reads repos, issues and pull requests",
  },
  {
    id: "git",
    name: "Git",
    description: "Read history, diffs and branches of local repositories, and make commits.",
    icon: "GitBranch",
    category: "Code",
    kind: "mcp-stdio",
    command: "uvx",
    args: ["mcp-server-git"],
    fields: [],
    needs: "uv on the device",
    docs: "https://github.com/modelcontextprotocol/servers/tree/main/src/git",
  },
  {
    id: "context7",
    name: "Context7",
    description: "Up-to-date docs and code examples for thousands of libraries, so code isn't written against old APIs.",
    icon: "BookOpen",
    category: "Code",
    kind: "mcp-http",
    url: "https://mcp.context7.com/mcp",
    headers: { CONTEXT7_API_KEY: "{{CONTEXT7_API_KEY}}" },
    fields: [{ key: "CONTEXT7_API_KEY", label: "API key", secret: true, optional: true, hint: "Optional; raises rate limits.", link: "https://context7.com/dashboard" }],
    docs: "https://github.com/upstash/context7",
  },
  {
    id: "sentry",
    apiOnly: true,
    name: "Sentry",
    description: "Look up errors, issues and releases, and see what broke and where.",
    icon: "Bug",
    category: "Code",
    kind: "mcp-stdio",
    command: "npx",
    args: ["-y", "@sentry/mcp-server@latest"],
    fields: [
      { key: "SENTRY_ACCESS_TOKEN", label: "User auth token", secret: true, link: "https://sentry.io/settings/account/api/auth-tokens/" },
      { key: "SENTRY_HOST", label: "Host", optional: true, placeholder: "sentry.io", hint: "Only for self-hosted Sentry." },
    ],
    needs: "Node on the device",
    docs: "https://github.com/getsentry/sentry-mcp",
  },
  {
    id: "slack",
    apiOnly: true,
    name: "Slack",
    description: "Read channels and threads, post messages and reply, as a Slack bot.",
    icon: "MessageSquare",
    category: "Chat & docs",
    kind: "mcp-stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-slack"],
    fields: [
      { key: "SLACK_BOT_TOKEN", label: "Bot token", secret: true, placeholder: "xoxb-…", link: "https://api.slack.com/apps" },
      { key: "SLACK_TEAM_ID", label: "Team ID", placeholder: "T01234567" },
    ],
    needs: "Node on the device",
    docs: "https://github.com/modelcontextprotocol/servers-archived/tree/main/src/slack",
    signIn: {
      via: "app",
      provider: "slack",
      url: "https://mcp.slack.com/mcp",
      scopes: ["channels:history", "channels:read", "groups:history", "groups:read", "im:history", "im:read", "mpim:history", "mpim:read", "search:read.public", "search:read.private", "search:read.im", "search:read.mpim", "search:read.files", "users:read", "files:read", "canvases:read"],
    },
    signInReads: "Reads channels, DMs and threads",
  },
  {
    id: "notion",
    apiOnly: true,
    name: "Notion",
    description: "Search, read and write Notion pages and databases.",
    icon: "NotebookText",
    category: "Chat & docs",
    kind: "mcp-stdio",
    command: "npx",
    args: ["-y", "@notionhq/notion-mcp-server"],
    fields: [{ key: "NOTION_TOKEN", label: "Integration token", secret: true, placeholder: "ntn_…", hint: "Share the pages it may use with the integration.", link: "https://www.notion.so/profile/integrations" }],
    needs: "Node on the device",
    docs: "https://github.com/makenotion/notion-mcp-server",
    signIn: { via: "mcp", url: "https://mcp.notion.com/mcp" },
    // Notion's sign-in has no read-only choice: agents can also edit the pages picked there
    signInReads: "Reads and edits the pages you pick",
  },
  {
    id: "gdrive",
    name: "Google Drive",
    description: "Search and read files in Google Drive, with Docs and Sheets exported as text.",
    icon: "HardDrive",
    category: "Chat & docs",
    kind: "mcp-stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-gdrive"],
    fields: [
      { key: "GDRIVE_OAUTH_PATH", label: "OAuth client file", placeholder: "/path/to/gcp-oauth.keys.json", hint: "On the device. Run the server once by hand to sign in." },
      { key: "GDRIVE_CREDENTIALS_PATH", label: "Saved sign-in file", placeholder: "/path/to/.gdrive-server-credentials.json" },
    ],
    needs: "Node on the device, and a one-time Google sign-in there",
    docs: "https://github.com/modelcontextprotocol/servers-archived/tree/main/src/gdrive",
    signIn: { via: "app", provider: "google", url: "https://drivemcp.googleapis.com/mcp/v1", scopes: ["https://www.googleapis.com/auth/drive.readonly"] },
    signInReads: "Reads and searches your files",
  },
  {
    id: "gmail",
    name: "Gmail",
    description: "Search and read email, through Google's own Gmail MCP server.",
    icon: "Mail",
    category: "Chat & docs",
    kind: "mcp-http",
    url: "https://gmailmcp.googleapis.com/mcp/v1",
    fields: [],
    docs: "https://developers.google.com/workspace/guides/configure-mcp-servers",
    signIn: { via: "app", provider: "google", url: "https://gmailmcp.googleapis.com/mcp/v1", scopes: ["https://www.googleapis.com/auth/gmail.readonly"] },
    signInReads: "Reads and searches your email",
  },
  {
    id: "gcal",
    name: "Google Calendar",
    description: "See calendars and events, through Google's own Calendar MCP server.",
    icon: "Calendar",
    category: "Chat & docs",
    kind: "mcp-http",
    url: "https://calendarmcp.googleapis.com/mcp/v1",
    fields: [],
    docs: "https://developers.google.com/workspace/guides/configure-mcp-servers",
    signIn: { via: "app", provider: "google", url: "https://calendarmcp.googleapis.com/mcp/v1", scopes: ["https://www.googleapis.com/auth/calendar.readonly"] },
    signInReads: "Reads your calendars and events",
  },
  {
    id: "linear",
    name: "Linear",
    description: "Find, create and update Linear issues, projects and comments.",
    icon: "SquareKanban",
    category: "Work tracking",
    kind: "mcp-http",
    url: "https://mcp.linear.app/mcp",
    headers: { Authorization: "Bearer {{LINEAR_API_KEY}}" },
    fields: [{ key: "LINEAR_API_KEY", label: "API key", secret: true, placeholder: "lin_api_…", link: "https://linear.app/settings/account/security" }],
    docs: "https://linear.app/docs/mcp",
    signIn: { via: "mcp", url: "https://mcp.linear.app/mcp", scope: "read" },
    signInReads: "Reads issues, projects and comments",
  },
  {
    id: "jira",
    name: "Jira & Confluence",
    description: "Search and update Jira issues and Confluence pages (Cloud or Server).",
    icon: "Trello",
    category: "Work tracking",
    kind: "mcp-stdio",
    command: "uvx",
    args: ["mcp-atlassian"],
    fields: [
      { key: "JIRA_URL", label: "Jira URL", placeholder: "https://your-company.atlassian.net" },
      { key: "JIRA_USERNAME", label: "Email", placeholder: "you@company.com" },
      { key: "JIRA_API_TOKEN", label: "API token", secret: true, link: "https://id.atlassian.com/manage-profile/security/api-tokens" },
      { key: "CONFLUENCE_URL", label: "Confluence URL", optional: true, placeholder: "https://your-company.atlassian.net/wiki" },
      { key: "CONFLUENCE_USERNAME", label: "Confluence email", optional: true },
      { key: "CONFLUENCE_API_TOKEN", label: "Confluence API token", secret: true, optional: true },
    ],
    needs: "uv on the device",
    docs: "https://github.com/sooperset/mcp-atlassian",
  },
  {
    id: "postgres",
    name: "Postgres",
    description: "Look at a Postgres database's tables and run read-only SQL queries.",
    icon: "Database",
    category: "Data",
    kind: "mcp-stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-postgres", "{{DATABASE_URL}}"],
    fields: [{ key: "DATABASE_URL", label: "Connection URL", secret: true, placeholder: "postgresql://user:pass@host:5432/db", hint: "Use a read-only user." }],
    needs: "Node on the device",
    docs: "https://github.com/modelcontextprotocol/servers-archived/tree/main/src/postgres",
  },
  {
    id: "supabase",
    apiOnly: true,
    name: "Supabase",
    description: "Manage Supabase projects: tables, SQL, migrations, edge functions and logs.",
    icon: "Zap",
    category: "Data",
    kind: "mcp-stdio",
    command: "npx",
    args: ["-y", "@supabase/mcp-server-supabase@latest", "--read-only"],
    fields: [{ key: "SUPABASE_ACCESS_TOKEN", label: "Personal access token", secret: true, placeholder: "sbp_…", link: "https://supabase.com/dashboard/account/tokens" }],
    needs: "Node on the device",
    docs: "https://github.com/supabase-community/supabase-mcp",
  },
  {
    id: "filesystem",
    name: "Filesystem",
    description: "Read and write files in one folder on the device, and nowhere else.",
    icon: "FolderOpen",
    category: "Data",
    kind: "mcp-stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-filesystem", "{{FOLDER}}"],
    fields: [{ key: "FOLDER", label: "Folder", placeholder: "/Users/you/Documents/shared", hint: "A path on the agent's device." }],
    needs: "Node on the device",
    docs: "https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem",
  },
  {
    id: "memory",
    apiOnly: true,
    name: "Knowledge graph",
    description: "A small graph memory of people, things and how they relate. (Bubble AI's vault is the shared memory; this is extra.)",
    icon: "Network",
    category: "Data",
    kind: "mcp-stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-memory"],
    fields: [],
    needs: "Node on the device",
    docs: "https://github.com/modelcontextprotocol/servers/tree/main/src/memory",
  },
  {
    id: "playwright",
    name: "Playwright browser",
    description: "Drive a browser by page elements: open pages, click, type, fill forms, take snapshots.",
    icon: "Globe",
    category: "Web & browser",
    kind: "mcp-stdio",
    command: "npx",
    args: ["-y", "@playwright/mcp@latest"],
    fields: [],
    needs: "Node on the device. Agents with their own VM already have a browser.",
    docs: "https://github.com/microsoft/playwright-mcp",
  },
  {
    id: "puppeteer",
    name: "Puppeteer",
    description: "Headless Chrome: navigate, screenshot, click and run JavaScript on pages.",
    icon: "MousePointerClick",
    category: "Web & browser",
    kind: "mcp-stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-puppeteer"],
    fields: [],
    needs: "Node on the device",
    docs: "https://github.com/modelcontextprotocol/servers-archived/tree/main/src/puppeteer",
  },
  {
    id: "fetch",
    apiOnly: true,
    name: "Fetch",
    description: "Fetch a web page and get it back as clean markdown.",
    icon: "Download",
    category: "Web & browser",
    kind: "mcp-stdio",
    command: "uvx",
    args: ["mcp-server-fetch"],
    fields: [],
    needs: "uv on the device",
    docs: "https://github.com/modelcontextprotocol/servers/tree/main/src/fetch",
  },
  {
    id: "brave-search",
    apiOnly: true,
    name: "Brave Search",
    description: "Web, news, image and local search through the Brave Search API.",
    icon: "Search",
    category: "Web & browser",
    kind: "mcp-stdio",
    command: "npx",
    args: ["-y", "@brave/brave-search-mcp-server"],
    fields: [{ key: "BRAVE_API_KEY", label: "API key", secret: true, link: "https://brave.com/search/api/" }],
    needs: "Node on the device",
    docs: "https://github.com/brave/brave-search-mcp-server",
  },
  {
    id: "stripe",
    apiOnly: true,
    name: "Stripe",
    description: "Customers, payments, invoices, products and refunds in your Stripe account.",
    icon: "CreditCard",
    category: "Payments",
    kind: "mcp-stdio",
    command: "npx",
    args: ["-y", "@stripe/mcp", "--tools=all"],
    fields: [{ key: "STRIPE_SECRET_KEY", label: "Secret or restricted key", secret: true, placeholder: "rk_live_… or sk_test_…", hint: "A restricted key limits what agents can do.", link: "https://dashboard.stripe.com/apikeys" }],
    needs: "Node on the device",
    docs: "https://github.com/stripe/agent-toolkit",
  },
  {
    id: "time",
    apiOnly: true,
    name: "Time",
    description: "Current time and conversions between time zones.",
    icon: "Clock",
    category: "Utilities",
    kind: "mcp-stdio",
    command: "uvx",
    args: ["mcp-server-time"],
    fields: [],
    needs: "uv on the device",
    docs: "https://github.com/modelcontextprotocol/servers/tree/main/src/time",
  },
  {
    id: "sequential-thinking",
    apiOnly: true,
    name: "Sequential thinking",
    description: "A scratchpad tool for working through hard problems step by step.",
    icon: "ListOrdered",
    category: "Utilities",
    kind: "mcp-stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-sequential-thinking"],
    fields: [],
    needs: "Node on the device",
    docs: "https://github.com/modelcontextprotocol/servers/tree/main/src/sequentialthinking",
  },
  {
    id: "vercel",
    name: "Vercel",
    description: "Projects, deployments and build logs. Signing in uses Vercel's own MCP server; a token goes in the agent's environment for the vercel CLI.",
    icon: "Triangle",
    category: "Code",
    kind: "secret",
    apiHosts: ["api.vercel.com"],
    fields: [{ key: "VERCEL_TOKEN", label: "Access token", secret: true, link: "https://vercel.com/account/settings/tokens" }],
    docs: "https://vercel.com/docs/mcp/vercel-mcp",
    // Vercel only sends people back to this computer (localhost) for apps it doesn't know
    signIn: { via: "mcp", url: "https://mcp.vercel.com", localOnly: true },
    signInReads: "Reads and manages projects and deployments",
  },
  {
    id: "aws",
    name: "AWS keys",
    description: "AWS credentials in the agent's environment, for the aws CLI and SDKs.",
    icon: "Cloud",
    category: "Cloud keys",
    kind: "secret",
    fields: [
      { key: "AWS_ACCESS_KEY_ID", label: "Access key ID", secret: true },
      { key: "AWS_SECRET_ACCESS_KEY", label: "Secret access key", secret: true },
      { key: "AWS_REGION", label: "Region", optional: true, placeholder: "us-east-1" },
    ],
  },
  {
    id: "cloudflare",
    name: "Cloudflare token",
    description: "A Cloudflare API token in the agent's environment, for wrangler and the API.",
    icon: "CloudCog",
    category: "Cloud keys",
    kind: "secret",
    apiHosts: ["api.cloudflare.com"],
    fields: [
      { key: "CLOUDFLARE_API_TOKEN", label: "API token", secret: true, link: "https://dash.cloudflare.com/profile/api-tokens" },
      { key: "CLOUDFLARE_ACCOUNT_ID", label: "Account ID", optional: true },
    ],
  },
  {
    id: "huggingface",
    name: "Hugging Face token",
    description: "HF_TOKEN in the agent's environment, for models and datasets on the Hub.",
    icon: "Smile",
    category: "Cloud keys",
    kind: "secret",
    apiHosts: ["huggingface.co"],
    fields: [{ key: "HF_TOKEN", label: "Access token", secret: true, placeholder: "hf_…", link: "https://huggingface.co/settings/tokens" }],
  },
];

export function catalogConnector(id: string): CatalogConnector | undefined {
  return CONNECTOR_CATALOG.find((c) => c.id === id);
}

/** What `GET /api/connectors/sign-in` says about one catalog app, from where Bubble AI is open. */
export interface SignInOption {
  /** Sign in works from here */
  signIn: boolean;
  /** why not, in plain words */
  reason?: string;
  /** not yet: Bubble AI's own sign-in app with that company isn't made yet (shown as "Coming soon", not as an error) */
  soon?: boolean;
  /** what signing in lets agents do */
  reads?: string;
  /** a pasted key works instead */
  key: boolean;
}

/** Whether a hub opened at this address can be sent back to by a sign-in page: https, or this computer. */
export function signInReturnsTo(origin: string, localOnly = false): boolean {
  try {
    const u = new URL(origin);
    const local = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/i.test(u.hostname) || u.hostname.endsWith(".localhost");
    return local || (!localOnly && u.protocol === "https:");
  } catch {
    return false;
  }
}

/** An app a non-technical person asks for by name. */
export interface EverydayApp {
  name: string;
  aliases: string[];
  /** built-in catalog id when Bubble AI's catalog has it, else connected through Zapier */
  catalogId: string | null;
  /** one plain line: what the helper will be able to do */
  does: string;
  /** what account is needed */
  account: string;
}

/** Catalog ids of the everyday apps, in the order a non-technical person would want them. */
export const EVERYDAY_CATALOG_ORDER: string[] = ["gmail", "gcal", "slack", "notion", "gdrive"];

const CATEGORY_ORDER: CatalogConnector["category"][] = ["Chat & docs", "Work tracking", "Web & browser", "Utilities", "Data", "Payments", "Code", "Cloud keys"];

/** The catalog with the always-recommended ones first, then everyday apps, and developer things last. Stable; does not change the input. */
export function everydayFirst(list: CatalogConnector[]): CatalogConnector[] {
  const rank = (c: CatalogConnector) => {
    const cat = CATEGORY_ORDER.indexOf(c.category);
    const i = EVERYDAY_CATALOG_ORDER.indexOf(c.id);
    return [cat < 0 ? CATEGORY_ORDER.length : cat, i < 0 ? EVERYDAY_CATALOG_ORDER.length : i] as const;
  };
  return list
    .map((c, i) => [c, i, rank(c)] as const)
    .sort((a, b) => Number(!!b[0].recommended) - Number(!!a[0].recommended) || a[2][0] - b[2][0] || a[2][1] - b[2][1] || a[1] - b[1])
    .map(([c]) => c);
}
