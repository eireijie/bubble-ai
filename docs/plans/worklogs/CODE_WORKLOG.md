# Bubble Code plan worklog

Append-only. Add a timestamped entry after every meaningful step: what was done, what was read, decisions and why, what the subagents did, review findings, and what's next. Never delete history.

## 2027-01-01 03:00 ET: setup (Grok Bot)
- Created worktree ~/kodi-plans on branch plans/chat-code-market from origin/main (fe9b6988, "Merge pull request #286 from eireijie/claude/release-0-1-25").
- Copied HOW_BUBBLE_WORKS.md and BUBBLE_FULL_HISTORY_AUDIT.md into docs/plans/, and wrote docs/plans/CONTEXT.md.
- Added subagents .claude/agents/builder.md (sonnet, effort high) and .claude/agents/researcher.md (haiku, which resolves to claude-haiku-5-5).
- Session launched: Opus 5.6 orchestrator, effort high.

## 2027-01-01 03:12 ET: orientation (Opus orchestrator)
- **Read:** CONTEXT.md, all of HOW_BUBBLE_WORKS.md, the coding rows of BUBBLE_FULL_HISTORY_AUDIT.md (P30, P31, P50, D18), `apps/web/src/views/CodeView.tsx` in full, and the subagent definitions.
- **First findings on Bubble:** the Code view is a terminal workspace laid over *team tasks*. There is no project or coding-session object: a repo is a text field on a team. Open shells, focus and layout live in localStorage only, so they don't follow you to another device.
- **T3 Code source:** cloned pingdotgg/t3code to `/tmp/t3code-study/src`. **License: MIT** (Copyright 2026 T3 Tools Inc.), so code may be borrowed with the notice kept. `TRADEMARK.md` keeps the T3 names, logos, icons and "visual trade dress" out of that grant. Decision: borrow behaviour and, where useful, attributed code; never names, marks or a look-alike skin.
- **Decision: pin to tag v0.1.18** (54edf6af), not `main`. It is the release installed in /Applications, so source and app agree. `main` is a week ahead.
- **Decision: leave the installed app alone.** T3 Code (Beta) is running with the owner's real data (`~/.t3`). The runtime study uses the npm package `t3@0.1.18` with a throwaway home, another port and a headless browser.
- **Size:** the T3 web app alone is ~445k lines, so the teardown is split by area across Sonnet builders, each writing its own fragment in the session scratchpad. One merge step then writes T3_CODE_TEARDOWN.md, so no two agents edit that file.
- **Next:** launch the builders (T3 areas + Bubble's own code) and two Haiku researchers (competitors, user feedback on T3 Code).

## 2027-01-01 03:08 ET: research launched (Opus orchestrator)
- **12 Sonnet builders** running in parallel, each with its own output file and an ID prefix so every feature in the teardown can be cited from the plan: 01 shell and sidebar (SHELL), 02 composer (COMP), 03 timeline (TIME), 04 right panel, diffs, files (DIFF), 05 git, PRs, issues, workflows (GIT), 06 terminal, preview, palette, keys (TERM), 07 settings and onboarding (SET), 08 design system and motion (VIS), 09 server architecture (ARCH), 10 phone and desktop shell (MOB), 11 runtime observation with measurements (RUN), and a map of Bubble's own coding code.
- **2 Haiku researchers:** comparable apps plus what people say about T3 Code; and harness protocols (Claude Code, Codex app-server, ACP), git checkpoints, PR auth, diff and terminal libraries.
- **Why split this way:** each area is 20-60k lines, more than one agent can read carefully. Design and motion is its own area because values scattered across files only become useful in one table.
- **Next:** read every fragment, check the claims the plan will lean on, settle the architecture, then draft.

## 2027-01-01 03:10 ET: landscape research back (Haiku researcher)
- **Result:** 18 findings on T3 Code's issues and reviews and on ten comparable apps. The researcher could not write its file, so the orchestrator saved its report.
- **What matters for the plan:** (1) noticing *which* agent stopped is the slow part of running several, so attention design comes before more panes; (2) fresh worktrees lacking `node_modules` and `.env` is the top practical complaint; (3) closing the laptop kills T3's agents, and because Bubble's hub can live elsewhere, queued work and approvals can survive that; (4) T3's latest-turn diff hides earlier edits; (5) checkpoints time out at 30 s on large repos; (6) queue and steer, notifications, and visible usage are among the most-wanted features.
- **Not confirmed:** Reddit, Hacker News, X and YouTube threads, and several licences. The plan must not state those as fact.
- **Next:** wait for the remaining 13 agents.

## 2027-01-01 03:12 EST - Sonnet builder: T3 Code teardown, diffs / right panel / files (prefix DIFF)
- Wrote: <scratch>/teardown/04-diffs-files.md (111 features, DIFF-01..111). No product code or other plan files touched; T3 not run.
- Read (clone /tmp/t3code-study/src @ v0.1.18): docs/user/diffs.md; rightPanelStore.ts, RightPanelTabs.tsx, PreviewPanelShell, resize hooks, sheet layout, panel actions/close/proactive hooks; DiffPanel.tsx, diffPanelStore.ts, components/diffs/*, diffRendering.ts, worker pool; review comment format and provider projection; FilePreviewPanel (editor, header, states), FileBrowserPanel, save coordinator/sessions, quick open, file menu; server ReviewService, checkpoint diff query, parts of GitVcsDriver(Core) and WorkspaceFileSystem; contracts review/checkpointDiff/workspaceFolders/editor/settings; keybindings.
- Decided: for Bubble MATCH the per-turn checkpoint diff, metadata-first lazy diff loading, Pierre worker viewer, queued line comments, compare-before-write autosave. IMPROVE word diff (theirs is off), default collapsed + hidden whitespace, no viewed/next-change/discard, no change colours in Files tree, narrow sheet. SKIP the office/epub/font/disk-image viewers, file-link dialog, tab multi-select.
- Why: Bubble wants few buttons and one review surface; the gaps above are what a daily reviewer of agent work hits first.
- Caveat: find-in-diff and virtualisation internals are inside @pierre/diffs (not in the clone); listed under Not determined.

## 2027-01-01 03:12 EST: teardown builder 05 (GIT, Sonnet)
- **Did:** wrote <scratch>/teardown/05-git-prs-workflows.md (GIT-01..110: Git button and commit, generated text, branches, worktrees, multi-repo, PRs, issues, workflows, scheduled tasks, triage, GitHub auth). No product code, no commits.
- **Read:** GitActionsControl(.logic).tsx, GitManager.ts stacked action and PR step, GitVcsDriverCore.ts (worktree create, checkout, commit, push, pull), textGeneration prompts, shared/git.ts, storageCleanup, worktree setup files, pullRequest UI and logic (parts), pullRequest/scheduledTasks/workflows/triage/issue server and contracts (parts), GitHub credential files, docs/user source-control, workflows, triage, multi-repo, text-generation, t3-json. Code not run.
- **Decided and why:** v1 keeps the one adaptive button, generated text, worktree per session with setup command and automatic cleanup, a thin GitHub-only PR view with fix/resolve/watch; skips 9 hosts, Issues page, TypeScript workflows, webhooks, stacks, review guides, multi-repo. Reason: Bubble's user directs agents and wants few buttons. Notable code-over-assumption facts: T3's Git row is hidden by default (threadDetailsItems.ts:12); "triage" means diagnosing T3 itself, not issue triage; T3 copies no env files and assigns no ports.

## 2027-01-01 03:12 - Teardown builder SHELL (Sonnet): app shell, sidebar, projects, threads
- Wrote: <scratch>/teardown/01-shell-sidebar.md (155 features, SHELL-01..155).
- Read (T3 Code v0.1.18 clone): docs/user/{thread-sidebar,keybindings,multi-repo-projects,project-settings,t3-json}.md; apps/web Sidebar.tsx, Sidebar.logic.ts, components/sidebar/*, AppSidebarLayout, ui/sidebar, useThreadActions, threadActionMenu.logic, notification and recent-switcher code, home/draft routes; client-runtime thread sort/status/settled/list; relevant server title/favicon code and desktop window options. Large files in parts; not every line of every file. Nothing run.
- Decided: MATCH the triage core (status in one slot, receding rows, manual order, done-and-advance, 5s undo, shift guard, notification gate, search in place, collapse/resize limits). IMPROVE/SKIP the sprawl (Working shelf, Archive as a second put-away verb, row layout editor, thread groups, two sidebar modes, letter monograms), judged against the owner's simplicity and icon preferences.
- Docs vs code: undo is an inline footer notice, not a toast; code wins.

## 2027-01-01 03:12 ET: ARCH teardown done (Sonnet builder, server architecture)
- **Wrote:** `scratchpad/teardown/09-architecture.md` (ARCH-01 to ARCH-62, schema tables, protocol, per-harness lifecycle mapping, security, hub/node split).
- **Read:** T3 v0.1.18 docs/internals 00-07, 09, 15 and several docs/user pages; contracts (orchestrationV2, project, providerPolicy, guestShare, auth parts); the parts of orchestration-v2, persistence, vcs/checkpoint, auth, process, relay and client-runtime cited in the file (large files in ranges, not in full). Schema derived by replaying all 185 migrations' DDL into in-memory SQLite, without running T3 code. Bubble side: HOW_BUBBLE_WORKS.md and CONTEXT.md.
- **Decided:** MATCH the transactional commit, command receipts, cursor resume, queue/delivery intent, capability records, hidden-ref checkpoints and replay tests. IMPROVE the outbox (node-targeted, idempotent on the node), restart recovery (per node boot, never on hub restart), approvals and permission defaults; add a node event journal. SKIP multi-environment client, relay/tunnels, peer links, multi-repo, plaintext secrets.
- **Why:** T3 assumes the decider, the disk and the harness process share one machine. Bubble's hub and node usually do not, so every design that relies on that needs an ack, a node identity or a parked state.
- **Not determined:** effect claim/lease details, other drivers' capability differences, ingestor write batching, relay server code.

## 2027-01-01 03:13 ET: three teardown areas reviewed (Opus orchestrator)
- **Read in full:** 09-architecture. **Read in part and spot-checked against T3 source:** 04-diffs-files and 05-git. Confirmed: `lineDiffType: "none"` (DiffPanel.tsx:2156), whitespace hidden by default (settings.ts:546), panel switches to a sheet at 980 px (rightPanelLayout.ts:1), hidden checkpoint refs (VcsDriver.ts:15), `git add -A` in the commit path (GitVcsDriverCore.ts:5940, 6031), git buttons hidden by default (threadDetailsItems.ts:12).
- **Leaning towards (not final until Bubble's own code map is in):**
  1. The hub is the single writer. Each session gets a change log with a sequence number so web, desktop and phone resume where they left off. Not full event sourcing: T3 pays for that and still deletes the log after a day.
  2. Side effects are durable rows aimed at one node. An offline node parks the work; it does not fail it.
  3. The node keeps its own numbered journal of harness events and resends until the hub acknowledges. T3 has no need for this because server and harness share a process; Bubble does.
  4. A hub restart must never cancel node work. T3 cancels on every server start.
  5. Turn checkpoints use hidden git refs on the node, and the hub stores the file list and a size-capped patch, so review works while the computer sleeps.
  6. Every session owns a worktree, which makes file rewind safe.
- **Next:** remaining 10 agents, above all Bubble's own code map, because it decides how much of this can extend what exists.

## 2027-01-01 03:13 EST - COMP builder (composer teardown)
- Did: wrote <scratch>/teardown/02-composer.md (COMP-01..128) from T3 Code v0.1.18 source. No product code touched; T3 not run.
- Read: docs/user composer, permission-modes, voice-input, question-attachments, keybindings; apps/web chat composer files (ChatComposer in parts, ControlsBar, FooterControls, PrimaryActions, model picker and effort, command menu and items, send and queue hooks, draft store persistence, attachments, question and approval panels, branch toolbar, banners), composer-logic, client-runtime composerDispatch/queuedRunEdit, shared keybindings and composerTrigger. Editor internals and server queue not read (listed under Not determined).
- Decided: MATCH only where a behaviour protects typed text or makes running turns steerable (queue/steer button, per-chat drafts, question card, approval redirect, typing guard, show-permissions-only-when-changed). IMPROVE where Bubble's hub can do better (offline queue, always-visible Stop, visible Full access, plan mode switch). SKIP extras that add controls or syntax (stash, multi-model, favourites rail, extra trigger characters, magic words), because the owner wants few buttons and no explanation text.

## 2027-01-01 03:13 EST - teardown builder SET (settings, onboarding, providers, usage, peripherals)
Did: wrote <scratch>/teardown/07-settings-onboarding.md (248 ID rows: features plus a full settings catalogue with defaults and verdicts).
Read (T3 Code v0.1.18, /tmp/t3code-study/src): packages/contracts/src/settings.ts; settings shell (route, sidebar, search, layout, modal, scope); onboarding (FirstRunGate, WelcomePage, WelcomeAgentSetup, DesktopSignInStep, welcome logic, vendor install); usage limits and page; docs/user pages for welcome, install, updating, providers (Codex, Claude), secrets, tools, usage, guest links, permissions, managed policy, telemetry, diagnostics, remote access, project settings, appearance, CLI, snap-shot, voice, keybindings. Large panels (keybindings, scheduled tasks, theme editor, diagnostics, source control, environments map) surveyed by their strings only. Nothing was launched.
Decided: copy the in-place numbered agent setup, consent-before-reading project import, even-pace limit bars and limit-hit recovery; cut settings to about 8. Why: owner wants few settings and working UI without motion; most T3 knobs are fixed behaviour or toolbar toggles, and the scope/inheritance system only pays off for fleets, which Bubble's single hub does not have.

## 2027-01-01 03:13 ET: shell teardown and protocol research back (Opus orchestrator)
- **Sonnet builder, 01-shell-sidebar:** 155 features. The sidebar is an attention inbox: one status per row, quiet rows dimmed, activity never reorders rows, 5-second undo for put-away actions.
- **Haiku researcher, protocols:** could not write its file, so the orchestrator saved the report. Git checkpoints were actually tested: 0.68 s first snapshot and 0.07-0.11 s afterwards on 20k synthetic files, with the user's index untouched. LFS untested.
- **Decisions it supports:** (1) checkpoints must be git-based, since Claude's own file checkpointing misses Bash and subagent edits; (2) Claude Code and Codex can answer approvals live and take a steer mid-turn, ACP cannot steer, so the UI must read per-harness capabilities; (3) Bubble must keep launching the person's own unmodified CLI with its own sign-in, and never store or pass along Claude plan credentials.
- **Next:** 8 agents still out.

## 2027-01-01 03:14 ET: T3 teardown, design system and motion (builder, prefix VIS)
- **Wrote:** scratchpad teardown/08-design-motion.md (394 lines, VIS-01..97, motion table M1..M78).
- **Read (T3 v0.1.18 clone):** docs/user/appearance.md, docs/internals/10 and 16, apps/web/src/index.css (all but a few markdown stretches seen in full), components/ui primitives, motion hooks (Sidebar.motion, composer and draft-hero transitions, panelAnimations, AnimatedHeight/Width, visibleAnimation), announcers, delayed status, appearance fonts/contrast/settings, theme palettes, index.html boot script, desktop window chrome; grepped every duration/easing/animate site in apps/web/src.
- **Decided:** Bubble should copy the method (semantic tokens, primitive-only styling, instant menus and panels, 400/400 delayed status, focus and announcer rules, visibility-gated spinners) and skip the theming product, glass, grain, sidebar art and five themes (scope, and TRADEMARK.md trade dress). Dark mode should be neutral grey, not T3's #000, because the owner asked for that.
- **Limits:** nothing was run or screenshotted; Tailwind default timings are library values (library not in the clone), marked as such in the file.

## 2027-01-01 03:14 EST - MOB teardown (T3 Code phone app + Electron desktop shell)
- Did: wrote <scratch>/teardown/10-mobile-desktop.md (116 feature rows MOB-01..116, screens, interactions, motion, states, keyboard, build notes, weak spots). No product or plan files touched.
- Read (T3 v0.1.18, /tmp/t3code-study/src): docs/user/{mobile-notifications,home-screen-widgets,devices,snap-shot,remote-access}.md; docs/internals/{11,12,18} (parts of 16); apps/mobile/src (Stack, layout, home, threads, composer, cards, terminal, review, files, widgets, agent-awareness, state outbox); infra/relay agentActivity; apps/desktop/src (window, menu, tray, quit, backend, updates, snapShot, ssh); mobile-nitro README. Large files read in parts, some only by targeted search (ThreadFeed, ThreadDetailScreen); PR and settings screens mostly by their copy.
- Decided: mobile-nitro is a trial rewrite meant to replace apps/mobile, not the shipping app, so the teardown is of apps/mobile. Biggest Bubble opportunity: approve from the notification (T3 has no notification actions) and push without a vendor account. Verdicts favour a small native iPhone set: home, chat, one blocking card, diff with quote/comment, read-only files, outbox, Live Activity, share extension. Where the doc and code disagree on foreground muting, the code was recorded.
- Not run: nothing in T3 was launched; no performance numbers.

## 2027-01-01 03:14 - TIME teardown (conversation timeline), Sonnet builder
- Did: wrote <scratch>/teardown/03-timeline.md (TIME-01..104) from T3 Code v0.1.18 (54edf6af). Did not run or edit anything in the clone.
- Read: docs/user activity-log, subagents, thread-migration, portable-handoffs, html-renders, prompt-links, diffs; docs/internals glossary, web-ui, performance-regressions; web MessagesTimeline(.logic), row components, ChatMarkdown (key parts), code block, follow/anchor/history code, header, banners, rewind, side chat, session-logic (parts), work-log presentation. Several large files only in part (listed under "Not determined" in the output).
- Decided: MATCH the calm work log (one live line, grouped sentences, "Worked for X" fold, lazy outputs, block-memoised streaming, 50ms delta coalescing). IMPROVE where facts repeat, vocabulary leaks or knobs pile up; add a short inline diff and one pinned status line. SKIP superseded-attempt rows, prompt links, merge back, MCP apps in v1.
- Why: judged against the owner's preferences (few buttons, no explanation text, instant working UI, plain icons) and Bubble's hub/daemon/iPhone shape.

## 2027-01-01 03:14 EST — Sonnet builder: map of what Bubble already has for coding
- Did: wrote <scratch>/bubble/01-existing.md (scratchpad, not a repo file): web, hub, node, adapters, iPhone/Android, desktop, HOST_CONTROL_REMOVED history, coding features inside Chat, tests, T3-style gap list, hazards. No product code or plan file edited, nothing committed.
- Read: docs/plans/CONTEXT.md, HOW_BUBBLE_WORKS.md; apps/web (CodeView, code/*, TerminalPane, TasksView, router, App, store, ChannelView parts, markdown, tokens); apps/hub (hub.ts run path, db.ts, sessions.ts, api-sessions.ts, own-work.ts, api.ts tasks/review, terminals.ts, auth); apps/node (git, review, terminals, lanes, live-sessions, daemon execute path); packages/core protocol/sessions; packages/adapters; docs and git log for the host-control removal.
- Ran: only scratch copies of git.ts and review.ts on a throwaway repo (copy deleted afterwards). No test suite, app not launched.
- Found: [details in the local notes]; merge drops uncommitted work the diff shows; untracked files missing from the diff; non-ASCII names break diff splitting (git output run, regex read); no projects/code sessions; coding runs of one agent share one lane.
- Decided: treat "project + code session" as not existing today; sessions.ts, Composer, TerminalPane, git worktree code and layout.ts are the reuse candidates. Claims are labelled run / read / inferred in the report.

## 2027-01-01 03:20 EST - Sonnet builder: T3 teardown area 06 (TERM: terminal, project actions, preview, devices, palette, shortcuts)
- Did: wrote scratchpad/teardown/06-terminal-preview-palette.md (108 feature rows, full default keybinding table, states, motion, weak spots). Read-only on the T3 clone; nothing run.
- Read: docs/user/{terminal,keybindings,keyboard-focus,browser,browser-import,default-browser,devices,t3-json,project-settings}.md; contracts terminal/keybindings/preview; server terminal/Manager.ts (key parts), OutputProtocol, PortScanner, SessionControl, preview MCP tools, ProjectSetupScriptRunner; web ThreadTerminalDrawer (whole), terminal actions/stores, ProjectScriptsControl and editor, ThreadServersPanel, PreviewView/ChromeRow/MoreMenu/empty and error states, CommandPalette and logic; shared keybindings; PickPreload in parts. Device, browser import, passkey and recording code only skimmed.
- Decided: MATCH server-owned PTY, output backpressure, port-scan dev server detection with env-var tagging, Servers list, run button, annotate-to-composer, scoped shortcut dispatcher. IMPROVE exit closing the pane, right-click-only add-to-chat, two browser runtimes with uneven features, oversized palette and keybinding editor. SKIP own VT renderer, device stack, cookie import, style tweaker, recording.
- Why: Bubble agents work on VMs, so the streamed browser must be the full-featured one, terminals stay out of the person's own computer, and the owner wants few buttons and instant menus.
- Docs vs code: docs/user/t3-json.md says actions run from the command palette; palette code has no script rows. Docs give only the server scrollback limits; clients get at most 512 KiB on attach.

## 2027-01-01 03:15 ET: Bubble's own code mapped; repo found to be public (Opus orchestrator)
- **Read in full:** the builder's map of Bubble's coding code. **Checked in source myself:** `apps/node/src/review.ts`, `mergeBranch` and `branchHome` in `apps/node/src/git.ts`, and the merge and review routes in `apps/hub/src/api.ts`.
- **Confirmed:** the diff leaves out new untracked files (`--untracked-files=no`), and merge takes only the branch's commits, so uncommitted edits the reviewer saw are left behind.
- **The repo is PUBLIC** (`gh repo view`). Decision: unfixed security findings are not described in any pushed file. They are in the git-ignored `.claude/private/CODE_SECURITY_NOTES.md`. One phrase in the builder's 03:14 entry was replaced with a marked note before the first push; nothing else in the log was changed. The Chat and Market sessions were told.
- **Not staged by this session:** CONTEXT.md, HOW_BUBBLE_WORKS.md, BUBBLE_FULL_HISTORY_AUDIT.md (the audit has private quotes and local paths). the owner decides.
- **What the map decides for the plan:** (1) milestone 0 is hardening the existing review and merge path; (2) projects and sessions are new objects, not a stretch of team tasks; (3) reuse `sessions.ts`, the `Composer`, `TerminalPane`, `code/layout.ts` and the worktree code; (4) lanes must key on the session, because one agent's coding runs are serial today; (5) the event protocol needs tool call ids, tool status, diffs, plans and permission requests, which are all dropped before the UI today; (6) live approvals are new work in every adapter, since each one auto-answers now.
- **T3 teardown 06 (terminal, preview, palette)** is also in: 108 features plus the full shortcut table.
- **Next:** the live measurements and the timeline builder's leftovers, then merge the teardown and draft the plan.

## 2027-01-01 03:17 ET: design settled, drafting starts (Opus orchestrator)
- **Read first:** `packages/core/src/protocol.ts` (RunRequest, NodeToHub), `packages/adapters/src/claude-live.ts`, `packages/core/src/features.ts`, and the Chat and Market worklogs. Confirmed that Claude Code's permission requests are refused automatically today, with a comment saying that routing them to a person is separate work.
- **Main decisions (27, all with reasons in the plan):** projects and sessions get their own tables and hub module; every session belongs to an agent and has its own worktree, model, effort and access; the node keeps a numbered journal the hub acknowledges; a hub restart cancels nothing; queue and drafts live on the hub; checkpoints are hidden Git refs with the patch kept on the hub; approvals are live; no shell on a person's own computer through the hub; sessions are private to their starter in v1; commit and PR use the person's own Git and gh sign-in on their computer.
- **Order:** CODE-0 hardens today's review and merge path before anything builds on it. The dogfood gate comes after CODE-2.
- **Agreed with Market:** Market owns the app format and frame, Code owns the project, session and preview pane, and previews never run on the hub's own origin.
- **From Chat's log:** Chat hands over the Code view, terminals, task review and merge, and the team repo fields. Sign-in terminals stay in Chat.
- **Next:** Sonnet builders draft the experience and the architecture sections; the orchestrator writes decisions, milestones, risks and questions; one builder merges the teardown.

## 2027-01-01 03:20 ET: owner approved a separate fix (Opus orchestrator)
- The owner was asked whether a separate session should fix today's code review and merge path now, and said yes. A Sonnet agent is doing it in its own git worktree on a local branch. It writes no plan files, and nothing is pushed or opened as a PR, because the repo is public and the fix isn't released.
- This session still writes plans only. CODE-0 in the plan will say which parts that branch already covers.
- **Open:** whether CONTEXT.md, HOW_BUBBLE_WORKS.md and the history audit get published. The owner's one-word answer didn't clearly cover it, and publishing can't be undone, so they stay unstaged until the owner says so directly.

## 2027-01-01 (ET, drafting) - Sonnet builder: experience half of the Code plan
- **Did:** drafted the experience sections (what exists today, target experience and flows, screens with states and copy, Git button state table, keyboard, motion and visual rules, T3 decision table). Handed to the orchestrator for merging. No product code, plan file or git change.
- **Read:** the design brief, CONTEXT.md, the inventory of Bubble's coding code, T3 teardowns 01-06, 08, 10 (rows from 07 and 09), research notes. Checked cited lines against the repo, plus `tokens.css`, `index.css`, `sidebarWidth.ts`, `Rail.tsx`, `CommandPalette.tsx`, `CodeView.tsx`, composer menu keys and desktop accelerators. The runtime teardown (11) did not exist yet.
- **Decided, and why:** kept every D-decision. Avoided Mod+1..9 (places already own Mod+1..5) and Mod+Shift+[ ] (browser tabs); Alt+Enter means "the other" in both composers; Code reuses `tokens.css` spacing and corner names and `index.css` colour names; diff tints are color-mix of `--ok`/`--bad` with contrast calculated, not yet seen on screen.
- **For the orchestrator:** sidebar width in the brief (264/208) differs from Chat's (300/256, `sidebarWidth.ts`); colour tokens are in `index.css`, not `tokens.css`; shared buttons already fade over 120 ms; the Terminals route is unnamed in the brief; "Ask first" needs live approvals, which land in CODE-2.

## 2027-01-01 03:25 EST - Sonnet builder: engineering draft (architecture, data, protocol, APIs, lifecycle, security, tests)
- Did: wrote the engineering half as draft B, a working file outside the repo, for the orchestrator to merge. No product code, plan file or git change; only this entry.
- Read: the design brief, the map of existing code, T3 teardown areas architecture, Git and terminal, the protocol research; in the repo: core protocol.ts and features.ts, hub db/auth/redact/push/apns/app and parts of hub.ts, api.ts, sessions.ts, store.ts, full-access.ts; node daemon.ts (run path), git, review, lanes, live-sessions, agent-folders, vm-git, full-access, silence; all named adapters; desktop main.cjs, preload.cjs, trust.cjs; mcp main.ts and server.ts; parts of the Codex app-server schema.
- Decided: a queued prompt is a code_runs row with status queued (no queue table); the hub dedupes on the run's last applied journal number; a code run never builds a chat RunRequest, gets the agent profile in the job and a tool token that lives for one run with a route allowlist; memory is read-only in code sessions; drafts live on the hub; codeSessions is a hub setting, not a Marketplace feature key.
- Why: smallest design that keeps sessions private and keeps tool calls from being attributed to a chat run; feature presets would turn a new feature key on, which D1 forbids.
- Open: live approvals, questions, plan and Claude mid-turn messages are unproven per harness; each has a spike with a pass line in the draft.

## 2027-01-01 03:27 ET: plan and teardown drafted, first review starting (Opus orchestrator)
- **Assembled** BUBBLE_CODE.md from the two Sonnet drafts (read in full) plus the orchestrator's summary, milestones, risks, 30 decisions and open questions. **Assembled** T3_CODE_TEARDOWN.md from ten area files: 1,242 rows.
- **Checked by script:** every T3 ID cited in the plan exists in the teardown, and every cited Bubble path exists with enough lines, apart from the new files the plan proposes.
- **Settled between drafts:** one sidebar width shared with Chat; drafts on the device first, then the hub; "Allow for session" covers the exact command only; "Fix checks" sends on one click, marked as outside text (D30); agents that usually run in their own computer can work in sessions (D29, overruling the draft); no memory writes from code runs until CODE-5 (D28); `codeSessions` is a hub setting because presets would turn on a feature key.
- **Wording:** unreleased fixes are described only as requirements. A copy of this log from before the wording was tidied is in the git-ignored .claude/private folder.
- **Still out:** the runtime measurements.

## 2027-01-01 03:31 EST - Builder "Runtime observation" (prefix RUN)

Did: ran official t3@0.1.18 in isolation under /private/tmp/t3code-study/run (env -i, throwaway HOME and T3CODE_HOME, sandbox-exec denying /Users, /usr/local, /opt, keychain, launchctl, and all network except 127.0.0.1:48731; telemetry off; all real providers disabled) with a fake ACP agent and a throwaway git repo. Drove it with headless Chromium, took 139 screenshots, measured live styles, click-to-visible times and animations. Only study processes were killed; the installed app (PIDs 55856, 55892, port 3773) was still running afterwards. No provider sign-in, nothing sent to a model. No product code changed.

Read: docs/user/{telemetry,background-service,cli,providers-acp}.md; apps/server/src/{bin.ts,binMain.ts,os-jank.ts,config.ts,cli/*}; packages/shared/src/shell.ts; packages/contracts/src/{settings.ts,providerInstance.ts}; packages/provider-acp*/src; apps/server/scripts/dev-replay-agent.ts; web ui sidebar, dialog-styles, popover, index.css motion blocks.

Decided and why:
- Sandbox-exec on top of env -i, because the server reads the login shell PATH (os-jank.ts), which would otherwise find the real claude/codex CLIs.
- Own fake ACP agent rather than the repo replay fixtures, to exercise approvals, errors, long runs and real file edits.
- Verdicts judged on the owner's preferences (instant menus, few controls, no explanation text): MATCH folded work logs, approval card, editable queue, reconnect strip, palette full-text search, instant panels; IMPROVE default steer-on-Enter, icon-only permission picker, duplicated branch/workspace controls, double error display; SKIP star prompt, details card, usage/issues pages.

Output: <scratch>/teardown/11-runtime.md, shots/ beside it.

## 2027-01-01 03:33 ET: review round 1 (gpt-6.3-astra, medium) and the live T3 run (Opus orchestrator)
- **Result:** 30 findings: 4 P0, 12 P1, 10 P2, 4 P3. The requested model was accepted, so no fallback. Nearly all accepted.
- **P0s and how they are resolved:** (1) approving a command's text doesn't bound what it runs, so setup and Run commands now run inside an OS sandbox, and the approval is consent, not proof; (2) Code gets its own fail-closed access function instead of reusing chat's; (3) a code run uses only the sign-in already on that computer, and no hub-held credentials or connectors travel, which also removes the credential-lease problem; (4) commits are made from a fixed candidate tree the person saw, and that exact commit is pushed.
- **P1/P2 highlights:** one run-pass module shared with Chat; job phases with an honest "not sure"; steer ids; worktrees go to a 7-day trash instead of being deleted; redaction before the node's journal; blobs travel apart from events; generic lock-screen text by default; private attachments and an explicit "Share with team"; storage limits.
- **Not taken:** encrypting the node journal. The harness keeps its own plain history of the same session on that computer, so a key stored beside the file would add nothing. Journals are owner-only and deleted once acknowledged.
- **Live run (Sonnet builder):** T3 0.1.18 in a sandbox with a fake agent, no model and no sign-in; 139 screenshots plus measurements. The installed app wasn't touched.
- **CORRECTION:** DIFF-42 said T3 Code has no word highlighting in diffs, and the orchestrator had "confirmed" it from one option in the source. That was wrong. The screenshots show changed words highlighted. The teardown and plan are corrected, and it no longer counts as an advantage for Bubble.
- **Next:** both drafters revise their halves; the orchestrator adds a capability matrix and a verdict for every T3 item; then review round 2.

## 2027-01-01 (ET, drafting) - Sonnet builder: experience half, review round 1
- **Did:** revised the experience draft for the review resolutions and the live run of T3 Code: sandboxed command approvals, fail-closed access wording, sign-in and agent choice, fixed commit sheet with outgoing commits, unticked env files, "Not sure this finished" and "May not have arrived", Trash and rewind lines, Share with team, missing actions, private lock screen, storage limits, milestone tags; DIFF-42 corrected to Match; RUN rows added; "What beats T3 Code here" became "Aim against T3 Code". No product code, plan file or git change.
- **Read:** the binding resolutions, the review, the runtime teardown and four of its screenshots (diff, error, queue, permission picker).
- **Decided:** states went into existing tables and lists. Added one small thing the resolutions imply but do not name: "Restore files" on the rewound line, so the "before rewind" copy can be got back.
- **Open:** sandboxed commands that cannot read SSH keys or keychain files may fail private package installs; check in the sandbox spike, and say which command failed and why.

## 2027-01-01 03:36 ET: separate fix reviewed (Opus orchestrator)
- The review and merge fix the owner approved is finished on a local branch. The orchestrator read the change, ran its own probe against the released code and the fix, and reran the related tests. Nothing is pushed; releasing it is the owner's decision.
- **Effect on the plan:** CODE-0 covers the rest. [list moved to the local notes]

## 2027-01-01 03:39 EST - Sonnet builder: engineering draft revised after review round 1
- Did: rewrote draft B (a working file outside the repo) to apply review resolutions R1 to R26 and X1 to X6 throughout. No product code or plan file changed.
- Read: the resolutions, the review, BUBBLE_CHAT.md 4.0, 4.3, 4.5 and C4, BUBBLE_MARKET.md 6.2; write-lock.ts, own-folder.ts, lockFor, the agent settings route, member removal and forgotten-device handling. Loaded the SQL twice into an in-memory sqlite3 with stub parent tables and checked one active run per session, blob append and cascades.
- Decided: one OS fence around every code harness below Full, with the harness's own sandbox off inside it; Code's work folders sit beside the data folder so it can be hidden; no code table references users, so the 7-day hold is not skipped by a cascade; steer is a job with an id.
- Differs from the resolutions: a ssh user name stays allowed in clone URLs; the package cache is per session, seeded from the project; command network off cannot apply to the agent's own commands; on a Mac the keychain services must be refused, and Claude Code may need them to sign in.
- Open: the fence around Claude Code and Codex, keychain behaviour and the iPhone locked-screen fetch are spikes.

## 2027-01-01 03:40 ET: revised plan assembled, round 2 starting (Opus orchestrator)
- Both Sonnet drafters revised their halves. The SQL was loaded in an in-memory SQLite by the builder and works.
- **Accepted from the builders:** an ssh user name is fine in clone addresses, passwords aren't; each session gets its own cache copy; "network off" covers Bubble's commands, not the agent's own; a removed computer moves Code data to trash first; the computer's own tool servers from CODE-3 after a yes; private package installs are part of the sandbox test.
- **New calls:** only agents you created can be picked (D29); Mac and Linux first, because Bubble has no sandbox on Windows yet and Full access must not be the only choice (D33); the rollout switch and run passes are shared with Chat and Market.
- **Added:** a design gate before CODE-1, a capability matrix by milestone, and a verdict for all 1,291 T3 rows.
- **Agreed with Market:** it is the third place in the switch; Code uses its preview route and depends on Market M1 only.
- **Next:** review round 2 with the same command and model.

## 2027-01-01 03:45 ET: review round 2 (gpt-6.3-astra, medium) (Opus orchestrator)
- **Result:** 32 findings: 4 P0, 12 P1, 10 P2, 6 P3. Different from round 1, and mostly deeper. All accepted in substance.
- **P0s and the answers:** (1) an agent at the default level could read too much, so the fence now blocks the home folder and opens only what is needed (D34); (2) linked worktrees share Git data, so each session gets an isolated repo that borrows from a project store agents can't write to (D5); (3) someone else could change an agent that runs on your computer, so a session fixes the agent's version and asks before using a changed one (D29); (4) CODE-0's scope was widened [details in the local notes].
- **Scope cut:** teams are out of CODE-5. CODE-6 needs its own design first, with six questions written down.
- **Shared contract:** Code drops its own pass table and uses Chat's schema; PR watching never wakes an agent by itself, following Chat's rule for work nobody asked for.
- **Chat session's contracts** (run pass, ledger, settings split, Git bundles) fit. Code no longer offers Approve on a notification by default, and Chat was told.
- **Next:** both drafters revise; the architecture builder tests the store and isolated-repo idea with real Git; then round 3.

## 2027-01-01 (ET, drafting) - Sonnet builder: experience half, review round 2
- **Did:** revised the experience draft for the second resolutions: "Also readable" folders and allowlist wording, each session has its own "copy", "Bring into my folder" for repos without a remote, agent-changed card, PR watching and outside-started work never wake anything, Ask first hidden where unproven, rewind and commit-sheet states, Recently deleted, leaving a workspace, team tasks kept for CODE-6, late-message and storage-full states, app Save and Publish, persona tasks. No product code, plan file or git change.
- **Read:** the binding resolutions, the second review, the current draft.
- **Decided:** one list named "Recently deleted" for sessions and copies; no Windows execution text, view only; dropped seven low-value T3 rows and one duplicate to hold the length.
- **Open:** the single relay phrase "An agent needs you" also shows for a finished or failed run if the phone cannot fetch the name.

## 2027-01-01 03:52 EST - Sonnet builder: engineering draft revised after review round 2
- Did: rewrote draft B (a working file outside the repo) to apply resolutions S1 to S31, with the later changes to S3, S7 and S31 and the job_id column. No product code or plan file changed.
- Read: the round 2 resolutions and review; BUBBLE_CHAT.md 4.0, 5.1 and 12 as they stand now.
- Tested in throwaway folders: project store plus session copies borrowing objects; node snapshots with GIT_DIR in the store; agent commit imported with fsck; compare-and-swap push to a local bare remote; one new branch brought into a person's repo with files untouched; hostile config, hooks, filters and attributes in a copy; a read-allowlist profile with sandbox-exec. Timed on this repo (read only) and on a synthetic 50,000-file repo. The SQL loads twice in in-memory sqlite3.
- Found: with one shared store, a copy that borrows from it can list and read other sessions' snapshot objects. Decided: split the store into base.git (borrowed) and store.git (not readable by runs).
- Also decided: every write into an existing copy is made by a process inside that session's fence.
- Open: LFS and submodules untested; a 50,000-file session copy took 17.5 s; the fence around the real harnesses is still a spike; BUBBLE_CHAT.md 5.1 still says the pass table is written as the Code plan writes it, which this draft no longer does.

## 2027-01-01 03:53 ET: round 2 fixes in, round 3 starting (Opus orchestrator)
- **Tested for real (Sonnet builder, throwaway folders):** isolated session repos that borrow objects, snapshots taken from outside the session, checked import of agent commits, push to a local remote, and bringing a branch into a person's repo without touching its files. Hostile Git settings, hooks and filters in a session ran nothing. Timings are in the plan.
- **The test changed the design:** with one store, a session could read other sessions' snapshots. It is now a borrowable base plus a private store.
- **Accepted from the builders:** a second neutral push phrase ("An agent stopped"); only changes to role, instructions, skills or AI app make a run wait; removal by an owner ends access at once, and only leaving offers an export.
- **Shared contract:** the run-pass schema is written in Chat's plan only; `code_sessions` keeps a `job_id` from a Chat card.
- **Next:** review round 3.

## 2027-01-01 03:53 ET: round 3 delayed, draft pushed (Opus orchestrator)
- **Round 3 did not run:** Codex answered "You've hit your usage limit ... try again at 7:59 AM". gpt-6.1-sol gives the same answer, so the limit is the account's, not the model's. No credits were bought. The same command is queued for just after 8:00.
- **Meanwhile:** a fresh Claude reviewer that hasn't seen this work reviews the plan. That is extra, and it doesn't count as the Codex round.
- **Pushed as a draft** so the work is safe. The plan says at the top that the last round is still to come.
- **Before this first push,** local paths, scratch paths and the owner's name in this log were shortened to neutral forms. No entry was removed. The original is in the git-ignored .claude/private folder.

## 2027-01-01 03:58 ET: independent Claude review; wording corrected (Opus orchestrator)
- **Correction:** the first pushed draft described CODE-0 in more detail than a public file should. The orchestrator had softened it once, but only in the assembled file, and the assembly script rebuilt it from the older text. The source text is fixed, the script now refuses such wording, and the detailed CODE-0 scope is in the git-ignored .claude/private folder until it ships. The earlier text stays in Git history, because force-pushing is not allowed here. The owner was told.
- **Review result (fresh Claude agent, read-only, ran throwaway experiments):** 2 P0, 5 P1, 10 P2, 6 P3. Resolutions follow in the next entry.

## 2027-01-01 (ET, drafting) - Sonnet builder: experience half, review round 3
- **Did:** revised the experience draft: one status table (adds Interrupted and Offline), Bring into my folder from CODE-1, delete warning for commits held only in the session, Recently deleted and Also readable in CODE-1, joining a project on add, Docker note, agent-changed card wording, web and desktop notifications in CODE-2, "Use as an app", T3 milestone column. No product code, plan file or git change.
- **Decided:** after CODE-3, Bring into my folder is still the header button when it is the only thing left to do, so a repo without a remote is not left without one.

## 2027-01-01 04:05 EST - Sonnet builder: engineering draft revised after the interim review
- Did: applied resolutions T1 to T22 to draft B (a working file outside the repo), then compared it with the experience draft and the milestone draft. No product code or plan file changed.
- Read: the resolutions, both other drafts, BUBBLE_CHAT.md (secrets, run passes, pause), BUBBLE_MARKET.md 6.9; the adapters' credential code; option names in the installed Claude Code and Codex programs (no sign-in data read).
- Checked: the SQL loads twice in in-memory sqlite3; one sandbox behaviour was tested with dummy data and reported to the orchestrator.
- Decided: Code points to Chat C0 for private secret passing; lists that grow have no CHECK; the app preview uses Market's route.
- Open: how each AI app signs in inside the fence is a spike; one release gate in the milestone draft needs rewording.

## 2027-01-01 04:05 ET: interim review resolved (Opus orchestrator)
- **P0s:** secrets go to runs by private file, never by environment or argument (Chat's plan owns this in C0, and it must be done before CODE-1); each session has its own AI app state, so nothing planted in a session is later run by the person's own app (D35).
- **P1s:** the agent version remembers what the owner approved, including skill contents; the keychain is closed inside the fence; deleting or cleaning up checks every branch and stash for commits found nowhere else; **Bring into my folder** works every time there are new commits; CODE-0 detail left the public file.
- **P2/P3:** one status table, Recently deleted in CODE-1, desktop and browser notifications in CODE-2, folder linking spelled out, missing routes, no CHECK lists in the SQL, Docker needs the separate yes.
- **Corrected by the builder:** the gate "can't read another program's environment" can't pass on a Mac. It now says that no secret of Bubble's is found there. Claude Code's sign-in without the keychain is the hardest open point, with a fallback written down and a question for the owner about the provider's terms.
- **Checked by script:** T3 IDs, code paths, SQL loads twice, no private paths or names, public-wording guard.
- **Next:** the same reviewer confirms the fixes; Codex round 3 after 8:00.

## 2027-01-01 04:08 ET: fixes confirmed, one more P0 closed (Opus orchestrator)
- The same reviewer checked its earlier findings: five fixed, two partly. Both gaps are closed: agents made before this are shown for approval at first pick, and removing a computer or a project's place also checks for commits found nowhere else.
- **New P0, there from the start:** a remembered yes to run a command without the sandbox could later cover a changed script. That yes is now never remembered: it's asked at the computer for each start, with the changed files shown.
- **Also fixed:** two snapshot columns had slipped into an SQL comment, so the tables loaded but lacked them (a check for that was added); cloned projects can link a folder at the first Bring; deleting while a computer is off; Compose described one way; a session you stopped yourself reads "Paused" and doesn't notify.
- **Agreed with Chat:** secrets belong to one process, and "Start again" after a restored backup is in Chat's C0, with Code's sessions and jobs joining it in CODE-1.
- **Next:** Codex round 3 after 8:00 on this version, then the cross-check.

## 2027-01-01 04:42 ET: Codex round 3 dropped by the owner; cross-check done (Opus orchestrator)
- **The owner said not to worry about Codex and to continue.** The queued run was cancelled. A fresh Claude reviewer does the final round with the same prompt instead.
- **Cross-check against BUBBLE_CHAT.md and BUBBLE_MARKET.md as pushed:** every line in them that mentions Code was compared with this plan. They agree on the switch, run passes, ledger, secrets, trust and unattended work, approvals on the lock screen, team coding staying in Chat, Git bundles, previews and publishing. One row of the plan's table had text in the wrong column and is fixed.
- **Added:** a table of what each Code milestone waits for from the other plans and the other way round, and a short map from the owner's brief to where it is answered.

## 2027-01-01 04:46 ET: final round, by a fresh Claude reviewer (Opus orchestrator)
- **Result:** 2 P0, 4 P1, 5 P2, 1 P3 group. It proved the P0s with throwaway experiments. All twelve are fixed.
- **P0s:** both were about code leaving the sandbox. New decision D36: unsandboxed runs, Open in Terminal and Open in editor only ever use a clean checkout Bubble makes from a snapshot, which agents can't touch.
- **P1s:** clean-up now also finds work on a detached HEAD and changed ignored files; kept copies are made whole so they open without the base; the "test suite" criterion names what can't run inside a sandbox on a Mac; two lines of this log were shortened because the repo is public (originals in the local notes).
- **P2s:** a state for a session whose copy is gone; patch storage accepts two equal patches; the sandbox's full block list is written down; secrets belong to a process everywhere; the AI app's own options stay in Chat, as Chat's plan says.
- **Tested by the orchestrator in a throwaway folder:** a planted Git setting ran from an agent's copy and not from a clean checkout; the wider check finds a detached commit that a branch check misses; a copy made whole still opens after its base is gone.
- **Next:** the same reviewer confirms; then done.

## 2027-01-01 04:50 ET: confirmation round and Chat's last cross-check (Opus orchestrator)
- **Reviewer:** no P0 left; five P1s, all about the clean checkout added last round. Fixed: its Git folder is made last, after the install and after every install process has ended; editor and shell files the agent changed are left out until the person includes them; each unsandboxed run gets a fresh folder; Refresh never overwrites the person's edits; setup outside the sandbox hands back only dependency folders; cancelling a re-prepared old session keeps it. Its three P2s are fixed too.
- **Tested:** an install script planted its own Git settings, and nothing it planted ran in the finished checkout.
- **Chat's five points are in:** secrets per process everywhere, hiding them from Claude Code and Codex is Code's in CODE-1, the ledger's `sent` call, Pause all from Chat C1, Chat's one notification sender and quiet hours. Output style and verbosity are Code's after all: Chat's current text says so.
- **Next:** a yes or no on the five P1s, then done.

## 2027-01-01 04:51 ET: finished (Opus orchestrator)
- **Reviewer's verdict:** no P0 or P1 remains. Its four P2s were fixed as well.
- **Market's last points are in:** one live app per page, and Publish opens the Market website. Chat and Market both say nothing is open with this plan.
- **Reviews in total:** two Codex rounds (gpt-6.3-astra; 30 and 32 findings) and four passes by two fresh Claude reviewers. Codex round 3 was dropped at the owner's word.
- **What still has to be proven by building, each with a test and a fallback in the plan:** Claude Code and Codex inside Bubble's sandbox, their sign-in without the keychain, live approvals, and speed on very large repos.
- **Waiting on the owner:** the open questions in the plan, releasing the separate fix, who may merge, and whether the three background documents are published.
- **Next:** nothing for this session. Building starts with CODE-0.
