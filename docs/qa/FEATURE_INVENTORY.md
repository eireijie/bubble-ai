# Feature inventory and benchmark parity

Baseline: `31fbf5b2`, 2026-12-17. Sources: README; all text guides in `docs/`; release notes through 0.1.16; recent non-merge history (140 commits); route, API, daemon, adapter, MCP and native-client implementations; baseline automated tests; isolated desktop audit. `gh issue list --limit 100 --json number,title,body,labels,state,url` returned **[]**: no open issues were available to serve as a backlog on this repository/account.

Status vocabulary: **working** means exercised locally or supported by passing targeted/baseline automated coverage, with the validation scope stated; **partial** means material implementation exists but integration/parity is incomplete or unproven; **stub** means primarily an unavailable placeholder; **missing** means no implementation was found. “Implemented” does not imply tested with a real paid provider. The supplied Grok Bot description is the benchmark; Grok itself was not operated in this audit.

## Continuation status

The table below is updated for the overnight implementation. Historical baseline investigations remain linked for reproducibility. [Retest](RETEST.md) records the current evidence and integration exclusions; [decisions](DECISIONS.md) records the product changes.

## Benchmark comparison

| Intended capability | Status as built | Evidence and gap versus benchmark |
|---|---|---|
| Several named bots, each with chat | **Working: local UI/API** | Created Claude Code and Codex agents and separate DMs; persisted in SQLite. `api.ts`, `greeting.ts`, `openDm.ts`. |
| Persona and avatar per bot | **Working: local UI/storage** | `SOUL.md`, instructions, appearance, look editor, photo support. Advanced creation and compact editing offer inconsistent option sets. |
| Durable memory bots genuinely use | **Working in the tested loop; cross-provider live parity unverified** | Generic personal-note retrieval, per-note ACLs and restart-durable automatic-memory queues fixed. Real free OpenCode writes/reads, fresh-agent recall after hub restart, and a normal preference chat with no explicit save request all persisted in the shared vault. ACP tool rejection fails closed. |
| Conversational first run | **Implemented and walked in disposable profiles** | Simple defaults to name → verified AI → chat; Advanced shares identity/configuration and adds skippable controls. Existing configured AI can be verified without replacing its model/account/device. No mandatory network/tour/host-permission detour. |
| One persistent computer, separate desktop/browser per bot | **Partial: implemented, VM runtime untested here** | `shared-computer.ts`, `agent-screens.ts`, `docker/computer/screen.sh`, Chrome wrapper create per-agent display/VNC/CDP/profile inside a shared persistent home/filesystem. Some paths still default to the user's device directly. |
| Skills | **Working: code/tests; local UI inspected** | Markdown SKILL.md storage/import/public catalogs, per-agent assignment and tools; learned/taught skills and shared libraries. Execution depends on a working harness. |
| Scheduled/event routines | **Partial** | Saved a manual routine and invoked it; scheduler, watches and event delivery code/tests exist. Live completion needs runnable AI and a configured source. |
| Connectors/plugins (MCP) | **Partial** | Catalog, MCP Registry search, local stdio/remote HTTP/SSE/secret connectors, provider OAuth and per-agent grants. Real auth/integration and harness-specific capability gaps remain. |
| Password vault | **Partial integration; local fill regressions pass** | 1Password service-account dependency is explicit. All seven real-Chrome login-fill tests now pass in an isolated HOME with software rendering/mock keychain. No owner vault or provider credential was used. |
| Background subagents/tasks | **Partial** | Delegation, spawn, limits, unattended checks, watches, task state, code branches and reports implemented and tested with fixtures. No real model run in this clean profile. |
| Bot-to-bot messaging/group chats | **Working routing/API/UI; live cross-provider inference unverified** | New private casual groups have a default responder and explicit mentions without a mandatory workflow. Existing teams, delegation, subagents and handoffs remain available. |
| Desktop/mobile experience and notifications | **Partial** | Electron/web, Android WebView+FCM, native SwiftUI+APNs; substantial mobile implementation. iOS distribution is TestFlight-only with no public link; native device parity/push untested. |
| Self-hosted | **Working: isolated local server** | Local source desktop created hub/account, SQLite, vault. Installers/Docker/services exist; zero-runtime-dependency distribution packaging not rebuilt here. |
| Harness agnostic / any model | **Partial** | Native Claude/Codex; ACP Hermes/Gemini/OpenCode/Goose/Kimi/Qwen/Cursor/OpenClaw/custom; MCP external agents. Model/account compatibility and installed CLI/protocol versions constrain “any.” |
| User-published/downloadable MODS | **Working first version: sandbox/API/MCP/UI** | Versioned JSON packages, bounded QuickJS WASM execution, explicit grants/assignments, retained state, workspace registry, import/export/update/uninstall. Public signed/moderated distribution is future work. |
| Easy by default, power out of the way | **Improved and retested** | Simple first run, Explore navigation, quick private groups, recent-memory landing, plain readiness and capability labels; advanced editors remain available. |
| Personal-device remote control only through user-added signed-in RD | **Core boundary fixed; external operation is manual only** | Personal host screen/input/VNC/PTY paths are denied at hub/node/client boundaries. Dedicated virtual desktops remain. External RD opens the independently authenticated app; automated external agent control is not implemented. |

