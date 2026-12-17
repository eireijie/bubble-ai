# Verification results

Environment: macOS ARM64, Node 22.23.2, isolated HOME and Bubble data. Baseline commit `31fbf5b2`.

| Check | Result |
|---|---|
| `npm ci` | Passed; npm reports 26 advisories (1 low, 17 moderate, 6 high, 2 critical); no automatic dependency mutation performed |
| `npm run build` | Passed; Vite warns about a >500 kB main bundle (about 1.12 MB before gzip) |
| `npm run typecheck` | Passed |
| `npm test` | 337/338 files passed; 3,139 passed / 7 failed / 2 skipped tests; 235 seconds |
| Baseline failures | Seven timeouts in `apps/node/test/fill-login.test.ts` (real Chrome/CDP login filling); no changed application code at the time |
| Native fresh profile | Built source renderer and Electron; account/agent/chat/note creation and persistence exercised in temporary directories |
| Responsive samples | 880×520 and 390×844; no document-level horizontal overflow on sampled chat/profile/memory/marketplace/agent-settings routes |

Fix-specific commands, results and remaining limitations are appended below.

## Personal-device control removal

- `npm run build`, `npm run typecheck`, native CJS syntax checks and `git diff --check`: passed.
- 11 focused files / **132 tests passed**: host-control refusal, dedicated VM computers/terminals, device-file approvals, placement, desktop permissions/menus and web sheets/onboarding.
- Safe reproduction rerun: **410** for every authenticated owner host-control entry exercised; no control requests dispatched. See [SECURITY_RETEST.json](SECURITY_RETEST.json).
- Native desktop restarted against the rebuilt worktree: device sheet has no Watch, Take over, screen switches or screen role. Only a user-configured external-app handoff is offered when that optional feature is added.
- Broader suite also found a preexisting flaky Orgo assertion: its two-character fake password `pw` could randomly occur in a cryptographic viewer ticket. The fixture now uses a distinctive synthetic password; it still checks that the password is absent. No application-secret handling was relaxed.

A complete final suite after all fixes is recorded below; baseline Chrome integration failures are tracked separately, never silently suppressed as passes.

## Harness sign-in durability

- Typecheck passed; **10 focused files / 129 tests passed**, including provider connections, account assignment, login workers, onboarding, settings, shelf discovery and profile overrides.
- Six new profile tests include a real subprocess restart with no original profile environment variables, unchanged synthetic credentials, implicit default preservation and safe metadata handling.
- Three node completion tests cover success without UI polling, failed login, and isolation from another account's rejected login.
- Original directory-drift reproduction now passes for Claude, Codex and Hermes: [HARNESS_RETEST.json](HARNESS_RETEST.json). Missed UI completion cleanup is reproduced and repaired with synthetic workers: [HARNESS_COMPLETION_EVIDENCE.json](HARNESS_COMPLETION_EVIDENCE.json).
- Actual OAuth/keychain credentials were not accessed; the owner's exact symptom still requires an authorized disposable-account follow-up.
