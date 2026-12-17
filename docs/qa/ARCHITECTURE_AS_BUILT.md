# Bubble architecture as built

Baseline `31fbf5b2`, with changes from this audit recorded in the security/sign-in reports. This describes runtime behavior, not the proposed product.

## The pieces

An **agent** is a durable identity in one workspace: name/handle, persona and appearance, permissions, instructions, memory folder, harness/model selection and placement. It can participate in DMs, channels, teams, routines and tasks. It is not itself a constantly running AI process. A chat mention/request creates a run; a device starts the selected AI program to handle it. “Online,” “asleep,” background activity and device readiness are different states currently compressed into a few UI labels.

A **harness** is the program that drives a model and tools: Claude Code, Codex, Hermes, OpenCode, or another native/ACP/MCP integration. It is not the model or the provider account. Native adapters and ACP adapters translate a Bubble run into program arguments, environment, prompt/context and MCP tools, then translate streaming events back. A harness account on a device and a provider connection stored at the hub are separate credential scopes.

A **device** (internally a `node`) is an enrolled execution service. It maintains an outbound authenticated WebSocket to the hub, reports capabilities, starts harnesses, manages dedicated VM desktops and handles device operations. It may be this Mac, another machine or a server. Enrolling one grants the hub substantial execution-management authority. The device has a node token; each hosted agent normally gets a narrower agent token for Bubble MCP. A device is hardware/execution placement, not an agent desktop.

A **computer** is a virtual desktop/tool target stored by the hub. `vm` is a persistent Linux desktop on a device, `orgo` is a provider desktop, and baseline `device` exposes a person's real OS through screen/input/file/shell drivers. The last category crosses the owner's requested security boundary and is disabled by this branch. VM files, browser profiles and home volume can persist while the container sleeps. A shared VM gives agents separate displays/browser profiles on one OS; it is not isolation between untrusted tenants. They still share files, OS identity and potentially harness credentials.

The **server device/home device** is the enrolled node associated with the machine hosting Bubble's hub, or a fallback owner's oldest node. The hub can exist without such a node. It stores chats/accounts/memory but does not inherently have an AI program or VM engine available. Calling it “this computer,” “server,” “home” and “device” in different screens makes this distinction difficult to discover.

A **session** has several meanings: the person's Bubble bearer login; a phone's paired login; a harness's native conversation ID; a long-lived Claude process retained for a chat; a provider OAuth login; a VM's desktop/browser login; or a short-lived viewer/terminal ticket. These do not substitute for one another. Restarting Bubble should retain durable auth/profile paths and harness conversation IDs, but a native live process is recreated. Changing harness starts a different native conversation while hub chat and memory remain.

## One user message, end to end

1. The web/desktop/mobile client posts a message to the hub. The hub authenticates the person and checks workspace/channel access.
2. Routing chooses the addressed agent, creates/queues a run and checks execution placement, budgets, approvals and provider readiness. A new agent may exist and greet before any device or AI login is ready.
3. The hub assembles identity/persona, relevant authorized memory, routines and conversation context, then dispatches over the node WebSocket.
4. The node chooses host workspace or VM launch, credential/account scope, access level and harness adapter. MCP receives a per-agent token and run attribution. The native program does the model/tool work; events stream back to the chat.
5. Tools call the central hub for memory, chat, task, skill and approval operations. Computer actions are relayed to the assigned device/desktop. Files and artifacts may be attached to the result.
6. The hub records completion, usage and messages. Automatic memory may schedule a separate later pass, which is currently volatile across restarts.

## Storage and trust

The hub owns SQLite data, vault Markdown/Git history, workspace settings, access rules and some provider/connector secrets. The node owns execution state, harness profile references, account folders, native sessions, agent working folders and VM volumes. Browser/local preferences also live in clients. A backup of only the vault is not a complete backup of accounts, chat or desktops. Provider sign-in at the host is not sign-in inside a VM.

Password-manager and several connector secrets use SecretBox; model connections currently store secret JSON directly in the database. File modes reduce accidental access but do not encrypt the DB. The hub process/OS user is a powerful trust boundary. Built-in remote-control removal does not sandbox arbitrary user-installed native harnesses or stdio MCP processes.

## Contradictions and missing product decisions

| Concept | Actual mismatch | Decision needed |
|---|---|---|
| Simple starter | Small agent form works; first-run setup still combines workspace account, network, device, harness and model concerns, then allows requests to queue; this branch adds direct setup actions in chat | One conversational setup with explicit readiness and a suggested safe default |
| Shared persistent computer | A shared VM exists on demand, but new agents commonly run native harnesses beside it; different browser screens are newer than comments saying all agents share one signed-in browser | Clearly name the execution device and the optional private agent desktop; keep one safe placement model |
| Personal devices | Baseline intertwined device enrollment, file tools, screen control, shell and external RD; this branch disables built-in personal screen/shell paths | Remove core personal RD; separately scoped file access and explicit executable integration permissions |
| Memory | Shared vault exists and prompt injection works, but generic personal notes can be skipped and native harness memory is another source | Authoritative shared durable memory, verified read/write behavior and retrieval coverage |
| Mods | Catalog Add often flips a hardcoded feature flag; skills and MCP are separate mechanisms | Define package format, capability contract, install/uninstall and publishing before claiming a mod ecosystem |
| Same experience everywhere | Shared web UI and native mobile clients exist; actual phone push, background execution, audio and mobile desktop control need device integration QA | One capability/readiness model and deliberate platform-specific fallbacks |
| Session / sign-in | Device default account, selected model connection, native conversation and Bubble login are visually easy to conflate | Show active harness, provider, profile scope and device together in diagnostics |
| Agent/team/group | A team is an ordered work flow; multi-agent chat is a separate routing concern | Make casual group chat obvious; expose orchestration as advanced |

Related evidence: [FEATURE_INVENTORY.md](FEATURE_INVENTORY.md), [SECURITY_AUDIT.md](SECURITY_AUDIT.md), [HARNESS_SIGNIN_AUDIT.md](HARNESS_SIGNIN_AUDIT.md), [MEMORY_AUDIT.md](MEMORY_AUDIT.md), [MODS_AUDIT.md](MODS_AUDIT.md).
