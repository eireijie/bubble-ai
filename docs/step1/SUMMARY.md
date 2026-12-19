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
  - cross-workspace agent grants (`agent_workspace_grants`). Granting needs owners on both sides, and either side's owner can revoke.
    A grant is an operational permission: the agent names the other workspace on a request (`x-bubble-workspace`) and the hub
    checks the grant every time. **Read** covers that workspace's public channels and messages and its `shared/` notes;
    **edit** also lets it post there and write `shared/` notes. Everything else there is refused (see DECISIONS → engineering choices).
- **Explicit device roles.** These are stored in the new column `nodes.kind`, separate from the old VM-hosting `role`:
  - `server` runs the hub and memory vault. There is one per workspace, and it becomes the home device.
  - `compute` is an always-on box (GPU machine, Mac mini). It is preferred for shared computers.
  - `personal` is someone's own laptop or desktop.
  - `thin` is a light, POS-like device. The hub refuses to place agents, computers or chats on it (409), on every path:
    create, move, spawn (and its own-VM branch), import, shared computers and saved defaults.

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
  import sit under one Advanced row. With the device offline, a saved model still reads as itself ("Sonnet 5.5") and Advanced stays closed.
- **New agent (+ menu):** bubble and name, AI app, Model and a one-line Runs on, then one More options with everything else (look,
  templates, role, effort, instructions, computer, apps, skills, who can ask, teams, bring one in).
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

## Review remediation (2026-12-18)

The independent review ([CODEX_REVIEW.md](CODEX_REVIEW.md)) found three P1 blockers, four P2 issues and four visual issues.
Each one was fixed with behaviour tests:

| Review item | Fix | Commit |
|---|---|---|
| P1-1 shared computer on a member's unshared device | One device rule (`vmHostProblem`) for every VM path, with the caller passed in; the picker disables such devices with "Maya hasn't shared it." | `cc7d11f7` |
| P1-2 thin devices through spawn / import | Spawn checks before making a VM or agent; import checks before and after the device's answer; thin defaults refused or skipped deterministically | `7c570a3c` |
| P1-3 grants did nothing | Per-request grant check with read/edit, `VISITOR_ROUTES`, `shared/`-only memory cap, immediate revocation, agent MCP tools; owner controls on both sides | `a646962f`, `b4c8d32f` (decision S13) |
| P2-1 popup Back after a refresh | Per-tab history map in `sessionStorage`; real-Chrome regression test | `bacb2d54` |
| P2-2 role picker vs hub | One policy (`roleChangeDenial`) used by hub and picker; disabled options say why | `15e9cde4` |
| P2-3 capture isolation | Build, seed, shoot and Chrome run under `env -i` with a disposable HOME, mock keychain, and a self-check | `6cea5d05` |
| P2-4 stale metadata | Skip reasons corrected below; screenshot descriptors generated from the seed | `26d8f5ce`, `e9a0c899` |
| V1 New agent hid AI app and model | Compact New agent sheet: name, AI app, Model, Runs on, one More options | `1c1d2547` (decision S12) |
| V2 duplicated Runs on value | Device named once, computer only when distinct, label on one line | `1c1d2547` |
| V3 offline model read as "Other model…" | Saved model shown by its friendly name; Advanced stays closed | `53caed75` |
| V4 small phone hit areas | 44px tappable boxes on the shared computer controls | `96b8f970` |

## Before / after highlights

All screenshots come from fully isolated throwaway hubs (temp HOME, own data dir, own headless Chrome, never port 4747), seeded
with the same "Meadows Bakery" demo. Desktop is 1440×900 and phone is 390×844 @2×. The after run also seeds Step 1 device roles, two API-made shared computers, a member who owns a device, and two cross-workspace grants (the INDEX header lists the exact fixtures). Capture runs in an empty environment with a disposable HOME and Chrome's mock keychain ([tools/README.md](tools/README.md)). Indexes: [before/INDEX.md](screens/before/INDEX.md), [after/INDEX.md](screens/after/INDEX.md). Reproduce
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
| New agent (+ menu, phone) | ![](screens/before/phone/41-new-agent.png) | ![](screens/after/phone/41-new-agent.png) |
| New shared computer (phone) | n/a (new) | ![](screens/after/phone/64-shared-computer-new.png) |
| Agent → Other workspaces | n/a (new) | ![](screens/after/desktop/47-agent-other-workspaces.png) |

## Test results

Final run on code HEAD `848ad988`, 2026-12-18, in an empty environment with a throwaway HOME. The commits after it change only docs, screenshots and the screenshot index generator.

