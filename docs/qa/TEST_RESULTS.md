# QA verification results

2026-12-17, `qa/full-audit`, baseline `31fbf5b2`. The continuation supersedes the baseline Chrome-test exclusion. Tests and app fixtures used disposable HOME/data/profile directories and synthetic credentials. No paid model account, owner keychain or owner Bubble data was used.

| Check | Final result |
|---|---|
| `npm run typecheck` | Pass: root and web TypeScript |
| `npm run build` | Pass: web TypeScript + Vite production build; existing bundle-size advisory remains |
| `env -i PATH="$PATH" HOME=<new-temp-dir> ./node_modules/.bin/vitest run --maxWorkers=4` | **345 files passed; 3,170 tests passed; 2 existing opt-in integration skips** |
| `git diff --check` | Pass |
| Changed desktop CommonJS syntax (`node --check`) | Pass: main, updater and shared version helper |
| Lint | No lint script is configured; no lint command was invented or reported as run |
| Fresh isolated app UI | Native local install, Simple and Advanced paths; 71 declared routes/control inventories; 114 retest screenshots, including actual 390px and 880px assertions |
| Real free-model loop | File write/read, vault save/read, fresh-agent recall after restart and ordinary preference saved without an explicit save request; all recorded runs completed `done` |

The two skips are the existing live shared-computer/screens case requiring an opt-in VM environment and the GNU-find-specific folder-list case on macOS. They were not converted into passes. All seven Chrome login-fill integration tests now pass with GPU disabled, mock keychain and basic password storage in their isolated profile.

Machine-readable final check record: [RETEST_CHECKS.json](RETEST_CHECKS.json).

## Focused regression evidence

- Secrets at rest: encrypted new/imported/renewed provider connections, legacy sealing and wrong-key failure.
- Login-bound VM/terminal tickets, revoked pending tickets and active viewer disconnection; personal host-control denials remain covered.
- Generic personal-note recall and restricted structured-note exclusion; exact injected-path tracking.
- Automatic-memory reconstruction/restart, save markers, active pass context and retained budget holds.
- ACP MCP rejection stops before task execution; explicit virtual vault paths in native/external instructions.
- Harness rejection cooldown/profile/sign-in completion without owner OAuth/keychain access.
- Verified greeting versus static fallback, retry after failure, changed model/route, Simple introduction cap, inference-free skip and existing-agent AI switch: focused suites pass.
- Community mod runtime bounds, no host globals, ACL/grant/assignment/revocation, owner-only lifecycle, versions and state surviving real hub restart.
- Routines expose actual queued/done/failed states and visible next-run/timezone.
- Vault shutdown waits for queued work before closing, reopens the committed note and leaves no post-close `.git` writer.
- Guest navigation, voice SSR/capability checks, memory UI, skill removal and Marketplace layout regressions pass.

Each fix/decision was checked with typecheck and relevant existing or targeted tests before committing. Full-suite reruns caught stale label assertions, a server-rendering voice check, a real vault shutdown race and incomplete desktop version reporting; those were corrected and rerun. A phone walkthrough then caught retained scroll position, and source review caught AI selection retaining a previous runtime/model. The final suite includes their regressions where applicable.

## Evidence limits

The baseline suite had seven Chrome timeout failures and an earlier full run had an intermittent vault cleanup race; neither is silently excluded from this result. Their causes were fixed. Browser screenshot capture had compositor stalls at phone width; DOM checks remained responsive and the isolated Electron renderer supplied the Memory screenshot. Screenshot CDP overrides are session-scoped; final responsive files assert actual innerWidth in the same session.

This does not validate physical iOS/Android apps, APNs/FCM, real cloud billing/provisioning, real provider OAuth/keychain history, 1Password service accounts, microphones/OS permissions or a live VM engine. Those require disposable external integrations and remain clearly unverified. See [RETEST.md](RETEST.md), [COVERAGE.md](COVERAGE.md) and the route/control inventory.