## Identity, workspace and chat

| Feature | Status | Implementation / verification / limit |
|---|---|---|
| First-owner account, setup code | Working | `api.ts`, `setup-code.ts`; desktop passes setup code, browser asks for it; exercised. |
| Password login/change and session list/revoke | Working (API/tests), UI inspected | `auth.ts`, account settings, session DB. No email-reset system found. |
| Multiple workspaces, owner/member/guest | Working (API/tests), local UI | `api-orgs.ts`, access/roles; workspace isolation. |
| Invites and role-managed membership | Working (tests), local unavailable state inspected | Invite feature opt-in; no invitation sent externally. |
| Device join request / approval | Working (protocol/tests), live enrollment untested | `join.ts`, discovery, claim tokens; distinct from person membership. |
| Phone QR pairing / confirmation | Working start state / protocol tests | `pairing.ts`, QR UI; no real phone paired. |
| DM/group/team channels, sections/folders | Working | Created two DMs and team; channels, sidebar sections, pin/archive/delete APIs. |
| Threads, reply context, message edits/deletes | Working (tests) | `hub.ts`, `ChannelView`, recent messaging fixes. |
| Streaming, tool-call detail and loading | Working (protocol/tests and free OpenCode run) | Adapter events → hub WebSocket → React/SwiftUI. |
| Batched followups, interruption/cancel/retry | Working (tests) | Routing/steering and harness cancellation. |
| Slash commands, context/compact/model/effort controls | Partial | Per-harness command discovery/modes; not all CLI features have uniform semantics. |
| Files/images, uploads/downloads and inline previews | Working (tests), UI inspected | Hub file storage, MCP upload/download; desktop save handler. |
| Search messages/notes/agents/teams | Working (tests), UI inspected | Indexed hub search/command UI; native search navigation differs. |
| Notification preferences, unread, badges | Partial | UI toggles work; Web Push/Electron/APNs/FCM code exists; actual delivery/configuration unproven here. |
| Voice calls/dictation/transcript/voices | Partial | Browser/device speech, OpenAI/ElevenLabs proxy and call state. Electron requires online listening credentials. |
| Desk buddy / active avatars | Partial | Extensive implementation/tests; separate buddy window deliberately disabled in QA to avoid overlaying owner's apps. |
| Theme, wallpaper, font, motion, clock | Working: UI | All basic selectors exercised, sampled responsive sizes have no document horizontal overflow. |

## Agents, computers and execution

| Feature | Status | Implementation / verification / limit |
|---|---|---|
| Agent CRUD, instructions, soul/history/lock | Working | Local UI creation and persisted metadata; git soul/history tests. |
| Agent access and who may message | Working (tests), UI inspected | `policy.ts`, `api.ts`; ownership restrictions especially for direct host execution. |
| Per-agent model/effort/mode/options | Working (tests), UI inspected | Settled against harness catalog; arbitrary models allowed within validation limits. |
| Agent templates/team templates | Working (code/tests), UI inspected | Marketplace template data and builder flows. |
| Bring in an existing agent | Partial | Device discovery/import includes soul/notes; requires installed source harness/profile. |
| Dynamic agent creation/subagent limits | Working (tests), live AI untested | `spawn.ts`, max agents, author/requester propagation. |
| Execution devices and server's local device | Working (protocol/tests) | Local hub may grant node ownership; node maintains execution/catalog/VMs. Profile intentionally had no real device. |
| Read-only/edit/full access | Partial security boundary | Claude/Codex sandbox mappings and ACP permissions exist; ACP/harness native tools vary; personal plugins opt-in can bypass Bubble tools. |
| Named workspace folders/package cache | Working (tests) | `agent-dir.ts`, `agent-folders.ts`, edit sandbox. |
| VM creation/start/stop/destroy/idle sleep | Partial: implemented/tested with engine fixtures | Docker/Podman/Apple container, image pull/build retries, persistent volumes. No existing owner engine/container was altered. |
| Per-agent shared-VM screens/browser profiles | Partial: implementation/tests | Independent display/browser profiles; OS user, filesystem and home credentials still shared. Visual desktop separation is not a security isolation boundary. |
| VM harness execution | Partial | Claude/Codex/Hermes/Kimi built into image; persistent VM home; model connection injection. Actual image/runtime not exercised. |
| Browser DOM tools inside VM | Partial | Lazy browser MCP proxy; native CDP/browser bridge; requires running VM. |
| Built-in host screen/input/clipboard | **Removed from core authority** | Hub/node/client paths deny personal host control. Dedicated guest desktops retain their own controls. Legacy records remain safe/inert. |
| Host shell / Code terminals | **Host PTY denied; dedicated-desktop terminals retained** | Session-bound tickets, revocation and VM-only terminal targets. Native harness commands remain governed by execution permissions rather than being presented as remote desktop. |
| Device file read/write/copy/delete | Partial | On by default in node config, explicit per-device agent-use approval paths, own-device restriction. Broad owner-account compromise risk; document separately from RD. |
| External RustDesk setup/link | Partial: manual opt-in handoff | User adds and signs into their own remote-desktop system. Core does not install or control it automatically. |
| Orgo cloud computers | Partial | Client/API/UI; API key and paid cloud resource needed. |
| Teach a task | Partial | Capture/replay, agent-produced routine/skill; no live screen/model demonstration. Native iPhone teaching limitations documented. |
| Terminal takeover / resume | Partial | Code feature + one-time tickets + harness session metadata; requires matching device/account/session. |
| Code tasks/branches/review/check/merge | Working (integration fixtures), live model untested | Agent checkout/clone, reviewers, artifact/check results and merge endpoint. Not exercised on real owner repos. |
| Harness install/update/doctor | Partial | npm/pinned installers, bundled Node/Git, catalog and diagnostic code/tests. OS install/network changes excluded. |

