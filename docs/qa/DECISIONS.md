# Product decisions for review

The owner delegated implementation authority. Each product change uses a `decision:` commit, retains existing data and can be reverted independently. Hashes and verification are filled in as each change lands. Security and correctness fixes use separate `fix:` commits.

| Decision | Chosen behavior and why | Rejected alternatives | Commit / revert |
|---|---|---|---|
| D01: One progressive onboarding | Simple is name → usable AI → chat. Advanced exposes the same AI, execution, memory, password-manager, extension and permission editors, all skippable. Mode is personal; no bulk feature reset. Persist the current step and keep Back available. See ONBOARDING_DESIGN.md. | Mandatory infrastructure/network/tour before chat; two separate agent/config models; “Advanced” meaning only goals and apps. | `f220e298`, `190235e6`. Revert that commit and its follow-up; existing agents and settings remain. |

| D02: Sandboxed community mods | Versioned source packages, explicit memory grants/agent assignments, QuickJS WASM execution limits, declarative UI, workspace registry and source-only download; retain state on uninstall/update. This adds tools that every harness can actually use. | Arbitrary Node/stdio code branded as sandboxed; network-capable iframe scripts; public unsigned auto-updates; destructive uninstall. | `08bfd6a0`. Revert the runtime/UI commit; additive tables retain state and become inert. See docs/mods.md. |

| D03: Capabilities within reach | Add a small Explore menu for Memory, desktops, skills, mods and advanced tools. Show connection/readiness words in chat, explain shared memory and default access, distinguish execution devices from private desktops, and provide setup actions in empty states. | Hiding the platform inside Profile; exposing every tool permanently in the sidebar; using “Asleep” as a setup diagnostic. | `95241431`. Revert the D03 commit; no data changes. |

| D04: Group chat before workflows | New chat offers “Chat together,” two or more agents and a default responder. Group chats are private on creation; plain messages wake one responder, mentions explicitly invite others. Existing team/workflow setup remains available. | Making everyone answer every message; mandatory role/chart design before a casual conversation; duplicate chat storage. | `626dd9c1`. Revert the D04 UI/API commit; existing groups remain ordinary channels. |

| D05: Clear concepts without a data migration | Agent AI aliases share an “AI” title, “Knowledge” means that agent’s created notes/files, Memory means the central shared vault, and capability/readiness labels replace ambiguous “Has/Asleep.” Routines display their next run and timezone visibly. Backup screens distinguish server cold copies from notes/chat exports and device/desktop backups. | Deleting old routes or files; disguising notes exports as a complete restore; a live whole-system ZIP without a consistency protocol for device files and desktop disks. A proper coordinated backup is future engineering, not a promise this UI can safely make. | `f3f21296`. Revert D05; all routes and stored data remain compatible. |

## Decisions retained after reviewing the full audit

- Keep the short agent creation sheet as the default; advanced creation remains an explicit escape for preconfigured placement. Both create the same agent record and use the shared appearance components. Do not remove the advanced editor or existing avatars.
- Keep the central vault’s familiar file/graph tools behind its existing view menu. Add explanation and recent-note search rather than inventing a second store of “facts.” Retain note-level sharing and history instead of copying memory into private harness folders.
- Keep cloud provisioning, phone pairing, external agents, native plugins and remote desktop as optional setup. Existing integrations/data remain intact. Do not enroll the server as a personal remote-control target.
- Keep the hub as the communication and authorization boundary between harnesses. Subagents and team workflows use existing task/session facilities. Do not add direct provider-to-provider credentials or an unbounded all-agents-reply loop.
- Keep 1Password as the implemented password-manager connector. Do not invent a second homegrown secret store; make the service-account requirement explicit. Bubble’s encrypted provider connections and the external password vault have different roles.

These choices are implemented by the onboarding, navigation, concept-label and sandboxed-mod commits above. See CONCEPT_PROPOSAL.md for the resulting model. Deferred engineering is called out explicitly: public signed mod distribution, coordinated full-system backup/restore, and actual external-RD agent operation are not implemented or advertised as working.

| D06: Memory opens on remembered work | Desktop and mobile vault home show recent memories and plain search. Files/graph/history open the existing workspace on demand; note routes and saved tabs remain compatible. Display loading, retry and sharing-default explanations. | An empty editor as the first memory experience; a separate proprietary “facts” database; removing file tools from experienced users. | `b199b85c`. Revert D06; no stored-data or vault-format changes. |

D01 follow-up: the mobile mode-switch retest exposed that “Explore without AI” could select another installed harness and request inference. Skip now preserves all execution/account/model choices and requests only a static welcome. Existing configured AI has an explicit verification shortcut; Advanced links to external-agent setup. Revert this follow-up independently with its `decision:` commit.
