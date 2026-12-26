import { Bot, Plug } from "lucide-react";

const LOGOS: Record<string, { file: string; mono?: boolean }> = {
  "claude-code": { file: "claude-color" },
  codex: { file: "codex-color" },
  cursor: { file: "cursor", mono: true },
  gemini: { file: "gemini-color" },
  hermes: { file: "hermesagent", mono: true },
  opencode: { file: "opencode", mono: true },
  goose: { file: "goose", mono: true },
  // its main shape is white (made for dark tiles): drawn in the ink colour so it shows on light ones too
  kimi: { file: "kimi-color", mono: true },
  qwen: { file: "qwen-color" },
  openclaw: { file: "openclaw-color" },
  grok: { file: "grok", mono: true },
  copilot: { file: "githubcopilot", mono: true },
  pi: { file: "pi", mono: true },
  droid: { file: "factory", mono: true },
  vibe: { file: "mistral-color" },
  // the AIs themselves, on the "Which AI" page (not apps)
  "ai:openai": { file: "openai", mono: true },
  "ai:openrouter": { file: "openrouter", mono: true },
};

/** Whether Bubble AI ships a brand mark for this harness. */
export const hasHarnessLogo = (harness: string) => harness in LOGOS;

/** Source brand marks, kept locally so the picker never calls a third party. */
export function HarnessLogo({
  harness,
  size = 28,
}: {
  harness: string;
  size?: number;
}) {
  const logo = LOGOS[harness];
  if (!logo)
    return harness.startsWith("acp:") ? (
      <Plug size={size} aria-hidden="true" />
    ) : (
      <Bot size={size} aria-hidden="true" />
    );
  const src = `/harnesses/${logo.file}.svg`;
  return logo.mono ? (
    <span
      aria-hidden="true"
      className="inline-block bg-current shrink-0"
      style={{
        width: size,
        height: size,
        mask: `url(${src}) center / contain no-repeat`,
        WebkitMask: `url(${src}) center / contain no-repeat`,
      }}
    />
  ) : (
    <img
      src={src}
      alt=""
      width={size}
      height={size}
      className="shrink-0 object-contain"
    />
  );
}

/** A model provider's mark, from the same local brand files (OpenRouter has none: a plain plug). */
const PROVIDER_LOGO: Record<string, string> = { anthropic: "claude-code", openai: "ai:openai", openrouter: "ai:openrouter", google: "gemini", xai: "grok", mistral: "vibe", cursor: "cursor" };
/** Whether there is a brand mark for this company. */
export const hasProviderLogo = (provider: string) => provider in PROVIDER_LOGO;

export function ProviderLogo({ provider, size = 20 }: { provider: string; size?: number }) {
  const harness = PROVIDER_LOGO[provider];
  return harness ? <HarnessLogo harness={harness} size={size} /> : <Plug size={size} strokeWidth={1.7} aria-hidden="true" className="shrink-0 text-muted" />;
}