| Check | Result |
|---|---|
| `npm run typecheck` | Pass (root + web) |
| `npm run build` | Pass. The existing >500 kB chunk advisory remains. |
| `env -i PATH="$PATH" HOME=<temp> ./node_modules/.bin/vitest run --maxWorkers=4` | **363 files passed; 3,298 tests passed; 2 skipped; 0 failed.** Before this remediation pass: 357 files, 3,244 passed, 2 skipped. Baseline (`qa/full-audit`): 345 files, 3,170 passed, 2 skipped. |
| `git diff --check qa/full-audit..HEAD` | Clean |
| Before/after capture | After (`848ad988`): 85 of 85 captured, 0 failed. Before (`fdd5e81b`): 81 captured; `64-shared-computer-new` is not captured on desktop or phone because that screen doesn't exist at that ref (recorded in its INDEX). Phone hit areas and the role picker's options were measured in Chrome at 390x844 by `tools/hit-areas.mjs` → `screens/after/HIT-AREAS.json`: every measured control is at least 44px tall. |

One earlier full run on the same HEAD had 8 timeouts in `connectors.test.ts`, `device-apps.test.ts` and `greeting.test.ts`. Those tests reach real public MCP hosts (example.com, googleapis, Linear, Notion, Sentry) when connectors are made, and the network was slow at the time. This branch changes none of those tests or the hub code they run. The same files passed on `qa/full-audit`, passed on this branch on a re-run, and the full re-run above was green.

The two skips are unchanged opt-in cases:
- `apps/node/test/computers.test.ts:158`, "lists a folder, folders first", runs only where GNU `find` is installed (`it.runIf(gnuFind)`); macOS ships BSD find.
- `apps/node/test/agent-screens.test.ts:91–92`, "two agents on the shared computer at once (live)", runs only with `BUBBLE_LIVE_SCREENS=<image>` and a real VM engine.

Tests added in Step 1:
- **Core:** device kinds, agent summary, role-change policy, a visiting agent's memory access.
- **Hub:** storage migration, device roles and thin enforcement, thin placement on spawn/import/defaults (including a role change
  during import), shared computers (including the device owner's permission and other workspaces), sub-agents, workspaces, and
  cross-workspace grants end to end (allow/deny/revoke for read and edit, wrong workspace, ungranted agent, non-owners, people's
  sessions, and the agent's MCP tools).
- **Web:** back navigation (plus a real-Chrome refresh/close/Back test), device role UI and its disabled reasons, shared computers
  (disabled unauthorized hosts, 44px hit areas), workspace kind, agent AI surface and offline model, the compact New agent sheet,
  grant controls, onboarding copy and the grouped controls.

No existing assertion was weakened. Changed expectations are new fields (`kind`, `effectiveKind`, `appearance` on visiting agents) and
moved or renamed copy, and each one is noted in its commit.

All decision commits were reverted on a scratch branch and typechecked (see DECISIONS.md for the verified sets).

## Safety

- Nothing touched `~/kodi`, `main`, `qa/full-audit` or other worktrees, nor the owner's Bubble data, keychain or running apps.
- Tests and screenshots used throwaway HOME and data directories. The capture tool stops only the processes it started.
- The P0 rule holds: built-in personal host remote control stays disabled (`HOST_CONTROL_REMOVED`, no "screen" role or placement).
  Thin devices add a further hub-side restriction.
- The branch history was tidied once, before any push, so each decision commit builds on its own. No force-push.

## Deferred (Step 2+)

- **Hub-wide vault location.** `vault-location.json` still applies to the primary workspace only. Per-workspace vault folders,
  for example an Obsidian folder per business, are a Step 2 item.
- **Restricted-note marker on Memory home.** The note list carries no access data yet, so it needs a hub field first.
- **Light-mode screenshots** are not in the before/after sets (the capture browser runs in dark mode); the independent review's
  light captures are in `screens/review/`. The light tokens were checked by contrast calculation.
- **Claude Design.** Visual changes were not mocked up in Claude Design first, because this run was autonomous. Every visual
  decision is a separately revertible commit so the owner can review it against the screenshots.
- **Grants, later steps.** A visitor works only from its own runs: a mention in the other workspace doesn't start it, it can't join
  private channels, and it reaches `shared/` notes only. Widening any of that is a later product decision.
- **Live hardware.** Real devices, VMs and models were not exercised. Devices in the screenshots are offline records, and shared
  computers are stopped records written through the API (plus one written straight into the throwaway database). No VM was booted.
