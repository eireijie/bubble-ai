# Step 1 screenshot tool

Reproducible, isolated before/after screenshots of the Bubble web app.

    docs/step1/tools/capture.sh <git-ref> <before|after>

BEFORE is `fdd5e81b`; AFTER is the branch HEAD. Output goes to `docs/step1/screens/<label>/{desktop,phone}/NN-name.png` plus `INDEX.md`.

What it does: exports the ref with `git archive` into a temp dir, runs `npm ci` and `npm run build` there, starts three throwaway hubs on spare ports (never 4747; from 4871 up) with an empty environment, a temp HOME and `BUBBLE_DATA_DIR`, `BUBBLE_DISCOVER=0`, `BUBBLE_SIGNIN_RELAY=off`: A (fresh, desktop onboarding), P (fresh, phone onboarding), B (seeded, in-app screens). Then `seed.mjs` seeds B, and `shoot.mjs` drives its own headless Chrome (separate profile, CDP over Node's global WebSocket, no npm deps). Only the processes it started are stopped. The temp dir is removed on success and kept (path printed) on failure.

- `seed.mjs`: Meadows Bakery demo via the HTTP API (account, 2 workspaces, 6 vault notes, 2 offline devices, 3 agents on claude-code/codex/hermes, a channel and a DM with agent-authored messages via agent tokens). Only device capabilities and the stopped shared-computer record are written into the throwaway SQLite file, because they need a real device.
- `shoot.mjs`: the single `SHOTS` array is the shot list; edit it once and both runs stay aligned. Failures are recorded in INDEX.md, not skipped silently.
- Needs: Node 22, Google Chrome at the default macOS path (override with `CHROME_BIN`), network for `npm ci` (or a warm npm cache).
- A run takes about 2.5 to 3 minutes.
- Not stable between runs: clock text (message times, "last seen"), and random names in the New agent sheet (Math.random is seeded but call order varies by viewport).
- The AFTER run needs the same ref syntax with the branch HEAD committed (it archives a commit, so uncommitted edits are not captured). If AFTER changes route names or labels, update the click texts in `SHOTS`.