## Memory, autonomy and integrations

| Feature | Status | Implementation / verification / limit |
|---|---|---|
| Markdown vault, SQLite index, git history | Working | Created/edited note; disk/git code/tests; survives hub restart. |
| Links/backlinks/unlinked mentions, graph/tags | Working | Local graph/scope/fit/outline and UI views exercised; vault parsing tests. |
| Search and per-agent read/write rules | Working (tests), UI inspected | `access.ts`, core checker, folder inheritance; My notes defaults readable/editable by all agents. |
| Startup/pinned notes and relevant retrieval | Working in tested traces and ACL regressions | Exact injected-path tracking; relevant generic personal notes retrieved; restricted structured notes excluded. Real fresh-agent memory recall after restart. |
| Person preferences/plans/activity/details | Working (API/tests) | `profile.ts`, memory_remember/forget/context; distinct from arbitrary personal note text. |
| Automatic durable-memory pass | Working queue/restart/budget regressions; model behavior varies | Pending excerpts, save markers and active passes persist. Budget holds retain work. A normal live preference conversation saved without an explicit memory request; not a guarantee of perfect extraction. |
| Cross-agent sharing/handoffs | Working tests and live shared-note recall | A fresh agent searched/read the other agent’s saved fact after hub restart. Handoff/delegation routing remains covered by fixture tests. |
| Cross-harness continuity | Partial | Central vault shared, session IDs scoped to harness; native local memory and connection homes may diverge. |
| Obsidian folder adoption/live external edits | Working (tests) | Disk watch+scan, exclusions, migration and git sync; external Obsidian app was not opened. |
| Remote git vault sync | Working (tests) | Hashed sync token, full-history access gate, staged validated pushes. No remote clone against real user data. |
| Import memory from other AI | Partial | One-time ingress links/paste, extraction preview/commit; no real external AI conversation imported. |
| Routines/schedules/timezone | Working save/invoke/completion regressions | Visible next-run/timezone and latest execution status. Queued/done/failed integration tests pass; real external event sources remain unverified. |
| App/page/file/connector event watches | Partial | `watches.ts`, native app adapters, MCP polling/subscriptions, code-only diff → triage → check; sources need credentials/reachability. |
| Background agent, quiet hours/checkbacks | Working scheduler/tests; live AI unproven | Limits, idle backoff, once-per-person dedupe, retries and followups. |
| Usage budgets and plan reserves | Working code/tests | Token accounting/cache weight, soft/hard pauses, daily reset. Provider billing and reporting may differ. |
| Team flows/parallel steps/loops/discussions | Working routing/tests; live inference pending | Lead/delegate/review/approve/loop/parallel, start events/schedules. |
| Approval cards, undo and change log | Partial | Tool-level approval enforcement and recorded changes; native harness/plugin execution does not automatically flow through all Bubble approvals. |
| MCP app catalog, Registry search | Working read-only UI/network | Official registry and curated entries; registry availability and trust/permissions remain third-party concerns. |
| Connector local stdio / HTTP / SSE / env secret | Partial | Per-harness translation; ACP HTTP/OAuth/MCP support varies. Secrets delivered to authorized device/harness plaintext at execution time. |
| Notion/Linear/Vercel OAuth | Partial | Dynamic registration/callback/token refresh tested with fixtures; real account completion excluded. |
| GitHub/Slack/Google relay OAuth | Partial/stub deployment | Relay code exists; docs explicitly say owner OAuth apps/relay credentials are not all created. UI shows Google Coming soon. |
| Outlook/personal Microsoft connector | Missing built-in verified integration | Registry third-party entries exist; no built-in personal Outlook integration. |
| Composio/Zapier and custom connector | Partial | Remote tools and picked-app state; service login required. |
| Password manager | Partial | 1Password service account, encrypted token and policy tools; no generic vault/Bitwarden backend. |
| Cloud/NAS/storage providers | Partial | Nextcloud/WebDAV, SMB, Drive, Dropbox; credentials/mount/provider behavior needs integration environment. |
| Apple Messages/Contacts/Calendar/Reminders/location | Partial | Native bridge/permissions/mod flag; no real OS permissions or data touched. |
| External Grok/ChatGPT/Claude MCP agent | Partial | Remote MCP OAuth/scopes/consent and agent token paths; hub internet/HTTPS access required. |
| Generic downloadable mod packages | Working first version | Strict manifest and source, import/export/review/install/update/uninstall; retained actor-specific state. |
| Mod publish registry/versioned permissions/sandbox | Working workspace registry/runtime/API/MCP/UI | Explicit memory capability grants, agent assignments, sandbox resource limits and revocation; no public signed distribution or arbitrary native dependencies. |

