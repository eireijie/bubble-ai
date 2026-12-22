# How Bubble should work

Bubble is a home for named agents that remember you and work together. Start with one agent and a conversation. Add more capability when there is a reason to use it.

An **agent** is a durable identity: a name, appearance, personality, instructions, chat history and attributed memory. Changing its AI should not replace that identity.

A **harness** is the program that runs the agent’s AI, such as Claude Code, Codex, Hermes or an ACP program. A model is the AI selected inside that program. An account pays for or authorizes the model. Bubble should say which account and execution device will be used before running work. External agents can join through Bubble’s MCP/API instead of being launched by Bubble.

A **device** is a machine enrolled to run AI programs or host agent desktops. The **server device** runs Bubble’s hub, database and memory vault. The same machine can have both roles. Connecting a device to execute programs does not give Bubble built-in control of its personal screen, keyboard or terminal.

A **computer**, called an **agent desktop** in the main UI, is a dedicated virtual workspace hosted on an execution device or an explicitly configured provider. Agents can share its machine while having separate displays and browser profiles. Those displays are convenience boundaries, not independent security sandboxes between agents on the same guest OS. Give untrusted agents separate machines and narrower access.

A **session** is one conversation/execution context inside a harness. It can be resumed or replaced while the agent and its Bubble memory stay the same. A **subagent** is a delegated worker/session with a bounded task; it does not need a new permanent personality. Make a new named agent when an independent identity, access policy or long-term role is useful.

A **mod** adds a small capability. Community mods are versioned, inspectable packages, run in a limited JavaScript environment, and request explicit capabilities. In this implementation they can maintain actor-specific state and request authorized memory operations; they cannot open sockets or run host programs. Skills are instructions. MCP connectors and native harness plugins can execute external programs and need their own trust review; they are not made safe merely by calling them mods.

```mermaid
flowchart TD
    Person[You: desktop or mobile] --> Hub[Bubble hub on the server device]
    Hub --> Identity[Named agents and shared chats]
    Hub --> Vault[Memory vault: Markdown, authorship and access rules]
    Identity --> H1[Claude Code / Codex / Hermes / ACP]
    Identity --> H2[External agent through MCP / API]
    H1 <--> Tools[Bubble tools: memory, messages, delegation, mods]
    H2 <--> Tools
    Tools <--> Vault
    H1 --> Device[Enrolled execution device]
    Device --> VM[Dedicated agent desktop]
    Person --> RD[Optional user-added remote desktop app]
    RD --> Login[That app's separate login and permissions]
```

Agents of different harnesses use the same `message_send`, mentions, delegation and task-result tools. Bubble routes work, records attribution and prevents acknowledgement loops. A casual group has one default responder; mentions invite others. An ordered workflow is an optional next step, using the same channels and agents.

Every supported launched harness must receive Bubble’s memory tools. Before answering about past work, search the vault and read relevant authorized notes. After durable preferences or decisions emerge, save concise attributed notes. Native harness memory may help during a session but must not become the only copy. ACP launch fails with repair guidance if the harness rejects Bubble tools. External agents must configure the Bubble MCP connection themselves. Access checks apply to injected context, searches, reads, writes and mod requests alike. Pending automatic-memory work survives hub restart and budget deferral; this does not guarantee that every model will extract every useful fact.

Any agent may use an enrolled execution device or dedicated desktop only within its assigned permissions, available runtime and file-access policy. Changing placement must not silently grant personal host control. Personal remote control belongs in an optional integration that opens a remote desktop system the user added and authenticated separately. Bubble’s current external-desktop integration is a manual handoff, not an agent-control implementation. Core personal screen/input/PTY endpoints remain disabled, including for old clients.

**Simple** means the shortest honest route: local account, named agent, a verified AI connection, conversation. Existing compatible AI accounts/devices are reused when available. If credentials or a device are missing, say exactly what is missing; “Explore first” remains possible with a labeled welcome and persistent repair actions. Optional memory, apps, routines, desktops and phone setup come later. Never claim a scripted greeting proves that AI works.

**Advanced** means the same agent and settings with more control: harness/model/account, server and execution devices, desktops, vault location and access, 1Password, skills/apps/mods, approvals and external integrations. Each is skippable and revisitable. Back returns to the previous step, including after opening settings. Switching modes changes presentation, not stored agents, enabled capabilities or access rules.

The first implemented mod registry is workspace-local with portable source downloads. A public community directory should follow publisher signatures, moderation and compatibility work; it should not introduce automatic unsigned updates. Backups must include the database, encryption key and vault together, plus separate execution-device files and desktop disks. Notes/chat exports are deliberately labeled as partial exports.
