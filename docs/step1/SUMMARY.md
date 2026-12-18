# Step 1: core foundation and visual craft

Branch `feat/step1-core-and-visuals`, based on `qa/full-audit` (`fdd5e81b`). This is Step 1 of 5. It adds the data foundation
(workspaces, device roles, several shared computers, a clearer harness/model model), does a simplicity and visual pass, and
fixes Back navigation across the app. Product choices are listed with revert steps in [DECISIONS.md](DECISIONS.md). The design
rules every UI change followed are in [DESIGN_GUIDE.md](DESIGN_GUIDE.md).

## What changed

### Foundation (hub + core, additive)

- **Workspaces are first-class boundaries.** These existed already: every agent, device, computer, channel and vault was
  workspace-scoped, and each workspace has its own vault. This step adds:
  - a workspace kind (`personal` / `business`), migrated once: the oldest workspace becomes personal, the others business;
  - `PATCH /api/orgs/:id` for name and kind;
  - `GET /api/workspace/overview`, which lists agents, devices by role, shared computers and whether the vault is primary;
  - explicit cross-workspace agent grants (`agent_workspace_grants`). Granting needs owners on both sides, and either side's owner can revoke.

  Grants are stored and checked, but nothing uses them yet (see Deferred).
- **Explicit device roles.** These are stored in the new column `nodes.kind`, separate from the old VM-hosting `role`:
  - `server` runs the hub and memory vault. There is one per workspace, and it becomes the home device.
  - `compute` is an always-on box (GPU machine, Mac mini). It is preferred for shared computers.
  - `personal` is someone's own laptop or desktop.
  - `thin` is a light, POS-like device. The hub refuses to place agents, computers or chats on it (409).

  Unset roles are inferred: the home device is Server, the rest are Personal. The hub's own machine registers as Server.
- **Several shared computers per workspace.** These are all VMs with `config.shared`. The existing setting stays the default pointer,
  so old clients see one. The hub adds:
  - `GET /api/computers/shared`;
  - `POST /api/computers/shared/new`;
  - `defaultSharedId` in computer settings;
  - `computerId` on `POST /api/agents/:id/where`.

  Placement picks the shared computer on the agent's own device first. Deleting the default moves the pointer.
- **Harness + model model.** `agentAiSummary()` in core gives every UI the same one-line "Claude Code · Sonnet 5.5 · Mac mini".
  A per-agent `settings.subAgents` (true / false / workspace default) is enforced by `spawnRight`.

### Simplicity (no capability removed)

- **Agent settings:** AI app, Model and Runs on are on the surface. Account, model ID, effort, fast mode, sub-agents and external-agent
  import sit under one Advanced row. Agent creation follows the same pattern, with everything else under More options.
- **Advanced onboarding:** "Make room for bigger things" (nine long rows that scrolled off a 1440×900 screen) becomes
  "Fine-tune your setup", grouped into AI · Devices · Memory and tools, and fits on one screen. Onboarding copy is cut to short,
  plain lines. The "Bubble never controls your personal desktop" guarantee stays.
- **Memory home** leads with the notes. The explanations sit behind an info button.
- **Explore menu** has icons and plain labels. Devices, computers and workspaces show their role or kind as a short muted label
  instead of a sentence.

### Navigation

Back now returns to the previous page across the app (`goBack()` in `router.ts` and a shared `BackButton`):
- It replaces about a dozen fixed Back targets: phone headers, agent settings, the agent page, computers, settings, code and memory.
- It falls back to the old fixed target when there is no in-app previous page, such as a deep link.
- Closing a pop-up removes its entries, so Back doesn't reopen it.

Onboarding's own step history is unchanged and keeps working.

### Visual craft

- Warm stone neutrals in light and dark, with the violet accent, agent colours and bubble mascot unchanged. Contrast stays ≥ WCAG AA.
- Sentence-case section labels instead of uppercase tracked labels, consistent 20px semibold titles, and 24px between settings groups.
- Calmer menus: 34px rows and line icons.
- The onboarding rhythm is 16/8/24/32, with a circular Back button.
- On phones, the chat header no longer overlaps message text.

## Before / after highlights

