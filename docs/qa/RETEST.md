# Continuation retest

2026-12-17, disposable installations on `qa/full-audit`. This continues the baseline audit; it does not reuse the owner’s Bubble profile. [Bug status](BUG_REPORT.md), [product decisions](DECISIONS.md), [onboarding design/research](ONBOARDING_DESIGN.md), [core concept](CONCEPT_PROPOSAL.md).

## Isolation and method

All app/test state used temporary HOME, hub, node, downloads and Electron user-data directories. Native enrollment/desk buddy/updates/protocol registration were disabled. The native QA launcher bypassed service migration/discovery of existing processes; it ran the real app/UI and its own loopback hub. Test Chrome used software rendering, a mock keychain and its own profile. No owner credentials, keychain, data, other worktree or running app was changed. No paid inference, cloud provisioning, real phone pairing or outside message was used.

The official temporary OpenCode installation used only `opencode/mimo-v2.6-flash-free`, with an empty credential environment and a fixed one-model registry. Its test device exposed no host screen, shared files, full access or live-session takeover. It could create files in its own agent working directory and call authenticated Bubble tools. Synthetic local chat messages are test data, not messages to outside people.

The fresh native path was walked from local/cloud choice through account, named agent, Simple AI and chat; reopened Advanced was walked through AI, workspace, controls, settings return and introduction. A second clean web profile exercised both modes, refresh, Back, mode switching and real free-model tasks. Screenshots are chronological evidence; selected new-step captures were refreshed after fixes. [Complete screenshot index](screens/retest/INDEX.md).

## Changed-control walkthrough

| Screen / action | Result and evidence |
|---|---|
| Native start: local/cloud choice, cloud providers/token page, Back | Local leads; cloud explicitly optional. Provider screens opened without signing in or submitting a token. Returned to local; disabled execution-device enrollment for safety. [Start](screens/retest/12-native-start.png), [cloud](screens/retest/14-native-cloud-connect.png). |
| Local account: name/email/password, Continue | Synthetic account created; local identity/recovery copy shown. [Account](screens/retest/18-native-local-account.png). No recovery email is implied. |
| Simple name/color/mode/Continue | Named colors and Simple default. Same agent survives Back/refresh/mode switch. [Agent](screens/retest/02-simple-agent.png), [native](screens/retest/19-native-simple-agent.png). |
| Simple AI: primary choices, More, device escape, Explore | Primary familiar accounts, full choices behind More, honest readiness escape. Unavailable real account/device operations deliberately excluded. [AI](screens/retest/03-simple-ai.png), [native AI](screens/retest/21-native-simple-ai.png). |
| Existing AI / skip | Verify current preserves model/account/device. Skip preserves those fields and run count, and requests no inference. [API/UI comparison](RETEST_SKIP.json). Explicitly choosing a different harness/device clears incompatible model/effort and targets the chosen runtime; regression test passes. |
| Simple Back and refresh | AI → Name preserves name/look; refreshing resumes the incomplete step. [Native Back](screens/retest/22-native-back-keeps-name.png). Account creation is durable; Back does not delete the account. |
| First chat / no AI | Labeled welcome, distinct Not set up status and direct repair actions. No mandatory tour/network/OS permissions. [First chat](screens/retest/23-native-first-chat.png). |
| Advanced AI | All supported engines, model/options editor and external-agent connection entry. Real authentication/install excluded. [AI](screens/retest/05-advanced-ai.png), [phone](screens/retest/35-phone-advanced-ai.png). |
| Advanced workspace | Private shared desktop prerequisite and chat/files alternative; choose-device editor and Keep current escape. Dedicated VM creation was excluded because no test engine was provisioned. [Workspace](screens/retest/06-advanced-workspace.png). |
| Advanced controls / return | AI, device, desktop, memory/access, 1Password, skills/apps/mods, approval and external-RD routes rendered; memory settings opened/closed; Continue then Back returned to controls. [Controls](screens/retest/07-advanced-controls.png), [return](screens/retest/27-back-after-settings.png). |
| Advanced introduction / skip | Goals/style/about preview, refresh persistence, Back and Skip exercised. Skip opens existing chat without sending introduction. [Introduction](screens/retest/08-advanced-introduction.png). |
| Long-step navigation | At 390px, scrolled controls to Continue; Introduction opens at scroll position 0 with heading visible. Back also resets to the previous step’s start. [Top](screens/retest/39-phone-introduction.png), [bottom](screens/retest/40-phone-introduction-bottom.png). |
| Community mods | Starter review, agent assignment, install, Open, action, publish to workspace, source download, reload, in-app uninstall, import and reinstall all completed. Counter state remained 1. Installed source is workspace-visible; Publish adds it to the registry rather than changing source privacy. Export contains package source/metadata, no saved state or credentials. [Review](screens/retest/09-mod-permission-review.png), [runtime](screens/retest/10-mod-running.png). |
| Mod grants and isolation | Integration tests exercise undeclared/ungranted access, note ACLs, agent assignment/revocation, owner-only install/publish, version checks, retained state and actual hub restart. Sandbox tests deny Node/browser/network globals and interrupt loops/allocation/output abuse. No real third-party code or credentials used. |
| New chat → Chat together | Two agents, name, default responder and Create completed; private group appeared with both avatars and composer. No workflow required. Integration tests check default/mentioned routing and guest exclusion. [Group](screens/retest/20-group-create.png). |
| Memory home/search/new note | Recent remembered facts, plain full-vault search, file-tools escape and note creation work. Create waits for effective access; dialog showed “you, all agents” before save. [Memory](screens/retest/25-memory-home.png), [search](screens/retest/29-memory-search.png), [access](screens/retest/26-note-sharing-before-create.png). |
| Voice on native desktop | Call with no available listener shows setup/dismiss inline; dictation absent. No microphone request or paid transcription. [Guidance](screens/retest/24-native-voice-guidance.png). |
| Native About | Restarted QA Electron; actual About displays Bubble 0.1.16, matching desktop info/updater status. [Version](screens/retest/28-native-about-version.png). |
| Routine status | Queued, successful and failed runs tested against actual hub/node protocol; next-run/timezone/status now visible. No outside routine or owner device was invoked. |
| Skills/marketplace/loading | Skill removal now uses an in-app confirmation; long descriptions are bounded. Release-note and memory loading/error paths have explicit outcomes. A fresh disposable skill was imported from a local file, previewed and installed; its new in-app removal confirmation was then exercised and the list returned to No skills yet. [Removal](screens/retest/42-skill-remove-confirm.png). |
| Guest controls | Restricted Explore entries and group creation are hidden; server-side mod/channel authorization remains independently enforced. Guest navigation, computer, mod and channel regression suites pass. |