## Distribution, operations and remaining intent

| Feature | Status | Evidence / gap |
|---|---|---|
| macOS/Windows/Linux desktop builds | Partial | Electron builder, artifact signing/hash/update and CI code; source app built/run; packaged distribution not rebuilt. |
| Auto-update/download/digest/restart | Partial | Implementation and tests; running from source intentionally uses manual updates. No install/update was invoked. |
| Bundled Node/npm/Git | Partial | Pinned binary staging and test smoke workflows; no fresh OS/no-Node machine run. |
| Self-host installers/services/Docker | Partial integration | Linux/macOS/Windows scripts and tests; only local source hub tested. |
| Local network discovery / remote access | Partial | Bonjour, Tailscale Serve/Funnel, Cloudflare; real OS VPN status detected, settings unchanged. |
| Backup/export/restore | Partial | Folder-copy instructions and note/chat export; no one-click full verified backup+restore UI. |
| iOS app | Partial | Extensive native screens/tests; not built on simulator/device in this audit. |
| Android app | Partial | WebView reference UI with native pairing/save/FCM; not built/run on device in this audit. |
| Native push notifications | Partial | APNs/FCM require project/cert/service credentials; none used. Platform doc says completed-task push is still absent. |
| Security boundary around personally owned devices | **QA-001 fixed** | Core personal screen/input/VNC/PTY access and placement are disabled across layers. Device enrollment still authorizes scoped AI execution and separately approved file tools; native programs require trust. |

## History and documentation drift

- `af3d81be` and release 0.1.15 removed the Mods shelf, replacing it with ordinary Marketplace items. This is a product divergence, not merely a hidden unfinished screen.
- `b4f35d70`, `23230a1f`, `60673ffa` restored native harness behavior and live Claude sessions. `docs/memory.md` was corrected to distinguish authoritative Bubble memory from supplementary native harness memory. `docs/adapters.md` says not to pass standing instructions as a system prompt, but current native adapters do.
- `docs/computers.md` contains older statements that agents share one browser/sign-in; the shared VM now gives agents separate Chrome profiles. Shared OS home/harness credentials still differ from browser profile isolation.
- `docs/platform-parity.md` says screen lending was removed, while recent release notes and runtime explicitly guide people to turn it on.
- “First-run setup reaches a working device” in 0.1.15 does not cover declining device enrollment; the isolated first task remained queued with setup finished.

Historical discrepancies above are baseline evidence. Current fixes, decisions and remaining integration limits are tracked in BUG_REPORT.md, DECISIONS.md and RETEST.md; there were no open GitHub issues at the start of the audit.

## Changes and evidence added during this audit

This inventory starts from the baseline implementation. On `qa/full-audit`, QA-001's built-in personal-device screen/input/shell paths and placements are disabled at hub, node and UI layers. Dedicated VM desktops remain. The optional external RD feature is a manual handoff to the user's own app, off by default; it is not a general downloadable mod runtime. QA-002's explicit harness-profile drift and missed login-completion cleanup are fixed. QA-003 now shows direct execution setup actions before optional onboarding prompts. See the security/sign-in reports and [SUMMARY.md](SUMMARY.md).

The real free OpenCode build finished after a follow-up, and a completely fresh agent searched/read the first agent's durable memory after restart. Claude↔Codex messaging was exercised through the actual hub/node/MCP routing with synthetic adapters; live cross-provider calls remain untested. No paid keys or owner credentials were used.
