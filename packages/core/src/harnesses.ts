/**
 * The agent harnesses Bubble AI knows. "native" harnesses have their own adapter; "acp" ones are
 * driven through the Agent Client Protocol (JSON-RPC over stdio), which most agent CLIs speak;
 * "mcp" ones join through bubble-ai-mcp from wherever they already run.
 *
 * A device can override how a harness starts, or add its own ACP agents, in its node.json:
 *   "harnesses": { "qwen": { "args": ["--experimental-acp"] }, "acp:my-bot": { "label": "My bot", "command": "my-bot", "args": ["acp"] } }
 */
export interface HarnessInfo {
  id: string;
  label: string;
  /** binary looked up on the device (`bubble-ai doctor`) */
  binary: string;
  protocol: "native" | "acp" | "mcp";
  /** arguments that start it in ACP mode */
  acpArgs?: string[];
  /** one line for the "add agent" picker */
  note: string;
  /** a plain sentence for people who don't know the product: who makes it and what it is */
  blurb?: string;
  /** what sign-in or account it needs, in plain words */
  account?: string;
  /** where to get an account, for the harnesses Bubble AI recommends */
  signup?: string;
  /** how to sign it in on a device, when it needs that before it can run */
  login?: string;
  /**
   * How to install it on a device. `npm` packages Bubble AI can install itself when the device's owner
   * presses Install (the device installs <npm> into its own Bubble AI folder; the hub only names the harness).
   * `installer` harnesses have their own official install, which the device runs pinned to a release,
   * never the live script: Hermes's installer (apps/node/src/hermes-install.ts), or a program from a
   * GitHub release checked against its published hash (apps/node/src/release-install.ts). Others show
   * `command` to copy, or `docs`, and aren't offered where a person picks an app to set up unless the
   * device already has them (Cursor publishes no hashes or fixed versions to pin).
   */
  install?: { npm?: string; installer?: "hermes" | "release"; uv?: string; command?: string; docs?: string };
  /** the command a person types to use it, when it isn't `binary` (that one is its ACP adapter: pi-acp, vibe-acp) */
  cli?: string;
  /** the command that opens its own setup or settings screen, for Advanced on its setup page (always from this list, never from a request) */
  settings?: string;
}

