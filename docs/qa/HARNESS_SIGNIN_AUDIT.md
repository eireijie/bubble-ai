# Harness sign-in durability investigation

Baseline `31fbf5b2`. No real Claude/Codex/Hermes sign-in or keychain content was read or modified. Tests use synthetic credential files and separate temporary directories.

## Reproduced root cause: default profile path is not stable

`HarnessAccounts.dir(harness, "default")` recomputes the default directory from the **current process environment** each time. `HarnessAccounts.env(..., "default")` returns `{}`. `harness-accounts.json` remembers extra accounts and agent→account IDs, but never the default profile location. The desktop retrieves only PATH from the login shell; it does not persist `CLAUDE_CONFIG_DIR`, `CODEX_HOME` or `HERMES_HOME` across app launches.

A terminal-launched Bubble can therefore sign into a custom profile, while a subsequent launch without that environment variable silently selects another profile. On macOS, a Claude config-directory change can also change which keychain-backed profile Claude itself uses. The login need not be deleted: Bubble simply looks/runs somewhere else.

Safe reproduction ([HARNESS_BASELINE.json](HARNESS_BASELINE.json)):

1. Create a synthetic credential in a custom directory under a temp folder.
2. Set `CLAUDE_CONFIG_DIR` / `CODEX_HOME` / `HERMES_HOME` to it and instantiate HarnessAccounts in a fixed node directory.
3. All three report the synthetic profile signed in.
4. Remove just that environment variable and recreate HarnessAccounts (the relevant restart boundary).
5. All three select a different directory. Claude is unknown on macOS (keychain cannot be inferred from files); Codex and Hermes are signed out.

There is also an independent resolver defect: `harnessDir(harness, h)` calls `homes({home: h?.home})`, discarding explicit `dirs`, `claudeDir`, `codexHome` and `hermesHome` overrides. Readers and account resolution can disagree about the same configured profile. The synthetic override test fails at baseline.

**Confidence:** the path-drift defect is directly reproduced and affects all three harnesses. It is a plausible cause of the owner's symptom, not proof of the owner's exact credential history. A standard default profile under a stable HOME did not lose a synthetic credential across restart. Real OAuth/keychain restart verification remains unavailable without using an owner's account, which this audit forbids.

## Storage map

| Mode | Location / owner of state | Restart behavior / caveat |
|---|---|---|
| Claude native default on host | `CLAUDE_CONFIG_DIR` or `~/.claude`; Linux/Windows `.credentials.json` (some older checks also mention `.credentials`); macOS Claude-managed Keychain; per-project state under `.claude/projects` and related user config | No Bubble code found deleting the normal default login at shutdown. Current env chooses the profile; keychain status is asked through Claude's read-only `auth status`. |
| Claude extra account | `<nodeDir>/accounts/claude-code/<account>` with `CLAUDE_CONFIG_DIR` | Persisted account ID/folder. Keychain remains Claude's concern. Account removal intentionally retains the folder. |
| Codex native default | `CODEX_HOME` or `~/.codex`, `auth.json` or CLI-managed credential store | File existence/status probe; custom env can drift. Default account credentials are not copied into temporary run files. |
| Hermes native default/profile | `HERMES_HOME` or `~/.hermes`; config.yaml, .env, auth.json; profiles under `profiles/<id>` | Provider/model in YAML and credential pool/.env are separate readiness requirements. Same env drift. |
| Agent working folder on host | `<nodeDir>/agents/<stable-folder>` (or task checkout) | This is **cwd**, not HOME. In current baseline native Claude/Codex do not set HOME to cwd. A `.claude` under workspace files is project state, not automatically the current global credential home. |
| VM harness home | `/home/wisp` (legacy `/home/warren`) in named `<container>-home` volume | Persistent volume, independent of host credentials. `<nodeDir>/computers/<id>/files` is bind-mounted at `~/files`; it is not the VM's HOME. |
| Shared-VM agent browser | Per-agent screen slug and Chrome profile in the persistent VM home | Independent browser login/profile, shared OS/harness home. Signing Claude into one VM is separate from signing it into the host or another VM. |
| Hub model connection | SQLite `model_connections.secret_json` and selected connectionId in agent settings | Persisted DB JSON. Model connections are not currently wired to SecretBox encryption. A connection can survive while an agent is accidentally still configured to use its device's default login. |
| Codex/Hermes connection folder | `<nodeDir>/connections/<connectionId>/<harness>` or VM `~/.bubble-ai/connections/...` | Kept across runs for sessions/renewals; hub sends keep list; removed connections get pruned. Renewal comparison avoids overwriting newer local refresh tokens. |
| Claude model connection | Hub long-lived setup-token or API key → run environment | Does not depend on the CLI default keychain. `prepareCredential` sets provider env and clears conflicting auth vars. |
| Model sign-in scratch | `<nodeDir>/login-scratch/login-*` | Intentionally temporary. On completion ModelLogins extracts tokens and sends them to the hub, then deletes scratch. Startup clears interrupted scratch. It must never be treated as a durable default account directory. |
| Adapter run files | OS temp `wisp-claude-*`, `wisp-claude-live-*`; VM `/tmp/wisp-run-*` | MCP config/system prompt/run attribution only, mode 0600; cleanup is intended. Credentials should not rely on these paths. |
| Session IDs | `<nodeDir>/sessions.json`, `session-harness.json`; native CLI session stores | These remember a conversation, not provider authentication. Switching harness invalidates native session continuation while hub memory/chat remains. |