All screenshots come from fully isolated throwaway hubs (temp HOME, own data dir, own headless Chrome, never port 4747), seeded
with the same "Meadows Bakery" demo. Desktop is 1440×900 and phone is 390×844 @2×. The after run also seeds the Step 1 roles and two
shared computers. Indexes: [before/INDEX.md](screens/before/INDEX.md), [after/INDEX.md](screens/after/INDEX.md). Reproduce
with `docs/step1/tools/capture.sh <ref> <before|after>`.

| Screen | Before | After |
|---|---|---|
| Advanced onboarding | ![](screens/before/desktop/09-onboard-advanced-controls.png) | ![](screens/after/desktop/09-onboard-advanced-controls.png) |
| Agent AI settings | ![](screens/before/desktop/44-agent-ai.png) | ![](screens/after/desktop/44-agent-ai.png) |
| Devices | ![](screens/before/desktop/60-devices.png) | ![](screens/after/desktop/60-devices.png) |
| Computers | ![](screens/before/desktop/61-computers.png) | ![](screens/after/desktop/61-computers.png) |
| Workspace | ![](screens/before/desktop/50-workspace-settings.png) | ![](screens/after/desktop/50-workspace-settings.png) |
| Explore | ![](screens/before/desktop/30-explore-menu.png) | ![](screens/after/desktop/30-explore-menu.png) |
| Memory home | ![](screens/before/desktop/70-memory-home.png) | ![](screens/after/desktop/70-memory-home.png) |
| Phone chat | ![](screens/before/phone/20-chat-channel.png) | ![](screens/after/phone/20-chat-channel.png) |
| Phone onboarding | ![](screens/before/phone/02-onboard-simple-agent.png) | ![](screens/after/phone/02-onboard-simple-agent.png) |

## Test results

Final run on code HEAD `6261c023`, 2026-12-18:

| Check | Result |
|---|---|
| `npm run typecheck` | Pass (root + web) |
| `npm run build` | Pass. The existing >500 kB chunk advisory remains. |
| `env -i PATH="$PATH" HOME=<temp> ./node_modules/.bin/vitest run --maxWorkers=4` | **357 files passed; 3,244 tests passed; 2 skipped.** Baseline was 345 files, 3,170 passed, 2 skipped. |
| `git diff --check` | Pass |
| Before/after capture | 71/71 screens each run, 0 failures |

The two skips are the existing opt-in cases: the live VM test in `apps/node/test/computers.test.ts`, and the macOS-specific folder-list
case in `agent-screens.test.ts`. They are unchanged from the baseline.

Tests added in this step:
- **Core:** device kinds, agent summary.
- **Hub:** storage migration, device roles and thin enforcement, shared computers, sub-agents, workspaces and grants.
- **Web:** back navigation, device role UI, shared computers, workspace kind, agent AI surface, onboarding copy and the grouped controls.

No existing assertion was weakened. Changed expectations are new fields (`kind`, `effectiveKind`) and moved or renamed copy, and each one
is noted in its commit.

All decision commits were reverted on a scratch branch and typechecked (see DECISIONS.md for the verified sets).

## Safety

- Nothing touched `~/kodi`, `main`, `qa/full-audit` or other worktrees, nor the owner's Bubble data, keychain or running apps.
- Tests and screenshots used throwaway HOME and data directories. The capture tool stops only the processes it started.
- The P0 rule holds: built-in personal host remote control stays disabled (`HOST_CONTROL_REMOVED`, no "screen" role or placement).
  Thin devices add a further hub-side restriction.
- The branch history was tidied once, before any push, so each decision commit builds on its own. No force-push.

## Deferred (Step 2+)

- **Grant enforcement.** Cross-workspace grants are records plus checks only. Routing a granted agent's runs into another workspace's
  chats, and its vault reads there, needs careful run and token scoping. It has no UI until it does something.
- **Hub-wide vault location.** `vault-location.json` still applies to the primary workspace only. Per-workspace vault folders,
  for example an Obsidian folder per business, are a Step 2 item.
- **Restricted-note marker on Memory home.** The note list carries no access data yet, so it needs a hub field first.
- **Light-mode screenshots** were not captured (the capture browser runs in dark mode). The light tokens were checked by contrast
  calculation only.
- **Claude Design.** Visual changes were not mocked up in Claude Design first, because this run was autonomous. Every visual
  decision is a separately revertible commit so the owner can review it against the screenshots.
- **Live hardware.** Real devices, VMs and models were not exercised. Devices in the screenshots are offline records, and shared
  computers are stopped records.