export const HARNESSES: HarnessInfo[] = [
  { id: "claude-code", label: "Claude Code", binary: "claude", protocol: "native", note: "Anthropic's coding agent", blurb: "Made by Anthropic, the company behind Claude.", account: "Needs a Claude subscription (Pro or Max) or an Anthropic API key, signed in on the device.", signup: "https://claude.ai", login: "claude (then /login)", settings: "claude /config", install: { npm: "@anthropic-ai/claude-code" } },
  { id: "codex", label: "Codex", binary: "codex", protocol: "native", note: "OpenAI's coding agent", blurb: "Made by OpenAI, the company behind ChatGPT.", account: "Needs a ChatGPT account (Plus or higher) or an OpenAI API key, signed in on the device.", signup: "https://chatgpt.com", login: "codex login", settings: "codex", install: { npm: "@openai/codex" } },
  { id: "hermes", label: "Hermes", binary: "hermes", protocol: "acp", acpArgs: ["acp"], note: "Nous Research's agent, with its own skills", blurb: "Made by Nous Research. An open-source agent with its own skills.", account: "Use an account from an AI provider you choose. Bubble AI connects it for you.", login: "hermes setup", settings: "hermes setup", install: { installer: "hermes", command: "curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash", docs: "https://github.com/NousResearch/hermes-agent" } },
  { id: "gemini", label: "Gemini CLI", binary: "gemini", protocol: "acp", acpArgs: ["--acp"], note: "Google's agent", blurb: "Made by Google. Works with Gemini models.", account: "Sign in with a Google account. There is a free tier.", signup: "https://gemini.google.com", login: "gemini (then sign in)", settings: "gemini -i /settings", install: { npm: "@google/gemini-cli" } },
  { id: "opencode", label: "OpenCode", binary: "opencode", protocol: "acp", acpArgs: ["acp"], note: "Open-source agent for any model", blurb: "An open-source agent that works with many AI models.", account: "Use an account from an AI provider you choose.", login: "opencode auth login", settings: "opencode", install: { npm: "opencode-ai" } },
  { id: "goose", label: "Goose", binary: "goose", protocol: "acp", acpArgs: ["acp"], note: "Block's open-source agent", blurb: "Made by Block. An open-source agent that works with many AI models.", account: "Use an account from an AI provider you choose.", login: "goose configure", settings: "goose configure", install: { installer: "release", command: "curl -fsSL https://github.com/block/goose/releases/download/stable/download_cli.sh | CONFIGURE=false bash", docs: "https://block.github.io/goose/docs/getting-started/installation" } },
  { id: "kimi", label: "Kimi CLI", binary: "kimi", protocol: "acp", acpArgs: ["acp"], note: "Moonshot's agent", blurb: "Made by Moonshot AI. Works with Kimi models.", account: "Needs a Moonshot (Kimi) account, signed in on the device.", login: "kimi login", settings: "kimi", install: { npm: "@moonshot-ai/kimi-code", docs: "https://github.com/MoonshotAI/kimi-code" } },
  { id: "qwen", label: "Qwen Code", binary: "qwen", protocol: "acp", acpArgs: ["--acp"], note: "Alibaba's agent", blurb: "Made by Alibaba. Works with Qwen models.", account: "Sign in with the account Qwen Code asks for on the device.", login: "qwen (then sign in)", settings: "qwen -i /settings", install: { npm: "@qwen-code/qwen-code" } },
  { id: "cursor", label: "Cursor", binary: "cursor-agent", protocol: "acp", acpArgs: ["acp"], note: "Cursor's agent CLI", blurb: "Made by Cursor, the code editor company.", account: "Needs a Cursor account, signed in on the device.", login: "cursor-agent login", settings: "cursor-agent", install: { installer: "release", command: "curl https://cursor.com/install -fsS | bash", docs: "https://cursor.com/cli" } },
  { id: "openclaw", label: "OpenClaw", binary: "openclaw", protocol: "acp", acpArgs: ["acp"], note: "Needs its gateway running", blurb: "An open-source assistant that runs through its own gateway.", account: "Set up and sign in inside OpenClaw first; its gateway must be running.", login: "openclaw onboard", settings: "openclaw configure", install: { npm: "openclaw" } },
  // 2026-12-08: each speaks ACP, checked from npm on a scratch home (Pi through its community pi-acp)
  { id: "pi", label: "Pi", binary: "pi-acp", protocol: "acp", acpArgs: [], note: "Open-source agent for any model", blurb: "An open-source agent that works with many AI models.", account: "Use a key from an AI provider you choose.", cli: "pi", settings: "pi", install: { npm: "@earendil-works/pi-coding-agent pi-acp" } },
  { id: "copilot", label: "Copilot", binary: "copilot", protocol: "acp", acpArgs: ["--acp", "--stdio"], note: "GitHub's agent", blurb: "Made by GitHub. Needs a Copilot plan.", account: "Sign in with GitHub. Needs a Copilot plan.", signup: "https://github.com/features/copilot", login: "copilot login --device-code", settings: "copilot", install: { npm: "@github/copilot" } },
  { id: "droid", label: "Droid", binary: "droid", protocol: "acp", acpArgs: ["exec", "--output-format", "acp"], note: "Factory's agent", blurb: "Made by Factory. Needs a Factory account.", account: "Needs a Factory API key.", signup: "https://app.factory.ai", settings: "droid", install: { npm: "droid" } },
  { id: "vibe", label: "Mistral Vibe", binary: "vibe-acp", protocol: "acp", acpArgs: [], note: "Mistral's agent", blurb: "Made by Mistral. Works with Mistral models.", account: "Needs a Mistral API key.", signup: "https://console.mistral.ai", cli: "vibe", settings: "vibe", install: { uv: "mistral-vibe==3.2.1", command: "uv tool install mistral-vibe", docs: "https://github.com/mistralai/mistral-vibe" } },
  { id: "grok", label: "Grok", binary: "grok", protocol: "mcp", note: "Connects through bubble-ai-mcp", blurb: "Made by xAI. Works with Grok models.", account: "Set up where it already runs. It connects to Bubble AI through bubble-ai-mcp." },
  { id: "custom", label: "Custom", binary: "", protocol: "mcp", note: "Your own agent, through the API or MCP", blurb: "Your own agent, or one Bubble AI doesn't list.", account: "Set up where it already runs. It connects to Bubble AI through the API or bubble-ai-mcp." },
];

export const HARNESS_IDS = HARNESSES.map((h) => h.id);

/** Harnesses that come with Bubble AI's VM image, so an agent can run entirely inside its VM. */
export const VM_HARNESSES = ["claude-code", "codex", "hermes", "kimi"];

export function runsInVm(harness: string): boolean {
  return VM_HARNESSES.includes(harness);
}

/** A harness a device declared itself (`acp:<name>` in its node.json). */
export const DEVICE_HARNESS = /^acp:[a-z0-9][a-z0-9-]{0,39}$/;

export function harnessInfo(id: string): HarnessInfo | undefined {
  return HARNESSES.find((h) => h.id === id);
}