## Actual model and memory behavior

[Live trace](RETEST_LIVE_MEMORY.json): Piper QA created `qa-check.txt` containing exactly `blue paper boats`, read it, called the vault’s memory instructions/save/read tools and completed `done`. After a hub restart, Moss Fresh QA had no original conversation and searched/read the saved preference, replying **“Blue paper boats.”** Both are real free-model runs, not mocked inference.

[Ordinary-chat trace](RETEST_UNPROMPTED_MEMORY.json): “I prefer quiet libraries to cafés when I work” plus a request for encouragement included no memory-save instruction. Moss called `memory_remember`; the next vault search returned the attributed preference. The trace also includes a completed background memory pass from earlier work. This proves those observed saves and recall, not perfect extraction from every conversation or live parity across different paid providers. Claude/Codex/ACP shared routing and memory authorization use synthetic adapters in the regression suite.

Durable automatic-memory pending/pass/save state, restart reconstruction and budget deferral have dedicated regressions. The final suite also caught a real shutdown race: queued Git work outlived index closure. The fix stops watchers and drains commits/syncs before closing; a dedicated blocked-queue/reopen test verifies the committed note survives.

## Route and responsive coverage

[RETEST_ROUTES.json](RETEST_ROUTES.json) inventories **71 main, settings, agent and marketplace routes**, their rendered text, visible control labels/disabled states/links and screenshots. It covers all 22 declared settings pages, all 28 agent tabs/aliases and all eight marketplace sections. No recorded route error, React crash message or document-level horizontal overflow was found. Optional-feature redirects are expected, not a successful integration claim.

Phone layout checks use **390×844 CSS pixels**, with actual innerWidth assertions recorded in [RETEST_PHONE.json](RETEST_PHONE.json). New onboarding steps, chat, memory and mods were captured; small-screen controls wrap and remain scrollable. [Memory](screens/retest/30-phone-memory.png), [mods](screens/retest/31-phone-mods.png), [minimum 880×520 mods](screens/retest/41-minimum-mods.png). The previous pass additionally exercised themes, text sizes, clock formats, notification switches, pairing QR/cancel, skills, notes, routines and built-in feature install/remove in disposable state.

Screenshot instrumentation needed two corrections: CDP viewport overrides are session-scoped, so every capture now sets/asserts its CSS size in the same session; early animated-step screenshots were replaced after animation completion. The browser compositor stalled on Memory capture even though DOM/search were responsive. One retry failed; the real isolated Electron renderer supplied that phone screenshot. These are capture limitations, not evidence that a phone app was tested.

## Checks and remaining limits

Final typecheck, production web build, full Vitest suite, `git diff --check` and changed desktop JavaScript syntax checks are recorded in [TEST_RESULTS.md](TEST_RESULTS.md). There is no configured lint script. The two suite skips are existing opt-in live VM/shared-screen checks; no Docker/Apple-container instance was provisioned.

“Full walkthrough” here means every declared screen was visited and its control inventory captured, with the changed/safe local actions exercised as listed. It does **not** mean every externally consequential button was pressed. Real OAuth/keychain recovery, 1Password accounts, microphones/OS permissions, provider billing/provisioning, external RD login/control, physical phone/native push and real VM screens require disposable integration environments and remain unverified. Owner credentials/data and real services were intentionally excluded, not marked passed. A coordinated downloadable full-system backup/restore, public signed mod registry and automated external-RD agent operation remain explicitly unimplemented product extensions.