## Other failure modes reviewed

- `harness-signin-failed.json` persists a rejected-sign-in marker. File changes or a successful Bubble sign-in clear it. A keychain-only external re-login is not represented by `LOGIN_FILES` mtime, so the UI can keep a stale signed-out state. This is distinct from credential deletion and needs a real keychain-aware recovery test (QA-011).
- `ModelLogins` deliberately deletes scratch, but successful tokens are handed to ModelConnections before cleanup. Interrupted login is not success and must be restarted.
- `SharedSignins` synchronizes Codex refresh rotations only for an imported device-owned ChatGPT account; arbitrary named accounts and multiple devices need their own handling.
- VM `signedIn` checks look for credential files; provider configuration and modern CLI credential-store semantics can differ. Real CLI versions are necessary for complete verification.
- `harnessHome` is primarily a test override. The default account's empty environment currently means probes/runs can ignore an explicitly supplied home even when settings readers use it.
- A profile path can change when moving from Terminal to Dock/service, changing process environment, swapping host/VM placement, or selecting another computer. The UI should show the active credential scope plainly instead of just “Sign in.”

## Planned fix boundary

Persist an explicitly selected default harness profile path in the node's own state, and use that same path for account lookup, status checks, sign-in and runs after restart. Preserve the ordinary unset default on systems that never supplied an override, to avoid changing Claude's normal keychain identity. Respect every explicit HarnessHomes override. Do not copy/move credentials, read keychain secrets, merge host and VM profiles, or turn a temporary model-login folder into the default account. Verify using subprocess-style restart tests with synthetic files for Claude/Codex/Hermes and the existing account/credential suites.

## Second reproduced cause: completed login still marked rejected

The node constructed `HarnessLogins` without a completion callback. It cleared `harness-signin-failed.json` only when the UI later called `login_status` and observed `done`. If OAuth finished after the settings window closed, or Bubble restarted before the next poll, a previous rejection could survive. A keychain-backed login changes no credential-file stamp, so the persistent marker could keep reporting signed out even though the harness's read-only probe succeeded.

[Safe reproduction](HARNESS_COMPLETION_EVIDENCE.json) models a keychain-style login with no file change: mark the synthetic account rejected, finish a synthetic login command with exit 0, do **not** call the node's UI status operation, reconstruct account state and inject a successful read-only probe. Baseline completion behavior still returns false; the fix returns true. This reproduces stale rejection state, not a real keychain write.

## Implemented fix and limits

- An explicitly selected default profile is recorded atomically in `<nodeDir>/harness-default-profiles.json` (0600). Directory overrides, login, status probes, runs, settings readers and skill discovery use that selection after process environment loss. Credential files stay where the harness owns them; no copying or keychain migration occurs.
- Ordinary defaults with no explicit override remain implicit. In particular, Bubble does not newly set `CLAUDE_CONFIG_DIR` for a normal macOS default profile, preserving the CLI's normal keychain identity.
- Successful login completion now clears rejection/cache state at the node immediately, even if the UI is gone. It clears only the completed account. Failed login does not clear rejection, nor does signing into one account clear another account's rejection.
- A new process test verifies synthetic Claude/Codex/Hermes sign-ins with the original environment variables removed. [Re-test](HARNESS_RETEST.json) now preserves all three directories/sign-ins and honors explicit overrides.
- Malformed new profile metadata fails visibly without overwriting it or touching credentials. A deliberate new explicit profile selection replaces the saved path.

Already-lost references cannot be reconstructed safely: a user who previously signed into a custom folder must select that original folder once (for example, launch with its original harness environment variable). A deleted temporary profile cannot be recovered by remembering its path. Real owner OAuth/keychain persistence remains untested, so the exact owner symptom must be rechecked with a disposable authorized account later. Native catalog model/default discovery still has some process-environment assumptions independent of account auth; it should be audited separately. External keychain-only re-login after an earlier failed run remains QA-011 unless Bubble observes a successful login/run.
