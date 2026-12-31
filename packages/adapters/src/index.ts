import { HARNESSES } from "@bubble-ai/core";
import { acpAdapter } from "./acp.ts";
import { claudeCode } from "./claude-code.ts";
import { codex } from "./codex.ts";
import { ClaudeLiveSession } from "./claude-live.ts";
import { CodexLiveSession } from "./codex-live.ts";
import type { HarnessAdapter } from "./types.ts";

export * from "./types.ts";
export { ClaudeSubAgents, acpSubAgents, codexSubAgentItem, codexSubThread } from "./subagents.ts";
export { claudeCommands, claudeInitCommands, codexCommands, commandsIn, skillsIn } from "./commands.ts";
export { scanShelf, serverItem } from "./shelf.ts";
export { HarnessAccounts, SIGN_IN_STATUS, loginCommand, modelLoginCommand, setupTokenFrom } from "./harness-accounts.ts";
export { applyConfigSets, CONFIG_OPTIONS, readConfigOptions } from "./harness-config-options.ts";
export { changeHarnessSettings, editClaude, editCodex, editHermes, HARNESS_SPECS, harnessConfigPath, harnessConfigured, harnessDir, parseToml, readHarnessSettings, readHarnessSkill, type HarnessHomes } from "./harness-config.ts";
export { RunFiles, commandVersion, execCommand, execFileTree, killProcessTree, runJsonl, spawnCommand, stopProcess, type KillOptions } from "./process.ts";
export { claudeProjectRisks, codexUntrusted } from "./project-settings.ts";
export { claudeCode, claudeSkipsProject, claudeArgs, claudeEnv, claudeUserLine, claudeMcpConfig, claudeSandbox, claudePlan, claudeUsage, parseClaudeLine, ClaudeTurn, claudeMode, claudeRunSettings, CLAUDE_MODES, CLAUDE_OPTIONS, CLAUDE_UNUSED_TOOLS, wantsWorkflow } from "./claude-code.ts";
export { ClaudeLiveSession, LiveSessionError, claudeLiveFingerprint, type ClaudeLiveOptions } from "./claude-live.ts";
export { codex, codexAppServerArgs, codexArgs, codexEditSandbox, codexServerAnswer, codexServerEvent, codexGoing, newServerRunState, withoutImages, codexConfiguredServers, codexConnectionArgs, codexIsolation, codexPersonalSkills, type CodexSkill, codexDefaults, codexEnv, codexMcpConfig, codexPlan, codexTokens, codexUsageFromRollout, parseCodexCatalog, parseCodexLine, runCodexHome, codexSandbox, codexSettingArgs, CODEX_MODES, CODEX_OPTIONS } from "./codex.ts";
export { CodexLiveSession, type CodexLiveOptions } from "./codex-live.ts";
export { learnCodexHold } from "./codex-hold.ts";
export { codexVoiceArgs, startCodexVoice, voiceProblem, type CodexVoiceInput, type CodexVoiceSession, type VoiceItem } from "./codex-voice.ts";
export { dropHome, hermesService, type HermesService } from "./hermes-service.ts";
export { NO_PICTURE, acpPrompt, codexInput, modelIsBlind, pictureRefused, promptWithPictures, shownPictures } from "./pictures.ts";
export { codexAuthFromHermes, connectHermesHome, hermesEntryFromCodex, hermesHasModel, localCredentialFs, prepareCredential, type CredentialFs, type CredentialPlaces, type PreparedCredential } from "./credentials.ts";
export { lockCommand, TOOLS_AT, writeLockWorks, type LockedTo } from "./write-lock.ts";
export { AcpLiveSession, STOPPED_BEFORE } from "./acp-live.ts";
export { ACP_KEEP_OPEN, AcpConnection, acpAdapter, acpIsolationArgs, acpCommands, acpUsage, acpMcpServers, acpWebServers, acpModels, acpModes, acpOptions, modeAccess, parseAcpUpdate, permissionOutcome } from "./acp.ts";

claudeCode.live = (input) => ClaudeLiveSession.start(input);
codex.live = (input) => CodexLiveSession.start(codex.binary, input);

/**
 * Registered harnesses: Claude Code and Codex have their own adapters; every harness that
 * speaks the Agent Client Protocol goes through the ACP adapter.
 */
export const adapters: Record<string, HarnessAdapter> = {
  [claudeCode.id]: claudeCode,
  [codex.id]: codex,
  ...Object.fromEntries(HARNESSES.filter((h) => h.protocol === "acp").map((h) => [h.id, acpAdapter({ id: h.id, label: h.label, binary: h.binary, args: h.acpArgs ?? [], ...(h.cli ? { cli: h.cli } : {}), vm: { binary: h.binary, args: h.acpArgs ?? [] } })])),
};

/** A device's own harness settings in node.json: overrides for known ones, or new ACP agents ("acp:<name>"). */
export interface DeviceHarness {
  label?: string;
  command?: string;
  args?: string[];
}

/** The adapters this device runs: the built-in ones with its overrides applied, plus the ones it declared. */
export function deviceAdapters(declared: Record<string, DeviceHarness> = {}): Record<string, HarnessAdapter> {
  const out = { ...adapters };
  for (const [id, h] of Object.entries(declared)) {
    const known = HARNESSES.find((x) => x.id === id);
    if (known?.protocol === "native") continue; // their CLIs aren't ACP; configure them with harnessOptions
    if (!known && !id.startsWith("acp:")) continue;
    if (!h.command && !known) continue;
    out[id] = acpAdapter({ id, label: h.label ?? known?.label ?? id.slice(4), binary: h.command ?? known!.binary, args: h.args ?? known?.acpArgs ?? [], vm: known?.acpArgs ? { binary: known.binary, args: known.acpArgs } : undefined });
  }
  return out;
}
