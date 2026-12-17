# Product decisions for review

The owner delegated implementation authority. Each product change uses a `decision:` commit, retains existing data and can be reverted independently. Hashes and verification are filled in as each change lands. Security and correctness fixes use separate `fix:` commits.

| Decision | Chosen behavior and why | Rejected alternatives | Commit / revert |
|---|---|---|---|
| D01: One progressive onboarding | Simple is name → usable AI → chat. Advanced exposes the same AI, execution, memory, password-manager, extension and permission editors, all skippable. Mode is personal; no bulk feature reset. Persist the current step and keep Back available. See ONBOARDING_DESIGN.md. | Mandatory infrastructure/network/tour before chat; two separate agent/config models; “Advanced” meaning only goals and apps. | Pending implementation. Revert its `decision:` commit; existing agents and settings remain. |