/** Whether Bubble AI can install it on a person's own device with one tap (npm, or a pinned official installer). */
export function oneTapInstall(id: string): boolean {
  const i = harnessInfo(id)?.install;
  return !!(i?.npm || i?.installer || i?.uv);
}

/**
 * Whether to offer it where a person picks an app to set up: Bubble AI installs it, or the device
 * already has it. One that has to be installed by hand would only end in an error there.
 */
export function offerToSetUp(id: string, installed: boolean): boolean {
  return installed || oneTapInstall(id);
}

export function harnessLabel(id: string): string {
  return harnessInfo(id)?.label ?? (id.startsWith("acp:") ? id.slice(4) : id);
}

/** What a run's error looks like when the harness wants a person to sign in (or sign in again). */
const SIGN_IN_ERRORS: Record<string, RegExp> = {
  "claude-code": /OAuth (access )?token (has )?expired|Failed to authenticate|not logged in|run \/login|Invalid API key|authentication_error|Please log in/i,
  codex: /not logged in|codex login|401 Unauthorized|Unauthorized|Missing (API key|credentials)|No API key|Please log ?in/i,
};
const SIGN_IN_ANY = /not logged in|not authenticated|not signed in|please (sign|log) in|login required|token (has )?expired|authentication (failed|error|required)|\b401\b/i;

export interface SignInProblem {
  harness: string;
  label: string;
  /** the command to run on the device */
  login: string;
  /** the whole thing in plain words, naming the device */
  explain(device: string): string;
}

/** The run failed because the harness's program isn't on the device (`spawn codex ENOENT`, "command not found"). */
export function aiToolMissing(error: string): boolean {
  return /\bspawn\s+\S+\s+ENOENT\b|command not found|is not recognized as an internal or external command|not found in PATH/i.test(error);
}

