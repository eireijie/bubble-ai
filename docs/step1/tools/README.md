# Step 1 screenshot tool

Reproducible, isolated before/after screenshots of the Bubble web app.

    docs/step1/tools/capture.sh <git-ref> <before|after>

BEFORE is `fdd5e81b`; AFTER is the branch HEAD. Output goes to `docs/step1/screens/<label>/{desktop,phone}/NN-name.png` plus `INDEX.md`.

## Isolation contract

Nothing from the invoking shell's environment, home directory, keychain or browser profile is used.

- Every stage that builds or drives the app (`npm ci`, `npm run build`, port probing, `curl` health checks, `shoot.mjs`, and Chrome) runs under `env -i` and receives exactly: `PATH` (copied, so node and Chrome can be found), `LANG=en_US.UTF-8`, `HOME=<tmp>/home`, `TMPDIR=<tmp>/tmp` and `npm_config_cache=<tmp>/npm-cache`. `<tmp>` is the run's own `mktemp -d` directory. macOS also adds `__CF_USER_TEXT_ENCODING` to every process by itself; it is allowed and holds no secret.
- The npm cache is disposable and empty at the start (`npm ci --prefer-offline` falls back to the network). The real `~/.npm` is never read or written.
- The three hubs and the seed script get their own `env -i` environment: `PATH`, `LANG`, `TMPDIR=<tmp>/tmp`, a per-hub `HOME=<tmp>/hub<X>/home`, plus the hub's own settings (`BUBBLE_DATA_DIR`, `BUBBLE_DISCOVER=0`, `BUBBLE_SIGNIN_RELAY=off`, `PORT`, `HOST=127.0.0.1`). Hubs listen on 127.0.0.1 only, on ports from 4871 up, never 4747.
- Chrome is spawned with an explicit `{ PATH, HOME, TMPDIR, LANG }` (not `process.env`), a separate `--user-data-dir=<tmp>/chrome`, and on macOS `--use-mock-keychain --password-store=basic` (the same flags `apps/node/test/fill-login.test.ts` uses), so it cannot reach the login keychain or saved passwords. Other flags: `--headless=new --no-first-run --no-default-browser-check --disable-gpu --hide-scrollbars --mute-audio` and remote debugging on a spare local port.
- Self-check: before the build, before seeding and before shooting, `node lib.mjs --env-check <tmp>` runs under the same environment and fails (naming variables only, never values) if `HOME` or `TMPDIR` is not inside `<tmp>` or if any variable is outside the allowlist. `shoot.mjs` repeats the check on itself, and `launchChrome` checks the Chrome environment before spawning.
- Still shared with the real machine: the git object store (`git archive <ref>` reads committed files only, no checkout; git itself runs with the caller's environment), the Chrome and Node binaries, the network for `npm ci` (public registry only; no credentials are sent), and the loopback interface.
- Output is written to `docs/step1/screens/<label>/`, or to `$OUT_DIR/<label>/` if `OUT_DIR` (absolute path) is set. Only that `<label>` folder is replaced.

`capture.sh --check-env <ref> <label>` creates the temp dir and runs only the self-check, prints the variable names, and exits (no build, no hubs, no Chrome). Labels are `before`, `after` or `scratch-<name>`.

## What it does

Exports the ref with `git archive` into a temp dir, runs `npm ci` and `npm run build` there, starts three throwaway hubs on spare ports (never 4747; from 4871 up) with an empty environment, a temp HOME and `BUBBLE_DATA_DIR`, `BUBBLE_DISCOVER=0`, `BUBBLE_SIGNIN_RELAY=off`: A (fresh, desktop onboarding), P (fresh, phone onboarding), B (seeded, in-app screens). Then `seed.mjs` seeds B, and `shoot.mjs` drives its own headless Chrome (separate profile, CDP over Node's global WebSocket, no npm deps). Only the processes it started are stopped. The temp dir is removed on success and kept (path printed) on failure.

- `seed.mjs`: Meadows Bakery demo via the HTTP API: the owner account (Maya), 2 workspaces, 6 vault notes, 3 agents on claude-code/codex/hermes, a channel and a DM with agent-authored messages (via agent tokens), and, only on refs that have Step 1, 2 more device records with roles (Kitchen Mac mini = compute, Front counter tablet = thin; the MacBook Air = personal) and 2 shared computers created through the API. A member (Sam Baker, via an owner invite link) signs up and creates a device record ("Sam's laptop"). Written directly into the throwaway SQLite file: what each device reports it can do (capabilities), and one older stopped VM record ("Shared bakery desktop") used by Fern. Everything is a record: devices are offline, shared computers are stopped, agents never run. There is no live hardware, VM or model validation. The exact list for a run is printed as the seed's last line and written into that run's INDEX.md.
- `shoot.mjs`: the single `SHOTS` array is the shot list; edit it once and both runs stay aligned. Failures are recorded in INDEX.md, not skipped silently. A shot's `desc` may be a function of the label (BEFORE and AFTER can describe different screens). Clicks use `p.clickAny([...])` with alternative texts or `aria:` labels, so a renamed button fails one shot instead of the run. `as: "member"` opens a shot signed in as Sam. Review shots: 41/42 New agent and its More options, 44 Agent AI settings (device offline), 64 New shared computer sheet, 65/66 a member-owned device page (as the member, as the owner), 67 Back + refresh sequence.
- Needs: Node 22, Google Chrome at the default macOS path (override with `CHROME_BIN`), network for `npm ci` (the npm cache is a fresh one per run, so installs take longer).
- A run takes about 2.5 to 3 minutes.
- Not stable between runs: clock text (message times, "last seen"), and random names in the New agent sheet (Math.random is seeded but call order varies by viewport).
- The AFTER run needs the same ref syntax with the branch HEAD committed (it archives a commit, so uncommitted edits are not captured). If AFTER changes route names or labels, update the click texts in `SHOTS`.
