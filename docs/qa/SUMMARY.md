# Overnight QA result

2026-12-17 · `qa/full-audit` · baseline `31fbf5b2` (0.1.16). Review: [PR #252](https://github.com/eireijie/bubble-ai/pull/252), targeting `main`. No main push/merge or force-push.

All 17 original report entries are fixed or implemented in the reproduced scope. Four additional issues found during continuation are also fixed: queued vault work during shutdown, step scroll position, switching AI with stale execution/model settings, and member-only controls shown to guests. [BUG_REPORT.md](BUG_REPORT.md) contains status/evidence; real owner OAuth history remains unverified.

The security fixes remove built-in personal host screen/input/VNC/PTY authority, encrypt provider connections and migrate legacy rows, bind VM/terminal tickets to their login and disconnect revoked viewers. Harness profiles/sign-in completion are durable and bounded rejection cooldowns allow fresh probes. Existing user records and notes remain intact.

Memory now retrieves generic personal notes without bypassing per-note ACLs, preserves automatic-memory queue/pass/save state and budget deferrals across restart, and refuses launched ACP tasks that reject Bubble tools. Prompts distinguish virtual vault paths from local files. Shutdown drains queued Git work. New notes disclose effective sharing before Create.

Product decisions are implemented as separate `decision:` commits, awaiting Yug’s review:

1. Simple defaults to name → verified AI → chat; Advanced edits the same configuration with skippable harness/model/device/desktop/memory/1Password/mod/permission controls. Back/refresh work; Skip preserves settings and starts no inference.
2. Community mods have versioned inspectable source packages, a bounded QuickJS WASM runtime, explicit memory grants/agent assignments, retained state, workspace publication and source download. All harnesses can use assigned mods through MCP.
3. Explore exposes capabilities without filling the sidebar; readiness uses Not set up/Offline/Ready/Working.
4. Private group chat takes a name, agents and a default responder; workflows remain optional.
5. AI/Knowledge/Memory, execution devices/private desktops and backup/export boundaries use clearer labels. Routine next-run/timezone and execution status are visible.
6. Memory opens on recent remembered work and plain search, with files/graph/history available on demand.

[DECISIONS.md](DECISIONS.md) explains alternatives, hashes and reversions. [ONBOARDING_DESIGN.md](ONBOARDING_DESIGN.md) includes primary-source competitor research and both flows. [CONCEPT_PROPOSAL.md](CONCEPT_PROPOSAL.md) defines the core model with a diagram.

The actual free OpenCode test wrote and verified a local file, saved/read a synthetic preference, and a fresh agent recalled it after hub restart. A normal preference chat also called `memory_remember` without an explicit save request. These are real tool traces; live cross-provider inference and perfect automatic extraction are not claimed. [Live traces](RETEST_LIVE_MEMORY.json), [ordinary preference](RETEST_UNPROMPTED_MEMORY.json).

Validation: **345 test files passed, 3,170 tests passed, two existing environment-gated skips**; typecheck, production build, diff whitespace and changed desktop syntax checks pass. All seven formerly failing Chrome login-fill cases now pass. Native About shows Bubble 0.1.16. The retest covers 71 declared routes and their controls, both onboarding modes, new mod/skill/note/group actions and real 390px/880px layouts. [RETEST.md](RETEST.md), [screens](screens/retest/INDEX.md), [TEST_RESULTS.md](TEST_RESULTS.md).

Remaining limits are integration/product extensions, not relabeled passes: real OAuth/keychain recovery, physical phone/native push, microphone/OS grants, 1Password accounts, cloud provisioning and live VM screens were not used. Public signed mod distribution, coordinated downloadable full-system backup/restore and automated external-RD agent operation remain unimplemented. Current RD is a manual handoff to the user’s separately authenticated app; partial exports are labeled honestly.

All app/test execution stayed in disposable profiles, with no owner data/credentials/keychain, other worktree, paid service or outside message used. Only the QA branch is published. The QA browser task was closed and only the identified temporary hub/node/Electron processes were stopped; synthetic fixtures remain outside owner profiles for reproducibility.
