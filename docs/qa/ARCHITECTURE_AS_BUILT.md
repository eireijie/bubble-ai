# Bubble architecture as built

Baseline `31fbf5b2`, with changes from this audit recorded in the security/sign-in reports. This describes runtime behavior, not the proposed product.

## Continuation implemented on this branch

Provider connections use SecretBox with transactional legacy sealing. VM viewer and terminal tickets bind to the issuing login and active viewers close on revocation. Exact injected-memory paths and note ACL checks replace person-folder suppression. ACP sessions rejecting Bubble MCP fail before executing the task. Community mods add strict versioned packages, explicit memory grants, agent assignments, a bounded QuickJS WASM runtime, per-actor persistent state, workspace publication and source export. All harnesses receive `mod_list`/`mod_run` through the shared MCP surface. This is implemented behavior; public signed distribution and external-RD agent operation remain outside this runtime. See [mods.md](../mods.md), [DECISIONS.md](DECISIONS.md), [RETEST.md](RETEST.md).

## The pieces

An **agent** is a durable identity in one workspace: name/handle, persona and appearance, permissions, instructions, memory folder, harness/model selection and placement. It can participate in DMs, channels, teams, routines and tasks. It is not itself a constantly running AI process. A chat mention/request creates a run; a device starts the selected AI program to handle it. “Online,” “asleep,” background activity and device readiness are different states now shown as distinct readiness labels in the chat and profile.

A **harness** is the program that drives a model and tools: Claude Code, Codex, Hermes, OpenCode, or another native/ACP/MCP integration. It is not the model or the provider account. Native adapters and ACP adapters translate a Bubble run into program arguments, environment, prompt/context and MCP tools, then translate streaming events back. A harness account on a device and a provider connection stored at the hub are separate credential scopes.

A **device** (internally a `node`) is an enrolled execution service. It maintains an outbound authenticated WebSocket to the hub, reports capabilities, starts harnesses, manages dedicated VM desktops and handles device operations. It may be this Mac, another machine or a server. Enrolling one grants the hub substantial execution-management authority. The device has a node token; each hosted agent normally gets a narrower agent token for Bubble MCP. A device is hardware/execution placement, not an agent desktop.

A **computer** is a virtual desktop/tool target stored by the hub. `vm` is a persistent Linux desktop on a device, `orgo` is a provider desktop, and baseline `device` exposes a person's real OS through screen/input/file/shell drivers. The last category crosses the owner's requested security boundary and is disabled by this branch. VM files, browser profiles and home volume can persist while the container sleeps. A shared VM gives agents separate displays/browser profiles on one OS; it is not isolation between untrusted tenants. They still share files, OS identity and potentially harness credentials.

The **server device/home device** is the enrolled node associated with the machine hosting Bubble's hub, or a fallback owner's oldest node. The hub can exist without such a node. It stores chats/accounts/memory but does not inherently have an AI program or VM engine available. Calling it “this computer,” “server,” “home” and “device” in different screens makes this distinction difficult to discover.

A **session** has several meanings: the person's Bubble bearer login; a phone's paired login; a harness's native conversation ID; a long-lived Claude process retained for a chat; a provider OAuth login; a VM's desktop/browser login; or a short-lived viewer/terminal ticket. These do not substitute for one another. Restarting Bubble should retain durable auth/profile paths and harness conversation IDs, but a native live process is recreated. Changing harness starts a different native conversation while hub chat and memory remain.

## One user message, end to end

1. The web/desktop/mobile client posts a message to the hub. The hub authenticates the person and checks workspace/channel access.
2. Routing chooses the addressed agent, creates/queues a run and checks execution placement, budgets, approvals and provider readiness. A new agent may exist before any device or AI login is ready. Simple onboarding verifies an actual greeting before normal completion; an explicit escape requests a labeled static welcome without inference.
3. The hub assembles identity/persona, relevant authorized memory, routines and conversation context, then dispatches over the node WebSocket.
4. The node chooses host workspace or VM launch, credential/account scope, access level and harness adapter. MCP receives a per-agent token and run attribution. The native program does the model/tool work; events stream back to the chat.
5. Tools call the central hub for memory, chat, task, skill and approval operations. Computer actions are relayed to the assigned device/desktop. Files and artifacts may be attached to the result.
6. The hub records completion, usage and messages. Automatic memory schedules a later pass using durable SQLite queue/pass/save state; budget deferrals retain their candidates. Vault shutdown drains queued Git work before closing the search index.

## Storage and trust

The hub owns SQLite data, vault Markdown/Git history, workspace settings, access rules and some provider/connector secrets. The node owns execution state, harness profile references, account folders, native sessions, agent working folders and VM volumes. Browser/local preferences also live in clients. A backup of only the vault is not a complete backup of accounts, chat or desktops. Provider sign-in at the host is not sign-in inside a VM.

Password-manager, connector and model-connection secrets use SecretBox. Existing raw model-connection rows are transactionally sealed at startup; missing/corrupt key recovery fails closed. The database as a whole is not encrypted. Keep storage.key with server backups. The hub process/OS user is a powerful trust boundary. Built-in remote-control removal does not sandbox arbitrary user-installed native harnesses or stdio MCP processes.

## Product choices now implemented

Simple and Advanced share one durable agent and setup implementation. Simple defers devices/networking/extensions when possible and verifies inference before normal completion. Explicit skip is static and configuration-preserving. Execution devices and dedicated virtual desktops are distinct; personal host screen/input/PTY routes remain disabled. The central vault is authoritative across harnesses and pending automatic-memory work survives restart. Community code mods use versioned packages, explicit capabilities/assignments and bounded QuickJS execution. Casual groups use ordinary channels, member access and one default responder; ordered workflows remain optional. See [DECISIONS.md](DECISIONS.md) and [CONCEPT_PROPOSAL.md](CONCEPT_PROPOSAL.md).

Actual device push/audio/OAuth/VM-runtime integration still requires appropriate disposable services and hardware. A visual desktop per agent is not isolation between users on the same guest OS. The hub's server folder, execution-device work folders and desktop disks have separate backup responsibilities.

Related evidence: [FEATURE_INVENTORY.md](FEATURE_INVENTORY.md), [SECURITY_AUDIT.md](SECURITY_AUDIT.md), [HARNESS_SIGNIN_AUDIT.md](HARNESS_SIGNIN_AUDIT.md), [MEMORY_AUDIT.md](MEMORY_AUDIT.md), [MODS_AUDIT.md](MODS_AUDIT.md).
