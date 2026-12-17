# Full QA audit summary

2026-12-17 · `qa/full-audit` · baseline `origin/main` at `31fbf5b2` (0.1.16).

Review: [PR #252](https://github.com/eireijie/bubble-ai/pull/252), targeting `main`. All work is on the QA branch; no merge or main push was performed. The two isolated audit desktop instances and artifact server were stopped after verification; temporary synthetic fixtures remain outside owner profiles for reproducibility.

Bubble has substantial working infrastructure: durable bot identities/chats, a central Markdown vault, multiple harness adapters, dedicated shared-VM displays, skills, routines, MCP, tasks and native clients. It does not yet meet the supplied Grok Bot benchmark for an easy conversational first run, dependable automatic memory or a user-published Mods ecosystem. This branch fixes the requested personal-device control boundary, two reproduced harness sign-in durability defects, and first-chat setup recovery.

## Top 10 issues

| Rank | Issue | Status and next action |
|---|---|---|
| 1 | **P0 QA-001:** a device-owner Bubble login could control the owner's OS through built-in screen/input/VNC/PTY paths without external RD login | **Fixed.** Hub and node deny legacy/core personal control, including old clients/tickets/caches and native takeover. Screen placement, auto-enable and OS permission/menu paths removed. Dedicated VM desktops retained. External RD is only an optional manual link to the user's own app/authentication. |
| 2 | **P0 QA-002:** sign-in profile drift across launches and successful login completion missed when the UI stopped polling | **Fixed reproduced causes.** Explicit Claude/Codex/Hermes profile selection persists; successful completion clears the correct account's rejection immediately. Synthetic subprocess restart and completion tests pass. The owner's exact OAuth/keychain history remains unverified. |
| 3 | **P1 QA-003:** a friendly first chat appeared ready while requests only queued, with no direct repair action | **Fixed.** Setup banner offers connection/device recovery before optional phone/app/tour prompts, preserves queued messages, and fits 390px. A second fresh profile and first-send re-test passed. |
| 4 | **P1 QA-004:** arbitrary personal notes can be omitted from relevant memory context | **Open.** Retrieval marks an entire person folder as already injected although only standard profile files were included. Track exact injected paths and regress generic-note recall. |
| 5 | **P1 QA-005:** delayed automatic-memory work is lost on hub restart | **Open.** Persist pending work and daily budgets; resume safely and expose skipped/deferred outcomes. Real prompted memory writes work, but reliable unprompted capture is unproven. |
| 6 | **P1 QA-007:** publish/download Mods is absent | **Missing.** Current additions are hardcoded feature flags, Markdown skills and MCP connectors. Define a versioned package/capability contract, install/uninstall, registry and sandbox before promising a mod ecosystem. |
| 7 | **P1 QA-009:** provider model-connection secrets are raw database JSON | **Open, source confirmed.** Use consistent protected storage and define backup/key recovery. Owner filesystem access remains a powerful boundary; native harnesses/stdio connectors are executable code. |
| 8 | **P1 QA-010:** dedicated-VM viewer tickets survive revocation of the issuing Bubble session until expiry | **Open for VMs.** Bind tickets/sockets to issuing sessions and revoke them. Host path is closed by QA-001. |
| 9 | **P1 QA-006:** an ACP harness can fall back to running without Bubble MCP tools | **Open.** Expose unavailable memory/tool capabilities and guide repair. Do not imply central-memory parity for such a session. Live cross-provider behavior needs disposable provider accounts. |
| 10 | First-run complexity and ambiguous device/computer/harness/account concepts | **Partly improved; product work remains.** Move infrastructure behind a short conversation, name execution hosts separately from agent desktops, expose active credential scope, and test real mobile/push. Source About also displays Electron's version (QA-008). |

No unauthenticated or other-member takeover of all devices was demonstrated. Direct unauthenticated control returned 401; another member's personal-screen access returned 404. The confirmed P0 was core authority granted to the device-owner Bubble session without separate RD authentication. [Security matrix and evidence](SECURITY_AUDIT.md).

## What was fixed and how it was checked

- `ec677940`, `475a1111`: deny personal screen/input/shell control at API, WebSocket/ticket, agent-tool and node layers; remove core UI/setup/CLI paths. Fake-node re-test returns **410** across exercised owner control paths, with **zero control requests dispatched**. Dedicated VM/file-approval regressions pass. Legacy data and external services were preserved.
- `b1d21470`: stable explicit harness profiles and account-scoped login completion cleanup. Six new profile tests include a new process without original profile environment variables; three node tests cover completion without UI polling and failed/other-account isolation. No real credential was read or migrated.
- `757cc934`: actionable first-chat setup and responsive banner. Seven new component cases plus existing chat/readiness/onboarding suites; native fresh-profile and recovery navigation re-tests. Native device enrollment was left off to avoid probing real provider/keychain state.
- `8abb4aef`: a final text-only follow-up removes obsolete `device_run` recommendations from tool/file-error instructions.

Build and typecheck pass. The final broad run excluding the unchanged baseline Chrome integration failure passes **342 files / 3,146 tests**, with **2 skips**. The unrestricted baseline `npm test` had **7 failures**, all real-Chrome login-fill timeouts; those were explicitly excluded, not relabeled as passes. Focused tests cover the final instruction cleanup. [Exact checks and limitations](TEST_RESULTS.md).

## Real core loop and memory result

Using an official temporary OpenCode install, an empty credential environment and explicitly selected **free** `opencode/mimo-v2.6-flash-free`, Piper QA built a dependency-free blue paper-boat page with a day/night toggle and saved/read a synthetic preference using Bubble's central memory tools. The initial attempt was canceled at the four-minute QA limit after building the artifact; a follow-up completed verification and returned the path. Tool output confirms inline JavaScript syntax passed.

After hub/node restart, **Moss Fresh QA**, a new agent/native session with no prior chat history, searched and read Piper's attributed vault note and recalled the preference. Both final runs completed `done`. This is actual model use of shared durable memory, not only prompt fixtures. The write was requested explicitly; automatic fact extraction and live recall across different providers remain unproven. Claude↔Codex messaging passed through real hub/node/MCP routing using synthetic adapters.

[Core-loop account](CORE_LOOP_AUDIT.md) · [completed run/read trace](CORE_FIXED_EVIDENCE.json) · [generated page](artifacts/paper-boat.html) · [day](screens/57-live-built-paper-boat.png) / [night](screens/58-live-built-paper-boat-night.png).

## Coverage and untested areas

Two isolated native desktop profiles, all declared web settings routes, all 28 agent tabs/aliases, Marketplace sections, main pages and extra sheets were visited. **163 screenshots** include normal, light/dark, minimum-window and phone-width states. Controls were exercised where safe; the ledger distinguishes rendered inventory, activated controls, source-only evidence and excluded integrations. This is broad reachable-state coverage, not a claim that every conditional/provider/OS action was completed.

Not tested with real integration credentials/hardware: owner Claude/Codex/Hermes OAuth/keychain restart, live cross-provider conversations, dedicated VM installation/screens, cloud provisioning, third-party connector/password-vault login, external RD authentication, packaged OS installers/updates/removal, physical iOS/Android/push/camera/audio, or real OS permission changes. These need disposable authorized accounts/devices; none were borrowed from the owner. Native synchronous skill-removal confirmation blocked automation, so removal was verified through the API. Seven Chrome-backed tests could not complete in the baseline environment. No money was spent, external messages sent, or owner's running apps/data/config modified.

## Recommended next steps

1. Review and merge the focused fixes after disposable-account Claude/Codex/Hermes restart verification. Recheck source and packaged desktop launches, host versus VM credential scopes, UI closed during OAuth, and rejection followed by external re-login.
2. Fix QA-004/005/006 before marketing dependable shared memory. Require a behavioral gate covering spontaneous fact capture, restart, fresh-agent retrieval and another real harness, with tool traces and ACL checks.
3. Close VM ticket/session revocation and provider-secret storage gaps. Define file/connector/native-harness trust separately from the removed personal RD feature.
4. Choose a conversational safe-default setup and a clear device/agent-desktop vocabulary. Keep optional network/mobile/provider complexity contextual.
5. Specify the actual Mods system, then prove a user can publish, install, grant permissions, update, revoke and uninstall a small mod safely.
6. Establish disposable VM/mobile/provider CI environments and repair the Chrome login-fill test environment; validate notifications and task completion on real phones.

## Reports

[UX audit](UX_AUDIT.md) · [coverage ledger](COVERAGE.md) · [screenshots](screens/INDEX.md) · [feature inventory](FEATURE_INVENTORY.md) · [bug report](BUG_REPORT.md) · [architecture](ARCHITECTURE_AS_BUILT.md) · [security](SECURITY_AUDIT.md) · [sign-in](HARNESS_SIGNIN_AUDIT.md) · [memory](MEMORY_AUDIT.md) · [Mods](MODS_AUDIT.md) · [tests](TEST_RESULTS.md).