/** The words inside an error an AI's service sent as code ({"error":{"message":"…"}}), or the error as it was. */
export function errorWords(error: string): string {
  const at = error.indexOf("{");
  if (at < 0) return error;
  const words = (v: unknown, deep = 0): string | null => {
    if (typeof v === "string") return deep < 3 && /^\s*\{/.test(v) ? (words(parsed(v), deep + 1) ?? v) : v;
    if (!v || typeof v !== "object") return null;
    const o = v as Record<string, unknown>;
    return words(o.error, deep + 1) ?? words(o.message, deep + 1) ?? words(o.detail, deep + 1);
  };
  const parsed = (s: string): unknown => {
    try {
      return JSON.parse(s);
    } catch {
      return null;
    }
  };
  const found = words(parsed(error.slice(at).trim())) ?? parsed(`"${/"message"\s*:\s*"((?:[^"\\]|\\.)+)"/.exec(error)?.[1] ?? ""}"`);
  return typeof found === "string" && found.trim() ? found.trim() : error;
}

/** The run failed because this sign-in can't use the model it asked for: which one ("" when it isn't named), else null. */
export function modelRefused(error: string): string | null {
  const words = errorWords(error);
  const says = /\bmodel\b[^\n]{0,90}?\b(?:(?:is|are) not (?:supported|available|found)|isn't (?:supported|available)|not found|does(?: not|n't) exist|(?:do|does)(?: not|n't) have access)|\b(?:do|does)(?: not|n't) have access to (?:the )?model\b/i;
  if (!says.test(words) && !/"code"\s*:\s*"model_not_found"/.test(error)) return null;
  return /['"`]([\w.:/@-]{2,80})['"`]/.exec(words)?.[1] ?? /\bmodel:?\s+([\w.:/@-]*\d[\w.:/@-]*)/i.exec(words)?.[1] ?? "";
}

/**
 * A run error fit to show a person: one line, no backticks, no file paths or system error codes.
 * The original stays on the run for the logs. With the agent's harness and device, a missing AI
 * tool is said as exactly that ("Codex isn't installed on Mac mini.").
 */
export function plainFailure(error: string, harness?: string, device?: string): string {
  const refused = modelRefused(error);
  if (refused !== null) return `${harness ? harnessLabel(harness) : "Its AI"} can't use ${refused || "that model"} with this account. Choose another model.`;
  const line = errorWords(error).split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  if (aiToolMissing(error)) return `${harness ? harnessLabel(harness) : "Its AI tool"} isn't installed on ${device ?? "its device"}.`;
  if (/\bE(NOENT|ACCES|PERM|CONNREFUSED|CONNRESET|PIPE|TIMEDOUT)\b|^\s*at\s|Traceback|TypeError|ReferenceError/.test(line)) return "Something went wrong on its device. Try again.";
  const plain = line.replace(/`/g, "").replace(/(^|[\s("'=:])(~|\.{0,2})?\/(?:[\w.@+-]+\/)+[\w.@+-]*/g, "$1a file").replace(/\s+/g, " ").trim();
  return plain.length > 300 ? `${plain.slice(0, 297).trimEnd()}…` : plain || "It stopped before it finished.";
}

/**
 * Is this run error the harness saying it needs a person to sign in on its device? Then what to
 * tell people, so "API Error: 401 OAuth access token has expired" becomes something they can act on.
 */
export function signInProblem(harness: string, error: string): SignInProblem | null {
  const info = harnessInfo(harness);
  if (!info?.login) return null;
  const pattern = SIGN_IN_ERRORS[harness] ?? SIGN_IN_ANY;
  if (!pattern.test(error)) return null;
  const { label, login } = info;
  return { harness, label, login, explain: (device) => `${label} on ${device} isn't signed in. Open Settings → Harnesses, sign in to ${label} on ${device}, then ask again.` };
}

/**
 * The harness to preselect for a new agent: the first of `ids` that's signed in, else the first
 * nobody can tell about, else the first (every one is known to be signed out, so the person is
 * asked to sign in). A harness that would fail its first reply is never picked over one that works.
 * `signedIn` says true, false, or null/undefined when unknown.
 */
export function preferSignedIn(ids: readonly string[], signedIn: (id: string) => boolean | null | undefined): string | undefined {
  const seen = [...new Set(ids)];
  return seen.find((id) => signedIn(id) === true) ?? seen.find((id) => signedIn(id) !== false) ?? seen[0];
}

/** Is any account of a harness signed in (true), are all known to be signed out (false), or can't anyone tell (null)? */
export function accountsSignedIn(accounts: Record<string, boolean | null> | undefined): boolean | null {
  const v = Object.values(accounts ?? {});
  if (v.some((x) => x === true)) return true;
  return v.length && v.every((x) => x === false) ? false : null;
}

/**
 * Why a run failed, as a code a device reports with run_failed and the hub passes on, so the chat
 * can say it plainly and offer the one thing that fixes it:
 * - not_installed: the harness's program isn't on the device (`spawn claude ENOENT`) → Install
 * - signed_out: the harness wants a sign-in → Sign in
 * - no_device: no device can run it (paused, stopped, not assigned) → Choose device
 * - limit: the plan's usage limit is reached → Try again (later)
 * - error: anything else → Try again
 */
export const RUN_FAILURE_REASONS = ["not_installed", "signed_out", "no_device", "limit", "error"] as const;
export type RunFailureReason = (typeof RUN_FAILURE_REASONS)[number];

const NOT_INSTALLED = /\bspawn\s+\S+\s+ENOENT\b|command not found|is not recognized as an internal or external command|not found in PATH/i;
const LIMIT = /usage limit|rate limit|limit (reached|exceeded)|quota|too many requests|\b429\b|out of credits|credit balance/i;
const NO_DEVICE = /\bis paused\b|was paused|was stopped before|not assigned to this node|isn't connected to a device|device is offline/i;

/** The reason code for a run error, from its text (for devices that report none, and the hub's own failures). */
export function runFailureReason(harness: string, error: string): RunFailureReason {
  if (NOT_INSTALLED.test(error)) return "not_installed";
  if (signInProblem(harness, error) || /isn't signed in/i.test(error)) return "signed_out";
  if (NO_DEVICE.test(error)) return "no_device";
  if (LIMIT.test(error)) return "limit";
  return "error";
}

/** One short line saying why, for the chat. `device` is where it ran, when known. */
export function runFailureLine(reason: RunFailureReason, harness: string, device?: string): string {
  const label = harnessLabel(harness);
  const on = device ? ` on ${device}` : "";
  switch (reason) {
    case "not_installed":
      return `${label} isn't installed${on}.`;
    case "signed_out":
      return `${label} isn't signed in${on}.`;
    case "no_device":
      return device ? `${device} can't run it right now.` : "No device can run it right now.";
    case "limit":
      return `${label} reached its usage limit.`;
    default:
      return "Couldn't finish.";
  }
}

/** Between an error's plain words and the raw log behind them (a tool's output), when both travel as one message. */
export const DETAILS_MARK = "\n\n--- details ---\n";

/** One message carrying plain words for people and, after DETAILS_MARK, the raw log for Details. */
export function withDetails(text: string, details: string | null | undefined): string {
  const raw = details?.trim();
  return raw ? `${text}${DETAILS_MARK}${raw}` : text;
}

/** Split a message made by withDetails back into its plain words and raw log. */
export function splitDetails(message: string): { text: string; details: string | null } {
  const at = message.indexOf(DETAILS_MARK);
  return at < 0 ? { text: message, details: null } : { text: message.slice(0, at), details: message.slice(at + DETAILS_MARK.length) || null };
}
