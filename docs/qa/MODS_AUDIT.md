# Mods, skills and connector audit

## Continuation results (supersedes the missing baseline implementation)

QA-007 is implemented in `08bfd6a0`: versioned packages, install/review/update/uninstall, explicit memory grants and agent assignments, QuickJS WASM execution limits, actor-specific retained state, workspace publication and source-only download. Every harness can call `mod_list` and `mod_run`. [Runtime contract](../mods.md), [example](../examples/note-search.bubble-mod.json), [retest](RETEST.md). Sandbox, ACL, revocation, restart and lifecycle tests pass. Browser install/run/export/publish/uninstall/reinstall preserved the counter state. This is a workspace registry with portable packages; public signed distribution is not implemented. Native MCP programs and harness plugins keep their existing separate trust boundary.


Baseline `31fbf5b2`. The intended downloadable, user-published MODS platform is **missing**. Several useful extension mechanisms exist, but there is no common mod manifest, package loader, install lifecycle, version/dependency resolver, publisher flow, registry, permission contract or sandbox.

## Install/uninstall exercise

1. In the isolated native desktop, opened Marketplace → Tasks (`m:tasks`), clicked Add. The feature became available for all agents and Tasks opened an empty board. Created a synthetic task; it appeared To do and posted the handoff in the agent chat. No device was connected, so the request correctly remained queued.
2. Clicked Remove and confirmed in the product's confirmation dialog. The catalog returned to Add. This changes a built-in workspace feature flag; existing task data remains. [Before](screens/44-mod-tasks-detail.png), [added](screens/45-mod-tasks-added.png), [board](screens/46-tasks-board.png), [created task](screens/48-task-created.png), [removed](screens/49-mod-tasks-removed.png).
3. Settings → Skills → Import accepted a disposable local SKILL.md with front matter and instructions. Preview, Bring it in and assignment to All agents worked. The skill survives a desktop restart. [Import](screens/50-skill-import.png), [preview](screens/51-skill-import-preview.png), [installed](screens/52-skill-imported.png), [assigned](screens/54-skill-assigned.png). Native synchronous Remove confirmation could not be completed by the headless desktop capture path; API removal returned 200, and a refreshed UI showed “No skills yet” ([removed](screens/56-skill-removed.png)). No executable payload or third-party credential was installed.

## Mechanisms as built

| Mechanism | Actual implementation | Trust / missing piece |
|---|---|---|
| Marketplace “apps” / features | `packages/core/src/features.ts` is a fixed catalog of workspace flags: background work, routines, teaching, tasks, buddy, invitations, remote desktop, storage, code, Apple | No downloaded code. Labels obscure whether Add changes a flag, connects an account or installs software. |
| Skills | Markdown instructions, metadata, agent assignment, learned skills, import/export links/files, curated public-repository catalog | Prompt instructions inherit the agent's tools and grants; no separate per-skill capability sandbox. Local file imports are labeled “made here,” losing import provenance. |
| MCP apps | Catalog/configuration; stdio commands on a chosen device or remote MCP; allowed tool filtering, secret handling, connected-app UI | Stdio connectors execute code as the node's user. Tool allowlists do not sandbox that process. Official MCP registry discovery is not a general Bubble mod registry. |
| Harness extensions | Native Claude/Codex plus ACP, device configuration for custom harnesses, per-harness settings/accounts | Useful harness agnosticism; own plugins can bypass Bubble tool approvals and need deliberate trust. |
| External remote desktop | Optional catalog row / user-configured remote app links, plus conflicting built-in host-control paths | Core host control must be removed. A future RD mod must use the user's independently configured/authenticated service. |
| Apple integration | Built-in feature gate and macOS bridge with OS grants | Platform-specific core implementation, not a downloaded mod. |

Git history explicitly removed the former Mods marketplace label (`af3d81be`, release 0.1.15). Existing architecture/planning references to a publish/download ecosystem are aspirational. Do not describe the current product as supporting community code mods.

Recommended sequence: define a versioned manifest and explicit capabilities; separate declarative skills from executable extensions; implement signed/provenance-bearing packages, permission review, process isolation and revocation; then add a registry/publish flow. Host remote control belongs only in that explicit optional extension boundary, never as a side effect of device enrollment.
