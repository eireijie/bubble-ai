# Product decisions for review

The owner delegated implementation authority. Each product change uses a `decision:` commit, retains existing data and can be reverted independently. Hashes and verification are filled in as each change lands. Security and correctness fixes use separate `fix:` commits.

| Decision | Chosen behavior and why | Rejected alternatives | Commit / revert |
|---|---|---|---|
| D01: One progressive onboarding | Simple is name → usable AI → chat. Advanced exposes the same AI, execution, memory, password-manager, extension and permission editors, all skippable. Mode is personal; no bulk feature reset. Persist the current step and keep Back available. See ONBOARDING_DESIGN.md. | Mandatory infrastructure/network/tour before chat; two separate agent/config models; “Advanced” meaning only goals and apps. | `f220e298`, `190235e6`. Revert that commit and its follow-up; existing agents and settings remain. |

| D02: Sandboxed community mods | Versioned source packages, explicit memory grants/agent assignments, QuickJS WASM execution limits, declarative UI, workspace registry and source-only download; retain state on uninstall/update. This adds tools that every harness can actually use. | Arbitrary Node/stdio code branded as sandboxed; network-capable iframe scripts; public unsigned auto-updates; destructive uninstall. | `08bfd6a0`. Revert the runtime/UI commit; additive tables retain state and become inert. See docs/mods.md. |

| D03: Capabilities within reach | Add a small Explore menu for Memory, desktops, skills, mods and advanced tools. Show connection/readiness words in chat, explain shared memory and default access, distinguish execution devices from private desktops, and provide setup actions in empty states. | Hiding the platform inside Profile; exposing every tool permanently in the sidebar; using “Asleep” as a setup diagnostic. | `95241431`. Revert the D03 commit; no data changes. |

| D04: Group chat before workflows | New chat offers “Chat together,” two or more agents and a default responder. Group chats are private on creation; plain messages wake one responder, mentions explicitly invite others. Existing team/workflow setup remains available. | Making everyone answer every message; mandatory role/chart design before a casual conversation; duplicate chat storage. | Group-chat commit recorded below. Revert the D04 UI/API commit; existing groups remain ordinary channels. |
