# Memory vault audit

## Continuation results (supersedes open baseline findings)

QA-004/005/006/012/017 are fixed: exact injected-path tracking, per-note profile ACLs, durable pending/pass/save state, retained budget deferrals, mandatory Bubble tools for launched ACP runs, explicit virtual vault paths and access shown before note creation. Shutdown also drains Git work before closing indexes (QA-018). [Live evidence](RETEST_LIVE_MEMORY.json) shows an actual shared-vault write/read and fresh-agent recall after hub restart. [Unprompted-save evidence](RETEST_UNPROMPTED_MEMORY.json) shows a normal preference conversation saved without an explicit save request. Queue restart/deferred-budget tests pass. This demonstrates those traces, not guaranteed perfect extraction by every model or live Claude↔Codex parity. Native harness memory remains supplementary; Bubble’s vault is authoritative.


Baseline `31fbf5b2`; synthetic UI/API tests, prompt construction and existing automated tests. [Machine-readable reproduction](MEMORY_EVIDENCE.json). A successful prompt inclusion is not proof a model read or acted on the fact.

## What works

The vault is durable Markdown, with Git history, per-agent folders, structured person profiles, shared knowledge, search, graph, permissions and MCP tools. The UI can create/edit/read a personal note and inspect effective sharing. API tests saved a preference through `memory_remember`, then found it in both a Claude Code agent's and a Codex agent's memory context. After restarting the synthetic hub, the preference, generic note, private note and sharing rule all survived. An agent's private note returned 403 to another agent before an explicit share and 200 afterward.

Normal chat runs call `Hub.promptParts` to combine soul/persona, relevant memory and routines. `AgentMemory.sections` budgets about 16,000 characters, caps individual notes around 4,000, and adds up to five lexical related results. This is retrieval/prompt injection, not a semantic vector database or a mandatory model read operation. Agent MCP tools provide fresh memory context, search, read, remember, forget and note editing. ACLs apply at the hub independently of harness.

## Real model behavior observed

The isolated OpenCode/free-model exercise actually called `memory_remember` and read the saved central note back. After hub/node restart, a new agent with no prior conversation searched and read that attributed note and recalled the preference correctly. [Trace](CORE_FIXED_EVIDENCE.json), [full core-loop account](CORE_LOOP_AUDIT.md). This proves durable shared-vault use for that path. The write was explicitly requested; unprompted fact extraction and live cross-provider recall remain unproven. The generic-personal-note retrieval and volatile automatic-memory queue failures below were reproduced independently and remain open.

## Defects and limitations

| Finding | Evidence / root cause | Impact / recommendation |
|---|---|---|
| QA-004 / P1: arbitrary “My notes” can disappear from relevant context | Saved `people/<user>/QA preference.md` saying “paper boats.” Both agents can read the note, yet `memory/context?q=paper boats&about=<user>` excludes it. `AgentMemory.sections` marks the whole person directory as already shown after `Profiles.context` includes only standard profile files; related search then skips the entire directory. | The UI appears to save useful personal memory but the bot does not receive it. Exclude only paths actually injected, and add a regression for a generic personal note. |
| QA-005 / P1: pending automatic memory work is volatile | `AutoMemory.runFinished` scheduled one preference pass. Restarting the hub changed pending count from 1 to 0. The pending/saved-in/pass-count maps are in process memory. | A restart shortly after a conversation silently loses the memory opportunity. Persist the queue and budget state; resume safely after startup. |
| Unproven autonomous behavior | AutoMemory waits for quiet (about 3 minutes, maximum 20), heuristics and daily limits; ordinary work often needs at least three tool calls. A model must still decide to call the write tools. | Require integration traces: remembered fact, exact write/read tool calls, next-session recall, another harness's recall. “Agents genuinely use memory” is not established by passing unit fixtures. |
| Native Claude memory is a parallel store | Current native Claude adapter permits Claude's own auto-memory; older docs say it is disabled. | Facts may live outside the shared Bubble vault. Define one authoritative shared store and expose import/synchronization or explicitly document the split. |
| ACP can run without Bubble tools | `acp.ts` retries `session/new` without MCP when an agent rejects per-session MCP. It emits a notice but continues. | That agent cannot autonomously persist to Bubble through those tools. Mark memory capability unavailable and guide configuration; do not present full parity. |
| Refresh is not universal | Normal/background chat prompt construction differs from greeting, slash commands, triage and fresh memory runs. External MCP startup context is a snapshot, truncated around 8,000 characters; clients need `memory_context` again for updates. | Test each run kind and teach external clients to refresh at task boundaries. |
| Budget handling can drop candidates | The auto-memory tick deletes an eligible pending entry before some budget/eligibility decisions. | Keep deferred work until it runs or expires with a visible reason. |
| Personal sharing is easy to misunderstand | “My notes” defaults to all agents being able to read/edit. Effective-access UI makes this inspectable after creation. | Show the access summary before saving; distinguish private-to-user, user profile and shared knowledge. |

## Per-harness injection

| Harness / route | Memory supplied | Durable writes |
|---|---|---|
| Native Claude Code | System prompt appended from a file; normal/live sessions compare system content and refresh/restart as needed | Bubble MCP tools; also independent native Claude memory |
| Native Codex | System content passed as `developer_instructions`, including resumed runs | Bubble MCP tools; host profile auth/session storage is separate |
| Hermes and other ACP adapters | System/context is prepended to the user's task by `runPrompt`; ACP session receives Bubble MCP definitions | Bubble MCP when accepted; no guarantee when fallback omits MCP |
| VM harnesses | Same hub prompt; bundled MCP in persistent guest with per-agent token | Central vault over hub API, not guest-only Markdown |
| External/MCP-only agents | Startup context plus explicit `memory_context`/search/read tools | API/MCP tools under agent permissions; external client must actually use them |

No owner credential, real conversation or private memory was read. The live model exercise is recorded separately in [CORE_LOOP_AUDIT.md](CORE_LOOP_AUDIT.md).
