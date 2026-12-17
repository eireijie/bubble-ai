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
