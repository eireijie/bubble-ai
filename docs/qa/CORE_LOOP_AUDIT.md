# Core loop and harness interoperability

## Real model exercise (no paid keys)

Installed official `opencode-ai` from npm into the audit's temporary tools directory, never globally or in an owner's profile. In a separate temporary hub, created **Piper QA**, using the OpenCode ACP adapter and the explicitly free model `opencode/mimo-v2.6-flash-free`. The subprocess environment was cleared, with temporary HOME/XDG directories, no inherited provider keys, a fixed OpenCode-only adapter registry, host screen/files disabled and no VM preparation. No billing account, paid provider, message to a person or deployment was involved.

Official current free-model documentation: [OpenCode Console free models](https://opencode.ai/docs/console/models/#free-models). The installed CLI listed the selected model without account setup. This free availability is temporary/provider-controlled, not a bundled Bubble guarantee.

Asked Piper to build a dependency-free paper-boat page with a day/night button, verify locally, save a synthetic preference through Bubble memory, and read it back. Actual tool trace included `wisp_memory_tree`, `wisp_memory_read`, **`wisp_memory_remember`**, a second read of the saved preference, local file writing and syntax checks. The resulting central note lives under `people/<synthetic-user>/preferences/…`, with agent/source/message attribution. The model used the central vault, not only a local native memory file.

The first run was canceled at the audit's four-minute limit after building the page and writing/reading memory. Its syntax-check tool used macOS's old `tidy`, which rejects modern inline SVG, and it had not yet produced a final answer. This is a partial first-turn completion, not a successful finished Bubble run. The file itself is preserved as [paper-boat.html](artifacts/paper-boat.html). A browser render is correct, the button switches to night and back, no external scripts load, and there is no horizontal overflow at the tested viewport. [Day](screens/57-live-built-paper-boat.png), [night](screens/58-live-built-paper-boat-night.png).

Restarted the hub, rotated only this synthetic node's token, reconnected the same isolated executor and asked, without repeating the fact, “What object do I prefer?” The native session resumed and completed in about 8.5 seconds: **“You prefer paper boats — saved in my Bubble memory.”** Both the vault and native conversation survived. This establishes real memory write/read plus later-session recall on one harness; it does not isolate whether the answer came exclusively from newly injected context versus resumed conversation.

Evidence: [first run/tools/artifact](CORE_LOOP_EVIDENCE.json), [completed recall](CORE_RECALL_EVIDENCE.json).

## Finished build and fresh-agent vault recall after the fixes

Reconnected the persisted test workspace using the fixed node and asked Piper to finish verification. The run completed **done**, with no error, in about 46 seconds. It read the existing artifact, verified the inline JavaScript with Node's `vm.Script`, and returned its file path and an accurate explanation of the day/night CSS class, stars and button label. The artifact was not edited during this follow-up.

Then created **Moss Fresh QA**, a new agent with a new native session and no prior chat history. Asked what object Core QA prefers, without supplying the answer. Its actual tool trace searched the central vault (first query missed), searched again, read Piper's attributed preference note, and answered **“Core QA prefers paper boats (blue ones, for QA demos).”** The run completed **done** in about 24 seconds. This rules out resumed conversation as the sole explanation for recall and demonstrates another real agent using the persisted shared vault. It uses the same free OpenCode harness, not a second live provider.

[Completed build and fresh-agent read trace](CORE_FIXED_EVIDENCE.json). The initial four-minute cancellation remains recorded above; the later successful completion does not erase that first-turn experience.

## Different harnesses talking

Created two agents with distinct `claude-code` and `codex` adapter IDs in another disposable hub, using synthetic adapters (no provider calls). The Claude adapter received a request, used its per-agent MCP credentials to send a direct question to the Codex agent in their shared channel, and the Codex adapter answered. Both runs finished `done`; both received the paper-boat context. [Evidence](CROSS_HARNESS_EVIDENCE.json).

This verifies the real hub→node→adapter→agent-token chat→other adapter routing independently of the chosen harness. Existing `agents-talk` tests additionally cover addressed mentions, loop avoidance, delegation results and stepped teams. **Live Claude/Codex/Hermes model-to-model conversation remains untested:** there are no disposable authorized accounts/keys, and owner credentials/keychain were explicitly out of scope.

## Readiness and remaining gaps

- Native desktop creation, named identities, team creation and queued task/routine handoffs work before execution is ready. The initial greeting is scripted. The new setup banner now supplies direct connection/device actions before first-send/alongside the queue; see QA-003 and its screenshots.
- The live memory task was explicitly asked to save the preference. This is not proof that every harness automatically saves unprompted durable facts. The delayed AutoMemory restart loss and generic-personal-note retrieval defect remain documented.
- The model first tried reading `me/skills/memory/SKILL.md` as a local filesystem path; this failed because the shared vault is remote. It recovered with memory tools. Prompt examples should distinguish vault aliases from local paths.
- Dedicated VM desktop/browser isolation, actual external RD login, mobile notifications, audio and paid connectors require their own disposable integration environments.
