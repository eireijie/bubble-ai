# T3 Code teardown

A feature-by-feature study of T3 Code v0.1.18 (commit `54edf6af`, released 2026-12-26), made on 2027-01-01 to drive [BUBBLE_CODE.md](BUBBLE_CODE.md).

**How it was made.** Sonnet builders read the source and docs, one area each. Paths such as `apps/web/src/...` are in the [T3 Code repository](https://github.com/pingdotgg/t3code). One builder also ran T3 Code for real: the official package, inside a sandbox, with a throwaway home, a fake agent and a headless browser. Values come from the source unless the text says they were measured. Each area ends with what could not be determined. The installed app was left alone, because it holds the owner's real data. Names under `shots/` are screenshots from the live run; they were not committed.

**One correction made while writing.** A first reading of the source said the diff has no word highlighting. The live run showed that it does (DIFF-42, RUN-41). Claims that rest on source alone can be wrong in the same way.

**License.** T3 Code is MIT (Copyright 2026 T3 Tools Inc.). Code can be reused if the copyright and license notice are kept. Its `TRADEMARK.md` keeps the names, logos, icons and visual trade dress out of that permission. Bubble takes ideas and behaviour, and never the brand or its look.

**Reading the verdicts.** MATCH: do the same. IMPROVE: same idea, done better. SKIP: don't build. LATER: worth having, not in the first version. Each builder judged its own area, so verdicts here sometimes differ. **Where this file and the plan disagree, the plan decides.**

| Area | IDs | Rows |
|---|---|---|
| App shell, sidebar, projects, threads | SHELL | 155 |
| Composer | COMP | 128 |
| Conversation timeline | TIME | 107 |
| Right panel, diffs, files | DIFF | 111 |
| Git, pull requests, issues, workflows | GIT | 110 |
| Terminal, preview, palette, shortcuts | TERM | 108 |
| Settings, onboarding, usage | SET | 248 |
| Design system and motion | VIS | 97 |
| Server architecture | ARCH | 62 |
| Phone and desktop shell | MOB | 116 |
| The live run, measured | RUN | 49 |
| **Total** | | **1,291** |

## The ten things that matter most

1. **The sidebar is an inbox.** Quiet rows fade, so contrast means "needs you", and activity never reorders rows (SHELL-32, SHELL-47). Match.
2. **Per-turn diffs from hidden Git snapshots** (DIFF-34, ARCH-23). Match, and keep the patch on the hub.
3. **A calm work log:** one live line, grouped steps, and "Worked for X" when done (TIME-18, TIME-49). Match.
4. **Queue and steer as first-class actions** (COMP-25, ARCH-09, ARCH-10). Match, with drafts on the hub too.
5. **Resume by sequence number, else a bounded snapshot** (ARCH-36, ARCH-37). Match.
6. **Tool output loads only when opened** (TIME-28, ARCH-39). Match.
7. **One Git button that knows the next step** (GIT-01). Improve: show it always, and show the files before pushing.
8. **Full access is the default and its label is hidden** (COMP-106, ARCH-21). Do the opposite.
9. **Worktrees arrive without env files or ports** (GIT-46). Improve: this is where sessions fail in practice.
10. **The size.** About 190 settings, 13 kinds of panel tab and 124 phone routes. Don't follow.

---

## App shell, sidebar, projects and threads

T3 Code v0.1.18 is a two-pane app: a resizable thread sidebar and one main view (chat, draft, or page). The sidebar is the product's inbox: one flat list of threads across all projects and all connected computers, ordered by hand or by recency, with five sections (Pinned, Active, Working, Snoozed, Settled). It works because a thread is a task with a lifecycle (settle = done, snooze = later, archive = gone), because status is readable at a glance from a two to three line card, and because every list action is optimistic, undoable for 5 seconds, and reachable by keyboard. Projects are a filter and a label, not the tree (a project-folder tree is an opt-in "boring sidebar"). Paths below are relative to ``; `web/` means `apps/web/src/`, `crt/` means `packages/client-runtime/src/`.

### Feature inventory

Window and shell

| ID | Feature | Exact behaviour | Source (path:line) | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| SHELL-01 | Two-pane layout | `SidebarProvider` > left `Sidebar` (offcanvas, resizable) + route content + global overlays (announcer, recent-thread switcher, sidebar toggle) | web/components/AppSidebarLayout.tsx:456-524 | MATCH | Simplest frame that works |
| SHELL-02 | Frameless window | macOS `hiddenInset`, traffic lights x=16, y=52/2-7=19; Windows/Linux `hidden` + titleBarOverlay height 40 (win) / 52 (linux) | apps/desktop/src/window/DesktopWindow.ts:438-459, :67, :78-79 | MATCH | Bubble's Electron app already handles this; keep one 52px top strip |
| SHELL-03 | Window size memory | default 1100x780, min 400x360; bounds and maximized saved (500ms debounce), restored only if they fit a current display | apps/desktop/src/settings/DesktopAppSettings.ts:62-76; DesktopWindow.ts:111, :585-605 | MATCH | Expected |
| SHELL-04 | Traffic-light inset | `--workspace-controls-left` = 90px on mac unless fullscreen; titlebar content shifts in when sidebar is hidden | web/components/AppSidebarLayout.tsx:62, :440-444; web/workspaceTitlebar.ts:3-4 | MATCH | Needed with a hidden titlebar |
| SHELL-05 | Brand + home | "T3 Code" wordmark top-left links to `/`; no-op if the home draft is already open | web/components/sidebar/SidebarChrome.tsx:213-236 | IMPROVE | "Back goes home" rule: Bubble's home should be last chat, not a fresh draft |
| SHELL-06 | Back/forward buttons | desktop only, beside brand; disabled when no history; `mod+[` / `mod+]` | SidebarChrome.tsx:72-77, :181-211; packages/shared/src/keybindings.ts:70-71 | SKIP | Two more buttons; keep the shortcuts only |
| SHELL-07 | Sidebar footer utility row | icons: Settings, Pull requests, Issues, Usage, Wrapped 2026; warning dot on Settings for MCP failures; becomes a single "Back" row on utility pages | SidebarChrome.tsx:253-371 | IMPROVE | Too many. Settings (+ at most one more) |
| SHELL-08 | Hide footer entries | Pull requests / Issues / Usage can be hidden | SidebarChrome.tsx:260, :312-337 | SKIP | Don't ship what needs hiding |
| SHELL-09 | Footer pills | desktop update pill, provider update pill, architecture warning, host-pressure warning (dismiss 1 hour / until tomorrow / until it clears) | SidebarChrome.tsx:341-388; SidebarHostPressureWarning.tsx:123-143 | IMPROVE | One quiet update dot; device overload belongs on the device |
| SHELL-10 | Environment identification | optional colored backdrop or text pill in the sidebar header to tell builds/stages apart | SidebarChrome.tsx:54-110 | SKIP | Developer-only |
| SHELL-11 | Tray (Windows/Linux) | close-to-tray with Open / Quit menu; none on mac | apps/desktop/src/window/DesktopTray.ts:47-135 | MATCH LATER | Bubble daemon/hub runs anyway |
| SHELL-12 | Desktop menu actions | `open-settings`, `sidebar.toggle`, workspace focus next/prev | AppSidebarLayout.tsx:260-277, :369-372 | MATCH | Cheap |
| SHELL-13 | Region focus cycling | F6 / Shift+F6 (also mod+F6) moves focus between sidebar, main, panels, even out of a terminal | AppSidebarLayout.tsx:146-171; keybindings.ts:65-69 | MATCH LATER | Good a11y, not v1 |

Sidebar chrome, resize, narrow screens

| ID | Feature | Exact behaviour | Source | Verdict | Why |
|---|---|---|---|---|---|
| SHELL-14 | Drag to resize | default 256px (16rem); min max(208px, 13 x interface font px, brand width); max viewport - 640px; drag refused if main would drop under 640px; width saved locally | web/components/threadSidebarWidth.ts:1-38; AppSidebarLayout.tsx:499-511 | MATCH | Exact, humane limits |
| SHELL-15 | Drag past min to collapse | collapses when the dragged width goes under 25% of the minimum (ratio 0.75) | web/components/ui/sidebar.tsx:44, :556-567 | MATCH | |
| SHELL-16 | Double-click rail resets width | removes stored width | AppSidebarLayout.tsx:433-440, :513 | MATCH | |
| SHELL-17 | Restore handle | when collapsed, a 16x64px hot zone at left 8px, vertically centred; hover shows a bar; click opens; drag >=48px restores | ui/sidebar.tsx:502-588 | MATCH | Nice, invisible until needed |
| SHELL-18 | Toggle button and `mod+b` | button fixed at top-left above everything; `mod+b` skipped when rich-text composer has a selection (bold); state saved `chat_thread_sidebar_open`; focus moves to the outside trigger if it was in the sidebar | AppSidebarLayout.tsx:279-400, :463; ui/sidebar.tsx:144-170 | MATCH | Focus detail is worth copying |
| SHELL-19 | Narrow screens | under 768px sidebar is a sheet, width 100vw-12px; stays mounted while closed so thread shortcuts work; any navigation closes it | ui/sidebar.tsx:31-32, :117, :372-420; Sidebar.tsx:1736-1760 | IMPROVE | Bubble iPhone is native; web narrow layout can be the same idea |
| SHELL-20 | Resize is cheap | during drag only the two width targets are written; the CSS variable is committed on release | ui/sidebar.tsx:542-556 | MATCH | Technique to copy |

Header: search, project filter, new thread

| ID | Feature | Exact behaviour | Source | Verdict | Why |
|---|---|---|---|---|---|
| SHELL-21 | Header row | one 32px row: Search field, project filter icon, New thread icon | web/components/sidebar/SidebarThreadHeader.tsx:72-128 | MATCH | Three controls, no title. Exactly the density wanted |
| SHELL-22 | New thread button | opens project picker when more than one project is open; reuses current project if only one (no env filter) or the sidebar is filtered to one project; Shift+click = current project; disabled with no projects; tooltip teaches Shift | Sidebar.tsx:3747-3795; Sidebar.logic.ts:1180-1220 | IMPROVE | Bubble should default to current project and offer the picker inside the draft |
| SHELL-23 | Project filter menu | searchable, virtualized combobox: "Add project", "All projects", then projects with icon, env badge, pin button, gear; Shift+click or Shift+Enter multi-selects; right-click / Shift+F10 / ContextMenu opens project settings; `thread.pin` key pins highlighted project | web/components/sidebar/SidebarProjectScopeMenu.tsx:96-498 | IMPROVE | Keep filter; drop multi-select and gear-in-row |
| SHELL-24 | Filter chip | when filtered, an outline chip under the header lists project names with an X ("Show all projects"); trigger shows up to 2 stacked icons | Sidebar.tsx:3845-3875; SidebarProjectScopeMenu.tsx:345-385 | MATCH | Filtered state is never hidden |
| SHELL-25 | Filter auto-widens | opening a thread the filter hides (link, palette, history) adds its project to the filter | web/components/sidebar/routeReveal.ts:111-134; Sidebar.tsx:1275-1300 | MATCH | Prevents "where did my row go" |
| SHELL-26 | Environment filter | inside the same menu: "All environments" + checkbox per machine ("This machine" tag); also hides their drafts and search hits; remembered per device; new machines visible by default; warning dot on the trigger when filtered | SidebarEnvironmentFilter.tsx:40-101; Sidebar.tsx:1313-1330; SidebarProjectScopeMenu.tsx:379-384 | MATCH LATER | Bubble has devices; useful once there are 3+ |
| SHELL-27 | Per-scope scroll reset | changing filter clears multi-selection and scrolls list to top | Sidebar.tsx:1219-1225 | MATCH | |

Sections and ordering

| ID | Feature | Exact behaviour | Source | Verdict | Why |
|---|---|---|---|---|---|
| SHELL-28 | Five sections | precedence snoozed > settled > pinned > working > active; Working only when enabled, unpinned, ungrouped | crt/state/threadList.ts:170-185, :300-320 | IMPROVE | Pinned / Active / Done / Later is enough; Working adds a section for something a status already says |
| SHELL-29 | No "Active" header | Pinned and Active have no label; dashed labels "Pinned"/"Active" appear only while dragging | SidebarListMarkers.tsx:82-118; Sidebar.tsx:4290-4310 | MATCH | Zero chrome at rest |
| SHELL-30 | Shelves | Working, Snoozed, Settled are collapsed by default, pushed to the bottom (`mt-auto`), header = label + count + chevron; open state saved; a collapsed shelf still shows the open thread | Sidebar.tsx:573-590, :4380-4445; threadList.ts:395-425 | MATCH | Very calm |
| SHELL-31 | Settled paging | shows 10, "Show N more" adds 25; older ones load from server; "Loading", "Could not load older threads. Retry" | threadList.ts:36-37; Sidebar.tsx:4470-4510 | MATCH | |
| SHELL-32 | Active order is manual | new/returned threads go to top by implied key from max(createdAt, unsettledAt); activity does not move rows; drag writes an order key | crt/state/threadSort.ts:520-560 | MATCH | Rows never jump under the pointer. Most important ordering choice |
| SHELL-33 | Pinned order | manual keys; new pin goes on top | threadSort.ts:260-330; web/hooks/useThreadActions.ts:232-240 | MATCH | |
| SHELL-34 | Settled order | newest settledAt, else latest activity | threadSort.ts:75-100 | MATCH | |
| SHELL-35 | Snoozed order | earliest wake first | threadList.ts:52-62 | MATCH | |
| SHELL-36 | Working section (beta, on by default) | running/waiting unpinned threads move to a collapsed Working shelf; they return to the top of Active when they finish/fail/need input; ordered by send | packages/contracts/src/settings.ts:646; threadList.ts:300-320 | SKIP | Rows teleporting between sections is the opposite of SHELL-32 |
| SHELL-37 | Project-folder view ("boring sidebar", off) | folders with icon, name, pin, status dot, hidden count, chevron, hover "+"; shows 6 threads then "Show N more/Show less"; disables Working and active reorder | SidebarProjectFolderHeader.tsx:46-225; crt/state/threadListLayout.ts:476; settings.ts:610 | IMPROVE | For a single user with few repos, folders may be the better default; decide once, don't ship both |
| SHELL-38 | Folder status dot | worst of attention (amber) > failed (red) > unread (green) > working (blue) | SidebarProjectFolderHeader.tsx:13-29 | MATCH | If folders ship |
| SHELL-39 | Manual project order | drag folder headings (Project order = Manual); pinned stay above | SidebarProjectFolderHeader.tsx:123-158; Sidebar.tsx:1400-1418 | MATCH LATER | |
| SHELL-40 | Project sort setting | `updated_at` (default) / `created_at` / `manual`; thread sort `updated_at` / `created_at` (user-authored messages only) | settings.ts:94-100; threadSort.ts:160-205 | SKIP | A sort menu nobody needs |
| SHELL-41 | Logical project grouping | same repo on several machines = one project; modes "Group by repository" (default), "by repository path", "Keep separate", with per-checkout override | web/sidebarProjectGrouping.ts:18-30; settings.ts:102-108 | IMPROVE | Auto-group by git remote, no setting |

Thread row: content

| ID | Feature | Exact behaviour | Source | Verdict | Why |
|---|---|---|---|---|---|
| SHELL-42 | Card row (pinned/active/working) | line 1: project icon, project name, time or status; line 2: title; line 3: machine, then terminals, subagents, PR, issues, provider icon | packages/shared/src/sidebarRowLayout.ts:49-62; SidebarThreadRow.tsx:2185-2365 | IMPROVE | Two lines: title + status; project · branch. Drop provider/machine unless they differ |
| SHELL-43 | Slim row (settled/snoozed) | one 36px line: dimmed grey project icon (colour on hover), title, issues/terminal icons, time or wake time | SidebarThreadRow.tsx:1883-2182 | MATCH | Done work visually recedes |
| SHELL-44 | Configurable row layout | Settings can drag 11 items between 3 lines + hidden, forms wide/compact, truncate/wrap, up to 6 spacers; agents can set it | crt/threadRowLayout.ts:25-80; sidebarRowLayout.ts:28-34, :66 | SKIP | Pure over-build; design one good row |
| SHELL-45 | Empty lines fold | middle/bottom collapse when nothing to show | threadRowLayout.ts:150-170; SidebarThreadRow.tsx:1819-1860 | IMPROVE | Use fixed row heights; variable heights make the list jitter |
| SHELL-46 | Title | `text-sm`, medium; normal weight and dimmed when receded; truncates (option: 2-line wrap); shimmer while regenerating | SidebarThreadRow.tsx:1388-1451 | MATCH | |
| SHELL-47 | Receding rows | working/preparing/waiting, and read+idle rows, lower contrast; working also opacity 0.7 until hover; input/action/request, active and selected never recede | crt/state/threadStatus.ts:115-140; SidebarThreadRow.tsx:1308-1330 | MATCH | Best idea in the row: contrast = "does this need me" |
| SHELL-48 | Status in the time slot | priority: Approval > Input / Needs you > Request (guest) > Connecting/Reconnecting/Offline > Waiting (on child) > Setting up > Working/Goal > Waiting (idle) > Limited > Failed > (ready) Woke > Done (unread) > time | threadStatus.ts:55-100; SidebarThreadRow.tsx:815-862 | MATCH | One slot, one thing, worst wins |
| SHELL-49 | Status labels + icons + colour | Working (dashed circle, info blue) with live duration; Waiting (dot-dashed circle, muted); Approval (shield, amber); Input (help circle, indigo); Needs you (user-alert, indigo); Request (user, guest colour); Limited (alert, amber); Failed (alert, red); Done (check circle, green); Woke (alarm, blue); offline states (unplug, muted). 14px icon + word | SidebarThreadRow.tsx:708-862 | IMPROVE | Keep icon+word for needs-me states; Working can be a small spinner-free dot + timer; use line icons (they use filled) |
| SHELL-50 | Working timer | "12s", then minute steps "5m", "1h 4m"; ticks on a shared second clock, server-clock corrected, paused when window hidden | crt/state/models.ts:518-529; SidebarThreadRow.tsx:231-265 | MATCH | |
| SHELL-51 | Relative time | "now", "5m", "3h", "2d" of last activity (user message or run timestamps); updates on a minute tick only in the label | crt/relativeTime.ts:48-68; SidebarThreadRow.tsx:207-215 | MATCH | |
| SHELL-52 | Done = unread | completed run newer than lastVisitedAt; interrupted/cancelled/quiet runs never count; visiting (window visible and focused) marks read | threadStatus.ts:35-50; web/components/chat/ThreadVisitWatermark.tsx:45-75 | MATCH | Unread must require focus |
| SHELL-53 | Failed clears on view | opened failure reads as ready again | threadStatus.ts:102-113 | MATCH | |
| SHELL-54 | Read state syncs | server holds lastVisitedAt; local fallback for old servers; mark-unread rewinds it | Sidebar.logic.ts:1105-1115; useThreadActions.ts:272-320 | MATCH | Hub must own read state for iPhone + web |
| SHELL-55 | Mark unread | menu item only after a completed run and while not running; `thread.toggleRead` unbound | threadActionMenu.logic.ts:170-185 | MATCH | |
| SHELL-56 | PR badge | glyph coloured by state open/draft/closed/merged + number; stack shows stack glyph + layer count; multi-PR "+N"; click opens right panel (or browser); hover preview | ThreadStatusIndicators.tsx:436-545; SidebarThreadRow.tsx:1452-1468 | MATCH | Bubble already has task branches/PR merge; put one badge |
| SHELL-57 | Issue badge | linked issue key + state; click opens panel | SidebarThreadRow.tsx:1469-1490 | SKIP LATER | No tracker integration |
| SHELL-58 | Terminal indicator | teal terminal icon, 2s stepped pulse, click opens that terminal | ThreadStatusIndicators.tsx:1096-1175 | MATCH LATER | Useful: shows a dev server is still up |
| SHELL-59 | Subagent count | bot icon + N with "N subagents running" | SidebarThreadRow.tsx:1631-1648 | MATCH | |
| SHELL-60 | Worktree / branch indicator | folder-git icon tooltip "Worktree: path (branch)"; branch text middle-truncated; hidden if checkout no longer exists | ThreadStatusIndicators.tsx:1177-1210; Sidebar.logic.ts:128-135 | MATCH | Middle truncation matters for branch names |
| SHELL-61 | Machine label | environment name on the card bottom line when present | SidebarThreadRow.tsx:1566-1615 | IMPROVE | Show only when it is not the usual device |
| SHELL-62 | Provider icon stack | current provider, earlier providers greyed and overlapped after hand-off; account badge if 2 instances | SidebarThreadRow.tsx:270-320 | IMPROVE | Bubble shows the agent (name/avatar), not the model vendor |
| SHELL-63 | Draft marker | amber square-pen icon and amber-tinted row when the thread has unsent text; X on hover discards | SidebarThreadRow.tsx:1497-1515 | MATCH | |
| SHELL-64 | Pin marker | small pin on row; hover turns into pin-off, click unpins | SidebarThreadRow.tsx:1518-1555 | MATCH | |
| SHELL-65 | Pending sync | "Pending" (tooltip "Waiting to sync with its environment") replaces status while an offline settle/snooze is queued | SidebarThreadRow.tsx:190-203 | MATCH LATER | iPhone offline actions |
| SHELL-66 | Host pressure on row | warning icon when this thread's processes are overloading the machine | SidebarThreadHostPressure.tsx:1-60 | SKIP LATER | |
| SHELL-67 | Hover card | right of the row, top aligned, 4px gap, max 320px, glass: title; project; machine; branch; worktree path; "You're currently checked out on another branch."; model · account; "Handed off from X"; "N terminal processes running"; "Usage limit reached" / "Error occurred"; linked PR list | web/components/ThreadHoverCard.tsx:6-59; SidebarThreadRow.tsx:321-495 | MATCH | Detail lives here so the row can stay small. Suppressed while renaming, menu open, dragging |
| SHELL-68 | Hover actions | time/status swaps for Snooze (clock) + Settle (check + "Settle" on cards) + discard draft; settled row: Un-settle; snoozed: Wake. Shown on hover or keyboard focus only (focus-visible, not focus) | SidebarThreadRow.tsx:2050-2180, :2250-2335 | IMPROVE | Keep one: Done. Snooze in menu |
| SHELL-69 | Row accessibility | `role=button`, label "title, status, project", `aria-current=page` | Sidebar.logic.ts:83-93 | MATCH | |

Selection, activation, rename, titles

| ID | Feature | Exact behaviour | Source | Verdict | Why |
|---|---|---|---|---|---|
| SHELL-70 | Click | opens; clicking the already-open row returns focus to the composer (or terminal) | Sidebar.tsx:1863-1918 | MATCH | |
| SHELL-71 | Multi-select | mod+click toggles (seeding with the open thread), shift+click ranges over visible order; selected rows tinted; plain navigation clears | Sidebar.tsx:1863-1885, :1700-1712 | MATCH | Cheap and expected |
| SHELL-72 | Rename | double-click, F2, or menu "Rename…"; inline input selects all; Enter/blur commits, Esc cancels; empty gives warning "Thread title cannot be empty"; IME-safe | SidebarThreadRow.tsx:957-1005, :1191-1225; Sidebar.tsx:1826-1862 | MATCH | Exactly right, no dialog |
| SHELL-73 | Provisional title | first message truncated (50 chars) becomes the title at send | web/components/ChatView.logic.ts:1662-1690; packages/shared/src/String.ts:56-64 | MATCH | Row is never "Untitled" |
| SHELL-74 | Automatic title | server asks a text model after first message (45s timeout, 2 retries, exponential 2s); max 120 chars + "..."; never overwrites a title the user set; reads attachments and fork source | apps/server/src/orchestration-v2/ThreadTitleRegenerationService.ts:63, :225-262; Orchestrator.ts:944-968; packages/provider-core/src/server/textGenerationUtils.ts:51-73 | MATCH | Bubble hub should do this with its cheapest model; respect "renamed" flag |
| SHELL-75 | Regenerate title | menu item (and bulk "Regenerate titles (N)"); label "Regenerating…" disabled while running; may say the model declined | threadActionMenu.logic.ts:520-535; Sidebar.tsx:2790-2800 | IMPROVE | Keep single; drop bulk |
| SHELL-76 | Title instructions setting | global or per project | docs/user/thread-sidebar.md "Titles" | SKIP | |
| SHELL-77 | Intent prefetch | hover 150ms (mouse) or pointerdown loads the thread; released 1s after leave | web/components/sidebar/useThreadIntentPrefetch.ts:7-52 | MATCH | Makes opening feel instant |
| SHELL-78 | Reveal open row | every route change and mount scrolls the open row into view (`block: nearest`), unless under the pointer | routeReveal.ts:39-105 | MATCH | |
| SHELL-79 | Shift guard | a row moved by the app (not the user) ignores presses for 500ms; user-caused moves (within 500ms of own input) don't count | web/components/Sidebar.shiftGuard.ts:1-7 | MATCH | Excellent: no misclick when a list reorders |
| SHELL-80 | Files dropped on a row | opens the thread and attaches the files to its composer | Sidebar.tsx:1736-1780; SidebarThreadRow.tsx:1226-1236 | MATCH LATER | |
| SHELL-81 | Folders dropped on sidebar | desktop adds them as projects; overlay "Drop folders to add projects"; web: "Dropping folders needs the desktop app"; files: "Only folders can be added as projects" | SidebarFolderDrop.tsx:24-140 | MATCH | Best add-project gesture |

Lifecycle: settle, snooze, archive, delete, undo

| ID | Feature | Exact behaviour | Source | Verdict | Why |
|---|---|---|---|---|---|
| SHELL-82 | Settle (done) | moves to Settled, clears pin/snooze/order; any new message or activity reactivates; closes idle terminals | Sidebar.logic.ts:760-795; useThreadActions.ts:869-905; docs/user/thread-sidebar.md | MATCH | The core triage verb; name it "Done" |
| SHELL-83 | Settle advances | settling the open thread opens the next non-settled, non-snoozed row (wraps); none left = new draft in same project; re-validated after server reply; only if you are still on it | Sidebar.tsx:1919-2010; Sidebar.logic.ts:64-79; web/settleAndAdvance.ts:1-38 | MATCH | Inbox-zero flow. Copy exactly |
| SHELL-84 | Send and go next | mod+Enter in an idle thread sends then opens the next row (no wrap) | Sidebar.tsx:2012-2022; web/advanceToNextThread.ts:1-18 | MATCH LATER | Power-user, cheap once SHELL-83 exists |
| SHELL-85 | Auto-settle | server settles after 7 days idle (1-90, or off) or when the PR merges/closes (default on); blocked by running work, pending question/approval; per-thread "Never"; option keep threads with a PR | settings.ts:109-118, :1702-1705; docs/user/thread-sidebar.md "Settlement rules" | MATCH | Keeps the list short with no effort. One setting, not four |
| SHELL-86 | Drag sweep | press a Settle/Un-settle/Wake button and drag over rows of the same section to apply to a range; leaving the list cancels; Esc cancels | Sidebar.tsx:2267-2335; Sidebar.logic.ts:395-407 | SKIP | Clever, undiscoverable; multi-select covers it |
| SHELL-87 | Snooze presets | In 1 hour, In 3 hours, This evening 18:00 (omitted if past), Tomorrow 09:00, Next week (Mon 09:00), Indefinitely, Custom…; duplicate minutes removed; labels show wake time | settings.ts:150-160; crt/state/threadSettled.ts:225-330 | IMPROVE | 3 presets + Custom is enough |
| SHELL-88 | Custom snooze dialog | toggle "Date and time" / "Duration"; calendar + time or number + unit; errors "Choose a valid date and time in the future." / "Enter a positive duration."; link "Edit snooze options" | web/components/CustomSnoozeDialog.tsx:40-280 | MATCH LATER | |
| SHELL-89 | Snooze rules | blocked while approval/question-tool request pending or turn queued (2 min grace); wakes early on approval, new question, failure, guest message; completions do not wake | threadSettled.ts:50-160 | MATCH | Right semantics: agent keeps working silently |
| SHELL-90 | Woke marker | woken thread shows blue alarm "Woke" until visited; menu "Dismiss Woke notification" | threadSettled.ts:165-200, :470-490; SidebarThreadRow.tsx:495-600 | MATCH LATER | |
| SHELL-91 | Wake label | "∞", "5m", "3h", "2d" (rounded up) with alarm icon | threadSettled.ts:340-360 | MATCH LATER | |
| SHELL-92 | Archive | removed from list and search, in Settings > Archive; disabled while running; optional confirm (off) `Archive thread "X"?`; refuses new messages | useThreadActions.ts:382-470; settings.ts:541 | SKIP | Settle + Delete is enough. Two "put away" verbs confuse |
| SHELL-93 | Delete | confirm on by default: `Delete thread "X"?` / "This permanently clears conversation history for this thread."; if worktree now orphaned ask "Delete the worktree too?"; stops the session; side chats and subagents cascade; opens the newest other thread in the project | useThreadActions.ts:472-760, :1055-1085; settings.ts:543; Sidebar.logic.ts:1400-1440 | MATCH | Worktree question is essential for Bubble's per-task worktrees |
| SHELL-94 | Unpin confirm (off) | optional `Unpin thread "X"?` | settings.ts:544; useThreadActions.ts:960-1010 | SKIP | |
| SHELL-95 | Undo | settle, snooze, unpin, archive, discard draft: one compact line in the sidebar footer ("Settled 3, mod+z to undo"), 5s, consecutive same-kind actions grouped and undone together; `mod+z` wins over text fields until any other key or edit; refused undos keep the notice; screen reader announcement | web/hooks/showThreadUndoNotice.ts:130-300; SidebarThreadUndoNotice.tsx:40-103; AppSidebarLayout.tsx:186-250 | MATCH | Undo instead of confirm, never covers content. Docs say "toast"; code is an inline footer notice |
| SHELL-96 | Optimistic drop | dropped row holds its new place until the server confirms; failure snaps back + toast "Failed to …"; another pickup blocked meanwhile | Sidebar.tsx:2779-2900 (isOptimisticDropReleased is the release rule) | MATCH | |
| SHELL-97 | Offline triage | settle/snooze queue on device and sync; server wins if thread changed | docs; SidebarThreadRow.tsx:190-203 | MATCH LATER | |

Context menus

| ID | Feature | Exact behaviour | Source | Verdict | Why |
|---|---|---|---|---|---|
| SHELL-98 | Row menu (native on desktop, min 176px, no icons) | G1: Pin/Unpin, Snooze▸/Wake, Settle/Un-settle, Mark unread. G2: Rename…, Regenerate title, Organize▸ (Add/Move to group…, Remove from group, Move to project…, Turn into project; single item shown directly). G3: Pop out, Hand off▸ (Continue on another machine…, Share with guest…), Copy link, Copy other▸ (Thread ID, Branch, Path). G4: Archive, Delete… | threadActionMenu.logic.ts:420-590; Sidebar.tsx:3384-3480 | IMPROVE | Bubble: Pin, Rename, Done, Snooze▸, Copy▸, Delete. Six |
| SHELL-99 | Shortcut hints in menu | only in the open thread's menu (they act on the open thread) | threadActionMenu.logic.ts:255-280, :180 | MATCH | Honest hinting |
| SHELL-100 | Read-only clients | disabled items rather than hidden; toast "Thread action unavailable" | threadActionMenu.logic.ts:395-420; Sidebar.tsx:971-993 | SKIP | Single owner |
| SHELL-101 | Bulk menu | Unpin (n), Snooze (n)▸, Settle (n), Mark unread (n), Regenerate titles (n), Add/Move to group▸, Remove from group, Delete (n) (one confirm "Delete N threads?") | Sidebar.tsx:3038-3325 | IMPROVE | Done, Snooze, Delete only |
| SHELL-102 | Draft menu | Copy▸ (Path, Branch), Project settings, Discard draft | threadActionMenu.logic.ts:60-105 | MATCH | |
| SHELL-103 | Folder menu | New thread, Copy path, Pin/Unpin project, Project settings | Sidebar.tsx:1431-1475 | MATCH LATER | |
| SHELL-104 | Header menu (same actions + extras) | Find in thread, New thread on <branch>, Auto-settle behavior▸ Follow settings/Never, Project settings | threadActionMenu.logic.ts:592-714 | MATCH | "New thread on this branch" is very useful |

Drag and drop

| ID | Feature | Exact behaviour | Source | Verdict | Why |
|---|---|---|---|---|---|
| SHELL-105 | Drag between sections | 6px activation, vertical only; onto Pinned = pin, Settled = settle, Active = unpin/un-settle/wake; row shows a verb badge (Pin, Unpin, Settle, Un-settle, Wake) and dashed section labels; snoozed cannot be a target | Sidebar.tsx:996, :2390-2505, :2779-2900; SidebarThreadRow.tsx:675-700; Sidebar.logic.ts:380-393 | MATCH | The verb badge removes guesswork |
| SHELL-106 | Drag out as context | leaving the sidebar horizontally turns the drag into a chip to drop on a composer (attaches thread reference) | Sidebar.tsx:2190-2247; chat/threadContextDrag.ts | MATCH LATER | |
| SHELL-107 | Drag onto a project folder | opens "Move to project…" preselected (folder view) | Sidebar.tsx:2148-2190 | SKIP | |
| SHELL-108 | Auto-scroll tuning | only bottom/top 5% edge, acceleration 3 (dnd-kit default was too fast) | Sidebar.tsx:999 | MATCH | |
| SHELL-109 | Touch drag | needs TOUCH_SLOP + moves, so scrolling still works | Sidebar.pointer.ts:80-95 | MATCH | Web on phone |

Thread groups (beta, off)

| ID | Feature | Exact behaviour | Source | Verdict | Why |
|---|---|---|---|---|---|
| SHELL-110 | Groups across projects/machines | named, optional icon/colour; dialog pick or create; drop on heading to add | ThreadGroupDialog.tsx; SidebarThreadGroup.tsx; settings.ts (threadGroupsEnabled) | SKIP LATER | Bubble has agents and team tasks; that is the grouping |
| SHELL-111 | Group heading | 36px row: chevron, icon, name, shared wake time, PR count, member count (or most urgent status when collapsed); ⋯ menu; connector rail on members; collapse saved (200 max); optional tint | SidebarThreadGroup.tsx:187-220, :333-460 | SKIP LATER | Borrow "collapsed heading shows most urgent status" |
| SHELL-112 | Agent-spawned threads join parent's group | fork joins too; subagents never listed | docs/user/thread-sidebar.md "Thread groups" | IMPROVE | Bubble: nest a team task's sub-runs under it |
| SHELL-113 | Subagents/side chats have no row | filtered from list; their approvals surface on the parent | crt/state/threadList.ts:124-150; BackgroundThreadAnnouncer.tsx:50-56 | MATCH | Keeps the list honest |

Drafts, home, new thread

| ID | Feature | Exact behaviour | Source | Verdict | Why |
|---|---|---|---|---|---|
| SHELL-114 | Home = new draft | `/` opens a draft in the most recently used project on a connected machine (waits up to 5s for primary) | web/routes/_chat.index.tsx:32-130; web/homeDraft.ts:31-54 | IMPROVE | Open last thread; new draft is one key away |
| SHELL-115 | Draft rows in sidebar | unsent drafts with content sit above threads, newest first, amber, project + first line or "N attachments", X discard, divider below; the open draft row is frozen while you type | SidebarDraftBlock.tsx:80-437 | MATCH | Freezing avoids per-keystroke churn |
| SHELL-116 | One draft per project | new-thread reuses the project's empty draft; draft carries env mode, branch, model | web/hooks/useHandleNewThread.ts:150-400 | MATCH | No pile of empty threads |
| SHELL-117 | Draft opens before defaults load | `t3.json` workspace default applied later unless user chose | useHandleNewThread.ts:245-280 | MATCH | Never block on disk reads |
| SHELL-118 | Draft hero | "What should we build in <project picker>?"; falls back to stacked "What should we build?" when too wide; no-project: "What should we work on?"; "or start without a project"; "In group X" | chat/DraftHeroProjectHeading.tsx:10-85; DraftHeroHeadline.tsx:230-270 | IMPROVE | Project picker chip in the composer; no headline copy |
| SHELL-119 | Start without a project | scratch folder `~/.t3/scratch/<date>-<slug>-<id>`; `mod+alt+n`; later "Turn into project" | docs; NoProjectsHero.tsx; threadActionMenu "turn-into-project" | IMPROVE | Bubble agents already have a home workspace; "project optional" should be the default shape |
| SHELL-120 | Background start | mod+Enter in a new draft submits and opens another draft with same mode and base branch | docs/user/thread-sidebar.md "Start in the background" | MATCH | Firing off tasks in a row is core to daily use |
| SHELL-121 | New-thread deep link | `/new?...`; bad link shows "Could not open the link" + reason | web/routes/_chat.new.tsx:11-33 | MATCH LATER | |
| SHELL-122 | Move draft/thread to project | draft: picker moves it; idle thread: "Move to project…" (same machine) | DraftHeroHeadline.tsx:170-190; docs | MATCH LATER | |

Projects

| ID | Feature | Exact behaviour | Source | Verdict | Why |
|---|---|---|---|---|---|
| SHELL-123 | Add project flow (in command palette) | choose machine (if >1) then source: New project (name, creates git repo, optional private remote), Local folder (browse), Git URL, provider repositories (unready ones disabled with "Setup Required") | web/components/CommandPalette.tsx:1355-1520, :1640-1700 | MATCH | One flow, no separate wizard. Bubble: Folder, Clone URL, New |
| SHELL-124 | Clone | repo input → lookup → editable destination path → "Clone"; runs in background with a toast: "Cloning X" + progress + Cancel; "Cloned X" + "Open project" (8s); failure with retry | CommandPalette.tsx:2698-2800; ProjectCloneToastCoordinator.tsx:83-200 | MATCH | Never a blocking spinner |
| SHELL-125 | Import from other tools | `/welcome#projects:<env>` imports projects and their threads | ProjectsSettings.tsx:141-163 | SKIP LATER | |
| SHELL-126 | Project settings page | Name (inline, Enter/blur, Esc reverts), Icon (Choose icon / Choose file / reset), Pin, Archive, defaults, Actions, Repositories, Worktree layout, Checkouts (grouping rule), Danger: Remove (files on disk untouched) | web/components/settings/ProjectSettingsPanel.tsx:470-692; web/routes/projects.$projectKey.tsx | IMPROVE | Name, icon, default branch mode, run scripts, remove. Nothing else |
| SHELL-127 | Project icons: automatic | scans favicon/icon files (26 candidates, e.g. `favicon.svg`, `public/favicon.*`, `app/icon.*`, `assets/logo.*`) plus `<link rel=icon>` in html/root files; cache 10 min / 1 min negative | apps/server/src/project/ProjectFaviconResolver.ts:27-105 | MATCH | Real repo icons make rows scannable at no cost |
| SHELL-128 | Fallback monogram | 2 chars (1 for CJK), mono bold, 14% tint of its colour, 25% radius, 16px | web/components/ProjectMonogram.tsx:9-48 | IMPROVE | Owner rejects letter tiles: use a plain folder line icon |
| SHELL-129 | Custom icon | lucide by category (Work, Code, Files, Status, Objects, Places) with colour, emoji, monogram, or repo image file | web/projectIconOptions.ts:10-160; ProjectFavicon.tsx:55-95 | SKIP LATER | Auto icon + folder is enough; no emoji |
| SHELL-130 | Pin / archive project | pinned first in pickers; archived leave pickers, keep threads | ProjectSettingsPanel.tsx:575-620 | MATCH LATER | |
| SHELL-131 | `t3.json` | repo file: iconPath, defaultThreadEnvMode local/worktree, worktreeSubmodules, worktreeSparsePatternsPath, ignoreRepositories, worktreeLayout create/remove, up to 50 scripts {name, command, icon, runOnWorktreeCreate, async, runOnSettle, stopOnSettle, previewUrl, autoOpenPreview} | packages/contracts/src/t3ProjectFile.ts:10-140; docs/user/t3-json.md | MATCH | Have `bubble.json` with scripts (setup on worktree create, cleanup on done) and envMode. Resolution order: project setting > device > file > default |
| SHELL-132 | Multi-repo projects | folder of repos auto-discovered 1-2 levels, extra folders, per-repo worktrees and PRs | docs/user/multi-repo-projects.md; ProjectRepositoriesSettings.tsx | SKIP LATER | Large surface for a rare need |
| SHELL-133 | Custom worktree layout scripts with approval | exact command strings approved per machine | docs/user/multi-repo-projects.md | SKIP | If Bubble runs repo scripts, copy the "approve exact string" rule |
| SHELL-134 | Rich project env badge | shows which machines a grouped project lives on | ProjectEnvironmentBadge.tsx; SidebarProjectScopeMenu.tsx:455-462 | MATCH LATER | |

Search, switcher, keyboard

| ID | Feature | Exact behaviour | Source | Verdict | Why |
|---|---|---|---|---|---|
| SHELL-135 | Sidebar search | list is replaced by flat results; matches title, branch, project, machine, PR; server matches message text (words >=3 letters, 120ms debounce, 180ms multi-machine), with snippet and opening find-on-match; title hits capped at 50 | Sidebar.tsx:1373-1383, :1570-1660; crt/state/threadList.ts:440-500; web/state/queries.ts:60-61, :146-150; SidebarThreadRow.tsx:2360-2598 | MATCH | Search in place beats a separate screen; hub has SQLite FTS |
| SHELL-136 | Search keys | Down/Up wrap, Enter opens, Esc clears then blurs; focus stays in input (listbox pattern); highlight keyed by thread so late results don't move it | Sidebar.tsx:1792-1825; SidebarSearchResults.tsx:15-35 | MATCH | |
| SHELL-137 | Stable result order | shown rows don't reshuffle when slower machines answer or after the user moves the highlight | Sidebar.tsx:1600-1625 | MATCH | |
| SHELL-138 | Recent searches | shown on focus with empty query; "Clear search history" | SidebarSearchResults.tsx:40-100; searchQueryHistoryStore.ts | MATCH LATER | |
| SHELL-139 | Palette search | `mod+k` also searches threads (12 recents), projects, actions, message text; `"exact phrase"` | CommandPalette.logic.ts:50; docs | MATCH | Bubble has a palette: add threads to it |
| SHELL-140 | Thread jumps | mod+1..9 (desktop) over drafts then rows in visible order; holding mod 200ms overlays keycaps on the time slot without shifting the row | keybindings.ts jump block; Sidebar.logic.ts:82, :975-1000; SidebarThreadRow.tsx:225-240 | MATCH | Delayed hints are exactly right |
| SHELL-141 | Previous/next | mod+shift+[ / ], and Ctrl+Tab / Ctrl+Shift+Tab on desktop; wraps | keybindings.ts:162-167; Sidebar.tsx:3667-3740; Sidebar.logic.ts:1150-1165 | MATCH | |
| SHELL-142 | Recent-threads switcher | commands `thread.recent.next/previous` are unbound by default; Ctrl binding: tap swaps, hold 200ms shows a centred list of up to 10 visited (filled by recency), Tab/Shift+Tab move, release opens, Esc/blur cancel; footer "⌃ Release to open · Esc Cancel"; row = icon, title, status/"Current"/time, project · machine, provider | recentThreads/RecentThreadSwitcher.tsx:60-470; recentThreadVisits.logic.ts:1-27; recentThreadSwitcher.logic.ts | MATCH | Bind it by default (Ctrl+Tab); sidebar-order cycling is less useful |
| SHELL-143 | List keyboard tree | arrows/Home/End move focus without opening; Right/Left expand/collapse or go to parent; Enter/Space open; ContextMenu/Shift+F10 menu; focus follows a row that moves shelves | web/lib/sidebarTree.ts:10-185 | MATCH | |
| SHELL-144 | Open-thread shortcuts | settle/un-settle `mod+shift+s` (then advance), pin `mod+shift+p`, copy reference `mod+shift+c`; ignored on key repeat and under popups | chat/useThreadLifecycle.tsx:792-840; keybindings.ts:168-171 | MATCH | |
| SHELL-145 | Copy reference | PR URL if one exists, else a thread link that pastes as a chip | docs; threadActionMenu "Copy link" | MATCH LATER | |

Notifications, badges, announcements

| ID | Feature | Exact behaviour | Source | Verdict | Why |
|---|---|---|---|---|---|
| SHELL-146 | Notification mode | per device: Off (default) / Notifications only / Sound only / Notifications with sound | web/threadNotifications.ts:8-20; settings.ts:465-470 | IMPROVE | Default on for needs-me only |
| SHELL-147 | Events | "Approval needed", "Input needed", "Thread completed", "Thread failed", "Usage limit reached", "Guest request"; body = thread title; two sounds (completion, input), bursts coalesced | ThreadNotificationCoordinator.tsx:275-300; threadNotifications.ts:105-150 | IMPROVE | Title should name the agent/thread: "Nova needs approval" |
| SHELL-148 | Delivery rules | window focused: nothing from the OS (optional in-app toast with "Open thread", only for other threads); unfocused: OS notification; click reveals window and opens thread; opening a thread closes its notification | ThreadNotificationCoordinator.tsx:300-400 | MATCH | Right behaviour |
| SHELL-149 | Quiet rules | none for archived, snoozed, user-stopped or silent scheduled runs, subagents; first sighting after load never notifies; one per request id; 5s grace after a background wake; only projects in the sidebar filter | ThreadNotificationCoordinator.logic.ts:30-133; .tsx:140-150 | MATCH | Copy this gate; it matches "mention once" |
| SHELL-150 | Only when needed | option: no sound/OS alert for completions | settings.ts:472; .tsx:280-284 | MATCH | Make it the default |
| SHELL-151 | Dock/taskbar badge | count of unread notifications; cleared on window focus; Windows overlay / web favicon red dot "9+" | threadNotifications.ts:40-75; apps/desktop/src/ipc/methods/notificationBadge.ts | IMPROVE | Badge should count threads waiting on me, not un-dismissed alerts |
| SHELL-152 | Screen-reader announcer | speaks status changes of background threads | BackgroundThreadAnnouncer.tsx:40-110 | MATCH LATER | |

Windows and routes

| ID | Feature | Exact behaviour | Source | Verdict | Why |
|---|---|---|---|---|---|
| SHELL-153 | Thread pop-out (beta, desktop) | own 1080x800 window drawn by the same renderer (shares state, no second client); no sidebar; links to other threads go to main window; closing returns it; main shows "This thread is in its own window" + "Bring back here" / "Show window" | web/threadPopoutStore.ts:30-390; ThreadPopoutHost.tsx:190-215; DesktopWindow.ts:112, :900-915 | MATCH LATER | Technique is the right one if ever built |
| SHELL-154 | Deep routes | `/$env/$threadId`, `/draft/$id`; Settings and Usage are modals over the last view, Back returns there | web/threadRoutes.ts; sidebar/mainAppLocation.ts:6-181 | MATCH | Settings never loses your place |
| SHELL-155 | History swipe | trackpad back/forward in desktop | AppSidebarLayout.tsx:523 | MATCH LATER | |

### Screens and layout

**Shell.** Root fills `100dvh`. Left: sidebar (width var `--sidebar-width`, right border 1px, fixed, z-10) with an equal-width spacer div so content reflows. Right: `main`, `flex-1 min-w-0`, `--background`. Top strip height `--workspace-topbar-height: 52px` (web/index.css:156), `max(40px, env(titlebar-area-height,52px))` with window controls overlay (:196). The strip is a drag region on desktop. The sidebar toggle floats at `left: var(--workspace-controls-left)`; control size 32px (28px from `sm`, index.css:158,181).

**Sidebar, top to bottom.**
1. 52px header: brand (and desktop back/forward); optional stage pill.
2. Fixed (non-scrolling) group, 8px inset: header row [search flex-1 h-32px | filter 28px | new 28px], optional filter chip below (`mt-1`).
3. Scroll area (scrollbars hidden, 12px fade at edges, `overflow-anchor: none`): drafts, divider, pinned, active, shelves (bottom-aligned with `mt-auto`, each header 32px), "Show more".
4. Footer, 8px inset: optional pills, then utility icon row (32px icons) with the undo line and update pill filling the free space. Footer is a container (`@container`) so icons shrink at narrow widths.

**Thread card geometry.** `li` has 2px vertical padding; inner padding 8px vertical (`--sidebar-content-inset: 0.5rem`) and 10px horizontal (`--sidebar-row-content-inset: 0.625rem`). Height = (16 + 20 top + 24 middle + 18 bottom)/16 rem = 78px with three lines; 22px bottom if the title sits there; +20 if wrapped title is reserved (SidebarThreadRow.tsx:599-620). Lines are 20px; title line `mt-1`; meta line `mt-0.5`, min 16px, `text-xs`. Rows separated by 1px (`gap-px`), radius 6px (`rounded-md`). Slim row 36px (`h-9`), icon 16px, gap 10px. Folder child rows indent 36px (`ps-9`); group members 12px extra with a 1px rail. Off-screen rows use `content-visibility:auto` with matching intrinsic size.

**Drop hints.** Empty Active/Settled during a drag show a 36px dashed box with the section name; boundaries show a 24px label + 1px rule.

**Home / empty main.** Draft: centred hero heading (24px, 30px from `sm`, weight 400) above the composer. No projects: centred "What should we work on?" + "Add project, or start without one." + two buttons (max-width 512px, NoProjectsHero.tsx:30-70).

**Recent-thread switcher.** Full-window transparent overlay z-130, centred command-style popup; rows 20px title line + 16px meta line, `rounded-sm`, `px-2 py-1.5`.

**Breakpoints.** <768px sidebar is a sheet; `sm` (640px) changes titlebar control size and gutter (12px to 20px); `lg` puts the draft heading on one line; `pointer: coarse` keeps folder "+" and menu buttons always visible.

**Persisted (per device).** width, open state, project scope keys, excluded machines, shelf open flags, collapsed groups/folders, recent searches, project order, last-used project, custom row layout (server-synced). Visit history for the switcher is memory only.

### Interactions

**Triage loop.** Agent finishes → row shows green "Done", full contrast; click → read (window focused) → time returns, row dims. `mod+shift+s` → row moves to Settled, next row opens, footer shows "Settled, mod+z to undo" for 5s.

**Snooze.** Hover row → clock → menu with preset + wake time → row leaves → if it was open, advance. Wakes on time or early on a request; shows "Woke" until visited.

**Drag.** Press 6px → row lifts (solid `bg-sidebar`, `shadow-lg`) → dashed section labels fade in → valid targets only (invalid ones keep the source slot) → badge says the verb → release → optimistic placement → server writes, in order: unpin, un-settle, wake, order keys, group. Drag sideways out of the sidebar → becomes a composer attachment chip.

**Multi-select.** mod/shift click → right-click any selected row → bulk menu → confirm once for delete/unpin.

**Rename.** Double-click → input selected → Enter. The second click of a double-click on the open row does not re-navigate, so rename starts cleanly (`isTrailingDoubleClick`, Sidebar.logic.ts:1118-1121; Sidebar.tsx:1886-1890).

**Add project.** Palette → Add project → machine → source → path/URL → Enter. Or drag a folder onto the sidebar (desktop).

**Confirm vs undo.** Confirm: delete (on), orphaned worktree, archive (off), unpin (off). Undo: settle, snooze, unpin, archive, discard draft. No undo for delete.

**Focus.** Collapsing the sidebar moves focus to the toggle; a row that changes section keeps keyboard focus (MutationObserver restore, sidebarTree.ts:45-70); menus opened by keyboard return focus, pointer closes don't.

### Motion

| Element | Trigger | Property | Duration / easing | Reduced motion | Source |
|---|---|---|---|---|---|
| Sidebar open/close, panels | toggle | width, left | default **0ms** (user setting 0-400ms), ease-out; off during navigation | off | settings.ts:178-187; ui/sidebar.tsx:431-445 |
| List rows reorder | order change not from a drag | translateY | 150ms ease-out (travel capped 40px for fades) | skipped (matchMedia guard) | web/components/Sidebar.motion.ts:1-3, :207, :298 |
| Row crossing Working | run starts/ends | fade out at old place, in at new | 150ms ease-out; max 40 faded rows per update | skipped | Sidebar.motion.ts:6-20, :207 |
| Drag peers | drag over | transform | dnd-kit default; context chip 150ms ease-out | not determined | SidebarThreadRow.tsx:629-680 |
| Working row | running | opacity 0.7→1 on hover | Tailwind default | `transition-none` | SidebarThreadRow.tsx:1308-1330 |
| Terminal icon | terminal running | opacity 1↔0.5 | 2s, steps(6) | `motion-safe` only | index.css:266, :378-392 |
| Regenerating title | regeneration | shimmer mask sweep | 2.2s steps(30), paused when off-screen | hidden | index.css:750-800 |
| Hover action swap | hover | opacity | default transition | n/a | SidebarThreadRow.tsx:2250-2300 |
| Chevrons | expand | rotate -90deg | default transition | n/a | collapsible-section-header.tsx |
| Undo line | appear/leave | opacity | 200ms ease-out | n/a | SidebarThreadUndoNotice.tsx:88 |
| Deliberately not animated | placeholders, group-drag followers, resize drag, jump hints, sidebar state on navigation | none | | | SidebarListMarkers.tsx:40; SidebarThreadRow.tsx:1335-1350; ui/sidebar.tsx:556 |

For Bubble: keep 0ms panels (matches "working UI opens instantly"), keep the 150ms reorder slide (motion carries meaning), drop the shimmer.

### Visual details

- Type: row title `text-sm` (14px) 500, receded 400; meta `text-xs` (12px) in `--secondary-label`; tiny labels `text-2xs` 11px / `text-3xs` 10px (index.css:223-226); section headers 12px 500; numbers `tabular-nums`.
- Radius: `--control-radius: 0.5rem`; rows `rounded-md`; monogram/favicons 25%.
- Light sidebar: bg zinc-50, text zinc-900, muted zinc-500, border zinc-200, hover zinc-25, active and selected white + 1px inset ring (index.css:1441-1459).
- Dark sidebar: bg `#000`, text `#f1f3f7`, muted `#a3a3a3`, secondary label `#8f8f8f`, border white 8%, hover 8% / active 11% / selected 7% of foreground (index.css:1461-1481). Neutral, no tint. Bubble should use a dark grey rather than pure black.
- Status colours are semantic tokens: info (working, woke), warning (approval, limited, draft), indigo (input), success (done), error (failed), teal (terminal), guest.
- Icons: lucide line icons, 12-16px; top status uses filled variants for attention states.
- Density: about 78px per active card, 36px per done row; 1px gaps.
- Forced-colors: active row gets an outline; focus ring 2px inset `--ring`.

### States (exact copy)

| State | Copy | Source |
|---|---|---|
| No projects (sidebar) | "No projects yet" + "Add project" | Sidebar.tsx:3955-3975 |
| Filtered, nothing active | "No active threads in {project}" / "No active threads in these projects" | Sidebar.tsx:3976-3995 |
| Filtered, nothing at all | "No threads in {project} yet" / "…in these projects yet" + "Show all projects" | same |
| Environment filter empty | "No threads in the selected environments" + "Show all environments" | Sidebar.tsx:3996-4006 |
| Otherwise empty | "No threads yet" | Sidebar.tsx:4009 |
| Search | "Searching thread messages…" / "Couldn't search thread messages" / "No threads found" | Sidebar.tsx:3945-3958 |
| Project menu | "No matching projects." | SidebarProjectScopeMenu.tsx:420 |
| Settled paging | "Show {n} more" / "Loading" / "Could not load older threads. Retry" | Sidebar.tsx:4480-4505 |
| Main, nothing selected | "No active thread" / "Pick a thread to continue" / "Select an existing thread or create a new one to get started." | NoActiveThreadState.tsx |
| Main, no projects | "What should we work on?" / "Add a project to start your first thread." or "Add a project, or start without one." | NoProjectsHero.tsx |
| Home draft failed | "Couldn't start a new thread" / "The project is still available. Try opening the draft again." + "Try again" | _chat.index.tsx:145-165 |
| Thread load failed | "Could not load this thread" + error | ThreadRouteView.tsx:295-303 |
| Machine not connected | "Thread unavailable" / "This thread is on an environment this app is not connected to." + "Open Environments" | ThreadRouteView.tsx:307-323 |
| Offline rows | status "Offline" / "Connecting" / "Reconnecting" (muted) | SidebarThreadRow.tsx:790-805 |
| Permission denied | menu items disabled; toast "Thread action unavailable" / "This connection cannot change one or more selected threads." | Sidebar.tsx:971-993 |
| Server too old | e.g. "This environment's server does not support settling yet. Update the server to use Settle." | useThreadActions.ts:108-210 |
| Snooze blocked | "This thread is waiting on you. Respond to the pending request before snoozing it." | useThreadActions.ts:150-168 |
| Add project, machine down | "Environment unavailable" / "{machine} is not connected." | CommandPalette.tsx:1500-1515 |
| Long content | titles truncate (tooltip/hover card has full title); project and group names truncate with tooltip only when cut; branches middle-truncate; a pasted wall of text searches by its start | SidebarProjectFolderHeader.tsx:165-180; queries.ts:131 |

### Keyboard

`mod` = Cmd on mac, Ctrl elsewhere (packages/shared/src/keybindings.ts:64-180). All rebindable.

| Keys | Action | When |
|---|---|---|
| mod+b | toggle sidebar | always (Ctrl+B left to terminals) |
| mod+k | command palette | not in terminal |
| mod+n, mod+shift+o | new thread | not in terminal |
| mod+shift+n | new thread in current project | not in terminal |
| mod+alt+n | new thread without project | not in terminal |
| mod+1..9 | jump to row N (hints after 200ms hold) | desktop, model picker closed |
| mod+shift+[ / ] , Ctrl+Shift+Tab / Ctrl+Tab | previous / next row | Tab variants desktop only |
| mod+shift+s / p / c | settle toggle / pin toggle / copy reference | open thread |
| mod+z | undo last list action | 5s window; not in terminal; not in a text field unless the notice just appeared |
| mod+[ / ] | back / forward | not in terminal |
| F6, Shift+F6 | next / previous region | always |
| F2 | rename focused row (also right after clicking the open row) | row focus |
| Arrows, Home, End, Enter, Space, Shift+F10 | list navigation | row focus |
| Down/Up/Enter/Esc | search results | search field |
| Shift+Enter / Shift+click | multi-select project filter | filter menu |
| unbound | thread.recent.next/previous, thread.popout, thread.toggleRead, thread.regenerateTitle | |

### How it is built

- **Files.** `web/components/Sidebar.tsx` (4.5k lines: filtering, drag, menus, render), `Sidebar.logic.ts` (pure drop planning, status, sorting helpers, 1.5k), `components/sidebar/SidebarThreadRow.tsx` (2.6k, row + hover card), `hooks/useThreadActions.ts` (mutations, undo, navigation), `components/threadActionMenu.logic.ts` (menu as data, shared by sidebar, header, palette), `AppSidebarLayout.tsx` (shell).
- **Shared logic.** Sectioning, status, sorting, snooze and search live in `packages/client-runtime/src/state/thread*.ts`, used by web and mobile. Bubble should put the same rules on the hub or in one shared package so web and iPhone never disagree.
- **State ownership.** Server: pin, order keys, settled/snoozed timestamps, lastVisitedAt, title, group, notification source data. Device (zustand + localStorage): filters, shelf/collapse flags, width, drafts, selection. Orders are fractional string keys, so one move writes one thread.
- **Data flow.** Each environment streams "shell" summaries of threads; the sidebar never loads messages. Detail is subscribed on hover intent. Live git/PR status only for rows within 160px of the viewport (`useSidebarRowSubscriptionLease`, Sidebar.logic.ts:95-125).
- **Performance worth copying.** `content-visibility:auto` with exact intrinsic heights; memoized rows with stable callbacks; highlight and modifier state kept outside React so a key press doesn't re-render the list; per-label minute/second clocks; one shared tooltip for all rows; lazy icon library; virtualized project picker.
- **Decoupling.** `settleAndAdvance` / `advanceToNextThread` are tiny registries so the composer and shortcuts use the sidebar's visible order without importing it.

### Weak spots

1. **Too many sections and verbs.** Pinned, Active, Working, Snoozed, Settled, Archived, plus groups and folder mode. "Settle" vs "Archive" vs "Delete" is hard to explain, and "Settle" is an invented word. Bubble: Pinned, Active, Later, Done; Done and Delete.
2. **Row carries up to 11 item types** and offers a layout editor to cope. Decide the row.
3. **Two organisation modes** (inbox and "boring sidebar") with different ordering, drag and feature sets; Working and reorder silently turn off in one.
4. **Rows move by themselves** (Working shelf, Woke) and they built a shift guard to undo the damage. Keep order manual and never auto-move.
5. **Context menu is deep** (three submenus, ~15 entries).
6. **Home is an empty draft**, so reopening the app loses the place you were reading.
7. **Notifications default off** and the badge counts alerts, not open requests.
8. **Hidden gestures:** sweep-settle, Shift+click New, Shift+click filter, F6. Few people will find them.
9. **Recent-thread switcher ships unbound**, though it is the best way to hop between two tasks.
10. **Sidebar.tsx is 4.5k lines** with drag, filter and search tangled; much of it is workarounds for dnd-kit (autoscroll, scroll padding, cloned rows for fades). Bubble: simpler drag (reorder + drop to Done) keeps this small.
11. **Letter monograms and filled/coloured status icons** clash with the owner's icon rules.

### Not determined

- Exact shared-tooltip open delay for the hover card and the dnd-kit default peer transition.
- Server-side auto-settle timing/implementation (only settings and docs read).
- How the project archive list and Settings > Archive panel look.
- Mobile (React Native) sidebar behaviour: out of scope.
- Nothing was run; all behaviour is from source and docs, no screenshots.

---

## Composer and everything that starts or steers a turn

The composer is one rounded card at the bottom of the thread holding a rich-text editor, attachments and a single footer row, with a thin "where it runs" strip under it and a stack of notices and questions above it. It is the only place a turn is started, steered, queued, stopped, resumed, answered or redirected, so almost nothing else in the app needs its own input. It works because the draft is treated as precious (saved per thread, restored on failure, never overwritten by a late async result) and because server-side queue plus steering make typing during a run normal. It is also enormous: `ChatComposer.tsx` 5,659 lines, `composerDraftStore.ts` 5,431, `ComposerPromptEditorTiptap.tsx` 2,920, `useComposerSend.ts` 2,110, `ModelPickerContent.tsx` 1,285.

Path shorthand used below: `chat/` = `apps/web/src/components/chat/`, `web/` = `apps/web/src/`, `rt/` = `packages/client-runtime/src/`. Line numbers are at tag v0.1.18.

### Feature inventory

#### A. Card, footer and collapse

| ID | Feature | Exact behaviour | Source (path:line) | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| COMP-01 | One composer card | Card `rounded-2xl`, 80% glass with backdrop blur, 1px outline drawn as an overlay, soft shadow `0 1px 2px rgb(0 0 0 / 5%)` in light, none in dark. Centred, max width `--chat-content-max-width` 46rem (Wide 72rem, Full 100%). | `chat/ComposerSurface.tsx:5-79`; `web/index.css:168,2656-2660` | IMPROVE | One card is right. Solid neutral surface, no blur, smaller radius. |
| COMP-02 | Footer order | Left: attach (paperclip), then "Secure key" when a key was pasted. Right-aligned group: model+effort trigger, permissions chip (only if not default), overflow "⋯" (only if something did not fit), mic, primary button. | `chat/ChatComposer.tsx:5516-5626`; `chat/ComposerControlsBar.tsx:268-315` | MATCH | Four controls and a send button is about the right ceiling. |
| COMP-03 | Attach button | Plain paperclip. Opens the file picker directly; becomes a menu "Files… / Folder… / Secret…" when folder pick (desktop, same machine) or secrets are available. Hidden when the server takes no files or dictation freezes the editor. | `chat/ComposerAttachmentStrip.tsx:856-945`; `chat/ChatComposer.tsx:1657-1661` | MATCH | Use a plain "+" or clip; folder path is handy on the agent's own machine. |
| COMP-04 | Model + effort as one trigger | One button: provider logo, model name (max 224px, truncates), then effort word (default setting "label"; else small bar glyph), a bolt when Fast, a workflow icon for Ultracode, and context-window size when the model has one. Tooltip/aria joins name, detail, shortcut. | `chat/ProviderModelPicker.tsx:400-480`; `chat/ComposerModelEffort.tsx:100-195`; default `packages/contracts/src/settings.ts:483` | MATCH | One button for "how smart, how fast" is the best idea in this footer. |
| COMP-05 | Permissions chip only when unusual | Hidden while the thread's mode equals the user's default; shown (icon drawn in label colour) once it differs; the picker footer always has it. Exactly one control answers the shortcut. | `chat/composerControlsOwnership.ts:6-35` | MATCH | Perfect "show only when it matters" rule. Copy it. |
| COMP-06 | Measured collapse of footer | ResizeObserver + MutationObserver + font-load measure natural widths. Order: chip label becomes icon only, then the chip block moves into "⋯"; model trigger may shrink to 52px (`min-w-13`). 1px hysteresis on promotion to avoid flapping. | `chat/useRestingComposerControlsLayout.ts:31-75`; `web/components/composerFooterLayout.ts:77-119`; `chat/restingComposerControlsMeasurement.ts` | IMPROVE | With 3-4 controls, two fixed CSS container breakpoints do the same for a tenth of the code. |
| COMP-07 | Wide actions collapse | Only while answering a question: below 780px composer width, "Next question"/"Submit answers" become "Next"/"Submit" and "Previous" becomes a chevron. | `composerFooterLayout.ts:1-2,16-46`; `chat/ChatComposer.tsx:2046-2048`; `chat/ComposerPrimaryActions.tsx:382-443` | MATCH | Cheap and sensible. |
| COMP-08 | Phone collapsed composer | Below `sm`, unfocused, single line, no open question or pasted key: one row of truncated prompt preview, up to 3 image thumbs (+N), send/stop 32px; a second 32px row keeps the controls at xs size. Focus expands. A question forces expanded. | `chat/ChatComposer.tsx:1473-1479,5196-5278,5630-5647`; `composerFooterLayout.ts:3-14` | SKIP | Bubble's iPhone app is native; on web a narrow composer can just stay a composer. |
| COMP-09 | Context strip under the card | Row below the card: machine picker, divider, workspace mode, branch picker pushed right, permissions (new threads only). Below container `@xl` machine+workspace merge into one selector; labels collapse to icons when the strip would overflow. | `web/components/BranchToolbar.tsx:634-690,862-1000`; `web/components/ChatView.tsx:4732-4785` | IMPROVE | Bubble: the "where" is the agent's computer. Show one quiet chip (computer · folder · branch), not a strip. |
| COMP-10 | Provider unavailable | Model trigger is replaced by "Open provider settings" or "No provider available" (disabled), alert icon; placeholder "Enable a provider in Settings to send a message". | `chat/ComposerControlsBar.tsx:252-266`; `chat/ChatComposer.tsx:5422` | IMPROVE | Same idea, worded as "Sign in to Claude Code on <computer>" with one button. |
| COMP-11 | Composer dimmed without project | On a new thread with no project: editor disabled, card 75% opacity, placeholder "Choose a project above to start a thread". | `chat/ChatComposer.tsx:5193,5419` | SKIP | Bubble has no required project; a named agent already knows its place. |
| COMP-12 | Read-only bar | Threads that cannot take messages get a 48px bar in the composer's place with lead + status + actions; wraps to two lines under 560px. | `chat/ReadOnlyComposerBar.tsx` | MATCH LATER | Useful for task logs and agent-to-agent threads. |

#### B. Editor, placeholder, autosize, focus

| ID | Feature | Exact behaviour | Source | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| COMP-13 | Autosize | Min two lines (`2lh + 8px`), grows to `max-h-52` (208px), then scrolls inside. `leading-relaxed`, `text-sm`; 16px on touch phones to stop iOS zoom. Card padding `px-4 pt-4 pb-2`. | `web/components/ComposerPromptEditorTiptap.tsx:1486,2653`; `chat/ChatComposer.tsx:5298-5303`; `web/index.css:172` | IMPROVE | Two-line minimum is good; 208px is tight for long task briefs. Allow about 40% of window height. |
| COMP-14 | Live Markdown | TipTap renders styles live, shows raw markers when the caret enters; agent receives the exact Markdown typed. Lists, quotes, headings, rules, code blocks with language picker and highlight, math, list continuation, Tab/Shift+Tab indent. Setting "Rich text composer" (default on). | `docs/user/composer.md` "Formatting"; `settings.ts:595`; `rt/composerEditor/*` | SKIP LATER | Huge cost (2.9k-line editor plus shared helpers). Start with a plain textarea plus chips; code fences read fine raw. |
| COMP-15 | Default placeholder | "Ask anything. @ files, $ skills, / commands". | `web/composerPlaceholder.ts:3` | IMPROVE | "Message {agent name}" and nothing else; no syntax lesson. |
| COMP-16 | Placeholder states | Approval pending: "Send feedback to decline this request" or "Send a message to decline and redirect the agent". Question: "Choose an option above" / "Type your answer" / "Type your own answer, or leave this blank to use the selected option". | `chat/ChatComposer.tsx:5413-5428` | MATCH | The placeholder is where the user learns that typing will redirect. Worth its words. |
| COMP-17 | Accessible label per thread | Editor label "Message {thread title}"; suggestions wired with `aria-controls`/`activedescendant`; live region announces search state. | `chat/ChatComposer.tsx:5378-5393,5336-5346` | MATCH | Cheap, needed. |
| COMP-18 | Focus on thread open | Entering a thread focuses the composer, unless a sidebar rename input or the project picker holds focus; re-run when the terminal drawer opens or closes. | `chat/useFocusComposerOnThreadOpen.ts` | MATCH | Daily speed. |
| COMP-19 | Type to focus | A printable key with no modifier anywhere (not in a field, button, menu, dialog, terminal, preview, picker, or a question's 1-9) is typed into the composer. | `chat/composerFocusRedirect.ts:92-180`; `chat/useChatShortcuts.ts:237-258` | MATCH | Small, feels great. Needs the exclusion list. |
| COMP-20 | Paste to focus | A paste with no editable target goes to the composer (text, files, folders). | `chat/usePasteToFocusComposer.ts` | MATCH | Same reason. |
| COMP-21 | Controls keep focus | Send, stop (mobile), attach and banner buttons `preventDefault` on pointer-down so the caret and keyboard stay. Model pick returns focus via rAF unless the picker is still open. | `chat/ComposerPrimaryActions.tsx:117`; `chat/useComposerFocus.ts` | MATCH | Do it from day one. |
| COMP-22 | Draft-hero (empty thread) | Composer sits centred (`basis: 50% - 5rem`) under "What should we build in {project}?" (project name is the project picker) and "or start without a project". Short windows (max-height 34rem) pin it low. Moves to the bottom on first send. | `web/components/ChatView.tsx:4457-4492`; `chat/DraftHeroHeadline.tsx:230-285`; `chat/DraftHeroProjectHeading.tsx` | IMPROVE | Centre the composer for a new chat but no slogan headline: agent avatar and name only. |
| COMP-23 | No projects at all | "What should we work on?" + "Add a project, or start without one." with buttons "Add project" and "Start without a project". | `web/components/NoProjectsHero.tsx` | IMPROVE | Bubble's empty state is "pick or create an agent". |

#### C. Send, queue, steer, stop, resume

| ID | Feature | Exact behaviour | Source | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| COMP-24 | Send shortcut setting | `enter` (default), `mod-enter-multiline` (Cmd/Ctrl needed only once there is a newline), `mod-enter`. Shift+Enter always newline. IME composing, key repeat and software-keyboard Enter never send. | `settings.ts:596-598`; `web/composer-logic.ts:88-150` | MATCH | The three-way choice and IME guards matter. |
| COMP-25 | Follow-up default | Per client "Follow-up behavior": `steer` (default) or `queue`. Steer injects into the running turn; queue holds on the server. | `settings.ts:599-601`; `rt/state/composerDispatch.ts:21-34` | MATCH | Bubble's daemon should own the queue exactly like this so the phone sees it. |
| COMP-26 | Opposite action | While running, Cmd/Ctrl+Enter or Cmd/Ctrl+click does the non-default (queue vs steer). Holding the modifier (or hovering with it) swaps the button icon live. | `composerDispatch.ts:31-33`; `chat/ComposerPrimaryActions.tsx:310-365` | MATCH | One button, two verbs, with preview. Excellent. |
| COMP-27 | Button icon states | Idle: up arrow. Running+steer: corner-up-right. Running+queue: list-plus. Editing queued: check. Resume: filled play. Busy/held: spinner. Disabled: grey 12% fill. | `chat/ComposerPrimaryActions.tsx:508-560` | MATCH | State is readable without a word. |
| COMP-28 | Button tooltips | Running: "Click to steer, ⌘-click or {shortcut} to queue" (or reverse). Else the label or the reason it is disabled. | `ComposerPrimaryActions.tsx:467-505` | MATCH | Disabled reason in the tooltip beats a silent grey button. |
| COMP-29 | Forced queue | If the turn cannot take a steer (provider lacks it, stop already requested, explicit /compact) the send queues. Slash commands wait for the turn to end; `/goal` is the exception. | `composerDispatch.ts:28-30,38-60`; `rt/state/threadWorkflows.ts:182-200`; `docs/user/composer.md` | MATCH | Harness capability flag decides; never drop a message. |
| COMP-30 | Stop button | Red round button with square replaces Send only when a turn can be interrupted and the draft is empty (and not editing/held). | `ComposerPrimaryActions.tsx:445-457` | IMPROVE | Bug-like: type one character and Stop disappears. Keep Stop visible beside Send whenever something runs. |
| COMP-31 | Stop pending and guard | Click shows disabled "Stopping…"; re-enables after 10s if not acknowledged; the button that takes its place ignores clicks for 500ms so a double-click cannot resume. | `ComposerPrimaryActions.tsx:104-160` | MATCH | Exactly the detail a remote daemon needs. |
| COMP-32 | Escape stops | Escape interrupts when no dialog/menu/find/text input has focus, or the composer is focused and empty. Dictation takes Escape first. No confirmation, no undo. | `packages/shared/src/keybindings.ts:104-107`; `ChatView.tsx:3462-3474`; `useChatShortcuts.ts:281,307-325` | IMPROVE | Keep Esc-to-stop, but also work with text in the box (first Esc closes menus, second stops). |
| COMP-33 | Interrupt failure | Thread error "Failed to interrupt the current turn." | `ChatView.tsx:2261-2278` | MATCH | |
| COMP-34 | Resume | After stop or server restart, queued messages pause in order. Empty composer shows a play button "Resume thread"; Enter on empty composer does the same. Native continuation resumes without a new prompt. | `ChatView.tsx:1144-1153`; `chat/ChatComposer.tsx:1698-1702`; `docs/user/composer.md` | MATCH | Essential when a computer goes offline mid-task. |
| COMP-35 | Optimistic send | Message row appears at once, draft clears, timeline anchors the new turn; the row is replaced only on server acknowledgement. | `chat/useComposerSend.ts:1561-1590` | MATCH | |
| COMP-36 | Send failure restores draft | Failed message text, attachments and context go back into the empty composer; error on the thread ("Failed to send message."). | `useComposerSend.ts:1970-1995` | MATCH | Never lose typed text. |
| COMP-37 | Failure when user typed again | Draft kept; sticky toast "Message not sent" / "Message may not have been sent", "Your new draft was kept. Copy the failed message to send it again." with "Copy message" (carries attachments). | `useComposerSend.ts:1845-1960` | IMPROVE | Better: leave a failed bubble in the thread with Retry. No data held only in a toast. |
| COMP-38 | Held send | Send pressed while images are still compressing: banner "Sending message" / "Sending once image is ready" + "Edit or press Esc to cancel" + Cancel; editor at 65% opacity. | `chat/ComposerHeldSendBanner.tsx`; `chat/ChatComposer.tsx:5069-5079,5359` | IMPROVE | Arm the send, but show it as a spinner on the button, not a banner. |
| COMP-39 | Draft-changed guard | If the draft changes during async preparation (uploads, approval decline, worktree) the send aborts: "Draft changed while preparing this message. Review it and send again." | `useComposerSend.ts:1129,1206,1319,1356` | IMPROVE | Snapshot the message at press and send that; do not ask the user to redo it. |
| COMP-40 | Double-send guard | "Still sending your previous message." / "Send again once it goes through or fails." | `useComposerSend.ts:585-600` | SKIP | Queue it instead. |
| COMP-41 | Offline send | Toast "Not connected: message not sent" / "Reconnecting to the environment. Try again once it is connected."; button disabled "Environment disconnected". | `useComposerSend.ts:625-640`; `ComposerPrimaryActions.tsx:480-482` | IMPROVE | Bubble's hub is always there: accept and queue on the hub, deliver when the daemon returns. |
| COMP-42 | Background send | New thread: Cmd/Ctrl+Enter or +Alt+Enter sends and opens a fresh draft, toast "Started in background" with "Open". | `keybindings.ts:111-125`; `useComposerSend.ts:1815-1840` | MATCH LATER | Good for firing off several agent tasks. |
| COMP-43 | Send and go to next thread | Idle existing thread: Cmd/Ctrl+Enter sends and jumps to the next thread, but stays if the draft was started during a turn or work is queued. | `keybindings.ts:126-130`; `ChatComposer.tsx:2997-3019` | SKIP | Same chord means three things depending on state. Confusing. |

#### D. Queued messages

| ID | Feature | Exact behaviour | Source | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| COMP-44 | Queue in the timeline | Queued messages are dashed, unfilled right-aligned bubbles (max 80%) at the end of the thread, full text, thumbnails, sender attribution (agent, automation, guest). | `chat/QueuedRunsControl.tsx:600-756` | MATCH | Clearest queue design: it looks like a message not yet sent. |
| COMP-45 | Collapse long queue | More than 3: shows the first 2 and "Show all N queued" / "Show fewer". | `QueuedRunsControl.tsx:73-74,296-297,535-560` | MATCH | |
| COMP-46 | Send now | Labelled button per row. Idle/held queue: starts a turn. Running: steers it in. Slash command: moves to front. Compaction: "Skip compaction and send this message". First row shows its shortcut keycaps. | `QueuedRunsControl.tsx:144-150,196-220,366-440` | MATCH | |
| COMP-47 | Send oldest queued by key | Ctrl+Enter (empty or unfocused composer; on Mac even while typing) or Cmd/Ctrl+Shift+Enter anywhere but terminal. | `keybindings.ts:108,132-135`; `QueuedRunsControl.tsx:232-245` | IMPROVE | One binding, not two with different focus rules. |
| COMP-48 | Reorder | Chevron up/down on hover (always on touch), only with 2+ server rows. No drag. | `QueuedRunsControl.tsx:340-365` | IMPROVE LATER | Drag is nicer, but reorder is rare; arrows are fine for v1. |
| COMP-49 | Edit in composer | Pencil loads text, attachments, mentions, reply and model into a separate `queued-edit:` draft; the thread's own draft is kept. Row shows "Editing in the composer" + Cancel; send button becomes a check "Update queued message". Reload recovers it. | `chat/useQueuedRunEdit.ts:310-470`; `composerDraftStore.ts:1754` | MATCH | Edit without destroying the draft is the right rule. Use a much smaller implementation. |
| COMP-50 | Edit latest by key | Option/Alt+Up with caret at start edits the newest queued message. | `keybindings.ts:109`; `ChatView.tsx:3458-3461` | MATCH | |
| COMP-51 | Edit loses race | Run starts or is cancelled elsewhere mid-edit: changed edit moves into the empty thread draft, else dropped; toast "Queued message is no longer queued" + "Your unsaved edit ... was kept in the composer." / "was discarded." | `rt/queuedRunEdit.ts:68-100`; `useQueuedRunEdit.ts:419-465` | IMPROVE | Never discard: append to the draft. |
| COMP-52 | Edit blocked | While a question is open: "Answer the question to edit queued messages". | `rt/queuedRunEdit.ts:76-86` | MATCH | |
| COMP-53 | Remove | X "Remove from queue". Immediate, no confirm, no undo. | `QueuedRunsControl.tsx:274-282,500-530` | IMPROVE | Add the same 5s undo the app already uses for draft discard. |
| COMP-54 | Pending queue row | Before server ack: clock icon "Saving", actions disabled. | `QueuedRunsControl.tsx:441-448` | MATCH | |

#### E. Drafts, history, stash, recall

| ID | Feature | Exact behaviour | Source | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| COMP-55 | Per-thread drafts | Each thread and each new-thread draft keeps prompt, images, files, terminal/review/preview/thread/machine chips, reply target, model per provider, runtime mode. | `composerDraftStore.ts:547-600` | MATCH | |
| COMP-56 | Storage and timing | `localStorage` key `t3code:composer-drafts:v1`, 300ms debounce, flush on `beforeunload` (and Electron flush). Images stored once each under their own keys. | `composerDraftStore.ts:147,155,271-336`; `web/lib/composerDraftImageStorage.ts:4-110` | MATCH | Simple and reliable; IndexedDB would avoid quota failures. |
| COMP-57 | Multi-window merge | A write merges only what this tab changed over what other tabs saved since. | `composerDraftStore.ts:200-240` | MATCH LATER | Needed once Electron has pop-outs. |
| COMP-58 | Cross-device drafts | None. Drafts are per browser; mobile keeps its own local copies. | no draft RPC in `packages/contracts`; `docs/user/composer.md` "offline on mobile" | IMPROVE LATER | Bubble's hub could sync text drafts between Mac and iPhone; a real edge. |
| COMP-59 | Discard with undo | Discarding a draft shows an undo notice; restore refused if "The draft has new content." | `web/lib/discardComposerDraft.ts:34-130` | MATCH | Undo over confirm. |
| COMP-60 | Draft not persisted warning | Image tile shows a warning dot: "Draft attachment could not be saved locally and may be lost on navigation." | `chat/ComposerAttachmentStrip.tsx:300-320` | SKIP | Fix storage instead. |
| COMP-61 | Sticky model | Last provider, model and options are the default for new threads (project config overrides). Per-model remembered effort. | `composerDraftStore.ts:666-672`; `chat/ComposerFooterControls.tsx:305-330` | IMPROVE | In Bubble the agent's profile holds model and effort; a chat can override. |
| COMP-62 | Arrow-up history | In an empty composer with no attachments, ArrowUp on the first visual line walks the thread's own typed prompts (agent/automation messages skipped, duplicates merged); ArrowDown forward; older pages load on demand. | `chat/composerCommandKey.ts:158-240`; `chat/composerPromptHistory.ts:213-240` | MATCH | Daily use. |
| COMP-63 | Prompt stash | Cmd/Ctrl+S sets the draft and attachments aside; same key in an empty composer restores (menu if several). Tab "Stash N" above the card; ArrowUp/Down, Enter restore, Backspace delete. Max 100; "Stash is full". | `chat/useComposerStash.ts:756-800`; `chat/ComposerStashMenu.tsx`; `web/promptStashStore.ts:22-24` | SKIP LATER | A second draft system with many failure toasts. Per-chat drafts cover most of it. |
| COMP-64 | Suggested next prompt | After a turn, ghost text in the empty box with a "⇥ Tab" keycap; Tab or ArrowRight accepts, Escape dismisses. Costs one cached model request. | `chat/ChatComposer.tsx:3326-3346,5430-5466`; `settings` "Suggest next prompt" | SKIP LATER | Spends usage; AI-app flavour. |
| COMP-65 | Edit from here | Under a sent message: rewind to before it and put it back in the composer, with "Revert and keep changes" or "Revert files too". | `docs/user/composer.md`; `chat/useTimelineRewind.ts` (not read in detail) | MATCH LATER | Bubble's per-task worktrees make file revert feasible. |

#### F. Slash commands, mentions, skills, context

| ID | Feature | Exact behaviour | Source | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| COMP-66 | Four triggers | `/` commands, `@` files/threads/machines/models/projects, `$` (or `:`) skills, `#` pull requests. `$5`, `$10k` are not skills; `/a/b` is a path not a command. | `packages/shared/src/composerTrigger.ts:60-260` | IMPROVE | Keep `/` and `@`. Skills live under `/`; drop `$`, `:`, `#`. |
| COMP-67 | Built-in commands | `/model`, `/clear`, `/fork`, `/side` and alias `/btw`, `/secret`, `/wrapped`, plus `/usage-limits`, `/feedback` (Codex), `/compact`, `/goal`. | `chat/useComposerMenuItems.ts:284-370`; `packages/shared/src/usageLimits.ts:1092` | IMPROVE | `/clear`, `/compact`, `/model` only. No `/wrapped`, no aliases. |
| COMP-68 | Provider commands and skills in menu | Harness slash commands and (setting, default on) skills as `/skill:name` with source badge App/Repo/Project/Personal/System/Provider. Only at message start except skills, `/model`, `/secret`. | `chat/composerSlashCommandSearch.ts:16-25`; `chat/ComposerCommandMenu.tsx:420-493`; `settings.ts:609` | MATCH | Passing harness commands through is essential. |
| COMP-69 | Ranking | Exact, prefix, word boundary, substring, fuzzy on name; description matches rank lower. | `composerSlashCommandSearch.ts:27-140` | MATCH | |
| COMP-70 | Menu surface | Drawer attached above the card, inset 22px each side, list max 288px; one-line rows: icon, name (max 45%), truncated description with tooltip. Arrows, Enter/Tab accept, Escape dismisses that trigger until it is retyped. Opening is deferred one render so the keystroke paints first. | `chat/ComposerCommandMenu.tsx:150-300`; `chat/ComposerCommandMenuLayer.tsx:20-110`; `chat/useComposerTriggerState.ts` | MATCH | |
| COMP-71 | `@` file search | Server-side search of the thread's cwd; typing continues across spaces while names still match; no match past a space hides the menu so prose is not captured. Rows with file-type icons. | `chat/useComposerMenuItems.ts:150-285`; `web/composer-logic.ts:40-46` | MATCH | Daemon must offer fast path search. |
| COMP-72 | Drag file from tree | Dragging from the file tree, or a PR, drops a mention chip. | `chat/composerMentionDrag.ts` | MATCH LATER | |
| COMP-73 | `@thread` | Up to 5 thread hits (also linked machines); drag from sidebar or paste a thread link; sends a reference, agent reads it on demand. Unlinked machine: attaches a transcript snapshot. | `rt/composerThreadItems.ts:12,106`; `docs/user/composer.md` | MATCH LATER | In Bubble this becomes "reference a task or another agent's chat". |
| COMP-74 | `@model` | Up to 8 model hits inserted as a chip (for delegation) without changing the thread model. | `rt/composerModelMentions.ts:4,43` | SKIP | Bubble should `@agent`, not `@model`. T3 has no agent mention at all. |
| COMP-75 | `@machine`, `@project` | Machine mention chip; project name inserts its folder path. | `useComposerMenuItems.ts:255-275` | SKIP | `@computer` only if agents can reach several. |
| COMP-76 | `#` pull requests | Linked PRs first, digits match number, words search (180ms debounce, 12 shown of 99 fetched). | `useComposerMenuItems.ts:62,140-200,390-460` | SKIP LATER | Paste a URL for now. |
| COMP-77 | Local skill expander `:name` | Inserts the skill file's instructions into the draft for editing. | `docs/user/composer.md`; `chat/ChatComposer.tsx:2655-2675` | SKIP | Niche. |
| COMP-78 | Inline context chips | Files, terminal excerpts, diff/review comments, preview annotations, PRs, threads as chips at the caret; click to inspect; survive copy/paste. Terminal text is refused inside a question answer: "Terminal output can't be added to a question answer." | `chat/ChatComposer.tsx:4825-4870`; `rt/composerEditor/inlineContextReferences.ts` | MATCH | Terminal selection and diff-comment chips are core for coding. |
| COMP-79 | Quote / reply | "Cite" from selected agent text, with editable comment; or "Replying to ..." banner with "Cancel reply". | `chat/ChatComposer.tsx:3568-3610`; `docs/user/composer.md` | MATCH LATER | |
| COMP-80 | `/clear` arming | Arms a fresh provider session; banner "Your next message starts a fresh session" / "The agent won't see earlier messages in this thread." with dismiss "Keep the current session". Same thread, divider later. | `chat/ComposerFreshSession.tsx:12-23`; `chat/freshSessionArms.ts` | MATCH | Matters for persistent agents: reset context, keep identity and memory. |
| COMP-81 | `/side` | Opens a side chat from a question without touching the main thread, even while a question is open. | `useComposerSend.ts:505-560`; `composerTrigger.ts:281-290` | SKIP LATER | Talking to a second agent covers it. |
| COMP-82 | `/goal` | Keeps the agent working across turns until criteria met; pause/resume/clear. | `docs/user/composer.md` "Goals" | MATCH LATER | Fits Bubble's long-running agents. |

#### G. Attachments and paste

| ID | Feature | Exact behaviour | Source | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| COMP-83 | Ways to attach | Picker, drag onto composer (accent tint + 1px primary ring), paste, terminal/preview sends, folder drag (desktop, same machine: path only, no upload). | `chat/ChatComposer.tsx:5189-5193`; `chat/folderDrop.ts` | MATCH | |
| COMP-84 | Limits | 100 files per message; images 10 MiB each, 80 MiB total; other files 50 MiB (2 GiB on direct/LAN/Tailscale); prompt 120,000 chars. | `packages/contracts/src/chatAttachment.ts:14-20` | IMPROVE | Same text cap; 10-20 files is plenty. |
| COMP-85 | Image handling | HEIC/HEIF to JPEG, auto resize/recompress (source up to 50 MiB); placeholder tile "Preparing" appears immediately and holds its slot. | `web/lib/imageCompression.ts:35,676`; `chat/preparingComposerImages.ts` | MATCH | iPhone photos will hit this. |
| COMP-86 | Large paste folds to file | 32 KiB+ (or anything that would pass 120k) becomes a text attachment, toast "Large paste attached as {name}". Cmd/Ctrl+Shift+V pastes inline. Errors "Pasted text is too large for this message" / "...too large to attach". | `rt/textPaste.ts:1`; `chat/useComposerAttachmentIntake.ts:340-390,671-735` | MATCH | Lower the threshold (about 8 KiB) and drop the toast; the chip is feedback enough. |
| COMP-87 | Upload on attach | Uploads start immediately to the thread's machine, 3 at a time per environment, percent on the tile, 5 min stall timeout, retry button on failure; send blocked "Attachment(s) still uploading". | `rt/state/attachmentUploads.ts:70`; `web/lib/attachmentUploadQueue.ts:44`; `web/lib/attachmentUploadState.ts:56-62` | MATCH | Bubble: upload to hub, daemon pulls. |
| COMP-88 | Tiles and file rows | 64px square image/video tiles above the editor (click preview, X remove, video play); other files as icon+name rows; after reload "Attach again" or "Remove to send". | `chat/ComposerAttachmentStrip.tsx:192-600` | MATCH | |
| COMP-89 | Image edit / annotate | Draft image preview allows copy and editing before send. | `chat/ChatComposer.tsx:1852`; `chat/ImageAnnotationOverlay.tsx` (not read) | SKIP LATER | |
| COMP-90 | Pasted secret detection | A pasted key becomes a chip with name field, "Secure key"/"Secure all (N)", "Paste as is", warning "The full key will appear in your draft and chat history if you send it." | `chat/PastedSecretChips.tsx`; `chat/ChatComposer.tsx:5528-5539` | MATCH LATER | Bubble already has a vault; wiring paste to it is a strong safety feature. |
| COMP-91 | Capability errors | e.g. "This server does not support file attachments.", "You can attach up to 100 files per message.", "'x' is not a supported image type. Attach GIF, HEIC, HEIF, JPEG, PNG, or WebP images.", "This question cannot accept attachments." | `useComposerAttachmentIntake.ts:177-260` | MATCH | |

#### H. Model picker, effort, speed, permissions, plan

| ID | Feature | Exact behaviour | Source | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| COMP-92 | Picker popover | Opens above the composer (Cmd/Ctrl+Shift+M). 44px provider rail, search "Search models...", virtualised one-line rows, 192px effort column, footer bar; fixed 346px tall so tabs never resize it. Background scroll locked. | `chat/ProviderModelPicker.tsx:40-100,495-535`; `chat/ModelPickerContent.tsx:940-1130` | IMPROVE | Bubble has 2-3 harnesses: one small list grouped by harness, effort beside it. No rail. |
| COMP-93 | Favourites | Star per row (hover); Favorites is a rail tab and the default tab if any favourite is usable. | `ModelPickerContent.tsx:444-475`; `chat/ModelListRow.tsx:128-150` | SKIP | Too few models to need it. |
| COMP-94 | Search | Ranked across all providers, rail hides while searching, height frozen. | `ModelPickerContent.tsx:709-735,1076` | SKIP LATER | |
| COMP-95 | Number jumps | Cmd/Ctrl+1..9 picks a visible row; Cmd/Ctrl+Shift+Up/Down switches provider tab. | `ModelPickerContent.tsx:918-970`; `keybindings.ts:159-160` | SKIP | |
| COMP-96 | Legacy and sub-provider groups | "Show more"/"Show less" for older models; collapsible backend headings with counts or "Unavailable". | `ModelPickerContent.tsx:746-815` | IMPROVE | Keep "Show more" only. |
| COMP-97 | Several instances of a provider | Rail shows each configured instance with accent colour and initials badge; "+" adds a provider. | `chat/ModelPickerSidebar.tsx`; `ProviderModelPicker.tsx:240-250` | IMPROVE LATER | Bubble: one login per harness per computer first. |
| COMP-98 | Locked provider | After a thread starts, other providers are greyed: "{provider} is unavailable in this thread. Start a new thread to switch providers." | `ModelPickerContent.tsx:700-730,1008-1010` | IMPROVE | Bubble's agent owns memory, so a switch should hand off context, not lock. |
| COMP-99 | Model badges and notices | "NEW", "Unavailable", per-model notice, provider update-required notice, setup prompt "Open provider setup". | `chat/ModelListRow.tsx:80-125`; `ModelPickerContent.tsx:200-270` | MATCH | Only Unavailable + setup. |
| COMP-100 | Effort column | Radio list of levels with "Default" tag and check, description on hover; extra options as switch rows or side menus; "No effort levels". Arrows and first-letter typing; picking a model moves focus here (popup stays open). | `chat/ComposerModelEffort.tsx:248-560`; `ProviderModelPicker.tsx:175-215` | MATCH | Effort next to model, one popup, two picks, Esc. |
| COMP-101 | Effort keys | Ctrl+Shift+, and Ctrl+Shift+. step effort without opening; Cmd/Ctrl+Shift+E opens at effort. | `keybindings.ts:143-153`; `ChatComposer.tsx:4726-4760` | MATCH LATER | |
| COMP-102 | Speed | Segmented "Standard / Fast" or service tiers with bolt in the popup footer. | `ComposerModelEffort.tsx:629-668` | MATCH | |
| COMP-103 | Ultracode / Ultrathink | Toggle in footer; "Ultrathink:" prompt prefix; if the text contains "ultrathink" levels lock with "Your prompt contains \"ultrathink\" in the text. Remove it to change this option." | `ComposerModelEffort.tsx:670-690`; `chat/TraitsPicker.tsx:387-389` | SKIP | Magic words changing UI state is confusing. |
| COMP-104 | Several models on one prompt | New thread only: Shift+click / Shift+Enter adds models; trigger shows up to 3 logos and "A, B, N more"; each runs in its own worktree in the background; "Started N threads in background"; failures keep selection and offer "Restore prompt". Needs git repo and base branch. | `chat/ComposerFooterControls.tsx:305-345`; `chat/useMultipleModelSend.ts:180-300`; `useComposerSend.ts:850-885` | SKIP LATER | Burns usage. Later: "ask a second agent". Also hidden behind a shift-click. |
| COMP-105 | Four permission modes | Supervised "Ask before commands and file changes." (lock), Auto-accept edits "Auto-approve edits, ask before other actions." (pen), Auto "Supported providers approve routine actions; others still ask." (shield check), Full access "Allow commands and edits without prompts." (crossed shield). Segmented icon row, name + two-line description previews on hover/focus. | `chat/runtimeModeConfig.ts:18-45`; `chat/ComposerFooterControls.tsx:108-215` | IMPROVE | Three named choices (Ask / Edits / Full) in a normal list; icon-only segments need hovering to decode. |
| COMP-106 | Default is Full access | `DEFAULT_RUNTIME_MODE = "full-access"`, and the chip hides when at default, so full access is invisible. | `packages/contracts/src/providerPolicy.ts:32` | IMPROVE | Bubble should show the mode whenever it is Full on a person's own machine. |
| COMP-107 | Mode limits | Modes the provider or folder cannot run, or an admin forbids, stay listed disabled with the reason; banner "{org} limits threads to {mode}." + "Switch to {mode}". | `runtimeModeConfig.ts:55-150`; `ChatComposer.tsx:3614-3645` | MATCH | Disabled-with-reason beats hiding. Skip admin policy. |
| COMP-108 | Plan mode | No plan toggle in the composer. Every web send sets `interactionMode` to default; the server still supports "plan"; plan cards offer only copy, download, save. | `useComposerSend.ts:1627,1751`; `chat/ProposedPlanCard.tsx:170-200`; `providerPolicy.ts:45` | IMPROVE | the owner plans with agents: give "Plan first" a real switch and an "Implement" button on the plan card. |

#### I. Where it runs

| ID | Feature | Exact behaviour | Source | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| COMP-109 | Machine picker "Run on" | Select of machines that have the project, optional "Auto balance", "Add to another machine". Locked and shown as text after start. Cmd/Ctrl+Shift+H. | `web/components/BranchToolbarEnvironmentSelector.tsx:40-210` | IMPROVE | Agent implies computer; allow change only for a new chat. |
| COMP-110 | Workspace mode | "Current checkout", "New worktree", "Previous worktree" (Cmd/Ctrl+Shift+L). Locked after start. | `web/components/BranchToolbarEnvModeSelector.tsx`; `BranchToolbar.logic.ts:114` | MATCH | Bubble has worktrees already. Two choices, default worktree for tasks. |
| COMP-111 | Branch picker | Searchable, paginated ("Showing N of M refs"), "Create new ref \"x\"", "Checkout pull request", right-click copy name, "origin" switch for worktree base; "Stop the current turn to switch worktrees." | `web/components/BranchToolbarBranchSelector.tsx:117,440-450,800-1000` | MATCH | Keep search + create; skip PR checkout. |
| COMP-112 | Multi-repo worktrees | Extra control choosing which tracked repos get a worktree. | `BranchToolbar.tsx:844-849,953-972` | SKIP | |
| COMP-113 | PR / issue badges | Linked PR and issue badges sit beside the branch. | `BranchToolbarBranchSelector.tsx:935-960` | SKIP LATER | Belongs in the header or review panel. |

#### J. Approvals, questions, notices

| ID | Feature | Exact behaviour | Source | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| COMP-114 | Approval card in timeline | Shield, "Command approval"/"File change approval"/etc., exact command box, reason; "Decline" (outline) and "Approve" (filled) plus "⋯" with "Cancel", "Always allow this session". Dead process: "Provider process is gone. Interrupt or restart the run to respond." | `chat/TimelinePendingApprovalRow.tsx:30-120`; `chat/ComposerPendingApprovalActions.tsx:31-160` | MATCH | Two visible buttons, rest in a menu. |
| COMP-115 | Typing declines and redirects | Sending while an approval shows declines it and steers with your text; where the provider supports feedback it is sent as the decline reason (no attachments: "Send approval feedback without attachments or added context."). | `ChatComposer.tsx:1643-1651`; `useComposerSend.ts:1365-1540` | MATCH | Natural "no, do this instead". |
| COMP-116 | Typing guard | An approval arriving within 1.5s of your last keystroke is held (not shown, not declinable by your send) until you pause, blur or send. | `chat/composerTypingGuard.ts:1-60` | MATCH | Stops accidental yes/no. Keep. |
| COMP-117 | Sub-agent approvals | Stacked above the composer (max 320px): "Approval needed from {title}" with the same buttons. | `chat/ChildThreadApprovals.tsx:111-130` | MATCH | Bubble: approvals from a team member surface in the chat you are in. |
| COMP-118 | Question takes over | Drawer on top of the card: header, "1/3", collapse chevron, optional X "Dismiss question without answering"; markdown question; radio/checkbox options with description, preview and number keycap. The composer becomes the custom-answer field; primary button "Next question"/"Submit answer(s)". | `chat/ComposerPendingUserInputPanel.tsx:78-380` | MATCH | One of the best parts. |
| COMP-119 | Question keys | 1-9 outside the editor; Option/Alt+digit (also Ctrl on Mac) inside it. Single-select auto-advances after 200ms unless you type. | `ComposerPendingUserInputPanel.tsx:150-230,450-465` | MATCH | |
| COMP-120 | Files in answers | Attach per question, separate from the main draft, up to 100 across the set. | `docs/user/question-attachments.md`; `ChatComposer.tsx:893-960` | SKIP LATER | Text answers first. |
| COMP-121 | Banner stack | Notices attach edge to edge above the card (environment group first): offline/reconnecting with "Reconnect"/"Retry now", server update, reply-to, mode limit, fresh session, held send. Long text gets a details button. | `chat/ComposerBannerStack.tsx`; `chat/useSystemComposerBanners.tsx:180-280` | IMPROVE | Max one line of notice; do not stack cards on the input. |

#### K. Context window, compaction, voice, extras

| ID | Feature | Exact behaviour | Source | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| COMP-122 | No context meter in composer | Usage is in the Thread details panel only, block off by default; bar warns at 80%, error at 90%; tooltip with input/cached/output and "Compacts automatically at about N tokens." | `chat/threadDetailsItems.ts:33`; `chat/ThreadDetailsUsage.tsx:340-440`; `chat/compaction.logic.ts:40-50` | IMPROVE | Show a tiny ring in the footer only above about 70%. |
| COMP-123 | Compact and send | Claude only, 200k+ tokens and idle past the cache TTL (fallback 70 min): button "Compact 240k" beside send (toggle to "Keep"), send tooltip "Summarize N tokens of history, then send". | `ChatView.tsx:3105-3135`; `ComposerPrimaryActions.tsx:575-622`; `rt/state/contextWindow.ts:21,279-295`; `packages/shared/src/claudeCompaction.ts:46` | MATCH LATER | Saves real usage for long-lived agents. Make it automatic with one setting. |
| COMP-124 | Mic | Before send. Click/Cmd/Ctrl+Shift+D; mode Auto (held 300ms+ = push-to-talk), Hold, Toggle; Esc discards (tooltip "Esc discards the recording"); transcript lands in the draft. | `chat/ComposerSpeechButton.tsx`; `web/speech/useDictationShortcut.ts:18-22`; `docs/user/voice-input.md` | MATCH LATER | macOS/iOS system dictation covers v1. |
| COMP-125 | Send while recording | Send finishes transcription and submits, even after switching threads (keys pending: "Dictation wasn't sent..."). | `ChatComposer.tsx:3035-3110` | MATCH LATER | |
| COMP-126 | Voice status | Floating pill: "Starting…", "Recording", "Transcribing…", "Cleaning up…" (Skip), level bars; errors "Mic blocked", "No mic found", "No speech heard" etc. with Settings/Retry/Record again. | `chat/VoiceInputPill.tsx`; `chat/VoiceInputErrorPill.tsx`; `chat/VoiceLevelLine.tsx` | MATCH LATER | |
| COMP-127 | Raw audio attachment | Optionally send the recording itself to models that accept audio. | `docs/user/voice-input.md` | SKIP | |
| COMP-128 | Dictation setup dialog | Model download, language, destination (on-device, environment, cloud), dictionary, cleanup model. | `chat/VoiceInputSetup.tsx`; `docs/user/voice-input.md` | SKIP | Very heavy settings surface. |

### Screens and layout

Top to bottom, inside the bottom overlay of the chat column (the timeline scrolls underneath):

1. Dictation pill (floating, zero height) and the command/stash drawer (portaled, anchored to the card's top, inset `1.375rem` each side, max height `max(96px, spaceAbove - 24)`) (`ComposerCommandMenuLayer.tsx:20-110`).
2. Banner stack, read-aloud bar, then the pending-question drawer (`ChatComposer.tsx:5120-5160`). "Stash N" is a small tab on the right shoulder (`ComposerStashBadge.tsx`). While a question is open only error/warning environment notices stay (`:3647-3656`).
3. The card: optional queued-edit attachment row, image/video tiles (64px), file rows, editor, pasted-key chips, red length error, footer (`:5295-5627`).
4. Context strip (`px-2 pt-2`, 12px text) (`ComposerSurface.tsx:63-76`).
5. Bottom safe-area spacer 16px (20px from `sm`) (`ChatView.tsx:4800`).

Sizes: card radius `rounded-2xl` = `--radius` 8px + 8 = 16px (`index.css:339,1310`). Footer `px-2 pb-2`, control gap 2px, primary group gap 8px. Footer control height 28px (24px xs). Send/stop 36px on phones, 32px from `sm`. Attach is a ghost `icon-sm`. Nothing in the composer is user-resizable. Persisted: drafts, sticky model, stash, model favourites, settings.

Model popover: width `min(100vw, 360px)` list + 192px effort column; height 346px; below `sm` the effort column stacks under a 224px list, 256px tall (`ModelPickerContent.tsx:978`, `ProviderModelPicker.tsx:510-520`).

Queue rows are not part of the composer; they live at the end of the timeline on web and above the composer on mobile.

### Interactions

New chat: focus lands in the editor, type, pick model or workspace if wanted, Enter. The optimistic bubble appears, the composer animates (if enabled) from centre to bottom, a worktree setup card shows if needed. Messages sent while setup runs queue behind it.

Follow-up during a run: type, Enter steers (default) or queues; Cmd/Ctrl+Enter does the other. The button icon says which. Queued items appear as dashed bubbles; Send now, edit, remove, reorder from there.

Stop: click red square or Escape on an empty composer. Button shows "Stopping…". Queue holds. Play button or Enter on the empty composer resumes; sending a new message also continues.

Answer a question: click or press a number; single-select advances by itself; multi-select uses "Next question"; Previous goes back; typing replaces the picked option; X dismisses. Optimistic selection is drawn before the draft updates (`ComposerPendingUserInputPanel.tsx:105-135,155-180`).

Approve: press Approve/Decline on the card, or just type the alternative and send.

Attach: drop or paste; tiles appear immediately; upload percent; send. Escape cancels a held send; editing also cancels it.

Pick model: Cmd/Ctrl+Shift+M, type, Enter (focus jumps to effort), arrows, Enter, Escape. Left arrow from empty search goes to the provider rail, Right arrow at end of search to effort (`ModelPickerContent.tsx:1085-1135`). On touch, focus goes to the popup so the keyboard stays down.

Confirmation versus undo: no confirm dialogs anywhere on the send path. Undo only for draft discard. Stop, remove-from-queue, approve and decline are immediate and final.

### Motion

Composer geometry animations are OFF by default: `panelAnimationDurationMs` defaults to 0 and `prefers-reduced-motion` also disables them (`settings.ts:187,490`; `web/panelAnimations.ts:35-43`).

| Element | Trigger | Property | Duration | Easing | Reduced motion | Source |
|---|---|---|---|---|---|---|
| Card collapse/expand (phone) | focus/blur | height, translate, opacity | user setting, default 0 | cubic-bezier(0.32,0.72,0,1); controls drift 4px | off | `chat/useComposerRestingTransition.ts:5-8,160-210` |
| Draft hero to docked composer | first send | position | user setting, default 0 | cubic-bezier(0.4,0,0.2,1) | off | `chat/draftHeroTransition.ts:4,50-75` |
| Card tint on drag-over | drag | background colour | 200ms | default | not gated | `ChatComposer.tsx:5189` |
| Editor while send held | held send | opacity to 65% | 150ms | default | not gated | `ChatComposer.tsx:5359` |
| Send button | hover | scale 1.05, colour | 150ms | default | not gated | `ComposerPrimaryActions.tsx:512` |
| Stop button | hover | colour | 150ms | default | not gated | `ComposerPrimaryActions.tsx:184` |
| Footer controls | press | scale 0.97 (not popup triggers) | instant | none | n/a | `chat/ComposerControl.tsx:11` |
| Notice cards | appear | opacity | 150ms | ease-out | off | `chat/ComposerBannerStack.tsx` (`FADE_IN`) |
| Provider rail indicator | tab change | top | 200ms | ease-out | off | `chat/ModelPickerSidebar.tsx` |
| Popovers, menus, tooltips | open | scale from 0.98 + opacity | 150ms (Tailwind default); tooltips also have a zero-duration instant mode | default | popover `motion-reduce:transition-none` in parts | `web/components/ui/popover.tsx:98-130`, `ui/tooltip.tsx` |
| Queue row actions | hover | opacity | 200ms | default | not gated | `chat/QueuedRunsControl.tsx:341` |
| "Show all queued" chevron | toggle | rotate 180 | 150ms | default | off | `QueuedRunsControl.tsx:550` |
| Stash tab | stash saved | colour pulse | 1400ms | step | not checked | `web/index.css:270-272,360-375` |
| Image arrival (SnapShot) | capture | scale 0.95 + fade | 300ms | `--ease-drawer` | off | `ComposerAttachmentStrip.tsx:180-185` |
| Voice pill / level bars | recording | fade+translate / transform | 260ms / 100ms | ease-out | off | `VoiceInputPill.tsx`, `VoiceLevelLine.tsx` |
| Deliberately not animated | command menu opening, queue reorder, question advance, model list scroll-into-view (`animated: false`) | | | | | `ModelPickerContent.tsx:1040` |

Bubble: keep the "instant" default for menus and popovers (remove the 150ms scale), no hover scale on send, no stash pulse.

### Visual details

- Type: editor 14px/1.625; footer controls 14px medium at 80% foreground (xs 12px regular); menu rows 12px; context strip 12px; `text-2xs` 11px, `text-3xs` 10px for upload percent (`index.css:223-226`).
- Colour: `--primary oklch(0.488 0.217 264)` (a blue) is the send fill; stop is `destructive/90` red; zinc greys in light (`--background zinc-25`, `--foreground zinc-900`, `--muted-foreground zinc-500`); dark raised surface is neutral-950 plus 3% white (`index.css:1310-1345,1393`). Themes override composer surface and outline per theme id.
- Radii: card 16px, controls 8px (`--control-radius`), send/stop circles, banners 12px.
- Icons: lucide line icons (paperclip, lock, pen-line, shield-check, shield-off, corner-up-right, list-plus, check, play, minimize-2, ellipsis, bookmark, git-branch, folder, folder-git-2); bare hand-drawn up arrow and filled square; provider brand logos.
- Density: tight single footer row; 44px hit areas added invisibly on coarse pointers (`ComposerControl.tsx:11`).

### States

| State | What shows (exact copy) |
|---|---|
| Empty, existing thread | Placeholder "Ask anything. @ files, $ skills, / commands" (or suggestion + "⇥ Tab"); send disabled grey. |
| Empty, new thread | "What should we build in {project}?" / "What should we work on?" / "{project picker} to start" / "Add a project to start"; "or start without a project". |
| Loading | Provider catalog pending: trigger disabled showing the thread's last model. Menu: "Searching workspace files...", "Searching workspace skills...", "Finding pull request...". |
| No results | "No matching files or folders.", "No matching command.", "No skills found. Try / to browse provider commands.", "Pull requests are not available for this project.", "Pull requests could not be read for this project.", "No pull request matches {q}.", "No effort levels". |
| Sending | Spinner on send; label "Submitting message" / "Preparing worktree" / "Updating queued message" / "Sending when ready". |
| Offline | Banner "{env} is offline" / "is reconnecting" / "is waiting to approve this device" + "Reconnect"/"Retry now"/"Reload"; send "Environment disconnected"; toast "Not connected: message not sent". |
| Disabled | "Select at least one model.", "Attachment still uploading", "{org} limits threads to {mode}.", "Model picker is disabled", "Enable a provider in Settings to send a message". |
| Error | Red line under editor "Prompt is N characters over the 120,000-character limit. Shorten or split it before sending."; thread error "Failed to send message."; "Could not send queued message"; "Could not apply model selection" / "This model pick was not saved."; "Could not secure all keys. Try again." |
| Permission-denied | Connection without operate scope: send and stop disabled; "This connection cannot change threads."; branch: "This connection cannot change the thread's branch." |
| Long content | Editor scrolls at 208px; queue folds to 2 rows; model names truncate; child approvals scroll at 320px; 32 KiB+ paste folds to a file; labels fold to icons. |

### Keyboard

`mod` = Cmd on Mac, Ctrl elsewhere. All remappable in Settings → Keybindings (`packages/shared/src/keybindings.ts:74-160`).

| Keys | Action | When |
|---|---|---|
| Enter / Shift+Enter | send / newline | default send setting |
| mod+Enter | opposite queue/steer | composer focused, turn running |
| mod+Enter | start in background / send and next thread | new draft / idle thread |
| mod+Alt+Enter | send, open fresh draft | composer focused |
| Ctrl+Enter, mod+Shift+Enter | send oldest queued now | see COMP-47 |
| Alt+Up | edit latest queued | caret at start |
| Up / Down | prompt history | empty composer, no attachments |
| Tab / Right | accept suggestion | empty composer |
| Escape | dismiss menu, then suggestion; cancel held send; cancel dictation; stop turn | layered |
| mod+S | stash / restore | not in terminal |
| mod+Shift+D | dictation | not in terminal |
| mod+Shift+M / E / A | model / effort / permissions | not in terminal |
| Ctrl+Shift+, and . | effort down/up | composer or no field |
| mod+Shift+H / X / G / L | host / workspace / branch / previous worktree | not in terminal |
| mod+1..9, mod+Shift+Up/Down | pick model row, switch provider | model picker open |
| mod+Shift+V | paste large text inline | composer |
| 1-9, Alt+1-9 | choose question option | question open |

### How it is built

- Key files: `chat/ChatComposer.tsx` (render, key routing, imperative handle used by the rest of the app: `focusAtEnd`, `addDroppedFiles`, `addTerminalContext`, `openControl`, `requestStop`, `getSendContext`); `chat/useComposerSend.ts` (every path a send can take); `composerDraftStore.ts` (zustand + custom deferred persist); `ChatView.tsx` (owns turn state, context strip, overlay); `chat/composerCommandKey.ts` (one ordered key handler); `composer-logic.ts` (pure submit-intent resolution); `rt/state/composerDispatch.ts` (shared queue/steer decision, used by web and mobile).
- State ownership: draft text and attachments local and per target key; queue, runs, approvals, questions are server projections; uploads have their own queue store; ephemeral arms (`/clear`, fresh session, queued edit) in effect atoms keyed by thread so they survive navigation.
- Worth copying: pure functions for "what does Enter mean" and "queue or steer", with tests; draft target key checked after every `await` so async results cannot land in another thread; command menu mounted with `useDeferredValue`; virtualised model list; image placeholder tiles that keep identity when the real file arrives; overlay height published once per transition instead of per frame (`useComposerRestingTransition.ts:180-200`); lazy dialog imports.
- Not worth copying: one component with dozens of refs mirrored from state; DOM measurement and `querySelector` on data attributes to drive shortcuts and layout.

Send pipeline, in the order `onSend` checks things (`chat/useComposerSend.ts`):

1. Wrapper: if the machine's connection or workspace default needs refreshing, do that first and abort with "Message not sent" if the draft changed meanwhile (`:2015-2090`).
2. Commands the client runs itself, only when the draft is text alone: `/fork`, `/usage-limits` (`:495-535`).
3. `/side` or `/btw`, which beats an open question (`:537-560`).
4. An open question: the send advances or submits the answer and stops there (`:544-565`).
5. Guards: operate permission, thread present, workspace present, not reverting, not already sending (`:570-600`), connected (`:625-640`).
6. Provider available; multi-model preconditions (`:840-885`).
7. Editing a queued message: save in place instead of starting anything.
8. `/feedback`, `/clear`, expired terminal chips, project and base-branch checks, worktree setup-script approval (`:900-1120`).
9. Wait for uploads; re-check the draft did not change (`:1129-1320`).
10. Decline or answer any approvals that were visible when Send was pressed (`:1365-1540`).
11. Clear the draft, add the optimistic row, start the turn; on failure restore or keep the text (`:1545-1995`).

### Weak spots

1. Stop disappears as soon as you type during a run, and Escape also stops only with an empty composer (COMP-30, COMP-32). Bubble: Stop always visible while working.
2. Full access is the default and the chip hides at default, so the most dangerous state is invisible (COMP-106).
3. Cmd/Ctrl+Enter means "opposite of queue/steer", "send in background" or "send and jump to next thread" by state; Ctrl+Enter and mod+Shift+Enter add more. Users cannot predict it.
4. Too many features share the box: stash, suggestion, reply, cite, side chat, multi-model, secrets, goals, four trigger characters, two skill syntaxes. Several are discoverable only by reading docs (shift-click for multi-model, `:skill`, mod+S).
5. Send can refuse for many reasons and ask the user to redo it ("Draft changed...", "Still sending...", "Not connected"). A hub-side outbox removes most of these.
6. Failed message may exist only inside a toast (COMP-37).
7. No plan-mode control although the server supports it (COMP-108); context usage hidden in an off-by-default panel (COMP-122).
8. Model picker is built for a dozen providers; for two or three it is mostly chrome.
9. Permission segments are icon-only and need hover to learn.
10. Code size and coupling: about 23.5k lines across the 22 composer files counted. Bubble Code's first composer should target textarea + chips + footer (attach, model/effort, mode, send/stop), server queue, per-chat draft, question and approval cards.

### Not determined

- The 5-minute dictation limit is stated in `docs/user/voice-input.md`; I found no matching constant in web or shared speech code.
- Where `data-composer-secondary-trait` and `data-chat-provider-model-picker-icon` are hidden on narrow widths: the attributes exist and comments describe it, but I found no CSS or selector using them.
- Server-side queue behaviour (persistence across restart, ordering, steering per harness) was taken from client code and docs, not the server.
- Not read in detail: `ComposerPromptEditorTiptap.tsx` internals, "Edit from here" rewind, image annotation, side chat, guest sharing, ChatGPT sharing control, mobile app composer.
- Nothing was run; sizes come from class names and CSS, not from measuring the running app.

---

## The conversation timeline

The timeline is one virtualised list of typed rows derived from the thread's "turn items". Its main idea is that a running turn shows as little as possible (one live line saying what the agent is doing), and a finished turn collapses to one line ("Worked for 2m 5s") above the final answer. Details are still there, one click down, and are only downloaded when opened. Most of the engineering is not about looks: it is about the scroll position never jumping while text streams, thoughts grow, history is prepended, rows collapse or threads are switched. That is what makes it feel solid, and it is the part Bubble should copy almost whole in behaviour, while showing far fewer row types and buttons.

Paths below are relative to `apps/web/src/components/chat/` unless they start with another top folder. `Timeline.logic` = `MessagesTimeline.logic.ts`, `Timeline` = `MessagesTimeline.tsx`.

### Feature inventory

#### Rows: messages

| ID | Feature | Exact behaviour | Source (path:line) | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| TIME-01 | User message bubble | Right-aligned, max 80% of column, `rounded-2xl`, `p-3`, neutral tinted fill (`bg-message`). Assistant text has no bubble. | TimelineUserMessageRow.tsx:1189; index.css:1335 | MATCH | Cheap, clear "me vs agent" without avatars or names. |
| TIME-02 | Grouped consecutive own messages | Gap shrinks (`pb-1`) and touching corners tighten to `rounded-md`. | Timeline.logic.ts:~3000; Timeline.tsx:2150; TimelineUserMessageRow.tsx:1189 | MATCH | Small, reads like a good messenger. |
| TIME-03 | Long user message collapses | If tall enough, clipped to `max-h-44` with a 1.75rem fade mask; "Show full message" / "Show less". | TimelineUserMessageRow.tsx:1480,1507 | MATCH | Pasted logs must not own the screen. |
| TIME-04 | User message actions | Under/left of bubble, opacity 0 until hover or focus (always on touch): time, Edit from here, Copy message, Copy prompt link. In wide columns (>=37rem) they float to the bubble's left so no line is reserved. | TimelineUserMessageRow.tsx:1398,1376 | IMPROVE | Keep Edit and Copy only. No prompt link button. Floating left is a good space saver. |
| TIME-05 | Markdown in user messages | Same renderer with raw HTML off and line breaks kept; file/terminal/quote context chips render inline. | TimelineUserMessageRow.tsx:1560-1604 | MATCH | |
| TIME-06 | Media sent alone or with text | Media with no words shows without a bubble; with words it sits above the bubble. One image keeps its own shape, max 192px tall, never upscaled, min side 24px; several form a hairline-split collage `w-80`. | TimelineUserMessageRow.tsx:760-830; TimelineUserMessageRow.logic.ts:17 | MATCH | Agents get screenshots constantly. |
| TIME-07 | File and audio cards | File-only messages show as `w-64` cards; 4+ files fold ("Show less" to collapse). Audio plays inline, voice notes as a bubble. | TimelineUserMessageRow.tsx:267,174 | IMPROVE | Cards yes; one card style. |
| TIME-08 | Messages from other agents | Fold to one line with sender thread name and first line; click expands (max `96` = 24rem scroll); name opens the sender. | TimelineUserMessageRow.tsx:710,1200 | MATCH | Bubble agents message each other; the owner's words must stand out. |
| TIME-09 | Steer marker | A message sent into a running turn shows "Steer", or "Steer · waiting to be read", "Cancelled", "Not sent"; tooltip explains. Pending steers are parked at the very bottom until placed. | TimelineUserMessageRow.tsx:1401; Timeline.logic.ts:~2050 | IMPROVE | Showing "not read yet" is valuable. Use a small clock/check icon, no sentence. |
| TIME-10 | Assistant message | Full-width markdown, `px-1`, no avatar, no name (screen-reader heading only). Empty settled reply shows "(empty response)" unless the turn produced a visual. | TimelineAssistantRows.tsx:40-140 | IMPROVE | Drop "(empty response)". With persistent agents, show identity once per run of messages in teams only. |
| TIME-11 | Assistant footer | Only on the last message of a response, hidden until hover: status badge if not completed, Copy, Fork from this response, Reply to this response, Read aloud, time. If tool calls trail the reply, the footer moves below them and stays visible. | TimelineAssistantRows.tsx:266-380; Timeline.logic.ts:1630 | IMPROVE | Copy and Fork/Reply are enough; read aloud in a context menu. |
| TIME-12 | Status badge | Mono pill with the raw status string (e.g. `interrupted`). | TimelineAssistantRows.tsx:377 | SKIP | Raw enum text. Use "Stopped" in the turn footer. |
| TIME-13 | Quote selection from a reply | Selecting assistant text shows a floating menu: Cite in composer, Ask in side chat, Read from here. Tab moves into it; optional `chat.citeSelection` key. Rows holding a selection are pinned so virtualisation cannot break it. | AssistantSelectionToolbar.tsx; AssistantSelectionMenu.tsx:35-80; Timeline.tsx:2076 | MATCH | "Quote this back" is the fastest way to steer an agent. Two actions: Quote, Ask aside. |
| TIME-14 | Agent-sent message (`send_to_user`) | Rendered as assistant markdown while the run continues. | TimelineAssistantRows.tsx:162 | MATCH | Proactive messages are core to Bubble. |
| TIME-15 | Automation / system-sent messages | Scheduled-task prompts render in a labelled bubble; app-sent ones say "Sent by T3 Code". | TimelineUserMessageRow.tsx:481 | MATCH | Routines must look different from the owner's words. |

#### Rows: work (tools, thinking, output)

| ID | Feature | Exact behaviour | Source (path:line) | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| TIME-16 | One work-log row | 24px min height: 16px line icon in a 24px column, one truncated sentence, hover-only timestamp and chevron. Failed = tinted icon plus a small X; severe failure = red row. | WorkLog.tsx:60-140; TimelineWorkEntryRow.tsx:440-980 | MATCH | Dense, quiet, plain line icons. Exactly the owner's taste. |
| TIME-17 | Plain-English tool labels | "Running npm" / "Ran npm" / "Failed npm" / "Declined npm" / "Stopped npm"; reads show the path; commands may show the agent's own description. | Timeline.logic.ts:271-316,171-240 | MATCH | Readable without expanding. |
| TIME-18 | Grouping of consecutive calls | Consecutive tool entries of the same run and attempt become one group with a sentence: at most two action kinds ("Read 3 files, ran 2 commands"), then "performed N other actions"; integrations lead ("Used X integration"). A lone call is shown as itself. | Timeline.logic.ts:~2580-2750; packages/client-runtime/src/work-log/presentation.ts:1017-1131 | MATCH | Best single idea in the timeline. |
| TIME-19 | Never grouped | Failed errors, runtime errors, system notices, notifications, todo updates, answered questions and pending approvals always get their own row. | Timeline.logic.ts:~2590-2660 | MATCH | Things you must see are never buried. |
| TIME-20 | Expanded group list | Nested virtual list, indented, max height `min(18rem, 50dvh)` plus the height of opened rows, scroll fades top/bottom, follows appends only if already at its end, scroll position remembered per group. | TimelineWorkGroupRows.tsx:170-370 | MATCH | Keeps 200 calls from stretching the page. |
| TIME-21 | Live activity line | While working, the trailing tool calls are one line showing the newest running call, with a shimmer; click opens the group. Stays on the last successful call between calls so it does not flicker. A failed latest call replaces it with "Thinking". | Timeline.logic.ts:2190-2290,572; TimelineWorkGroupRows.tsx:689 | MATCH | Calm. One line changes instead of a growing list. |
| TIME-22 | "Working for 12s" header | Row with bottom border at the start of the live turn; elapsed time on the server's clock, updated by writing textContent (no React render). "Working..." if start unknown; "Setting up worktree…"; "Compacting for Ns". | TimelineWorkGroupRows.tsx:402-505; TimelineWorkGroupRows.logic.ts:6 | IMPROVE | Keep the timer. Put it in one place (header or composer area), and show the agent's name. |
| TIME-23 | Thinking row | When nothing else is live: brain icon + "Thinking", or the latest thought heading/first sentence, or "Waiting on N subagents", or a provider-starting label with provider icon. | TimelineWorkGroupRows.tsx:506-560; Timeline.logic.ts:~2860 | MATCH | Never a dead screen, never a fake spinner. |
| TIME-24 | Live thought line | Above the live tool line, up to 4 lines of the current thought (heading if any, else first sentence). | TimelineWorkGroupRows.tsx:730-770; presentation.ts:1306 | IMPROVE | 1 line is enough; 4 lines makes the live area jump. |
| TIME-25 | Expanded reasoning | Markdown, `max-h-96` scroll, follows the live edge (4px) unless scrolled up. Large traces are fetched on demand. | TimelineWorkEntryRow.tsx:270-340; WorkLog.tsx:173-210 | MATCH | |
| TIME-26 | Command detail | Bordered block: `$` + syntax-highlighted command (4 lines, "Show more"), `exit N` in red only when non-zero, output below. Control characters are made visible. | ShellCommandBlock.tsx:60-133; V2ItemInspector.tsx:420-470 | MATCH | |
| TIME-27 | Live command output | Subscribes only while the row is open; ANSI colours; follows bottom (8px slack); `max-h-80`; drag or arrow-key resize handle up to min(640px, 60dvh), double-click resets. "Earlier output not shown", "Output truncated · Copy log path". | CommandOutputPanel.tsx:26,60-253 | IMPROVE | Copy subscribe-on-open and follow. Skip the resize handle; offer "open in terminal". |
| TIME-28 | Output never shipped in thread snapshots | Command and tool bodies are fetched when expanded: "Loading output…", "Output is no longer available.", "Couldn't load output: …". | V2ItemInspector.tsx:196-260; docs/internals/16_performance-regressions.md | MATCH | Core to fast open and to iPhone over a tunnel. |
| TIME-29 | File change row | Shows path(s), `+N -N`, **Open diff** button (side panel). No inline diff in the timeline. | V2ItemInspector.tsx:465-510 | IMPROVE | Show a short inline diff (first ~20 lines) with Open diff. Reviewing without leaving matters for Bubble, which already has diff review. |
| TIME-30 | Search / web / file-read results | Pattern, result list with titles/URLs, line-numbered file excerpt. | V2ItemInspector.tsx:510-594; FileToolResult.tsx; FileReadResult.tsx | IMPROVE | Keep simple; list of links and paths. |
| TIME-31 | Images the agent looked at | Thumbnails (max 10rem) stay visible under a collapsed group; click opens a gallery across the group. | Timeline.logic.ts:801; TimelineWorkEntryRow.tsx:385-430 | MATCH | Agents with computers take screenshots; they must be visible without digging. |
| TIME-32 | Todo list row | Each update is a quiet row "Tasks 2/5 · current step", expands to all steps. Latest list also shows in the details panel; a step of an ended run is shown as not started. | session-logic.ts:503-517,267-297 | IMPROVE | One pinned progress line above the composer, not a new row per update. |
| TIME-33 | Proposed plan card | `rounded-2xl` card, "Plan" badge + title, menu (Copy, Download as markdown, Save to workspace); collapsed if >900 chars or >20 lines (10-line preview, gradient, "Expand plan"). | ProposedPlanCard.tsx:102,180-290 | IMPROVE | Keep card and collapse; one copy button, no save dialog. |
| TIME-34 | Approval card in timeline | Shield icon + "Command approval" / "File change approval" / "File read approval" / "App permission approval" / "App access approval", the exact command or request in an inner box, reason, Decline and Approve buttons, "…" menu with Cancel and "Always allow this session". Dead provider: "Provider process is gone. Interrupt or restart the run to respond." | TimelinePendingApprovalRow.tsx:12-122; ComposerPendingApprovalActions.tsx:31-146 | MATCH | Approval in place, at the point it happened, is right. Also surface it on the phone. |
| TIME-35 | Child approvals above composer | "Approval needed from <agent>" cards, stacked, `max-h-80`, with same buttons. | ChildThreadApprovals.tsx:35-135 | MATCH | Sub-work must never stall silently. |
| TIME-36 | Questions to the user | Asked in a banner above the composer: header, options, "1/3" counter, collapse, dismiss; keys 1-9 (Alt/Option+digit inside the composer). After answering, the timeline keeps one row with an answer preview; expand shows question, answer, attachments. | ComposerPendingUserInputPanel.tsx:180-310; TimelineWorkEntryRow.tsx:987 | MATCH | Keyboard answering is great; on iPhone use big option buttons. |
| TIME-37 | Secret / feedback / handoff / link request cards | Inline forms; secret cards sort to the very bottom while pending. | TimelineV2EventRow.tsx:50-80; Timeline.logic.ts:~2840 | IMPROVE | Keep secret and "continue on other computer"; skip feedback and link. |
| TIME-38 | Error row | Red alert icon + label + full message, always-visible time. Usage limit is amber: "Usage limit reached. Retry after <time> (<zone>)." Optional Retry (workspace setup) or "Verify Google account". | TimelineWorkEntryRow.tsx:500-590 | IMPROVE | Offer Retry on every failed turn, not just workspace setup. |
| TIME-39 | Provider retry rows | "Retrying provider (2/5)", "Provider recovered (2 retries)", "Usage limit reached after N retries". | presentation.ts:106-150 | MATCH | Explains a stall without a modal. |
| TIME-40 | Stop marker | "Run interrupted <reason> <who stopped it>" row with stop icon. | V2LifecycleRow.tsx:100-150 | IMPROVE | Say "You stopped this" once; T3 also says it in the fold label. |
| TIME-41 | Compaction divider | "Compacting context" with shimmer, then "Context compacted (180k -> 22k tokens)"; failure red with reason. Consecutive ones merge. | Timeline.tsx:2254; Timeline.logic.ts:~2520-2580 | MATCH | One quiet line. |
| TIME-42 | System dividers | "Forked from conversation", "Context handoff A -> B" with provider icons, "New session", "Context merged back. Your next message will include it.", "Subagent of <title>" / "Context from" at top. Clickable ones open the other thread. | V2LifecycleRow.tsx:150-170,840-900; TimelineSystemDivider.tsx; Timeline.tsx:~1640 | MATCH | Same row style as work, not big banners. |
| TIME-43 | Worktree setup card | Card for clone/setup script progress; moves into a "Background setup" chip with popover once the agent starts; Cancel / Work locally / open terminal. | Timeline.tsx:2220; TimelineWorkGroupRows.tsx:452; WorktreeSetupCard.tsx | IMPROVE LATER | Bubble has worktrees; show as one work row. |
| TIME-44 | HTML render (visual reply) | Sandboxed frame above the reply, may be wider than the text column; height measured at publish (80-2000px, fit up to 20000) and cached per width (200 entries) so it never jumps; full-screen button; follows theme; text searchable by find. | TimelineAssistantRows.tsx:435; HtmlRenderFrame.tsx:77-150; htmlRenderHeights.ts; packages/shared/src/htmlRender.ts:34-38; docs/user/html-renders.md | MATCH LATER | Very useful for a builder; the height-cache trick is what makes it not janky. |
| TIME-45 | MCP app frames | Interactive server UI under its tool call; `sandbox="allow-scripts allow-forms"`; full screen; closed state "The X app was closed · Show app"; asks before non-read-only actions. | McpAppFrame.tsx:455-572; docs/user/html-renders.md | SKIP (LATER) | Large security surface; not needed for v1. |
| TIME-46 | Home-widget placeholder row | Explains the web cannot show it. | TimelineAssistantRows.tsx:142 | SKIP | Noise. |
| TIME-47 | MCP sign-in card / row action | When an agent added a server that needs sign-in, a card with the button appears in place. | TimelineWorkEntryRow.tsx:490-505; McpSignInCard.tsx | MATCH | Matches Bubble connect cards. |
| TIME-48 | Created-thread rows and summary cards | "Created thread · title · Open chat"; after the answer, a card per created thread. | V2LifecycleRow.tsx:160-215; Timeline.logic.ts:3051 | MATCH LATER | Needed once agents spawn work. |

#### Turns, folding, subagents

| ID | Feature | Exact behaviour | Source | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| TIME-49 | Finished turn folds | All work and interim messages hide behind "Worked for 2m 5s" (chevron), leaving the final answer. Steered turns add "Continued for X" segments. | Timeline.logic.ts:1419-1627; Timeline.tsx:2380 | MATCH | The main reason long sessions stay readable. |
| TIME-50 | What a fold never hides | Failed errors, newest compaction, resource cards, answered questions, pending approvals, live subagent batches of 3 or fewer, and replies the provider marked final. | Timeline.logic.ts:1490-1540 | MATCH | |
| TIME-51 | Stopped turn stays open | The latest interrupted run stays expanded until a new run starts; label "You stopped after X" / "You stopped this response". | Timeline.logic.ts:1470,1575; packages/client-runtime/src/work-log/runFolds.ts | MATCH | You stop in order to read what it did. |
| TIME-52 | Lazy fold contents | Older turns arrive without their work; expanding fetches it with a 3-line skeleton; failure: "Couldn't load work. Click to retry." | Timeline.tsx:2330-2390 | MATCH | Fast open on long threads. |
| TIME-53 | Superseded attempt fold | "Superseded attempt · Cut off by a steer". | Timeline.logic.ts:934,2484; Timeline.tsx:2420 | SKIP | Internal concept leaking. Fold it into the turn. |
| TIME-54 | Fold survives everything | Open/closed folds, groups and rows are remembered per thread (100 threads). | Timeline.tsx:~600; timelineScrollAnchoring.ts:88-130 | MATCH | |
| TIME-55 | Tool calls in chat setting | Show all (default) / Hide successful / Hide all (shows Thinking) / Zen (only your prompts and final answers). Approvals, questions, errors always shown; Find temporarily reveals. | docs/user/activity-log.md; Timeline.logic.ts:1864; packages/contracts/src/settings.ts:617 | IMPROVE | Two levels (normal, quiet). Four is a knob nobody needs. |
| TIME-56 | Subagent rows | Avatar, title, latest progress or result line, elapsed, spinner / green check / red X / stop icon; "Needs approval" / "Needs input"; hover card with model and details; click opens. Max 3 shown, then "Show N more" / "Show less". | V2LifecycleRow.tsx:229,507-800; Timeline.logic.ts:560; TimelineV2EventRow.tsx:25-50 | MATCH | Bubble team work maps directly onto this. |
| TIME-57 | Delegation tool call hidden | When a child card exists, the raw "delegate" tool call row is removed. | Timeline.logic.ts:1732 | MATCH | No duplicate rows. |
| TIME-58 | Open subagent/side chat in right panel | Default opens as a panel tab; Cmd/Ctrl-click or middle-click opens full view; setting changes default. Panel header: Back to subagents, title, Open in main view, Close. | docs/user/subagents.md; SideThreadPane.tsx:75-135 | MATCH | Keep parent in view. |
| TIME-59 | Provider-native subagent view | Read-only; composer replaced by bar: provider icon, model, "Runs on its own", status+timer, "Open parent". | ProviderSubagentBar.tsx:25-91 | MATCH | Clear why you cannot type. |
| TIME-60 | Subagent completion notices | Later rows "Finished/Failed/Stopped" linking to the child. | V2LifecycleRow.tsx:455-500 | MATCH | |
| TIME-61 | Lineage panel | Details panel section "Lineage · N running": delegated-from, parent, forks, subagents (stop button on hover), merge back, previous agents; "Side chats". Tooltips say what click does. | ThreadRelationshipsControl.tsx:1100-1346 | IMPROVE | Too much vocabulary (transfer, detach, merge back). Show parent and children only. |

#### Scrolling, performance, streaming

| ID | Feature | Exact behaviour | Source | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| TIME-62 | Virtualised list | LegendList, estimate 90px, per-type size averaging; very long messages get their own type; first and last message, selected rows, rows playing audio and full-screen rows are always mounted. | Timeline.tsx:1915-1990,2128,999 | MATCH | Use any good virtualiser, but copy the pinning rules. |
| TIME-63 | Stick to bottom | Follows while at end; "at end" re-arms within 40px. Any upward wheel/key/drag releases. Smooth follow only while working; instant on resize, thread switch, reduced motion. | Timeline.logic.ts:380-393; Timeline.tsx:258,1377; useTimelineFollow.ts:574 | MATCH | |
| TIME-64 | New turn anchors your message at top | On send, your message is placed 24px from the top with empty space below; the reply grows into it. Released to normal following when tool activity starts. | timelineScrollAnchoring.ts:38; useTimelineFollow.ts:~300,600-620 | IMPROVE | Great for reading long answers; for agent work it releases almost at once, so test whether it is worth the complexity. |
| TIME-65 | "Scroll to end" pill | Shows 150ms after leaving the end (hides instantly); says what waits there: "Scroll to end · Needs input · 2 queued". Hidden while find is open. | useTimelineFollow.ts:74; ChatView.tsx:3962,4438; TimelineOverlays.tsx:25-56 | MATCH | The summary is the clever part. Bubble: arrow icon + count only. |
| TIME-66 | Disclosure keeps position | Opening or closing anything anchors the clicked row; content grows below it. | Timeline.tsx:~700 (`preserveDisclosurePosition`) | MATCH | Essential. |
| TIME-67 | Remembered position per thread | Row + offset + disclosures; reopened where you were, or at end. Optional "open at your last message" (off). | useTimelinePositionRestore.ts; settings.ts:620 | MATCH | |
| TIME-68 | Flash-free thread switch | Last 16 threads' entries cached and painted while syncing; no spinner. | ChatView.logic.ts:427-505; ThreadTimeline.tsx | MATCH | Instant tab switching is a stated preference. |
| TIME-69 | Delayed sync status | "Loading messages..." / "Syncing messages..." / "Could not sync messages" appears only after 400ms and then stays at least 400ms. | threadSync.ts:6-18; packages/client-runtime/src/delayedStatus.ts:1-2 | MATCH | No flicker. |
| TIME-70 | Auto-load older history | Prefetch when within 1.25 viewports of top (min 700px, max 3 viewports or 2400px) plus 0.6s of scroll velocity; max 4 in a row; prepend keeps position. Fallback button "Load earlier turns"; holes show "Load skipped items". | packages/client-runtime/src/state/threadHistoryAutoLoad.ts:110-160; Timeline.tsx:1990-2060 | MATCH | Skip gaps (jump-into-the-middle) in v1. |
| TIME-71 | Server-side delta batching | Text and reasoning deltas are flushed every 50ms; Codex plan text every 400ms. | apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:11487,11581; CodexAdapter.ts:405-407 | MATCH | Do it in Bubble's node daemon, before the tunnel. |
| TIME-72 | Streaming re-renders only the live row | Rows patched in place for text-only updates; the streaming text is a separate subscription so the chat view does not re-render. | Timeline.logic.ts:3148-3330; ThreadTimeline.tsx:10-22; TimelineAssistantRows.tsx:45 | MATCH | The key performance design. |
| TIME-73 | Markdown block memo | Text is cut at blank lines where all blocks are closed; finished blocks are parsed once; only the tail re-parses. Parse cache 500k chars. Blocks are not re-merged at the end, so selection survives. | packages/shared/src/markdownStreamBlocks.ts:397; ChatMarkdown.tsx:2590-2727; markdownRenderer.ts:25 | MATCH | Copy exactly. |
| TIME-74 | Incremental code highlighting | Shiki highlights while streaming; finished blocks cached as HTML. While grammar loads the block is invisible (holds space). | MarkdownCodeBlock.tsx:287-382; ChatMarkdown.tsx:2280-2300 | IMPROVE | Show plain text, not invisible, while loading. |
| TIME-75 | New-block fade | Each newly inserted block fades in over 600ms; never replays on remount. | index.css:2555-2575; ChatMarkdown.tsx:2715 | IMPROVE | 600ms is slow; use ~150ms or none. |
| TIME-76 | Turn minimap | Rail of 2px strips in the left gutter, one per user turn, lit when in view; hover shows a 320px card (your text + 3 lines of reply); click jumps; prev/next arrows; keys unbound by default. Hidden on narrow widths for touch. | TimelineMinimap.tsx; Timeline.logic.ts:336-535 | IMPROVE LATER | Useful on long threads. Bubble: ship prev/next-turn keys first. |

#### Markdown, find, copy

| ID | Feature | Exact behaviour | Source | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| TIME-77 | Code block header | Language icon or `title=`/file name; Wrap toggle (default from setting, on), Run in terminal (shell fences only, newline-terminated, no control chars), Copy (tick 1.2s). Header sticks while scrolling a long block. | MarkdownCodeBlock.tsx:150-285; settings.ts:699 | MATCH | Keep copy + wrap; "Run" only in Bubble's VM terminals. |
| TIME-78 | File links | Paths in links and inline code become chips with file icon; click opens a dialog or panel; context menu: Preview media, Open diff, Open in browser, Copy file, copy relative/full path, reveal. | ChatMarkdown.tsx:1467-1505; MarkdownFileLink.tsx:260-300 | MATCH | Central for coding. Trim the menu. |
| TIME-79 | External links | Favicon chip, right-click menu, GitHub PR/issue hover previews. | ChatMarkdown.tsx:1780-2020 | IMPROVE LATER | Plain links first. |
| TIME-80 | Tables | Horizontal scroll with fade; Copy menu: Markdown, CSV, HTML, PNG, for chat. | MarkdownTable.tsx:20-126 | IMPROVE | One "Copy" (rich + markdown). |
| TIME-81 | Mermaid, math, alerts, details, `md` preview | Diagrams render after streaming with show-code toggle and zoom; GitHub alert blocks; collapsible details; markdown fences can be previewed. | MarkdownMermaidCodeBlock.tsx:30-85; ChatMarkdown.tsx:421,2253-2415 | IMPROVE LATER | Mermaid and math later; alerts cheap. |
| TIME-82 | Double-click inline code selects all of it | | ChatMarkdown.tsx:1446 | MATCH | Tiny, lovely. |
| TIME-83 | Find in thread | Mod+F bar top right; searches the whole thread (server-assisted), plus plans and visuals; count "3/12", "Searching…", "Search failed · Retry"; Enter / Shift+Enter; Esc closes; opens folds and clipped blocks that hold matches. | ThreadFindBar.tsx:60-162; useThreadFind.ts; docs/user/keybindings.md:38 | MATCH | Browser find fails on virtual lists, so this is required. |
| TIME-84 | Copy message | Copies markdown source plus a hidden context fragment so chips paste back; tick confirms. | MessageCopyButton.tsx; TimelineUserMessageRow.tsx:1096-1130 | MATCH | Markdown copy only. |
| TIME-85 | Prompt links | `app.t3.codes/new?prompt=…&repo=…&provider=…&model=…&pr=…` open a prefilled draft, never send; invisible characters stripped with a warning. Button on each user message. | docs/user/prompt-links.md | SKIP (LATER) | Single-owner product; not needed. |

#### Rewind, branching, handoff

| ID | Feature | Exact behaviour | Source | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| TIME-86 | Edit from here (rewind) | Pencil on a past message. Dialog "Edit from here?": Cancel / "Revert files too" / "Revert and keep changes" (primary). Chat rewinds, prompt and attachments return to the composer, caret at end. Disabled while working; file revert only in an isolated worktree. | useTimelineRewind.ts:100-182; ChatOverlayHosts.tsx:215-300; chatViewSend.ts:179-420 | MATCH | Best recovery tool there is. Keep the two-choice wording. |
| TIME-87 | Fork from a response | Creates "<title> fork" and navigates to it (unless you already navigated away). | useTimelineRewind.ts:183-235; TimelineAssistantRows.tsx:197 | MATCH LATER | |
| TIME-88 | Side chat | Fork in the right panel to ask without disturbing the task; header: "Add to chat" (adds to main thread's next message), delete, close. Empty side chats are deleted on close. | useSideChat.ts:84-237; SideThreadPane.tsx:380-420 | MATCH LATER | "Ask the agent something while it works" is very valuable. |
| TIME-89 | Merge back a fork | Button in lineage after the fork completed a run. | ThreadRelationshipsControl.tsx:1135-1170 | SKIP | Side chat "Add to chat" covers it. |
| TIME-90 | Provider handoff mid-thread | Switch model/provider; divider "Context handoff"; up to 16,000 tokens of history (1024-64000 configurable), original request + recent turns + command outcomes; the new agent can read omitted messages by tool. | docs/user/portable-handoffs.md; V2LifecycleRow.tsx:845-900 | MATCH | Bubble agents outlive harnesses; this is needed. |
| TIME-91 | Move thread to another machine | Banner "This thread continues on X / This copy is read-only / Open on X"; "Moving to X when this turn ends · Keep it here". | ThreadHandoffBanner.tsx:100-256; ThreadHandoffDialog.tsx | IMPROVE LATER | Bubble's hub already owns history; moving computer should be one pick. |
| TIME-92 | Old-version migration | V1 messages imported; tool activity and diffs dropped. | docs/user/thread-migration.md | SKIP | Not relevant. |

#### Header, errors, recovery, accessibility

| ID | Feature | Exact behaviour | Source | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| TIME-93 | Header breadcrumb | `project / parent thread / title`. Project click = new thread there. Parent collapses to "..." first. Title click = thread menu (chevron appears on hover); double-click = inline rename (Enter saves, Esc cancels, blur saves). "From <host>" badge for remote-started. | ChatHeader.tsx:198-492 | MATCH | One line, no button row. |
| TIME-94 | Thread menu | Find, Pop out, New thread on branch, Pin, Settle, Snooze, Rename, Regenerate title, Mark unread, Share with guest, Move to project, Continue on another machine, Turn into project, Auto-settle, Copy link/path/ID, Project settings, Archive, Delete(…). | components/threadActionMenu.logic.ts:538-720 | IMPROVE | Far too long. Rename, Find, Pin, Copy link, Archive, Delete. |
| TIME-95 | Header right side | Only layout toggles: terminal, thread details, right panel, maximize. | PanelLayoutControls.tsx; ChatView.tsx:4156-4200 | MATCH | Restraint is right. |
| TIME-96 | Thread error banner | Floating glass alert at top: message (expandable, JSON error unwrapped), dismiss (stays dismissed for the session). Usage limit amber. | ThreadErrorBanner.tsx:40-151; ChatBannerLane.tsx | IMPROVE | Prefer a row at the failure point with Retry over a floating banner plus a row. |
| TIME-97 | Provider status banner | "X is not set up on <computer>" / "not signed in" with "Set up X"; else "X is unauthenticated", "unsupported/broken version", Refresh; dismiss. | ProviderStatusBanner.tsx:122-327 | MATCH | Bubble needs exactly this per computer. |
| TIME-98 | Usage-limit recovery | Buttons "Resume at reset" / "Cancel auto-resume" / "Resume now" and "Snooze until reset" / "Wake now"; "Reset time unavailable; retry manually". | UsageLimitRecoveryBanner.tsx:100-229 | MATCH | Huge for a daily user on subscription plans. |
| TIME-99 | Disconnected / offline | Composer banner "<host> is reconnecting" / "is offline" (warning suppressed for the first 2s), Retry now/Reconnect, Disconnect kept in a fixed position. Timeline keeps cached rows. | useSystemComposerBanners.tsx:200-260; ChatView.logic.ts:131 | MATCH | |
| TIME-100 | Provider process gone | Approvals say to interrupt or restart. | TimelinePendingApprovalRow.tsx:105-110 | IMPROVE | Give a "Restart" button there. |
| TIME-101 | Screen reader announcements | Off by level: status only (default), messages, everything; optional status in window title. | ThreadActivityAnnouncer.tsx; docs/user/activity-log.md; settings.ts:623 | IMPROVE | Announce status; no setting needed in v1. |
| TIME-102 | Read aloud | Per reply, word highlighting, click a word to jump. | TimelineAssistantRows.tsx:80-95 | SKIP (LATER) | Bubble has voice calls instead. |
| TIME-103 | Pop-out thread window | Desktop only. | docs/internals/10_web-ui.md | SKIP (LATER) | |
| TIME-104 | File drop onto the chat | Dashed overlay "Drop files to attach". | TimelineOverlays.tsx:6-23 | MATCH | |
| TIME-105 | Per-turn changed-files summary | There is none in this release's timeline: no row type for it. A turn's files are reached through each file row's Open diff or the Diff pane source "Turn changes". | Timeline.logic.ts:602-776 (row union); docs/user/diffs.md | IMPROVE | Add one line under each finished answer: "4 files +120 -31", click opens the diff. This is what a daily user checks first. |
| TIME-106 | Status lines at the end of the timeline | One-line rows (14px icon, title, dim detail, inline actions) for: something that needs you elsewhere (announced as alert), background work, goal, sync state. Actions show in full; truncated text can be opened. | ThreadNow.tsx:39-165 | MATCH | One consistent "what is going on now" family, not banners. |
| TIME-107 | Workflow opening block | A thread started by a workflow opens with "Workflow started", title, counter, phases with member rows (click opens chat) and the script, folded at `max-h-44` ("Show full script"). | WorkflowOpeningBlock.tsx:20-215 | SKIP (LATER) | Labs feature; Bubble teams already have their own flow view. |

### Screens and layout

Chat column, top to bottom (ChatView.tsx:4220-4830):
- Header: height `--workspace-topbar-height`, horizontal gutter `--workspace-gutter` 0.75rem (index.css:~176); drag region in Electron.
- Banner lane: absolute, top, z-30, each banner centred, max width min(48rem, 100% - 2rem) (ThreadErrorBanner.tsx:~110).
- Find bar: absolute top-3 right-3, width min(17.5rem, 100% - 1.5rem) (ThreadFindBar.tsx:~95; index.css `--thread-details-panel-width: 17.5rem`).
- Timeline: fills; scroll gutter both sides; top scroll fade 1.5rem when no top banner (index.css `--workspace-titlebar-scroll-fade-height`).
- Content column: `max-width: 46rem`, centred (index.css:168,1141). Chat width setting: 46rem / 72rem / 100% (index.css:2653-2661).
- List footer reserves the composer's height, so the last row clears the floating composer (Timeline.tsx:~230).
- Composer: overlay absolute bottom, z-20; it floats over the timeline rather than resizing it (ChatView.tsx:~4480). Above it stack: child approvals, question/queue banners.
- "Scroll to end": centred, `composer clearance + 4px` from bottom (ChatView.tsx:4438).
- Minimap: left gutter; persistent when gutter >= 48px, otherwise only on fine pointers; hit strip up to 40px at 32px from the edge (Timeline.logic.ts:336-535).
- New draft thread: composer is centred with a headline (draft hero), then moves to the bottom.
- Right of the chat: details card and right panel (other teardowns).

Row spacing (Timeline.tsx:2150-2180): turn-fold and working rows `pb-1.5`; work rows `pb-2` (0 if the next is also work); interim assistant, events, dividers, cards `pb-2`; final assistant and user messages `pb-4`; grouped user messages `pb-1`. List top padding 12px (16px >= sm), same below the composer inset.

### Interactions

Send a message:
1. Optimistic bubble appears immediately; attachments read "Sending…".
2. Message is anchored 24px from the top; live follow re-arms; scroll pill hidden.
3. "Working for Ns" row, then thinking or live tool line. Anchor released once tool activity starts.

Turn finishes: live line and working row disappear; work folds into "Worked for X"; footer appears under the answer (on hover). The user's scroll position is preserved if they had scrolled away.

Inspect work: click "Worked for X" -> rows of that turn; click a group -> nested list; click a row -> output/diff/detail. Three levels, each remembered. Enter/Space toggle a focused row (TimelineWorkEntryRow.tsx:~740). Selecting text inside a wrapped label does not toggle it.

Approve: card in timeline (or composer banner) -> Decline / Approve / "…" (Always allow this session, Cancel). Buttons disable while responding; no optimistic removal.

Answer a question: press 1-9 or click; multi-question shows 1/N; dismissible questions have an X.

Rewind: pencil -> dialog (confirmation, not undo) -> composer refilled and focused. Errors as thread error text: "Interrupt the current turn before reverting checkpoints.", "Reconnect <env> before reverting checkpoints.", "Wait for attachments to finish preparing before rewinding.", "This provider does not support reverting conversation history. Start a new thread instead."

Hover: reveals timestamps (tooltip gives full date), row chevrons, message actions. Tooltips are dismissed on scroll. Touch devices show actions always (`pointer-coarse`).

Context menus: header anywhere = thread menu; breadcrumb parent = parent's menu; file and external links have their own.

Drag: files onto the chat area; command output resize handle; no drag of rows.

Focus: the timeline scroller is focusable (`tabIndex -1`, F6 lands there) so PageUp/Down/Home/End work; the same keys pressed in an empty composer scroll the timeline, and Home first loads the oldest history (useTimelineFollow.ts:170-210; pageScrollController.ts:75). Rename returns focus to the title button. Closing find returns focus to composer.

### Motion

| Element | Trigger | Property | Duration | Easing | Reduced motion | Source |
|---|---|---|---|---|---|---|
| Live activity shimmer (highlight sweeping the text) | row is running | translateX of a 4.5rem mask | 2.2s loop, `steps(30)` | stepped | removed (also forced-colors) | index.css:732-830 |
| Shimmer when off screen | not visible | animation paused | - | - | - | `observeVisibleAnimation`, TimelineWorkGroupRows.tsx:~640 |
| New markdown block | streamed insert | opacity 0 -> 1 | 600ms | ease-out | no transition | index.css:2558-2575 |
| Row chevron | expand | rotate 90 deg | 200ms | default | Not determined | TimelineWorkEntryRow.tsx:912 |
| Row chevron, message actions, footer | hover | opacity | 200ms (footer) | default | same | TimelineUserMessageRow.tsx:1398; TimelineAssistantRows.tsx:~285 |
| Smooth follow | streaming while at end | scroll | list default | list default | instant | Timeline.tsx:258,1377 |
| Scroll to end, minimap jump, read-aloud reveal | click | scroll | list default | - | instant | useTimelineFollow.ts:~330; Timeline.tsx:~1890 |
| Find bar | open | opacity | 150ms | ease-out | none | ThreadFindBar.tsx:~95 |
| End-of-timeline status line | appears | opacity | 150ms | ease-out | none | ThreadNow.tsx:~52 |
| Fork button while busy | forking | pulse | - | - | `motion-safe` only | TimelineAssistantRows.tsx:~240 |
| Spinners | running subagent, background setup | spin, paused off screen | - | - | - | index.css:~725 |

Deliberately not animated: fold and group open/close (instant), thread switch, tool row insertion, the elapsed timer (text swap), history prepend, streaming text (no typewriter). Bubble should keep all of these instant.

### Visual details

- Fonts: system stack (`-apple-system, BlinkMacSystemFont, "Inter Variable", …`), mono `ui-monospace, "SF Mono", Menlo…` (index.css:211-215).
- Sizes: body and work rows `text-sm` with `leading-relaxed`; meta `text-xs` tabular; `2xs` = 11px, `3xs` = 10px (index.css:223-226). Table text 0.875rem.
- Assistant text is foreground at 90% (plus contrast boost), slightly softer than headings (ChatMarkdown.tsx:~2715).
- Work rows: label `secondary-label`, icons `icon-muted` (both muted-foreground; dark `#8f8f8f`, index.css:1482); warning amber, failure destructive.
- Light user bubble: zinc-200 55% into zinc-100 (index.css:1335).
- Radius base 0.5rem (index.css:1310); bubbles `rounded-2xl`, cards `rounded-xl`/`2xl`, code `rounded-lg`, code header bg `secondary`.
- Dividers: turn fold and working row have `border-b border-border/60`; history divider is a hairline with centred text (dashed for gaps).
- Icons: lucide line icons; per action: eye (read), square-pen (edit), terminal (command), globe (web search), search (code search), wrench/hammer (tools), brain (thinking), bot (agent), message-circle (question/approval), list-todo (tasks), circle-alert (error), check (info) (packages/client-runtime/src/work-log/entryIcon.ts:30-130). Provider logos only on subagents and handoffs.
- Density: one 24px row per step; no avatars; no names.

### States

| State | Exact copy / behaviour | Source |
|---|---|---|
| Empty thread | icon + "No messages yet" / "Send a message to start the conversation." | Timeline.tsx:1870-1885 |
| First load | blank, then after 400ms "Loading messages..." line at top | threadSync.ts; ThreadNow.tsx:117 |
| Syncing cached copy | cached rows + "Syncing messages..." | same |
| Load failed | "Could not load conversation <reason>" | ThreadNow.tsx:138 |
| Older history | "Load earlier turns" / "Loading earlier turns…" + error line | Timeline.tsx:1995-2030 |
| Gap | "Load skipped items" / "Loading skipped items…" | Timeline.tsx:2035 |
| Fold loading | 3 skeleton lines, aria "Loading work history" | Timeline.tsx:2370 |
| Fold error | "Couldn't load work. Click to retry." | Timeline.tsx:2359 |
| Output | "Loading output…", "No output.", "Output is no longer available.", "Couldn't load output: X", "Earlier output not shown", "Output truncated" + "Copy log path" | CommandOutputPanel.tsx:70-165; V2ItemInspector.tsx:196-260 |
| Working | "Working for 12s", "Working...", "Thinking", "Setting up worktree…", "Compacting for 5s", "Waiting on N subagents" | TimelineWorkGroupRows.tsx:402-560 |
| Approval, dead provider | "Provider process is gone. Interrupt or restart the run to respond." | TimelinePendingApprovalRow.tsx:108 |
| Approval, no permission | buttons disabled (`canOperateThread`); request cards say "Only someone who can run agents on this machine can …" | FeedbackRequestCard.tsx:161 |
| Usage limit | "Usage limit reached. Retry after <time> (<zone>)."; "ChatGPT usage limit reached" + "Copy request for admin" | TimelineWorkEntryRow.tsx:521; ThreadErrorBanner.tsx:~115 |
| Provider not ready | "X is not set up on <computer>" "Install it and sign in. It takes about a minute." / "Sign in to use it here." "Set up X" | ProviderStatusBanner.tsx:215-240 |
| Offline | "<host> is reconnecting" / "<host> is offline" | useSystemComposerBanners.tsx:220-226 |
| Long content | message collapse, plan collapse, command 4 lines, outputs and reasoning scroll boxes, agent list 3 + "Show N more" | above |
| Mid-move / read-only | "This thread continues on X" "This copy is read-only." | ThreadHandoffBanner.tsx:191 |
| Rewinding | composer area `inert` | ChatView.tsx:~4485 |

### Keyboard

| Key | When | Action | Source |
|---|---|---|---|
| Mod+F | not in terminal/preview | Find in thread | packages/shared/src/keybindings.ts:140 |
| Enter / Shift+Enter, Esc | find bar | next / previous, close | ThreadFindBar.tsx:~85 |
| Esc | no dialog/menu/find, composer empty or not focused | Stop the turn | keybindings.ts:105; docs/user/keybindings.md:85 |
| PageUp/Down | timeline or composer | scroll | pageScrollController.ts |
| Home / End | timeline or empty composer | oldest (loads it) / live end | useTimelineFollow.ts:170-210 |
| 1-9 (Alt/Option in composer) | question pending | pick option | ComposerPendingUserInputPanel.tsx:180-245 |
| Enter / Space | focused work row | expand | TimelineWorkEntryRow.tsx:~740 |
| unbound | | `thread.previousTurn`, `thread.nextTurn`, `chat.citeSelection` | docs/user/keybindings.md:88-90 |
| Tab | text selected in reply | jump into selection menu | AssistantSelectionToolbar.tsx:~100 |
| F6 | any | move focus between areas | docs/user/keyboard-focus.md (not read in detail) |

### How it is built

Data flow: server turn items -> `session-logic.ts:563 deriveTimelineEntriesFromVisibleTurnItems` (TimelineEntry: message, work, event, proposed-plan, html-render, sent-message, home-widget, mcp-app) -> `Timeline.logic.ts:1955 deriveMessagesTimelineRows` (MessagesTimelineRow: adds work, work-live, work-toggle, working, thinking, turn-fold, attempt-fold, assistant-meta, context-compaction, viewed-images, worktree-setup) -> `useStableRows` (keep identity of unchanged rows) -> LegendList.

State ownership:
- Server: run status, turn items, checkpoints, approvals. Client derives everything visual.
- Timeline component: which folds/groups/attempts are open; per-thread memory lives in module maps, not in React.
- Follow mode: a tiny external store read with `useSyncExternalStore`, so scrolling does not re-render the chat view (useTimelineFollow.ts:105-140).
- Row context split in two: stable shared state and fast-changing activity state, so only rows that care re-render (timelineRowContext.ts; Timeline.tsx:~1560).

Techniques worth copying:
1. Derive rows with a pure function; test it without a DOM.
2. Incremental path for streaming: same row count and only text changed -> patch, else rebuild (Timeline.logic.ts:3148).
3. Separate "structure" and "text" subscriptions (ThreadTimeline.tsx).
4. Coalesce deltas at the source (50ms).
5. Block-memoised markdown with a stable finished prefix.
6. Never send raw tool bodies with the thread; fetch on expand; stream command output on a separate channel only while open.
7. Elapsed timers write textContent directly.
8. Reserve heights (HTML renders, invisible code placeholder, full-screen app row) to avoid jumps.
9. Pause off-screen animations.
10. Delay-and-hold status text (400/400ms).
11. One shared row component (`WorkLogRow`) for every kind of step, so the log looks like one thing.

Key files: `ChatView.tsx` (5.1k lines, wiring), `ChatView.logic.ts`, `MessagesTimeline(.logic).ts(x)`, `TimelineWorkGroupRows.tsx`, `TimelineWorkEntryRow.tsx`, `V2LifecycleRow.tsx`, `V2ItemInspector.tsx`, `TimelineUserMessageRow.tsx`, `TimelineAssistantRows.tsx`, `ChatMarkdown.tsx`, `useTimelineFollow.ts`, `useTimelinePositionRestore.ts`, `timelineViewport.ts`, `packages/client-runtime/src/work-log/*` (labels shared with mobile).

### Weak spots (and what Bubble should do differently)

1. Over-built state space: attempts, steers, wake runs, runless imports, deferred work, gaps. `deriveMessagesTimelineRows` is about 1,000 lines of exclusions and the same exclusion list is written twice (Timeline.logic.ts:~2200 and ~2620). Bubble: give the hub a strict turn -> steps -> answer model so the client does not have to reconstruct it.
2. Scroll code is very large and full of workarounds for the list library (follow store, anchors, restore, holds, "LegendList double-subtracts the composer inset", Timeline.logic.ts:390). Pick a virtualiser that supports bottom-anchoring natively, and question the anchor-at-top behaviour before copying it.
3. The same stop or error can show several times: banner, error row, "Run interrupted" row, fold label, status badge. Bubble: one place per fact, with the recovery button in it.
4. No inline diff; every file check is a trip to a side panel.
5. Timestamps and actions are hover-only; harmless on desktop but hides time on a glance, and touch shows everything always (noisy on phone). iPhone: long-press menu.
6. Vocabulary leaks: "Lineage", "Superseded attempt", "Steer", "settle", "Context handoff", "Disconnect agent session", "merge back". Use fork, stop, moved, sent while working.
7. Too many knobs: four tool-visibility levels, open-at-last-message, word wrap, announcements, panel targets. Pick defaults.
8. Thread menu has ~20 items.
9. Code blocks are invisible while the highlighter loads; 600ms block fade feels laggy.
10. Working state is split across three places (header row "Working for", live line at bottom, composer stop); on a long turn the timer scrolls out of view. Bubble: one status line pinned just above the composer: agent, current step, elapsed, Stop.
11. No identity in messages. Fine for one agent per thread; Bubble's team chats need a name/face on change of speaker.
12. Todo updates add a row each time instead of updating one place.
13. A finished turn never says which files changed; you have to unfold the work and open rows one by one.

### Not determined

- Exact `text-sm` pixel size after the app's appearance overrides; dark-theme user bubble hex value.
- LegendList's smooth-scroll duration and easing (library default).
- Whether the chevron rotation and hover fades are switched off under reduced motion (a global rule may exist; index.css:2791,2970 not fully read).
- Not read line by line: `ChatView.tsx` outside layout and wiring sections, `ThreadSubagentsPanel.tsx` (only copy strings), `ThreadRelationshipsControl.tsx` above line 1100 (only copy strings), `useThreadFind.ts`/`threadFindHighlights.ts`, `V2ItemInspector.tsx` file-search section, mobile rendering of the timeline.
- Server behaviour of checkpoint restore and handoff selection (docs only).
- How it feels at runtime (frame rates, jumpiness): not run.

---

## Right panel, diffs, review comments and files

The right panel is one tab strip beside the chat that holds everything that is not the conversation: diff, file tree, files, terminal, browser, pull request, linked items, device, subagents, side chats. Each thread keeps its own set of tabs, active tab, open and maximised state, saved across reloads. The diff tab compares four kinds of things (branch, uncommitted, one agent turn, one commit) plus a single tool call, in a virtualised, worker-highlighted viewer from the `@pierre/diffs` library. Any lines in a diff or file can be commented on or quoted; the comment becomes a chip in the composer and is sent to the agent with the file, range and code excerpt. Files autosave with a compare-before-write check, and an on-disk change raises a two-button choice. It works because review and feedback never leave the thread.

All paths below are relative to the repo root. `web/` = `apps/web/src/`, `server/` = `apps/server/src/`.

### Feature inventory

#### Right panel system

| ID | Feature | Exact behaviour | Source (path:line) | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| DIFF-01 | Tab kinds | `diff, files, file, preview (browser), device, terminal, pull-request, pull-requests, subagents, issue, thread, linked-thread, workflow-run` | web/rightPanelStore.ts:23 | IMPROVE | Start with Diff, Files, File, Terminal, Browser. 13 kinds is the source of most of the complexity. |
| DIFF-02 | One panel state per thread | `{isOpen, activeSurfaceId, surfaces[], maximized, proactive*}` keyed by environment+thread | web/rightPanelStore.ts:138 | MATCH | Switching tasks restores exactly what you were looking at. |
| DIFF-03 | Persistence | localStorage key `t3code:right-panel-state:v2`, version 17, with a per-surface validating migration; unknown kinds from newer builds are dropped | web/rightPanelStore.ts:146-147, migrate at :760-1000 | IMPROVE | Keep persistence and drop-unknown; store server-side in the hub so web, desktop and iPhone agree. |
| DIFF-04 | Singleton tabs | Diff, Files, Subagents, Linked items exist once; opening again focuses | web/rightPanelStore.ts:343 | MATCH | No duplicate diff tabs. |
| DIFF-05 | One tab per file | id `file:<path>`; path trailing slashes normalised | web/rightPanelStore.ts:1376 | MATCH | |
| DIFF-06 | Preview tab (italic) | Single click in the tree opens a temporary italic tab that the next single click replaces. Kept by double click, "Keep open" in the tab menu, dragging it, or editing the file | rightPanelStore.ts:1376-1420, RightPanelTabs.tsx:1230, FileBrowserPanel.tsx:808, FilePreviewPanel.tsx:1615 | MATCH | The VS Code convention; stops tab pile-up while browsing. |
| DIFF-07 | Opening a file closes the standalone Files tab | Opening a file removes the `files` surface; the tree reappears as a side column of the file tab | rightPanelStore.ts:1376 | IMPROVE | Confusing (a tab vanishes). Bubble: one Files tab with tree plus open file. |
| DIFF-08 | "Open a surface" launcher | When open with no active tab: centred list (`max-w-xs`), rows 32px, single-letter keys B T F D P L M A S; unavailable rows at 50% opacity with a reason tooltip; arrows and Enter move and run | RightPanelTabs.tsx:366-655 | IMPROVE | Nice for a new user, but Bubble should open straight on Diff when there are changes, else Files. |
| DIFF-09 | Add-tab (+) menu | Same list in a menu after the last tab; letter keys run items while open; `mod+t` opens it | RightPanelTabs.tsx:1460-1500, 1760+ | IMPROVE | Keep +, drop the letters and the submenu for browser profiles. |
| DIFF-10 | Open/close panel | Header toggle (PanelRight icon) or `mod+alt+b`; close keeps tabs; closing the last tab also closes the panel | PanelLayoutControls.tsx, useRightPanelActions.ts:361, rightPanelStore.ts:744 | MATCH | |
| DIFF-11 | Close a tab | X appears in place of the icon on hover (PanelTabCloseButton), middle click, `mod+w`, context menu | RightPanelTabs.tsx:1060-1300, 1631 | MATCH | Icon-to-X swap saves width. |
| DIFF-12 | Which tab becomes active after close | The tab that slides into the closed one's position (else the last); a closed browser tab returns to its opener | rightPanelStore.ts:744, 1625 | MATCH | |
| DIFF-13 | Tab context menu | Open in main view (threads), Keep open (preview), Rename (device), Copy path (file), Duplicate and Mute (browser), Close / Close selected tabs, Close others, Close to the right, Close all | RightPanelTabs.tsx:1512-1630 | IMPROVE | Keep Close, Close others, Copy path. |
| DIFF-14 | Shift-click range select tabs | Selects a range from the active tab; Escape clears; close/drag acts on all | RightPanelTabs.tsx:1637, SortableTabList :997 | SKIP | Almost nobody needs multi-select on 5 tabs. |
| DIFF-15 | Drag to reorder | dnd-kit, horizontal only, starts after 6px; a group moves together | RightPanelTabs.tsx:997-1058; rightPanelStore.ts:1602 | LATER MATCH | |
| DIFF-16 | Tab overflow | Hidden scrollbar with edge fade; left/right chevrons appear only when overflowing; vertical wheel scrolls the strip; active tab scrolled into view; step = max(120px, 75% width) | RightPanelTabs.tsx:1360, 1675-1730 | IMPROVE | Keep wheel and scroll-into-view; skip the two chevron buttons. |
| DIFF-17 | Reopen closed tab | `mod+shift+t`; last 20 closed views; terminals and live browser tabs are not remembered here | closedViewStore.ts:142, rightPanelStore.ts:1871, keybindings.ts (`view.reopenClosed`) | MATCH | Cheap and saves real mistakes. |
| DIFF-18 | Close confirmations | Terminal tab: dialog "Close terminal "X"? This stops the running process and clears its history." (setting `confirmTerminalClose` can turn it off). Agent-driven browser: "Close browser while the agent is using it?" Nothing else confirms | lib/terminalCloseConfirm.ts, ChatView.logic.ts:133, hooks/useRightPanelSurfaceClose.ts:96 | MATCH | Confirm only when something running would die. |
| DIFF-19 | Resize panel | 8px invisible handle on the left edge, 1px line on hover; default 540px, min 360, max min(70% of window, row minus 360px); written to storage only on release; no transition while dragging | hooks/usePreviewPanelInlineSize.ts:13-20, useResizableWidth.ts, preview/RightPanelResizeHandle.tsx | MATCH | Good numbers. Add keyboard resize (missing here, present on tree panes). |
| DIFF-20 | Width per thread or shared | Default is per thread (`t3code:preview-panel-width:<thread>`); setting `sharedPanelWidth` (default false) uses one width | ChatView.tsx:4939, settings.ts:582 | IMPROVE | One shared width; no setting. Per-thread width makes the layout jump. |
| DIFF-21 | Maximise | Toggle (Maximize2/Minimize2) or `mod+alt+e`; chat column becomes width 0 and `inert`, panel loses its left border; on a closed panel it opens maximised; per thread; running a project script un-maximises | useRightPanelActions.ts:300, ChatView.tsx:4202, :3533 | MATCH | Essential for reviewing a wide diff. |
| DIFF-22 | Narrow screens | At `max-width: 980px` the panel is a right sheet: width min(42vw, 28rem), min 20rem; at <=760px min(88vw, 24rem). Maximised overrides the sheet. Layout is not switched while an element is fullscreen | rightPanelLayout.ts, RightPanelSheet.tsx, useRightPanelSheetLayout.ts, ChatView.tsx:1328 | IMPROVE | A 24rem sheet is too narrow for code. Bubble: full-screen sheet below 980px; iPhone gets its own screens. |
| DIFF-23 | Focus handling | Closing returns focus to where it entered from, else the toggle; a closed panel is `inert`; F6 cycles workspace areas | preview/PreviewPanelShell.tsx:59-175, lib/workspaceFocus.ts | MATCH | Invisible quality; do it from the start. |
| DIFF-24 | Proactive opening | Off by default. When on: subagents first, then linked PR, else the Diff tab when a turn completes touching >=3 files or >=50 changed lines. Never overrides a panel the user opened or closed since the turn started (revision counter) | hooks/useProactivePanels.ts, ChatView.logic.ts:238-333, rightPanelStore.ts:1110 | IMPROVE | Keep the "user's action wins" rule. Bubble: show a small "N files changed" row in chat; do not open panels by itself. |
| DIFF-25 | Bring panel to where it is | If a panel open happens while you are on a page without that panel (workflow run), it navigates you there | rightPanelStore.ts:617-700, 1898 | SKIP | |
| DIFF-26 | Agents/reconciliation | Browser, terminal and file tabs are reconciled against server lists; tabs whose session died are removed; file tabs removed when the project is unavailable | rightPanelStore.ts:1625-1750 | MATCH | Needed with a hub: tabs must not point at dead things. |
| DIFF-27 | Keep heavy documents mounted | Up to 3 Office documents stay mounted (invisible, inert) behind the active tab so they do not re-parse | chat/rightPanelKeptDocuments.logic.ts:8, RightPanelSurfaceContent.tsx:123-200 | SKIP LATER | Only needed for Office viewers. |
| DIFF-28 | Lazy panels with hover preload | Diff, browser, PR, issue chunks load on first use; hover/focus on a tab or launcher row preloads | chat/rightPanelSurfacePreload.ts | MATCH | Keeps first paint small without a visible wait. |
| DIFF-29 | Splitting | The panel itself has no split view. Only a terminal tab splits (horizontal or vertical) | rightPanelStore.ts (`splitTerminal`) | MATCH | Do not build panel splits. |
| DIFF-30 | Pinning | No pinned tabs | RightPanelTabs.tsx (no such action) | SKIP | |

#### Diff

| ID | Feature | Exact behaviour | Source (path:line) | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| DIFF-31 | Source picker | One dropdown: **Changes** (default), **Uncommitted**, **Latest turn**, **Turn ▸** (every turn with time), **Commits ▸**. A tool-call diff shows "Tool call" | DiffPanel.tsx:1346-1580 | MATCH | One button covers all comparisons. |
| DIFF-32 | Changes (branch) | `git diff <merge-base>` against the working tree, so it includes uncommitted work. Base "Automatic" is chosen server-side; title "Changes vs <base>" | GitVcsDriverCore.ts:7824-7866, 9440-9510 | MATCH | The right default: "everything this branch does". |
| DIFF-33 | Uncommitted | `git diff HEAD` including untracked files (untracked capped at 5,000 files / 256 MiB) | GitVcsDriverCore.ts:167,175, 9488 | MATCH | |
| DIFF-34 | Per-turn diff | Compares hidden git checkpoints before and after a turn; shows only paths the turn authored, so a `git pull`/merge/rebase during the turn does not flood it | checkpointing/CheckpointDiffQuery.ts:140-200; Diffs.ts `isGitImport` | MATCH | The best idea in the area: "what did the agent just do". Bubble's worktrees make this easy. |
| DIFF-35 | Commits | Newest 100 branch commits with subject, relative time, short SHA link; list frozen while the menu is open so rows do not move | GitVcsDriverCore.ts:187, DiffPanel.tsx:317, 1440-1580 | LATER | Useful, not daily. |
| DIFF-36 | Tool-call diff | Clicking an edit in the chat shows just that call's patch; notes when the provider recorded content but no diff, or omitted files | DiffPanel.tsx:760-800, lib/toolCallDiff.ts | IMPROVE | Bubble: expand inline in chat instead of moving the panel. |
| DIFF-37 | Default scope memory | Picking Changes/Uncommitted/Latest turn becomes the default for threads with no choice; per-thread choice and base ref persisted in `t3code:diff-panel-state:v1` | diffPanelStore.ts, DiffPanel.tsx:1320-1340 | MATCH | |
| DIFF-38 | Chat link to a diff | A file reference in a message opens that turn's diff scrolled to the file | ChatMarkdown.tsx:1245 | MATCH | |
| DIFF-39 | Base branch picker | "head → base" under the toolbar; searchable list of local and remote refs (100), "Automatic" entry, per-row switch to use the remote version; collapses to "vs" when very narrow | DiffPanel.tsx:1650-1760 | IMPROVE | Searchable list yes; drop the remote switch (list both). |
| DIFF-40 | Multi-repo pickers | A repository dropdown for git scopes and an "All repositories" filter for turn diffs | DiffPanel.tsx:1585-1650 | SKIP LATER | Bubble has no multi-repo projects. |
| DIFF-41 | Unified or split | Segmented icon toggle; global setting `diffLayout`, default unified ("stacked") | settings.ts:92,547; DiffPanel.tsx:1858 | MATCH | |
| DIFF-42 | Word highlights | Changed words inside changed lines get a stronger tint, in unified and split view. Seen in the live run (RUN-41). The app passes `lineDiffType: "none"` to the diff library, so the highlighting is done another way; not traced further | live run; DiffPanel.tsx:2156; packages/client-runtime/src/wordDiffCoverage.ts:8 | MATCH | Expected in any good diff. An earlier version of this row wrongly said T3 Code had none. |
| DIFF-43 | Wrap | Default on (`wordWrap: true`); toolbar toggle overrides for this panel only | settings.ts:699, DiffPanel.tsx:303 | MATCH | |
| DIFF-44 | Hide whitespace | Default **on** (`diffIgnoreWhitespace: true`); pilcrow toggle overrides for the session | settings.ts:546, diffPanelStore.ts (session store), lib/diffRendering.ts `hideWhitespaceChanges` | IMPROVE | Default off. Hiding whitespace by default can hide real Python/YAML changes, and nothing says it is hidden. |
| DIFF-45 | Collapse files | Default **collapsed** (`diffFilesCollapsed: true`) for git and turn diffs; tool-call diffs expanded. Chevron or header click toggles; one button collapses/expands all; folds kept per thread+source for the session; new files arriving during a run take the default | settings.ts:545, DiffPanel.tsx:1022, lib/diffCollapse.ts | IMPROVE | Default expanded when small (say <=10 files and <500 lines), collapsed above. Keep "new files follow the default". |
| DIFF-46 | Sticky file header | 32px, UI font 12px: chevron, change icon, path (old→new for renames), copy-path button, +/- counts (mono 11px) | styledDiffCodeView.css, StyledDiffCodeView.tsx itemMetrics | MATCH | |
| DIFF-47 | Header clicks | Click the file **name** = open the file (in panel, else editor); click elsewhere on header = fold; right-click the name = file menu | diffs/diffHeaderClick.ts, DiffPanel.tsx:2063-2095 | MATCH | Two targets in one row, no extra buttons. |
| DIFF-48 | Expand hidden context | Hunk separators (24px) with expand buttons; the server returns old and new file contents on demand | DiffPanel.tsx:878-890, contracts/review.ts `ReviewDiffFileContentsInput` | MATCH | |
| DIFF-49 | File tree in diff | Off by default, remembered (`t3code.diffFileTreeOpen`); right column, 160-560px, default min(256px, 40%); A/M/D/R status colours, folder icons flattened, count, expand/collapse all; click reveals and unfolds the file | DiffPanel.tsx:160, 2168; diffs/DiffFileTree.tsx; files/FileExplorerPane.tsx | IMPROVE | Bubble: tree on by default when there are >3 files and the panel is wide. |
| DIFF-50 | Jump between files/changes | Only via the tree and find. **No next/previous file or change keys** | DiffPanel.tsx (no such commands); keybindings.ts:60-165 | IMPROVE | Add `j/k` or `alt+down/up` for next/prev change and file. |
| DIFF-51 | Viewed state | Not in thread diffs. Only pull request review has "viewed" (server-persisted) | DiffPanel.tsx (no "viewed"); server/persistence/PullRequestFilesViewed.ts | IMPROVE | Add a per-file Viewed tick that resets when the file changes; it is how you review an agent's work in passes. |
| DIFF-52 | Find in diff | `mod+f` with focus in the diff opens the viewer's find bar across loaded files, Enter / Shift+Enter; 40px below the sticky header | docs/user/diffs.md:16; index.css:2697-2710 | MATCH | |
| DIFF-53 | Hide test files | Flask-off toggle, only when the diff has tests; remembered; an explicitly requested file still shows; empty state "N test files hidden · Show test files" | DiffPanel.tsx:312, 1016, 1915 | LATER | Nice for review; one more toolbar button. |
| DIFF-54 | Total stats | `+N -N` in the header, exact below 1,000 then 1.2k/3m; covers all files even if patches are truncated | chat/DiffStatLabel.tsx | MATCH | |
| DIFF-55 | Binary and images | Binary formats collapse to "Binary files … differ" even when git would treat them as text; for Uncommitted/Changes an image file shows the current working-tree image inline (no before/after) | vcs/binaryFormatDiff.ts, DiffPanel.tsx:1169-1215 | IMPROVE | Show before and after for images. |
| DIFF-56 | Renames | `--find-renames`; header shows old and new; tree status "renamed" | GitVcsDriverCore.ts:195-205 | MATCH | |
| DIFF-57 | Generated/lock files | No special handling (no auto-collapse, no .gitattributes "generated") | not found in DiffPanel.tsx or GitVcsDriverCore.ts | IMPROVE | Auto-collapse lock and generated files with a one-word tag. |
| DIFF-58 | Large diffs: list first | Server sends file list and stats only (`metadataOnly`), then patches per file: 4 at a time, or up to 32 files / 3,000 lines in one read; placeholders render immediately | contracts/review.ts, client-runtime/src/state/review.ts:39, diffs/useReviewFilePatches.ts | MATCH | The key technique for big diffs. |
| DIFF-59 | Lazy load by viewport | Skeleton boundary loads the next batch within 600px; an unfolded placeholder header within 600px requests its file | diffs/DiffFileLoadingBoundary.tsx, DiffPanel.tsx `DiffFileCollapseToggle` | MATCH | |
| DIFF-60 | Size limits and notices | Preview patch 120,000 bytes; per file 1 MiB; checkpoint diff 10,000,000 bytes. Notices: "This preview exceeds the size limit. Changes shown are incomplete. Totals include all changes." Per file info icon "This file is too large to show in full. Counts include all changes." or retry icon | GitVcsDriverCore.ts:164,180; vcs/VcsDriver.ts:82; diffs/DiffFileStatus.tsx | MATCH | Always say when the diff is partial. |
| DIFF-61 | Highlighting in workers | `@pierre/diffs` 1.7.0-beta.4 (patched): shared pool of max(2, min(6, cores/2)) workers, 240-entry AST cache, 1,000-char per-line tokenise cap, pool terminated after 120s idle | DiffWorkerPoolProvider.tsx:23-110, pnpm-workspace.yaml:70 | MATCH | Use Pierre; do not write a diff viewer. |
| DIFF-62 | Virtualisation | The library virtualises rows across all files in one scroller with fixed header/separator heights (32/24px) | diffs/StyledDiffCodeView.tsx | MATCH | |
| DIFF-63 | Parsed-patch cache | LRU of 32 entries / 8 MiB, single entry max 2 MiB; content hash per file so a refresh repaints only changed files | lib/diffRendering.ts | MATCH | Stops flicker during agent edits. |
| DIFF-64 | Scroll position restore | Remembers the top line per thread+source, loads more batches (doubling) until it can restore; discarded on reveal or fold-all | diffs/useCodeViewScrollRestore.ts | MATCH | |
| DIFF-65 | Live update while agent works | No timer. Refetch when the "workspace mutation id" changes (each finished command/file/tool/subagent item or checkpoint), when git status revision changes, on show, and on focus (10s floor). Old content stays until new arrives; hidden panel keeps its last data | client-runtime/src/state/threadDetail.ts:70-100, hooks/useLiveRefresh.ts, DiffPanel.tsx:971 | MATCH | Event-driven and cheap. Bubble's hub already sees tool events; use them. |
| DIFF-66 | Refresh button | Manual "Refresh diff" with spinning icon | DiffPanel.tsx:1780-1800 | IMPROVE | Keep only as a fallback in an overflow; auto-refresh should suffice. |
| DIFF-67 | Partial first paint | Tracked changes show first with "Showing tracked changes. Checking untracked files..." | DiffPanel.tsx:1950-1960 | LATER | |
| DIFF-68 | Colour-blind palette | Setting `diffColorScheme`: red-green (default) or blue-orange, applied to diff and tree | settings.ts:368,475; index.css:2645-2690 | MATCH | Cheap, thoughtful. |
| DIFF-69 | Text selection and copy | Custom selection that survives virtualisation; `mod+a` selects the diff only; copy gives code without gutters | diffs/diffTextSelection.ts | MATCH | Easy to get wrong in a virtualised view. |
| DIFF-70 | Screen reader care | Change bars carry "Added"/"Removed"; wrapped lines over 100,000 chars are hidden from assistive tech with a note (a 3 MB line froze Chromium 50s) | diffs/diffLineLabels.css, StyledDiffCodeView.tsx | MATCH | |
| DIFF-71 | Stage / discard hunks or files | **None.** The diff is read-only; no stage, unstage, restore or discard anywhere. Commit from the git actions control can take a file subset | DiffPanel.tsx; GitActionsControl.tsx:195-1315 | IMPROVE | Add "Discard file" (with undo via checkpoint). Skip hunk staging. |
| DIFF-72 | Rewind to a turn | On a user message, "Edit from here?": "Revert files too" (only in an isolated worktree) or "Revert and keep changes" | chat/ChatOverlayHosts.tsx:215-300; orchestration-v2/CheckpointRestoreSafety.ts | MATCH LATER | Real safety net; belongs with checkpoints. Refuse on shared checkouts, as they do. |
| DIFF-73 | Checkpoint storage | Private temp index and private object dir, commits by "T3 Code", published under `refs/t3/orchestration-v2/checkpoints/<scope>/ordinal/N`; never touches the user's index or branch | server/vcs/GitVcsDriver.ts:1640-1900, CheckpointService.ts:295-310, VcsDriver.ts:15 | MATCH | Copy this design on the node daemon. Prune old refs. |
| DIFF-74 | Open in editor / file manager | File menu: Open, Reveal, Open with ▸ (installed editors: Cursor, Trae, Kiro, VS Code, Zed, JetBrains…); remote uses `vscode://`-style links; favourite editor `mod+o` | fileContextMenu.ts, contracts/editor.ts:14-140 | IMPROVE | Desktop only and only for repos on that computer: one "Open in editor". |
| DIFF-75 | Copy file path button | On each diff file header | components/DiffFilePathCopyButton.tsx | MATCH | |

#### Review comments

| ID | Feature | Exact behaviour | Source (path:line) | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| DIFF-76 | Start a comment | Hover a line: a + button in the gutter; or drag over line numbers to select a range; the form opens under the last line. One open draft at a time (+ and selection disabled meanwhile) | diffs/AnnotatableCodeView.tsx:397-450 | MATCH | Core feature for Bubble Code. |
| DIFF-77 | Draft form | Textarea "Add a comment…", hint "⌘ + Enter to send", Cancel, **Quote** (attach lines with no note), **Comment**; Escape cancels; dictation button; autofocus | diffs/DiffCommentAnnotation.tsx:85-226 | IMPROVE | "to send" is wrong: it only attaches. Label "⌘↩ to add". Merge Quote into Comment with empty text. |
| DIFF-78 | Queued, not sent | The comment is added to the composer draft as an inline chip `filename L4-L6`; you collect several across files and send one message | composerDraftStore.ts `addReviewComment`, reviewCommentContext.ts | MATCH | Batch review is the right model. |
| DIFF-79 | Inline saved comment | Left accent bar, tinted row, trash on hover (always visible on small screens) | DiffCommentAnnotation.tsx:85-110 | MATCH | |
| DIFF-80 | Comments follow moved code | On refresh each comment is relocated by matching its excerpt; label and range update; gone quote = no inline annotation (chip stays). File comments are shown only if the quoted lines still match | AnnotatableCodeView.tsx:269-320, files/fileCommentAnnotations.ts, shared/src/reviewCommentFormat.ts `relocateReviewComment` | MATCH | Agents move lines constantly; without this comments lie. |
| DIFF-81 | How it reaches the agent | Text holds `[label](t3-context://v1/review-comment/<id>)`; at turn start the server replaces it with `[Kind: label; ref=id]` and appends a context envelope: `file:`, `range:`, `section:`, `comment:` (max 16,000 chars) and the excerpt (max 32,000 chars, diff markers) | shared/src/composerContextReferences.ts:372-380, 472-482, 560-600; contracts/composerContext.ts; server/orchestration-v2/ProviderTurnStartService.ts | MATCH | Simple, harness-agnostic (plain text), works for Claude Code, Codex, ACP alike. |
| DIFF-82 | Sent comment card | In the timeline: path, "section · range", the note, and a mini diff | chat/UserMessageReviewCommentCard.tsx | MATCH | |

#### Files

| ID | Feature | Exact behaviour | Source (path:line) | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| DIFF-83 | File tree | `@pierre/trees`, compact, folders closed at first, single-child chains flattened, lazy per-folder listing (max 4 concurrent), file icons by type; expansion remembered (20 roots, 100 paths each) | files/FileBrowserPanel.tsx:373-395, useDirectoryEntries.ts, fileTreeExpansion.ts:121-123 | MATCH | |
| DIFF-84 | Only-child auto-open | Expanding a folder also opens its single-child chain (max 16), not ignored ones | FileBrowserPanel.tsx:181, 420-510 | MATCH | |
| DIFF-85 | Git status in tree | **Only "ignored"** (muted). No modified/added/deleted colours in the Files tree | FileBrowserPanel.tsx:530-545 | IMPROVE | Colour changed files; it is the most useful thing a tree can show next to an agent. |
| DIFF-86 | Tree search | Field "Search files" filters the tree using a server index (query <=256 chars, 200 results); "More matches available. Refine your search."; Escape clears then blurs; `mod+f` focuses it | FileBrowserPanel.tsx:105-145, 230-240, 755-780 | MATCH | |
| DIFF-87 | Expand/collapse all | Skips ignored folders (node_modules) | FileBrowserPanel.tsx:150-180 | LATER | |
| DIFF-88 | Quick open | `mod+p` palette: fuzzy, bold matched letters, name plus path, 200 results, "Indexing workspace files…" | files/ProjectFilePicker.tsx, ProjectFilePicker.logic.ts | MATCH | Bubble has a command palette; add a file mode. |
| DIFF-89 | Content search | `mod+shift+f` opens project-wide text search in the command palette (fff index / git grep, 100 matches per file) | keybindings.ts (`projectSearch.toggle`), workspace/WorkspaceSearchIndex.ts:71 | MATCH LATER | |
| DIFF-90 | Tree context menu | Open in new tab, Open preview (markdown), Open, Reveal, Open with ▸, Download (N files), Copy file, Copy path, Copy mention, Add to chat | FileBrowserPanel.tsx:245-370 | IMPROVE | Keep Add to chat, Copy path, Open in editor, Download. |
| DIFF-91 | Drag file into chat | Drag tree rows (multi-selection too) onto the composer to mention them; no drag to move files | files/fileTreeDragMention.ts, FileBrowserPanel.tsx:381 | MATCH | |
| DIFF-92 | No file operations | No new, rename, move, delete in the UI | FileBrowserPanel.tsx (menu list) | MATCH | Agents and terminal do this; keeps the surface small and safe. |
| DIFF-93 | Breadcrumbs | Path crumbs; each opens a menu of that folder's contents with "up" and retry; navigating up turns the tab into a folder view and remembers the way back down | files/FileBreadcrumbs.tsx, rightPanelStore.ts `navigateFolder` | IMPROVE | Crumb menus yes; tab-morphing into a folder no. |
| DIFF-94 | File toolbar | Open in editor, wrap, rendered/source toggle, copy contents, open in preview browser (HTML), save/download, show/hide tree | FilePreviewPanel.tsx:2040-2160 | IMPROVE | Toggle rendered/source and an overflow menu is enough. |
| DIFF-95 | Edit in place | Text files are editable directly (no edit mode) after highlighting finishes; not when truncated, read-only, outside workspace, media, or rendered view | FilePreviewPanel.tsx:1782, useEditableAfterHighlight.ts | MATCH | Small fixes without leaving. |
| DIFF-96 | Autosave | 500ms debounce, one ordered queue per file, flush on tab close and before unload; unsaved draft survives connection loss; tab shows a dot while pending | fileSaveCoordinator.ts, fileSaveSessions.ts (debounceMs 500), RightPanelTabs.tsx:1147 | MATCH | No Save button. |
| DIFF-97 | Conflict handling | Write carries `ifRevisions`; server compares and refuses (`changed_on_disk`). Banner: "The file changed on disk while you were editing. Saving replaces that change." buttons **Save** / **Load the file and drop my changes**. Closed tab: error toast | workspace/WorkspaceFileSystem.ts:750-800, FilePreviewPanel.tsx:2165-2200 | IMPROVE | Keep compare-and-refuse; add "Show difference" before choosing. Docs promise "keeps both texts" but there is no side-by-side view. |
| DIFF-98 | Safe writes | Per-path and per-inode locks, atomic replace, BOM preserved, `.git` writes refused, 10s read timeout, 2 read lanes | WorkspaceFileSystem.ts:40-60, 665-860 | MATCH | Bubble's node daemon needs exactly this. |
| DIFF-99 | Outside-workspace files | Agent links to host files open read-only; no tree | FilePreviewPanel.tsx, filePreviewMode.ts | SKIP | Bubble removed own-computer access for safety; keep reads inside the task folder. |
| DIFF-100 | Line links from chat | `file.ts:42` opens and scrolls to the line with a highlight, retried until rendered (30 attempts); switches rendered view to source | FilePreviewPanel.tsx:742-1015 | MATCH | |
| DIFF-101 | File link target | Default opens chat file links in a large dialog (85dvh, max-w-5xl) with "Open in panel"; setting changes to panel | files/FilePreviewDialog.tsx, settings.ts:605 | SKIP | Two places for one thing. Always use the panel. |
| DIFF-102 | Markdown | Source/rendered toggle, remembered; ticking a task-list checkbox in rendered view edits the file; dialog defaults rendered, panel defaults source | FilePreviewPanel.tsx:1700-1720, RenderedMarkdownSurface :1502, FileMarkdownPreview.tsx:28-48 | IMPROVE | Rendered by default everywhere. |
| DIFF-103 | HTML | Rendered in a sandboxed iframe (`allow-scripts allow-forms`, plus popups/downloads in one path) by default; short-lived asset URL renewed | BrowserDocumentFrame.tsx:348,592; FilePreviewPanel.tsx:306-465 | MATCH LATER | |
| DIFF-104 | CSV/TSV | Virtualised table by default, toggle to text | DelimitedTablePreview.tsx, VirtualTablePreview.tsx | LATER | |
| DIFF-105 | Images, video, audio | Inline viewers; audio has a waveform player | FilePreviewPanel.tsx:238-640, AudioPreview.tsx | IMPROVE | Images only in v1; native controls for media. |
| DIFF-106 | PDF | Built-in viewer | files/PdfViewer.tsx | LATER | |
| DIFF-107 | Office, ODF, RTF, EPUB, notebooks, fonts, Mermaid, archives, SQLite, disk images | Own worker-based parsers and viewers (tens of thousands of lines), with limits and error copy per format | files/office/*, officeArchive.ts, epubPreview.ts, extendedDocumentPreview.ts, diskImage.ts, previewFailureMessages.ts | SKIP | Enormous surface for a coding tool. Offer Download / Open in app. |
| DIFF-108 | Large text files | Server read limit 1 MiB; beyond that a worker-indexed viewer (up to 256 MiB, 5M rows, 1,024 columns shown); local files load automatically, remote over the limit show "Load anyway" | WorkspaceFileSystem.ts:39, largeTextProtocol.ts, LargeTextViewer.tsx:116, 256 | IMPROVE | Read first 1 MB plus "Download"; skip the indexer. |
| DIFF-109 | Quote/Comment on selection | Selecting text in a file pops a floating toolbar (Quote, Comment) | files/FileSelectionToolbar.tsx | MATCH | |
| DIFF-110 | Review-diff workspace bounds | Server refuses diffs for a cwd outside known workspaces | server/review/ReviewService.ts:80-110 | MATCH | |
| DIFF-111 | Permissions | Read and write are separate scopes; read-only banner "Read-only connection. Unsaved edits are kept until write access returns." | FilePreviewPanel.tsx:2160-2165 | SKIP | Single owner in Bubble; keep only the offline draft. |

### Screens and layout

**Window.** Left sidebar | chat column (`flex-1`) | right panel (fixed width). Top bar height `--workspace-topbar-height: 52px` (index.css:156; 40px minimum under native window controls, :196). The panel's tab strip lives in that bar, so panel and chat headers align.

**Panel toggles** (top right, fixed): thread details (SquareMenu), terminal drawer (PanelBottom), right panel (PanelRight); when the panel is open a Maximise toggle fades in to the left. All ghost `size="sm"` with tooltips that include the shortcut.

**Tab strip.** `[tab][tab][tab][+]  [‹ ›]  [maximise][toggles]`. Tab: 24px high (`h-6`), max 144px (`max-w-36`), `text-xs`, `rounded-md`, `pl-1.5 pr-2`, 2px gap icon-to-label, 4px between tabs. Active: `bg-accent`; inactive: muted text, `hover:bg-accent/60`. Right padding 112px when inline without layout controls (room for the fixed toggles). In Electron the strip is a drag region; tabs are no-drag.

**Launcher (no tabs).** Vertically centred column, max 20rem: heading "Open a surface" (`text-sm font-medium`), rows `h-8` with 16px line icon, label, `Kbd` letter.

**Diff tab.**
```
[Changes ▾] [repo ▾] main → origin/main ▾        +120 -34 ⟳ ⇕ [▤|▥] ↩ ¶ ⚗ 🌲
[ notice row, only when partial ]
[ file header 32px sticky ]                      | Files 12      ⇕
[ hunk separator 24px ]                          |  src/
[ lines ]                                        |   a.ts  (status colour)
```
Header row: 40px, or 28px with 12px bottom margin inside the inline panel (DiffPanelShell.tsx). Container queries: under 30rem the stats and layout toggle hide only when a repository picker is present; under 20rem the compare refs collapse to "vs". Body background is `--code-background`. Tree column resizable (160-560px; content keeps >=256px), saved as `t3code:diff-file-tree-width`.

**File tab.** Subheader: scrollable breadcrumbs (current crumb kept in view) then icon actions. Body: preview/editor, optional tree on the right (default 256px, `t3code.fileExplorerWidth`). Files tab with no file: tree fills the panel with its own row: refresh, search field (28px), expand-all.

**Files dialog** (chat links): 85dvh tall, max 64rem wide, "Open in panel" button top right.

**Persisted:** tabs/open/maximised per thread; panel width; diff layout, collapse default, whitespace default, wrap default (client settings); diff source per thread; file tree open; tree widths; hide-tests; markdown/HTML/table/mermaid rendered choices; expanded folders. **Session only:** file folds, whitespace override, scroll positions.

### Interactions

**Review a turn.** Agent finishes → (chat link, or `mod+d`) → Diff tab → source "Latest turn" → files listed collapsed → click chevron (or name to open the file) → hover line, press + or drag line numbers → type → `mod+Enter` → chip appears in composer, annotation stays inline → repeat → send once.

**Open a file.** Tree single click = italic preview tab; double click = kept (a single click on the already selected row just reopens the preview). `mod+p` → type → Enter = kept tab. Chat link = dialog (default) → "Open in panel".

**Edit.** Click and type; tab gets a pending dot; saved after 500ms idle; switching tabs flushes. If the agent changes the file meanwhile, the next save is refused and the banner asks. Reloading the browser warns while unsaved (desktop does not ask).

**Reveal.** Chat file link or tree click expands ancestors, selects, scrolls to centre, and keeps following while folders load, until you scroll.

**Context menus** are native-style app menus (`api.contextMenu.show`) for tabs, diff file names and tree rows.

**Confirm vs undo.** Confirm: closing terminals, closing an agent-driven browser, rewind. Undo: closed tab reopen, editor undo. Deleting a queued comment is immediate, no undo.

**Drag.** Tabs reorder; tree rows into composer; panel and tree edges resize. Dropping files on the chat attaches them (not into the tree).

### Motion

| Element | Trigger | Property | Duration | Easing | Reduced motion | Source |
|---|---|---|---|---|---|---|
| Right panel | open/close only | width (starts at 0) | setting, **default 0ms**, range 0-400ms | ease-out | off | settings.ts:180-187; PreviewPanelShell.tsx; panelAnimations.ts |
| Panel resize, maximise | drag / toggle | width | none (transition suppressed deliberately) | - | - | PreviewPanelShell.tsx:100-130 |
| Route change | navigation | panel animations held for two frames | - | - | - | panelAnimations.ts `usePanelNavigationSuppression` |
| Maximise button | panel opens | opacity (not on close) | panel duration | ease-out | off | PanelLayoutControls.tsx |
| Thread-panel toggle | panel closes | translateX from old position | panel timing | panel | off | PanelLayoutControls.tsx `WorkspaceTitlebarControls` |
| Narrow sheet | open/close | slide | panel duration | sheet default | 0 | RightPanelSheet.tsx |
| Resize handle line | hover/focus | colour | 150ms | default | - | RightPanelResizeHandle.tsx |
| Diff/file body | expand | opacity in only; collapse cuts | 200ms | ease-out | none | styledDiffCodeView.css |
| Diff file title | hover | colour | 120ms | ease | - | styledDiffCodeView.css |
| Comment trash | hover | opacity | default | default | - | DiffCommentAnnotation.tsx |
| Tab drag | drag | translate | dnd-kit default | dnd-kit | - | RightPanelTabs.tsx |
| Tab strip chevrons | click | smooth scroll | browser | browser | `auto` | RightPanelTabs.tsx:1360 |
| Tabs, menus, tab switching | - | deliberately not animated | 0 | - | - | - |

For Bubble: their default of 0ms panel animation matches the owner's rule. Do not ship the slider.

### Visual details

- Type: UI font 12px for file headers; diff stats mono 11px; hunk separator sans 11px; tabs and most panel text `text-xs`; notices `text-2xs` (11px, index.css:223); hints `text-3xs` (10px).
- Code surface `--code-background`/`--code-foreground`; gutter/context tints are `color-mix` of background with 3-10% foreground. Addition/deletion row: background mixed with the diff colour (light 50% number column 35%; dark 70% / 60%) (lib/diffTheme.css).
- `--diff-addition = success`, `--diff-deletion = destructive`; text emerald-700/400 and red-700/400. Colour-blind: blue-600/400 and orange-600/400 (index.css:2645-2690).
- Syntax themes: `pierre-dark` and a darkened pierre-light for contrast; imported app themes become syntax palettes (lib/diffRendering.ts).
- Radii: `--radius` and `--control-radius` 0.5rem. Selected diff lines get a 4px accent bar.
- Icons: lucide line icons throughout (FileDiff, Files, TerminalSquare, Globe2, Rows3, Columns2, TextWrap, Pilcrow, FlaskConicalOff, FolderTree, ChevronsDownUp). File type icons are Pierre's coloured set.
- Density: compact trees, 24-32px rows, no cards around files.

### States

| Where | State | Copy / behaviour |
|---|---|---|
| Launcher rows | unavailable | "Only available in the desktop app." / "Available when a project is open." / "Available for Git repositories." / "No pull request on this branch yet." / "No linked items available." / "Available from a thread." / "No subagents in this thread yet." / "Available after the first message." |
| + menu | unavailable | "Diff is only available for server threads in Git repositories." etc. (RightPanelTabs.tsx:216) |
| Diff | no thread | "Select a thread to inspect turn diffs." |
| Diff | not a repo | "Turn diffs are unavailable because this project is not a git repository." |
| Diff | turn source, none yet | "No completed turns yet." |
| Diff | loading | skeleton with sr-only "Loading tool call diff..." / "Loading checkpoint diff..." / "Loading uncommitted changes..." / "Loading commit..." / "Loading changes..." |
| Diff | workers starting | "Loading code..." |
| Diff | empty | "No net changes in this selection." / "No patch available for this selection." |
| Diff | unreadable patch | raw text with "Unsupported diff format. Showing raw patch." / "Failed to parse patch. Showing raw patch." |
| Diff | permission | "Checking file access..." / "This connection cannot read local diffs." |
| Diff | partial | "Showing tracked changes. Checking untracked files..." / "...Untracked changes could not be loaded. Refresh to retry." / size-limit notice / "This tool call changed N files. The recorded patch omits M of them." |
| Commits menu | | "Loading commits..." / "No commits on this branch." / "Showing latest N commits" |
| Ref picker | no match | "No matching refs." |
| Tree | loading / none / error | "Loading files…" / "No matching files." / "<error> Click to retry." |
| Quick open | | "Searching workspace files…" / "Indexing workspace files…" / "No matching files." / "No files found." / "Open a project to search its files." |
| File | loading | spinner ("Loading file") |
| File | error | message such as "The file is binary and cannot be displayed as text." / "The path resolves to a location outside the workspace." plus "Attempted path" and "Workspace folder: … Check the link's path or locate the file in Files." (filePreviewMode.ts) |
| File | preview failure | "Try again" / "Load anyway" with size (fileSurfaceChrome.tsx) |
| File | read-only | banner (DIFF-111) |
| File | conflict | banner (DIFF-97) |
| File | save failed | toast "Could not save file" |
| Offline | | last loaded diff and files stay visible; unsaved edits kept and written when write access returns (fileSaveSessions.ts `subscribeWritable`) |

### Keyboard

Defaults from `packages/shared/src/keybindings.ts:60-165`, all rebindable.

| Keys | Action | When |
|---|---|---|
| mod+alt+b | toggle right panel | any |
| mod+alt+e | maximise panel | any |
| mod+t | new panel tab menu | panel open, not terminal |
| mod+w | close active (or selected) panel tab | not terminal |
| mod+shift+t | reopen closed | any |
| mod+d | toggle Diff | not terminal (in terminal: split) |
| mod+p | quick open file | not terminal |
| mod+shift+f | search file contents | not terminal |
| mod+f | find in diff / file / tree | focus in that surface |
| mod+o | open in favourite editor | any |
| mod+Enter | add comment | comment draft focused |
| Escape | cancel dictation, then draft; clear tab selection; clear tree search | |
| B T F D P L M A S | open that surface | launcher or + menu, not typing |
| arrows, Enter | move/run | launcher |
| arrows (16px), Home, End | resize tree panes | handle focused |
| F6 / shift+F6 | cycle workspace areas | any |

No keys for next/previous change, next/previous file, next panel tab, or mark viewed.

### How it is built

- **State:** zustand + persist. `rightPanelStore.ts` (all tabs, one reducer per action, "user action revision" so automatic opens never override a click), `diffPanelStore.ts` (source per thread; separate non-persisted store for folds and whitespace). Panel actions are gathered in `chat/useRightPanelActions.ts`, closing in `hooks/useRightPanelSurfaceClose.ts` (tabs close first, sessions released after).
- **Views:** `RightPanelTabs.tsx` (strip + launcher) inside `PreviewPanelShell.tsx` (width, focus, animation); `RightPanelSurfaceContent.tsx` switches by kind.
- **Diff data flow:** client asks `reviewEnvironment.diffPreview({cwd, sourceKind, baseRef, commitSha, ignoreWhitespace, metadataOnly})` → `server/review/ReviewService.ts` → `GitVcsDriverCore.getReviewDiffPreview` → file list + stats → `diffFilePatch` per file group → parsed with Pierre → `AnnotatableCodeView` → `StyledDiffCodeView` (the single styled wrapper around the library). Turn diffs go through `checkpointing/CheckpointDiffQuery.ts` on checkpoint refs.
- **Git flags worth copying:** `diff --find-renames --no-color --no-ext-diff --no-textconv --submodule=short --src-prefix=a/ --dst-prefix=b/`, hardened config, `diff.suppressBlankEmpty=false` (GitVcsDriverCore.ts:191-206).
- **Untracked files:** added through a private copy of the index so they appear in the diff without staging anything.
- **Performance techniques:** metadata-first file list; per-file and grouped patch reads; viewport-triggered loading; worker highlighting with idle shutdown; one virtualised scroller with exact header heights; content-hash versions so only changed files repaint; LRU of parsed patches; data retained while hidden; no polling (event-driven revision); width written as a CSS variable during drag, React state only on release.
- **Files:** server search index (`@ff-labs/fff-node`, up to 25,000 entries, 15s scan) in `workspace/WorkspaceSearchIndex.ts:62-67`; lazy directory listing; `ifRevisions` content hashes for safe writes.

### Weak spots

1. (Withdrawn: an earlier version said there was no word-level highlighting. There is; see DIFF-42.)
2. Files start collapsed and whitespace is hidden by default: two clicks and one surprise before you see the real change.
3. No viewed marks, no next/previous change keys, no discard. Reviewing 30 files is scrolling and memory.
4. Toolbar has up to seven icon buttons plus two to three dropdowns; on a 360px panel it crowds and hides items conditionally.
5. Files tree shows no change colours, so Diff and Files feel like two separate apps.
6. Three ways to see a file (dialog, preview tab, kept tab) and the Files tab disappearing when a file opens.
7. Per-thread panel width by default makes the layout jump between threads.
8. Comment hint says "to send" but only queues.
9. Docs say conflicts "keep both texts"; the UI gives no side-by-side, only overwrite or discard.
10. The narrow sheet (max 24-28rem) is too small for diffs.
11. The document viewers (Office, EPUB, fonts, disk images, SQLite) are a product of their own inside a coding tool.
12. Code size shows the cost: rightPanelStore 1,978 lines, RightPanelTabs 2,043, DiffPanel 2,208, FilePreviewPanel 2,699. Bubble should keep five tab kinds and one diff toolbar.

**Bubble-specific shape:** Bubble's diff review/checks/merge for team tasks should become this one Diff tab: sources Changes / Uncommitted / Latest turn, word diff on, viewed ticks, line comments that go to the task's agent, Merge in the header. The node daemon owns git and file reads; the hub stores tab state and comment drafts so iPhone can review the same thing (read, comment, approve; no editing on phone).

### Not determined

- The find-in-diff bar, row virtualisation internals, gutter + button look and hunk expand controls live inside `@pierre/diffs` (not vendored in the clone); behaviour beyond what the app configures comes from docs, not code read. "Automatically unfolds matching files" is a doc claim not confirmed.
- Exactly how the server picks the "Automatic" base (`resolveBaseBranchForNoUpstream` internals not read).
- Whether old checkpoint refs are pruned on a schedule (storageCleanup.ts references them; retention rule not read).
- Nothing was run: sizes and timings are from source, not measured on screen.
- The mobile app's native diff and file screens (apps/mobile/src/features/diffs, files) were not read for this section.

---

## Git, worktrees, pull requests, issues, workflows, scheduled tasks, triage

T3 Code puts the whole "finish the work" path next to the chat: one split button that reads the repo state and offers the single next step (commit, push, open PR, pull), with a generated message and branch name so the user types nothing. Each thread can run in its own git worktree, created with a visible progress card and a project setup script in a real terminal. Pull requests are a full in-app client whose every finding can be handed back to an agent ("Fix in this thread", "Resolve conflicts", watch the PR and wake the agent). It works because every action names what it will do, refuses safely when the checkout moved under it, and never needs a terminal for the common case. It is also by far the most over-built area: about 59k lines of server code, 9 git hosts, a second automation engine (TypeScript workflows) next to scheduled tasks, and a Git button that is hidden by default.

**What a first Bubble Code needs:** the one adaptive commit/push/PR button, generated commit/branch/PR text, worktree per session with a setup command, safe cleanup, a thin GitHub-only PR view (state, checks, merge, fix with agent), and a simple "watch this PR". **Over-built for v1:** 9 hosts, Linear/Jira issues, issues page, TypeScript workflows, webhook triggers with filters/dedupe, stacked PRs, review guides, reactions/labels/reviewers, saved views, multi-repo threads, custom worktree layouts, publish wizard, triage.

### Feature inventory

Paths are relative to the repo root. `web/` = `apps/web/src/`, `srv/` = `apps/server/src/`, `ct/` = `packages/contracts/src/`.

#### A. The Git button and commit

| ID | Feature | Exact behaviour | Source | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| GIT-01 | Adaptive split button | Primary half = one next action, chevron half = menu. Label and action derived only from git status (branch, dirty, ahead, behind, upstream, remote, open PR, default branch). Full table under Interactions. | web/components/GitActionsControl.logic.ts:250-448 | MATCH | Best idea in the area: one button, zero choices. |
| GIT-02 | Git row hidden by default | Thread details item `gitActions` has `defaultVisible: false`. The Changes row stays. The only web commit surfaces are this panel and its per-repo rows. User must right-click the card or go to Settings > Appearance > Thread details. | web/components/chat/threadDetailsItems.ts:12; ThreadDetailsPanel.tsx:219,298; docs/user/source-control.md "Show Git actions" | SKIP | A coding workspace must show commit/PR by default. |
| GIT-03 | Quiet until work | Fresh draft or thread with no run: action and Changes rows render nothing while there is nothing to do. | GitActionsControl.tsx (`quietUntilWork`, `quietEmptyDraft`) ; ThreadGitActionsControl end of file | MATCH | Removes dead buttons. |
| GIT-04 | Quick action commits everything, unreviewed | Clicking "Commit, push & PR" runs immediately: no dialog, no file list; server runs `git add -A`, generates message, commits, pushes, opens PR. Only the default-branch case asks first. | GitActionsControl.tsx `runQuickAction`; srv/vcs/GitVcsDriverCore.ts:6031 | IMPROVE | One click is right, but Bubble should show the file count and warn on new untracked files that look like secrets or build output. |
| GIT-05 | Menu items | Exactly three: Commit, Push, Create PR (Create PR omitted when an open PR exists; only Commit without an `origin` remote). Plus "Publish repository..." when possible. | GitActionsControl.logic.ts:130-200 | MATCH | Tight. |
| GIT-06 | Disabled reason on every item | Hovering a disabled item opens a popover to the left with the exact reason (copy in States). Disabled primary also explains itself on hover; `show_hint` click toasts it. | GitActionsControl.logic.ts:203-315; GitActionsControl.tsx:~1600-1660 | IMPROVE | Keep reasons, but only for the primary; do not show greyed menu items at all. |
| GIT-07 | Default-branch confirmation | Push / create PR / commit+push on the default branch opens a dialog: Abort, "Commit & push to main", or primary "Check out feature branch & continue". Plain commit is not gated. Client-side only for push. | packages/client-runtime/src/state/gitActions.ts:438-449; GitActionsControl.logic.ts:450-560 | MATCH | Right default: feature branch is the primary button. |
| GIT-08 | Feature branch needs a commit | The feature-branch button is disabled with a reason when there is nothing to commit or the action does not commit, because the name comes from the commit generation. | GitActionsControl.logic.ts:563-585 | IMPROVE | Name from the session title instead, never block. |
| GIT-09 | Head-is-base refusal | Server refuses to open a PR when the push target is the base branch and no PR exists: "<base> is the base branch. Check out a feature branch to create a PR." | srv/git/GitManager.ts:3140-3167 | MATCH | Server-side safety net for stale origin/HEAD. |
| GIT-10 | Commit dialog | Title "Commit changes". Shows Folder, Branch (+ "Default branch" in warning colour), file list with +/- per file, Edit mode with checkboxes and "Include all files", optional message. Buttons Cancel / "Commit on new branch" / Commit. | GitActionsControl.tsx:~1830-2080 | IMPROVE | Good content; drop the explanation line and the Edit/Done toggle (show checkboxes on hover). |
| GIT-11 | Partial commit | Unticked files are excluded; only selected paths are passed and committed with `--only`, leaving other staged work alone. | GitVcsDriverCore.ts:5759+, 6346-6560 | MATCH | Expected of any Git UI. |
| GIT-12 | Open file from commit dialog | Clicking a file (outside edit mode) opens it in the preferred editor. | GitActionsControl.tsx `openChangedFileInEditor` | IMPROVE | Open Bubble's own diff instead. |
| GIT-13 | Failed commit keeps typed text | Message, excluded files and created branch are kept in a module map keyed by checkout; reopening restores them, even after switching threads. | GitActionsControl.tsx `failedCommits` | MATCH | Cheap, saves real frustration. |
| GIT-14 | Inline progress in the button | Button turns into spinner + phase label + elapsed time + last hook output line. Phases: "Preparing feature branch...", "Generating commit message...", "Committing...", "Running <hook>...", "Pushing...", "Preparing PR...", "Creating pull request...". | srv/git/GitManager.ts:3040-3110,5140-5250,3343; GitActionsControl.tsx:~330-420 | MATCH | No modal, no toast; progress where you clicked. |
| GIT-15 | Cancel | Only for `push` and `commit_push`; interrupts the request. Completed commits stay. Elapsed time is hidden while Cancel shows. | packages/client-runtime/src/state/vcsAction.ts:517-524 | IMPROVE | Make commit-push-PR cancellable too (hooks and generation can hang). |
| GIT-16 | Inline success, 10 s | Row shows check + "Committed abc1234" / "Pushed abc1234 to origin/x" / "Created PR" for 10 s (`GIT_ACTION_SUCCESS_VISIBLE_MS`), description = commit subject (max 72 chars). For a created PR the description is blanked and there is no link or next-step button; the server computes a `cta` that web ignores (only mobile reads the PR url). | GitActionsControl.logic.ts:52; srv/git/GitManager.ts:679-720,2815-2870; apps/mobile/src/state/use-selected-thread-git-actions.ts:451 | IMPROVE | Success line must be clickable: "Created PR #12" opens it. |
| GIT-17 | Failure toast | "Action failed" with the git/host detail; stays until dismissed. Pull: "Pull failed". | GitActionsControl.logic.ts `resolveGitActionResultToastTiming` | IMPROVE | Add "Ask the agent to fix" on hook/push failures. |
| GIT-18 | Pull | Only `git pull --ff-only`; never merges or rebases. On ref-lock failure retries fetching just the upstream. Diverged = disabled "Sync ref" + hint. No timeout (would strand a half tree). | GitVcsDriverCore.ts:6969-7127 | IMPROVE | Keep ff-only; for diverged offer "Ask the agent to rebase". |
| GIT-19 | Push rules | Respects configured push remote; first push sets upstream; remembers the old upstream as comparison base (`branch.<b>.t3-merge-base-ref`); skips if remote already has HEAD; refuses if the expected branch is no longer checked out. | GitVcsDriverCore.ts:6757-6968 | MATCH | Correctness details worth copying. |
| GIT-20 | Expected-branch guard | Every commit/push/PR step carries the branch the user saw; if HEAD moved: "<branch> is no longer checked out at <cwd>. Nothing was changed." | GitManager.ts:5096-5102; GitVcsDriverCore.ts:6352-6362,6765-6775 | MATCH | Essential when agents share checkouts. |
| GIT-21 | Commit hooks live | Hook start/output/finish streamed into the button; commit timeout 10 min; progress text ANSI-stripped, max 500 chars. | GitManager.ts:332-333,3070-3110 | MATCH | Hooks are where commits die. |
| GIT-22 | Conflict-safe commit | Refuses with "Cannot commit with unresolved merge conflicts in <files>. Resolve them, then commit." A resolved merge with no diff still records the merge commit. | GitVcsDriverCore.ts:~6015-6030,6440-6470 | MATCH | |
| GIT-23 | Initialize Git | Non-repo folder shows one row "Initialize Git" / "Initializing...". | GitActionsControl.tsx render | SKIP LATER | Bubble creates repos itself. |
| GIT-24 | Publish repository wizard | 3 steps Provider > Repository > Summary; host cards (not-ready ones show "Setup Required" button to settings), `owner/name` input prefilled with account, Private/Public cards, Advanced (remote name, SSH/HTTPS). Result "Repository published" or "Repository created". | GitActionsControl.tsx:~420-1000 | SKIP LATER | Overlong. One "Publish to GitHub (private)" action is enough. |
| GIT-25 | Changes row | "Changes  vs main  +120 -8" or "Uncommitted"; click opens diff panel; hover shows a change-kind breakdown grid. Branch totals win, but a zero branch total never hides a dirty tree. | GitActionsControl.logic.ts:~600-660; GitActionsControl.tsx:~1790-1830 | MATCH | The single most useful status line. |
| GIT-26 | Shared-checkout guard | Switching branch in a checkout where another thread is running is refused: "'A' and 'B' are still working in this checkout. Wait for them to finish, or use a worktree for a separate branch." | srv/git/sharedCheckoutGuard.ts:40-55; srv/ws.ts:2240-2244,4927-4940,5031-5050 | MATCH | Bubble has many agents; must have this. |

#### B. Generated text

| ID | Feature | Exact behaviour | Source | Verdict | Why |
|---|---|---|---|---|---|
| GIT-27 | Commit message | Prompt: "You write concise git commit messages." JSON subject (imperative, <=72 chars, no period), body (empty or short bullets). Input caps: extra instructions 20,000 chars, staged summary 6,000, patch 40,000. Server post-processes: first line, strip trailing periods, cut 72, fallback "Update project files". | packages/provider-core/src/server/textGenerationPrompts.ts:25-75; GitManager.ts:~720-760,2985 | MATCH | Copy the caps and sanitising. |
| GIT-28 | Custom message wins | Typed text: first line = subject, rest = body; no model call. | GitManager.ts:798-815 | MATCH | |
| GIT-29 | Writing style setting | Conventional Commits preset, Repository conventions (infer from history/template), or Custom instructions. | srv/textGeneration/TextGenerationPresets.ts; docs/user/source-control.md | IMPROVE | Just follow repo conventions, no setting. |
| GIT-30 | PR title/body | JSON title, body. Uses repo PR template when present (comments stripped), else "## Summary" + "## Testing". Feeds commits (12,000), diff stat (12,000), patch (40,000) and up to 20,000 chars of thread history marked as data, not instructions; forbids local paths and attachment links. Adds model/harness attribution only if the repo or user asks. | textGenerationPrompts.ts:90-175; GitManager.ts:347,1017 | MATCH | Thread context is why the PR bodies read well. |
| GIT-31 | PR body via temp file | Written to `t3code-pr-body-<pid>-<uuid>.md`, removed after. Existing open PR for the head is returned instead ("Opened PR #n"). | GitManager.ts:3225-3420 | MATCH | Idempotent create. |
| GIT-32 | Feature branch name | From the same generation (semantic fragment); sanitised to `[a-z0-9/_-]`, max 64; prefixed `feature/` if no slash; `-2`, `-3` on collision, checking nested refs. | packages/shared/src/git.ts:23-119; GitManager.ts:4950-5040 | MATCH | |
| GIT-33 | Temporary branch then rename | New worktree starts instantly on `t3/<8 hex>`; a name is generated from the first message in the background (20 s timeout) and the branch renamed. Modes: semantic prefix, static prefix, custom instructions. With static prefix and a user-set title, no model call (title cut to 40 chars). | srv/orchestration-v2/ThreadLaunchService.ts:88,755-815,1140-1160; shared/git.ts:58-67,135-155 | MATCH | Never make the user wait for a name. Skip the three modes. |
| GIT-34 | Text-generation backends | By default each text task starts a coding-agent session; optional OpenAI/Anthropic/OpenRouter/OpenAI-compatible "text generator" with a Test button. | docs/user/text-generation.md; srv/textGeneration/TextGenerators.ts | IMPROVE | Bubble: use one cheap model through the harness already signed in; no settings page. |

#### C. Branch picker and workspace choice

| ID | Feature | Exact behaviour | Source | Verdict | Why |
|---|---|---|---|---|---|
| GIT-35 | Workspace selector | Composer control: "Current checkout" / "New worktree" / "Previous worktree (branch)"; locked after the first send (tooltip shows path). Shortcut mod+shift+x. Project or `t3.json` can default to worktree (`defaultThreadEnvMode`, built-in "local"). | web/components/BranchToolbarEnvModeSelector.tsx; BranchToolbar.logic.ts:114,187; ct/t3ProjectFile.ts `PROJECT_FILE_BACKED_SETTINGS` | IMPROVE | Bubble should default to a worktree and show nothing. |
| GIT-36 | Base branch picker | Searchable, paginated ("Showing 100 of 900 refs"), "start from origin" toggle in the list; label "From main" or "From origin/main (remote)". `newWorktreesStartFromOrigin` defaults true. | web/components/WorktreeBaseBranchPicker.tsx; BranchToolbar.logic.ts:305-311; ct/settings.ts:1746 | MATCH LATER | v1 can always start from origin default branch. |
| GIT-37 | Switching with a dirty tree | Plain `git checkout` (no stash, no force). Non-conflicting changes travel along; conflicts fail with "Your local changes would be overwritten by switching branches. Commit, stash, or discard them, then switch again." Separate copy for untracked files, unresolved conflicts, stale lock, branch in another worktree. | GitVcsDriverCore.ts:1003-1035,12011-12175 | IMPROVE | Bubble: never switch a checkout; start a new worktree, or offer one button "Move my changes to a new worktree". |
| GIT-38 | Branch in another worktree | Picking it does not checkout; the thread moves to that worktree. | BranchToolbar.logic.ts:357-395 | MATCH | Avoids the git error entirely. |
| GIT-39 | Optimistic branch label | Label updates at once; rolled back on failure; toast "Failed to switch ref." / "Failed to create and switch ref." Blocked mid-turn: "Stop the current turn to switch worktrees." | BranchToolbarBranchSelector.tsx:117,214,690-715 | MATCH | |
| GIT-40 | PR checkout from picker | "Checkout PR" entry in the branch list. | BranchToolbarBranchSelector.tsx:875 | MATCH LATER | |

#### D. Worktree lifecycle

| ID | Feature | Exact behaviour | Source | Verdict | Why |
|---|---|---|---|---|---|
| GIT-41 | Location and name | `<T3 home>/worktrees/<repo>/<branch with / as - (max 23 bytes)>-<16 hex of sha256(gitdir, branch)>`, `-2` if taken. Root is configurable (absolute, not a drive root); old roots stay managed. | srv/config.ts:174; GitVcsDriverCore.ts:10920-10945,11045-11055; srv/worktreesDirectory.ts | IMPROVE | Stable outside-the-repo path is right; no location setting. |
| GIT-42 | Safe create | Refuses untracked subfolders; locks the worktree while creating (`t3-create-<uuid>`); no checkout timeout; on cancel removes branch and folder; failed hooks keep the worktree. | GitVcsDriverCore.ts:10874-11230 | MATCH | |
| GIT-43 | Submodules, sparse, fast checkout | `worktreeSubmodules` recursive (default)/top-level/none; sparse pattern file from `t3.json`; Labs "fast checkout" clones a cached checkout, and a worktree can be pre-made while typing (dropped after 5 min). | GitVcsDriverCore.ts:11230-11272; ct/environment.ts:65 | SKIP LATER | Pre-creating while typing is a nice latency trick; later. |
| GIT-44 | Progress card | In the timeline: "Setting up worktree…" with stages Fetch base branch, Check out files (percent), Init submodules, Run setup script (live output tail), Start agent, each with elapsed time. Buttons: Details (Project, Branch, Base, Path, Setup), Open terminal, Work locally, Cancel. Ends "Worktree ready", "Worktree ready, setup script failed", "Worktree setup failed", "Worktree setup cancelled". | ct/worktreeSetup.ts:32-128; web/components/chat/WorktreeSetupCard.tsx:103-435 | MATCH | Makes a slow step legible; "Work locally" is a great escape. |
| GIT-45 | Setup script | First script with `runOnWorktreeCreate`, typed into a real terminal `setup-<id>` with `T3CODE_PROJECT_ROOT`, `T3CODE_WORKTREE_PATH`; `async` default true (agent starts at once); `async:false` holds the agent. Skipped for agent-made worktrees below Full access. | shared/projectScripts.ts:38-70; srv/project/ProjectSetupScriptRunner.ts:530-750; docs/user/t3-json.md | MATCH | Terminal = debuggable. Bubble already has VM terminals. |
| GIT-46 | Env files and ports | Product copies no `.env` and assigns no ports. Their own setup script symlinks `.env` from `$T3CODE_PROJECT_ROOT` and writes `.t3/setup-running/done/failed` markers so agents wait. | scripts/setup-worktree.ts:1-44, last block | IMPROVE | Bubble should link env files from the main checkout by itself, give each worktree a port offset, and tell the agent when setup is still running. |
| GIT-47 | Settle scripts | `runOnSettle` runs in the worktree when a thread settles (one at a time server-wide); `stopOnSettle` kills the action's processes. | t3-json.md; srv/storageCleanup.ts:129 | MATCH LATER | Good for freeing ports and build output. |
| GIT-48 | `t3.json` | Checked-in: iconPath, defaultThreadEnvMode, worktreeSubmodules, ignoreRepositories, worktreeSparsePatternsPath, worktreeLayout{create,remove}, up to 50 scripts (name, command, icon, previewUrl, autoOpenPreview, flags). | ct/t3ProjectFile.ts | IMPROVE LATER | Bubble: detect package manager and setup; only add a file if the user needs it. |
| GIT-49 | Custom layout + approval | A repo's own create/remove commands need approval of the exact text: dialog "Let this project run its worktree commands?", Cancel / "Approve and continue"; re-asked when text changes; agents can never approve. | web/components/WorktreeLayoutApprovalDialogHost.tsx; docs/user/multi-repo-projects.md | SKIP | But copy the principle: repo-supplied commands need a person's yes, keyed to the text. |
| GIT-50 | Delete thread asks about worktree | If no other live or archived thread or project uses it: "This thread is the only one linked to this worktree: <name> Delete the worktree too?" (destructive). Server list is re-checked; a failed read keeps it. | web/worktreeCleanup.ts; web/hooks/useThreadActions.ts:680-765 | IMPROVE | No question: delete if clean and merged/pushed, otherwise keep, and say which. |
| GIT-51 | Automatic cleanup | Off by default. Rules: inactive N days, settled N days, merged, thread deleted, unchanged; "Keep worktrees with local changes" = Any local files / Uncommitted (default) / Edited tracked files. Kept worktrees can lose only node_modules/build caches (>=50 MiB, CACHEDIR.TAG aware). Orphans get 1 h grace. Shows last run "N removed, M kept ... recovered". Branches and history are kept. | ct/settings.ts:1289-1307,1493-1502; srv/storageCleanup.ts:129-145; web/components/settings/StorageSettings.tsx:634+ | IMPROVE | Bubble: on by default (merged+clean, or 14 days idle), one line in settings showing disk used. |
| GIT-52 | Removal robustness | 5 min bound; files moved aside by a child process so the server does not stall; a killed removal is undone from a `t3-removing` marker. | srv/vcs/worktreeRemoval.ts:17-140 | MATCH LATER | Worth copying if Bubble removes big node_modules trees. |

#### E. Multi-repo threads

| ID | Feature | Exact behaviour | Source | Verdict | Why |
|---|---|---|---|---|---|
| GIT-53 | Discovery | Repos one level down (two inside non-repo folders) plus up to 128 added folders and submodules. | docs/user/multi-repo-projects.md | SKIP | Not v1. |
| GIT-54 | Repositories control | Composer menu of checkboxes "Each gets its own worktree on the thread's branch"; filter above 8; all selected when <=8, none when more ("Choose the repositories this thread works on", warning colour); last choice remembered; Select all / none. | web/components/WorktreeRepositoriesControl.tsx:41-200 | SKIP LATER | |
| GIT-55 | Per-repo rows | Thread details lists repos with +/-, expandable, each with its own Git button; "Other repositories...", "Show N more", "Remove from this thread". | web/components/chat/ThreadRepositorySections.tsx | SKIP LATER | Actions run one repo at a time. |

#### F. Pull requests

| ID | Feature | Exact behaviour | Source | Verdict | Why |
|---|---|---|---|---|---|
| GIT-56 | PR page | Sidebar page across all projects and connected servers; groups "Review requested", "Authored", "Others" (when involvement = All). | web/components/pullRequest/pullRequestList.logic.ts:68-72; pullRequestListGroups.logic.ts:95-112 | IMPROVE | v1: PRs of Bubble's own projects in one short list. |
| GIT-57 | Filters, sort, search | Involvement All/Reviewing/Authored; state All/Open/Closed/Merged; sort Merge readiness (default), Blocked on me, Recently updated, Newest, Oldest, Largest, Smallest; draft/review/labels/author filters; "Search pull requests, or label:bug"; saved views per device. | pullRequestListOptions.ts; pullRequestListPreferences.ts:12-13,96; PullRequestListFilters.tsx | SKIP LATER | Open + mine is enough. |
| GIT-58 | Row | State glyph with conflict badge; title, #number, signals, status; second line author, `head → base` mono, waiting-on status, relative time; title wraps to 2 lines in narrow lists. | PullRequestListRow.tsx:40-174 | MATCH | Dense and clear. |
| GIT-59 | Speed actions | Hover buttons Merge/Close/Reopen/Ready "immediately" with Shift; drag across rows to close several; Esc cancels. | PullRequestSpeedActions.tsx; source-control.md | SKIP | Irreversible bulk gestures. |
| GIT-60 | Detail as tabbed panel | PR opens in the right panel (several as tabs, drag/reorder/close others), default width half the window, persisted. | PullRequestsPage.tsx:1680-1730 | IMPROVE | One PR pane, no tab strip. |
| GIT-61 | Tabs | Summary, Guide, Timeline, Code, Artifacts. Inactive tabs stay mounted; code prefetched on hover intent. | PullRequestDetailPanel.tsx:323-329,600-645 | IMPROVE | Two: Overview and Changes. |
| GIT-62 | Summary | Description (editable), checks, comments (count, newest/oldest, filter, bots), "Resolved or dismissed", reviewers, labels. | PullRequestSummaryTab.tsx | IMPROVE | Keep description, checks, open review threads. |
| GIT-63 | Checks | Badge + popover; summary "All checks passed" / "2 of 7 failing" / "3 of 7 running" / "No checks reported"; each failed check has "Fix" / "Fix in a thread"; stale notice. Statuses pending, action-required, success, failure, skipped, neutral, cancelled. | pullRequestDetail.logic.ts:319-362; PullRequestChecksPopover.tsx | MATCH | Core of "fix CI". |
| GIT-64 | One primary control | Priority: merged > closed > conflicting ("Resolve conflicts", destructive outline) > draft ("Ready for review") > auto-merge armed > "Enable auto-merge" if checks not passing > "Merge now". | pullRequestDetail.logic.ts:122-148; PullRequestDetailActions.tsx | MATCH | Same one-button idea as GIT-01. |
| GIT-65 | Merge methods | Merge / Squash and merge / Rebase and merge / Fast-forward; chosen = current pick, else project default, else last used. Merge pins `expectedHeadSha`. | pullRequestDetail.logic.ts:81-120,1648-1652 | MATCH | Head pin is essential. |
| GIT-66 | Arm-to-confirm | Merge, auto-merge, close, revert: button turns "Confirm merge?"; disarms after 3 s, outside press, Escape or blur. No dialog. | useInlineActionConfirm.ts | MATCH | Perfect for Bubble's no-dialog taste. |
| GIT-67 | Delete branch | Dialog "Delete branch X?" - "Local branches and worktrees are not changed." | PullRequestDetailPanel.tsx | IMPROVE | Do it automatically with cleanup after merge. |
| GIT-68 | Blocked merge copy | "Resolve all threads before merging", "Checking stack membership…". | PullRequestDetailPanel.tsx:831-835,1888-1892 | MATCH | |
| GIT-69 | Queue and workflow approval | "Queued (#2, awaiting checks)"; "Approve workflows to run" for fork PRs. | PullRequestDetailPanel.tsx `armedAutoMergeLabel`; DetailActions | SKIP LATER | |
| GIT-70 | Conflicts | "Resolve conflicts" builds a prompt ("Bring the checked-out branch up to date with `base` using this repository's convention, resolve every conflict ... verify the project still builds before pushing") and opens it in a thread/worktree, unsent. | pullRequestDetail.logic.ts:1292-1310; DetailPanel.tsx:1599-1610 | MATCH | Bubble can send it to the agent that wrote the code. |
| GIT-71 | Fix findings handoff | "Fix findings in this thread": prompt plus each unresolved thread attached on its line, failing checks quoted, everything marked untrusted data; capped with "N further findings were omitted." Lands in the composer: "The task is in the composer. Read it over, then send." | pullRequestDetail.logic.ts:1135-1290; DetailPanel.tsx | IMPROVE | Same content; offer "Send" directly with an undo. |
| GIT-72 | Ask / Explain | "Ask a question", "Explain this PR", select diff lines > "Add to agent". | DetailActions.tsx:~280-320; CodeTab | MATCH LATER | |
| GIT-73 | Check out | Menu: "In a separate worktree / Its own folder and thread. Nothing you have open moves." or "In this repository / Switches the branch you are working in." Copy checkout command. | PullRequestDetailActions.tsx `PullRequestCheckoutMenu` | IMPROVE | Worktree only. |
| GIT-74 | Review in app | Line comments drafted locally (persisted, key `t3code:pull-request-review-drafts:v1`), verdict Comment/Approve/Request changes, reply, resolve, reactions. "New commits were pushed. A merge or review still applies to abc1234." + "Load new commits". | pullRequestReviewStore.ts:220; PullRequestReviewForm.tsx; DetailPanel | SKIP LATER | Bubble's user reviews the agent: comments should go to the agent, not GitHub. |
| GIT-75 | Code tab | Unified/split, wrap, hide whitespace, file tree (resizable), hide tests, all commits or one commit, paged large diffs, mark viewed (synced to GitHub, "This file has been pushed to since you marked it viewed."). | PullRequestCodeTab.tsx | MATCH LATER | Reuse Bubble's diff review; viewed ticks are worth it. |
| GIT-76 | Timeline | Commits, reviews ("Approved, before the latest commits"), comments, order toggle. | PullRequestTimelineTab.tsx | SKIP LATER | |
| GIT-77 | Review guide (beta, off) | An agent reads the PR in a temporary read-only checkout and writes 1-8 ordered "stops" with excerpts, attention kind (tradeoff, contract, product, risk, accessibility) and questions; notify when ready; "Written before the latest push." | textGenerationPrompts.ts:245-330; PullRequestGuideTab.tsx; ct/settings.ts:1783 | IMPROVE LATER | Genuinely distinctive; a short "what to check" note on agent diffs would serve Bubble. |
| GIT-78 | Stacked PRs | Layer list, Merge stack, Rebase stack. | docs source-control "GitHub stacks" | SKIP | |
| GIT-79 | Edit PR | Title, description, reviewers, labels, draft toggle, maintainer edits, revert. | PullRequestTitleEditor, ReviewerPicker, LabelPicker | SKIP LATER | Open on GitHub instead. |
| GIT-80 | Caching and stale display | Server TTLs: list 30 s, detail 60 s (merged 10 min), checks 15 s, diff 60 s, commit diff 10 min; client shows last data with "... Showing the last pull requests loaded." | srv/pullRequest/PullRequestService.ts:147-162; PullRequestsPage.tsx:1428 | MATCH | Rate limits demand this. |
| GIT-81 | Permission-aware UI | Each PR carries `capabilities` and `viewerPermissions`; controls absent or explained ("The host refused it. Check that you have write access..."). | ct/pullRequest.ts `PullRequestDetail`; DetailPanel.tsx:260-275 | MATCH | |
| GIT-82 | Link threads to PRs | Auto-linked when created from the button, `gh pr create`, or an agent tool; manual "Link pull request" (URL, 123, #123). Link sources: manual, created, agent, stack. "Linked items" panel: Watch for changes, Unlink, Copy link, grouped PRs and Issues. | srv/git/linkCreatedPullRequest.ts; ct/threadPullRequest.ts; ThreadPullRequestsPanel.tsx; LinkPullRequestDialog.tsx | MATCH | Session to PR link is what makes status show on the session. |
| GIT-83 | Watch / babysit | Eye toggle or agent tool. Server checks every 2 min; wakes the agent on failed check, approval needed, required checks passing, new comment/review, conflict, queue removal, merged/closed. Stops on merge/close, Stop, settle, 10 comment-only wakes, 8 read failures. Subagents cannot watch. | docs source-control "Watch"; srv/orchestration-v2/pullRequestWatch.ts:26,718; srv/pullRequest/PullRequestWatchService.ts | MATCH | The best feature for a person who runs agents: the agent fixes CI unprompted. |
| GIT-84 | Agent PR tools | Agents read, open, update, comment and merge PRs in the thread's repo with the user's sign-in; merge refused if head moved. | docs source-control; srv/mcp/toolkits/pullRequests/handlers.ts | IMPROVE | Bubble: merge needs the person's yes (its action gate). |
| GIT-85 | Agent-credit stripping | Optional removal of co-author trailers on merge/squash. | ct/settings.ts:1375 | SKIP | |
| GIT-86 | PR sharing across servers | Route reads/actions through another connected environment; opt-in, off. | docs source-control | SKIP | One hub. |

#### G. Issues

| ID | Feature | Exact behaviour | Source | Verdict | Why |
|---|---|---|---|---|---|
| GIT-87 | Issues page | GitHub, GitLab, Azure, Forgejo, Linear, Jira; filters "Assigned to me / Mentioning me / Opened by me"; search; saved views. | web/components/issue/IssuesPage.tsx; srv/issue/IssueTrackerRegistry.ts | SKIP LATER | |
| GIT-88 | Issue detail | Title, description, state, assignees, labels, activity, comment composer (Jira "Internal note"/"Reply to customer"), linked PRs; permission copy; 30 s server cache. | IssueDetailPanel.tsx; srv/issue/IssueService.ts:74 | SKIP LATER | |
| GIT-89 | Issue to thread link | "Link to this thread"; agents call `link_issue`; listed in Linked items. | IssueThreadLinks.tsx | MATCH LATER | v1 value: "Start a session from this GitHub issue" (paste URL). |

#### H. Workflows (Labs, off by default)

| ID | Feature | Exact behaviour | Source | Verdict | Why |
|---|---|---|---|---|---|
| GIT-90 | What a workflow is | A `.ts` file in `~/.t3/workflows/`: globals `T3`, `Effect`, `Schema`; `step`, `ask`, `agent`, `sleep`, `stop`, `title`, `subject`, `within`. Each finished step is checkpointed; after restart the body replays and skips done steps, so anything touching the world must be inside `step`. Versioned; hot-reloaded; last good version keeps running if a file breaks. | docs/user/workflows.md; srv/workflows/workflow.ts:1-70; WorkflowRuntime.ts:630-690; ct/settings.ts:1681 | SKIP | A programming product inside the product; Bubble's named agents and team tasks cover the intent. |
| GIT-91 | Triggers | `every(>=1 min)`, `daily("09:00", weekdays)` (missed >10 min skipped), `webhook(name,{key})` (1 MiB, 60/min), `issuesOpened`, `pullRequestsOpened` (polled about every minute, only new items). | srv/workflows/triggers.ts; WorkflowEngine.ts:92-97 | SKIP LATER | The "new issue/PR starts an agent" trigger is the one worth having, as a plain toggle. |
| GIT-92 | Questions inbox | "Needs you": answer with number then Enter, J/K move, L opens linked item, R reason; answered ones advance to the next. | WorkflowInbox.tsx:725-850 | MATCH LATER | Great keyboard-driven approval queue; use it for Bubble approvals. |
| GIT-93 | Run view | Steps feed with parallel groups, live agent threads ("Watch live"), "waits for your approval", "wakes in 3 min", "may be stalled", Resume, Cancel (confirm "Its agents stop and the run cannot be resumed."). Failed code steps retry after 5/20/80 min; agent failures pause. Skipped runs kept 500. | WorkflowRunFeed.tsx; docs workflows.md | SKIP LATER | |
| GIT-94 | In-app editor + CLI | Definitions editor (needs terminal permission) with disk-change warning; `t3 workflow start/list/show/resume/cancel/signal/...`. | WorkflowDefinitionEditor.tsx; docs | SKIP | |

#### I. Scheduled tasks

| ID | Feature | Exact behaviour | Source | Verdict | Why |
|---|---|---|---|---|---|
| GIT-95 | Task | title, prompt, project, model, runtime mode, workspace (new worktree / project checkout / specific checkout), schedule; lives in Settings > Scheduled tasks. | ct/scheduledTask.ts `ScheduledTask`; web/components/settings/ScheduledTasksSettings.tsx | IMPROVE | Bubble has agents with schedules: put it on the agent, not in settings. |
| GIT-96 | Schedules | interval (min 60 s), fixed time + weekdays, once, webhook. Labels "Every 30 min", "Weekdays at 9:00", "Once, <time>", "On webhook". | ct/scheduledTask.ts; scheduledTasksSettings.logic.ts:`scheduleLabel`; srv/scheduledTasks/Schedule.ts | MATCH | Skip webhook in v1. |
| GIT-97 | Missed runs and clock changes | Fixed-time slot missed by >10 min is skipped with "Missed a scheduled run because the server was not running at that time."; interval counts from the due slot (no drift); DST and clock step-back handled; crash-stuck "running" rows recovered at start. | Schedule.ts:24-243; ScheduledTaskService.ts:1925-1965,2060-2130 | MATCH | Copy the rules and tests. |
| GIT-98 | Thread mode | New thread each run / one thread continuing / one thread with fresh session. Send mode queue or auto. Deleting the thread deletes the task (said in form). | ct `ScheduledTaskThreadMode`; ScheduledTasksSettings.tsx | IMPROVE | Bubble: runs post into the agent's chat. |
| GIT-99 | Gate script | Command runs before each scheduled run; exit 0 runs, else skipped; 60 s timeout. | ScheduledTaskService.ts:133,1462-1500 | MATCH LATER | Cheap way to avoid burning model tokens; Bubble cares about usage. |
| GIT-100 | Webhook options | URL with token (rotatable), HMAC-SHA256 check, filters (max 16), replay/coalesce keys (10-3600 s, default 120), max age, 60/min, 20 queued per task, delivery log with body/headers/rendered prompt; relay holds requests while offline up to 24 h. | ct/scheduledTask.ts; srv/scheduledTasks/webhookRoute.ts, ScheduledTaskService.ts:139-150 | SKIP LATER | |
| GIT-101 | Row actions and templates | Enable toggle, Edit, Deliveries, Run now, Open thread, delete ("This cannot be undone."); empty state offers templates and "How a run works". | ScheduledTasksSettings.tsx | IMPROVE | Toggle, Run now, Delete. No explainer cards. |
| GIT-102 | Agent creates tasks | Agents can create/update tasks; `createdBy` recorded. | ct `ScheduledTaskUpsertInput` descriptions | MATCH | Say "do this every morning" in chat. |

#### J. Triage

| ID | Feature | Exact behaviour | Source | Verdict | Why |
|---|---|---|---|---|---|
| GIT-103 | Triage is self-support, not issue triage | Palette "Triage an issue" (or `npx t3 triage`) opens a no-project thread with a playbook: diagnose T3 Code itself from logs, SQLite and a shallow clone of the installed tag, check upstream issues, draft a GitHub issue; asks before any fix or post. Hero: "What went wrong?". | srv/triage/TriageService.ts; triagePrompt.ts; web/components/chat/TriageDraftHero.tsx; web/components/CommandPalette.tsx:1672-1680 | MATCH LATER | Brilliant, cheap debugging for a product its owner builds daily: "Something broke" starts an agent with Bubble's logs. |

#### K. Accounts and credentials

| ID | Feature | Exact behaviour | Source | Verdict | Why |
|---|---|---|---|---|---|
| GIT-104 | Credential order | Per host: saved token in settings, GitHub App device sign-in (only if a client id is configured), `GH_TOKEN`/`GH_ENTERPRISE_TOKEN`, then `gh` CLI (2.81.0+). Token from gh cached 5 min (missing 10 s); max 4 concurrent `gh` processes. | packages/source-control-github/src/server/GitHubCredentials.ts:28-55; GitHubAppSignIn.ts; docs source-control | IMPROVE | Bubble: "Sign in with GitHub" device code, token in the hub vault. Do not depend on `gh` on the node. |
| GIT-105 | Storage | Secrets in files under a secrets dir: dir 0700, files 0600, written via temp file. Settings values may instead reference an external secret provider. Not encrypted at rest. | srv/auth/ServerSecretStore.ts:175,232-273; srv/sourceControl/sourceControlHostSecrets.ts | IMPROVE | Bubble already has an encrypted vault. |
| GIT-106 | Agents get the chosen account | `GH_TOKEN` injected into agent env only when a login was explicitly chosen and only for github.com/GHE.com; never a saved or env token. | gitHubAgentEnvironment.ts | MATCH | Good least-privilege rule: agents get a scoped token deliberately. |
| GIT-107 | Git transport separate | Clone/fetch/push use git's own SSH/HTTPS credentials; background fetches never prompt (askpass cleared). Errors: "Git could not authenticate with the remote. Check Git credentials or SSH access on the server, then retry." | GitVcsDriverCore.ts:1037-1048; docs troubleshooting | IMPROVE | Two credential systems confuse; Bubble should supply both from one sign-in. |
| GIT-108 | Several accounts, 9 hosts | Per owner/repo login choice; GitLab, Forgejo, Gitea, Bitbucket x2, Azure, GitCafe, Origin, TanStack. | docs source-control | SKIP | GitHub only. |
| GIT-109 | Actionable auth errors | Name the credential used and how to change it: "T3 Code used the gh account X for github.com. If another account can see it, pick that account in Settings → Source control & issues." | GitHubCredentials.ts `credentialAccessHint` | MATCH | |
| GIT-110 | Status polling | Local status pushed by subscription; remote fetch every 30 s by default, idle backoff to 5 min, failure backoff 30 s to 15 min; menu open forces a refresh. | ct/settings.ts:1234; srv/vcs/VcsStatusBroadcaster.ts:46-49,1045-1070 | MATCH | Copy the backoff. |

### Screens and layout

**Thread details card (home of the Git button)**
- Rows top to bottom: environment, checkout/worktree, open in editor, scripts, branch and PR, Git actions (hidden by default), repositories, changes (threadDetailsItems.ts). Right-click toggles rows.
- Git row: full-width split group, `rounded-lg`, primary `h-8`, `px-2.5 gap-2.5`, 13 px medium; chevron half `w-8` full height; the 1 px x 16 px divider is transparent until hover or menu open (threadDetailsPanelStyles.ts:18,45-49). Menu width = anchor width, aligned end.
- Progress variant grows to two lines: spinner | label | elapsed on row 1 (18 px), hook output row 2 at 11 px muted, truncated with tooltip.

**Commit dialog**: standard dialog; summary box `rounded-xl p-3 text-sm` with Folder/Branch grid, file list `h-44` scroll area in mono with start-truncated paths, totals right-aligned, textarea below; footer right-aligned Cancel / Commit on new branch / Commit.

**Default-branch dialog**: `max-w-xl`; Abort pinned left on wide screens, two actions right; buttons stack full width when narrow.

**Publish wizard**: 2-column host cards and visibility cards; Advanced disclosure with 2 columns from `sm`.

**Layout approval**: `max-w-2xl` alert dialog; each command in a mono `pre`, `max-h-48` scroll.

**Worktree setup card**: inline in the timeline, stage rows like work-log rows, indented `ml-8` details grid (Project, Branch, Base, Path, Setup).

**Pull requests page**: header (involvement, state, host, sort, filters, saved views, search that expands from an icon to `w-56`, refresh), scrolling grouped list (container `@container/pr-list`; rows restack below `@md`), right panel with PR tabs, default width = half window, persisted `t3code:pull-request-panel-width`, maximizable.

**PR detail**: header grid (title, `head → base`, meta line, primary control, checks, checkout); labels on header buttons collapse to icons below container widths 35rem (Check out) and 30rem (Resolve conflicts, auto-merge); header condenses on scroll; tab strip; tab body.

**Review guide tab**: numbered stop rail plus excerpts with line-anchored notes (PullRequest guide/ components).

**Issues page**: same two-pane shape as PRs.

**Workflows page**: breadcrumb "Workflows", server filter, Runs/Questions views, queue list + picked run/question side by side, "Back to the list" when narrow.

**Scheduled tasks**: settings page list; empty state with template cards and three "How a run works" cards; form with destination, workspace, model, schedule, webhook sections; deliveries dialog.

### Interactions

**Primary button state machine** (`resolveQuickAction`, evaluated in this order; "PR" becomes "MR"/"change request" per host)

| State | Label | Effect |
|---|---|---|
| action running | Commit (disabled) "Git action in progress." | none |
| no status | Commit (disabled) "Git status is unavailable." | none |
| detached HEAD | Commit (disabled) "Create and checkout a ref before pushing or opening a pull request." | none |
| dirty, behind or no remote | Commit | commit |
| dirty, open PR or default branch | Commit & push | commit_push |
| dirty otherwise | Commit, push & PR | commit_push_pr |
| clean, no upstream, no remote | Publish repository | wizard |
| clean, no upstream, not ahead, open PR | Commit (disabled) "Branch is up to date. No action needed." | none |
| clean, no upstream, not ahead | Push (disabled) "No local commits to push." | none |
| clean, no upstream, ahead, PR or default | Push | push |
| clean, no upstream, ahead | Push & create PR | create_pr |
| diverged | Sync ref (disabled) "Branch has diverged from upstream. Rebase/merge first." | none |
| behind | Pull | pull --ff-only |
| ahead, no remote | Publish repository | wizard |
| ahead, PR or default | Push | push |
| ahead | Push & create PR | create_pr |
| clean, synced, open PR | Commit (disabled) "Branch is up to date. No action needed." | none |
| commits beyond default, not on default | Create PR | create_pr |
| otherwise | Commit (disabled) "Branch is up to date. No action needed." | none |

Icons: commit = GitCommit, push = CloudUpload, pull = CloudDownload, PR = host icon, hint = Info.

**Run an action**: click > (default-branch dialog if needed) > button becomes progress (spinner, phase, timer, hook line, Cancel for push) > 10 s success line or persistent error toast. Status refreshes; the thread's branch follows a newly made branch; a created PR is linked to the thread.

**Commit via menu**: Commit > dialog (restores a failed attempt) > optionally Edit and untick > Commit or "Commit on new branch" (no default-branch question for the latter). Dialog closes at once; progress shows in the button.

**New worktree session**: pick New worktree + base > send > card stages run, temporary branch, agent starts while setup continues > branch renamed when generated > Cancel removes branch and folder; "Work locally" drops the worktree.

**Fix from PR**: failing check "Fix" or "Fix findings in this thread" or "Resolve conflicts" > PR branch checked out in a worktree (or current thread) > composer prefilled > user sends > agent commits; "Commit & push" appears because a PR is open.

**Confirm styles**: arm-in-place (merge, auto-merge, close, revert, approve workflows); dialog (default branch, delete branch, delete worktree, delete task, rotate webhook URL, cancel workflow run). No undo anywhere in this area.

**Keyboard/focus**: publish repository input submits on Enter (IME safe); wizard focuses the input on Next; topbar PR search autofocuses and stays open while focused, Escape clears; menus with >8 repos autofocus the filter; menu open refreshes git status and repo list.

**Optimistic updates**: branch label on switch/create; PR state reported to linked threads right after actions (`ct/pullRequest.ts` report-state input).

### Motion

| Element | Trigger | Property | Duration / easing | Reduced motion | Source |
|---|---|---|---|---|---|
| Hook output and success description lines | text appears | grid-template-rows, opacity | 200 ms ease-out | `motion-reduce:transition-none` | GitActionsControl.tsx:~370,~430 |
| Spinner | action running | rotate | continuous | not determined | GitActionsControl.tsx |
| PR header condense / mini header | scroll | grid rows 200 ms; opacity+translate-y 150 ms in, 100 ms out | ease-out | none | PullRequestDetailPanel.tsx:1981-2090 |
| Header button label width | label changes ("Merge" to "Confirm merge?") | width | 150 ms ease-out | none | AnimatedWidth.tsx |
| Right panel open | toggle | width, margin | user setting, **default 0 ms** (range 0-400) | n/a | ct/settings.ts:178-187,490; PullRequestsPage.tsx:1575-1580 |
| Disclosure chevrons | expand | rotate | Tailwind default | not handled | PullRequestSummaryTab.tsx:376,501 |
| Skeletons ("ghosts") | loading | pulse | `animate-skeleton` | `motion-safe` only | PullRequestGhosts.tsx:78-547 |
| Workflow step ping, check draw, step enter | live run | custom | `animate-step-ping/check-draw/step-in` | `motion-safe` only | WorkflowRunFeed.tsx:758-870 |
| Publish wizard cards | hover/select | colour, border, shadow | Tailwind default | none | GitActionsControl.tsx:~800 |
| Deliberately instant | menus, dialogs content swaps, Git button label changes, panel by default | - | - | - | - |

### Visual details
- Git row: 13 px medium, `text-foreground/80`, icons 16 px lucide line, muted; hover fill black 3.5% / white 8%; progress fill black 3.5% / white 5.5%.
- `text-2xs` = 11 px (index.css:223): PR row meta, hook output, elapsed (tabular-nums).
- Diff colours: `text-diff-addition` / `text-diff-deletion`; success check `text-success`; warning for "Default branch", detached, behind; destructive for errors and "Resolve conflicts" outline.
- Branch names, paths, commands in mono; paths truncate from the start, branches from the middle.
- Radii: rows `rounded-lg`, dialog summary `rounded-xl`, cards `rounded-lg`.
- Provider terminology and icon swap per host ("PR", "MR").
- Custom PR state glyphs (pullRequestIcons.tsx); line-art branch illustration in PR empty states.

### States

| Where | State | Exact copy |
|---|---|---|
| Git row | not a repo | "Initialize Git" / "Initializing..." |
| Git button | no write scope | "This connection cannot change source control." |
| Menu item | clean | "Worktree is clean. Make changes before committing." |
| Menu item | detached | "Detached HEAD: check out a branch before pushing." / "... before creating a pull request." |
| Menu item | behind | "Branch is behind upstream. Pull/rebase before pushing." |
| Menu item | no remote | "Add an \"origin\" remote before pushing." |
| Menu item | not ahead | "No local commits to push." / "No local commits to include in a pull request." |
| Menu notes | | "Detached HEAD: create and check out a branch to enable push and pull request actions." / "Behind upstream. Pull/rebase first." |
| Success | | "Committed <sha>", "Pushed <sha> to <branch>", "Created PR #n", "Opened PR #n", "Done", "Pulled", "Already up to date", "<ref> is already synchronized." |
| Commit | index sync | "Git could not update its index after the commit. Check git status before your next commit." |
| Dialog files | loading / error / empty | spinner / message + "Retry" / "none" |
| Changes row | loading | two skeleton pills, sr "Loading totals" |
| Publish | pending / failed | "Publishing repository to GitHub..." / "Publish failed" + detail |
| Publish provider | unavailable | "Provider status unavailable. Open Settings -> Source control & issues and rescan." |
| PR list | loading | "Loading pull requests…" skeleton rows |
| PR list | no projects | "No projects in this workspace" / "Add a project, and the pull requests from its repository appear here." + Add project |
| PR list | empty / filtered | "No pull requests" / "Nothing under these filters" + "Widen the state, involvement or project filter to see more." |
| PR list | search | "Searching every host for “q”", "Nothing matches “q”", "Could not finish searching for “q”" + Clear search, Check again |
| PR list | old server / error | "Update your T3 Code servers to browse pull requests." / "Could not load pull requests" + Open settings |
| PR detail | | "No checks reported.", "No comments yet.", "_No description provided._", "Check details are out of date.", "Comments unavailable" |
| PR code | | "Couldn't load this diff.", "Diff too large to display.", "No text diff for this file.", "Some of this diff was not shown" |
| Linked items | | "No linked pull requests", "Waiting for host state", "Linked items unavailable" |
| Guide | | "No review guide yet", "An agent is reading the change. A large one takes a few minutes. You can leave; you will be told when it is ready.", "Could not write a review guide" |
| Issues | | "Loading issues", "No issues under these filters.", "Every project is hidden", "Add a project whose remote is on a supported tracker." |
| Auth | | "No GitHub credential for github.com: set GH_TOKEN, or install the GitHub CLI and run `gh auth login --hostname github.com`." / "GitHub host X is turned off in Settings → Source control & issues." |
| Scheduled | empty | "No scheduled tasks yet" / "A task runs a prompt on a schedule, in a project checkout or a new worktree, and shows up in the sidebar as a thread when it runs." |
| Scheduled | row | "Never run", "Succeeded", "Paused", "Listening", "Not scheduled" |
| Scheduled | offline | "Environment disconnected" / "Reconnect X to view its scheduled tasks." |
| Scheduled | invalid | "Add a title, prompt, project, and model.", "Enter an interval of at least one minute.", "Pick a date and time.", "That time does not exist in your time zone." |
| Workflows | | "Workflows are off", "No environment connected", "No workflow runs yet", "Nothing waits on you.", "Has not run yet." |
| Repositories | | "Loading repositories...", "Not a Git repository", "This thread has no repository worktrees yet.", "No repositories match" |

### Keyboard
- `mod+shift+x` workspace selector, `mod+d` diff panel, `mod+shift+c` copy thread/PR reference, `mod+shift+k` copy PR number (packages/shared/src/keybindings.ts:86,155,158,168).
- No default shortcut for commit, push, create PR or merge (none found in keybindings.ts).
- Project scripts bindable as `script.<id>.run` (docs t3-json).
- Workflow inbox: J/K, number then Enter, L, R, Esc (WorkflowInbox.tsx:725-850).
- PR list: Shift for speed actions, Esc cancels drag.
- Arm-to-confirm: Escape disarms.

Bubble: add one shortcut that runs the primary Git action, and palette entries "Commit", "Open PR", "Merge".

### How it is built
- **Client logic is pure functions**: `resolveQuickAction`, `buildMenuItems`, `getMenuActionDisabledReason`, `resolvePullRequestPrimaryControl` take status, return a label+action. Copy this shape and test it as a table.
- **One stacked action** on the server (`runStackedAction`, GitManager.ts:5044-5310): `{action, commitMessage?, featureBranch?, filePaths?, expectedBranch?, threadId?}`; emits `action_started{phases}`, `phase_started`, `hook_*`, `action_finished{result}`, `action_failed{phase, createdBranch?}` over a stream. Client keeps one action state per (environment, cwd) so the button survives navigation.
- **Status** is a subscription per cwd (local + remote parts merged), cached and shared by every control; full file list fetched only while the commit dialog is open.
- **Git is shelled out** through one driver with per-command timeouts (default 30 s, fetch 5 min, checkout and push none), output byte caps (status 1 MB, patches 49-120 KB) and fixed, scrubbed error copy so stderr (which can carry credentials) is never shown raw.
- **Worktree setup** is a server-held snapshot with sequence numbers streamed to any client (`ct/worktreeSetup.ts`).
- **PR data**: server-side provider interface per host, caches with TTL and stale-on-error, in-memory last-good; React side keeps mounted tabs and prefetches on hover.
- **Drafts** (review comments, failed commit) survive navigation.
- **Text generation** goes through one service with JSON schema output and char caps per section.

### Weak spots (what Bubble should do differently)
1. The commit/PR button is hidden by default behind a card right-click. Show it whenever there is work.
2. One click stages everything (`git add -A`) and pushes with no look. Show "7 files, +210 -14" on the button's hover or a one-line confirm, and flag suspicious untracked files.
3. After "Created PR" there is no link, and with an open PR and a clean tree the primary button says a disabled "Commit". Use "View PR" / "Merge" as the resting state.
4. Disabled grey "Commit" with a hover explanation appears in many states; hide the button instead.
5. No `.env` handling, no port separation, no built-in setup detection: the first worktree of a real app fails until the user writes a script.
6. Cleanup is off by default, so worktrees with node_modules pile up.
7. Switching branches in a shared checkout can only fail and explain; no "carry my changes to a new worktree".
8. Two automation systems (scheduled tasks and workflows) with overlapping triggers and webhooks, both tucked away.
9. PR client re-implements GitHub (reactions, labels, reviewers, stacks, saved views): large surface, little value for a solo builder directing agents.
10. Handoffs stop at "read it over, then send": an extra click each time.
11. No undo: merge, branch delete and worktree delete rely only on confirms.
12. Credentials: two systems (API token and git transport), plaintext files, dependence on `gh`.
13. Nine hosts multiply the copy ("PR/MR/change request") and failure paths.

**Smallest faithful Bubble v1** (IDs): 01, 03, 04 (improved), 07, 09-11, 13, 14, 16 (with link), 19-22, 25, 26, 27-28, 30-33, 37-38, 41-42, 44-46, 50-51 (automatic), 58, 63-66, 70-71, 82-83, 104 (device sign-in + vault), 110.

### Not determined
- Visual appearance was read from code only; nothing was run (no screenshots, real sizes of dialogs and PR header unverified).
- Exact width/height of `Dialog`, `WizardPopup` and `Menu` primitives (owned by the design-system area).
- Skeleton and spinner animation timings.
- Whether mobile or the CLI offers a commit path when the web Git row is hidden beyond mobile "Git controls" (mobile not read).
- Full PR creation path over the GitHub API (GitHubPullRequestApi.ts) and GraphQL usage/rate-limit policy were not read.
- The workflow engine's persistence and replay internals (WorkflowStore/Engine) were only skimmed; scheduled-task dispatch and webhook coalescing likewise.
- Server-side default of auto-pull for the default branch (`defaultAutoPull`) behaviour was not traced.
- Jira/Linear token storage specifics.

---

## Terminal, project actions, preview, devices, command palette, shortcuts

T3 Code puts a real terminal, a one-click "run my project" button, and a live browser next to each chat thread, and lets the agent drive the same browser the person sees.
It works because everything is tied to the thread: terminals start in the thread's worktree, dev servers they (or the agent) start are detected and listed, and anything you see can be sent back to the agent (terminal selection, picked element, screenshot, annotation).
One command palette (mod+K) and one rebindable keybinding file cover the whole app, with `when` conditions so the same chord means different things in a terminal, a browser or the chat.
The parts a daily user touches are strong. The heavy parts are the device simulator stack, the two browser runtimes (local webview and streamed headless Chromium) and the keybinding rule editor.

All paths below are relative to the T3 Code clone, tag v0.1.18. Abbreviations: `W/` = `apps/web/src/`, `S/` = `apps/server/src/`, `D/` = `apps/desktop/src/`, `C/` = `packages/contracts/src/`.

### Feature inventory

#### Terminal

| ID | Feature | Exact behaviour | Source (path:line) | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| TERM-01 | Bottom drawer | Per-thread drawer under the chat column. Toggle mod+J or header button. Default height 280px, min 180, max 75% of window and never so tall the composer hits the header. Drag top edge; height saved once on pointer-up. | W/components/ThreadTerminalDrawer.tsx:122, 2002; W/types.ts:37 | MATCH | The core layout. Cheap and expected. |
| TERM-02 | Right-panel terminal | The same component can be a tab in the right panel (`mode="panel"`, no resize handle). Open from "Open a surface" with T. | W/components/PersistentThreadTerminals.tsx:275; W/components/RightPanelTabs.tsx:406 | LATER | Two homes for one thing doubles focus and shortcut rules. Ship the drawer only. |
| TERM-03 | Open reuses a server shell first | Opening an empty drawer adopts an existing server terminal (a setup script's) before creating `term-1`. | W/components/chat/useChatTerminalActions.ts:148 | MATCH | You see the setup output instead of a blank shell. |
| TERM-04 | New terminal | mod+N in a terminal or "+" button. Label "Terminal N" (lowest free number), replaced by the running program's name while one runs. | packages/shared/src/terminalLabels.ts; S/terminal/Manager.ts:467 | MATCH | Auto naming with no rename UI is right. |
| TERM-05 | Splits | Side by side (mod+D) or stacked (mod+Shift+D), max 4 per group, equal fixed sizes, one direction per group, no nesting, no drag between panes. | W/types.ts:39; W/components/ThreadTerminalDrawer.tsx:1568 | IMPROVE | Allow dragging the divider; 2 panes max is enough for v1. |
| TERM-06 | Terminal list sidebar | Appears only with 2+ terminals: 144px column on the right, groups headed "Single" / "Side by side" / "Stacked" with counts; each row has an icon that turns into close on hover. | W/components/ThreadTerminalDrawer.tsx:1654, 2229 | IMPROVE | A thin tab strip reads better than group headers. Drop the words and counts. |
| TERM-07 | Floating toolbar | With one terminal: split H, split V, new, close (trash), hide (X), floating top-right over the text. Tooltips carry the live shortcut. | W/components/ThreadTerminalDrawer.tsx:1514 | IMPROVE | Covers output and is 5 buttons. Use a 1-row header with new and hide; put the rest in a context menu. |
| TERM-08 | Close confirm | `Close terminal "X"?` / `This stops the running process and clears its history.` Setting `confirmTerminalClose` default true. Several at once get one dialog listing names. | W/lib/terminalCloseConfirm.ts:14; C/settings.ts:542 | IMPROVE | Only confirm when a foreground process is running; close an idle shell instantly. |
| TERM-09 | Shell exit closes the pane | On exit the client prints `[terminal] Process exited`, then immediately closes the pane and deletes its history. Also happens when reattaching to an already-exited session. | W/components/ThreadTerminalDrawer.tsx:493, 723-745; W/components/terminal/useThreadTerminalActions.ts:119 | IMPROVE | A crash or `exit 1` loses the output you need. Keep the pane, show exit code, Restart / Close. |
| TERM-10 | Failed close fallback | If the close RPC fails, the client types `exit\n` into the shell. Closing ids are held so a new terminal cannot take the same id mid-close. | W/components/terminal/useThreadTerminalActions.ts:119; W/components/terminal/closingTerminals.ts | MATCH | Small robustness detail; the id hold prevents a real race. |
| TERM-11 | Server-side sessions | PTYs live in the server. Close the browser, reload, or switch device and reattach to the same process. Client asks only for output after its last sequence number. | C/terminal.ts:250-283; S/terminal/Manager.ts:4272 | MATCH | Non-negotiable for a hub/daemon design: the node owns the PTY. |
| TERM-12 | Scrollback persistence | History written per terminal to a log file, debounced 250ms. Server keeps 5,000 lines and 8 MiB. Clients get at most 512 KiB on attach. | S/terminal/Manager.ts:117-123; C/terminal.ts:6 | MATCH | Good limits. Docs state only the server numbers; the 512 KiB client cap is what you actually see. |
| TERM-13 | Survives server restart (text only) | A client attaching after restart gets a new shell with the old scrollback; terminal modes (alt screen, mouse tracking, bracketed paste) are reset first. Running processes are gone (inferred: PTYs are server children). | S/terminal/Manager.ts:1452, 4074 | MATCH | Restoring text without a broken terminal state is the nice part. |
| TERM-14 | Hidden drawers stay mounted | Up to 10 recently used threads keep their terminal surface mounted, so switching back is instant. | W/components/ChatView.logic.ts:129 | MATCH | Cheap way to make thread switching feel instant. |
| TERM-15 | Output backpressure | Output within 10ms coalesced; client ACK window starts 64 KiB and grows to 1 MiB (max 60ms of link queue); over 8 MiB queued the server drops the stream and resyncs with a snapshot. | S/terminal/OutputProtocol.ts:14-22, 217-220, 279 | MATCH | `yes` or a noisy build must not freeze the hub or UI. Copy the resync idea. |
| TERM-16 | Shared size across viewers | PTY grid is the minimum cols and rows over all attached viewers; every viewer draws that grid. Open default 120x30. | S/terminal/Manager.ts:2785; S/terminal/Manager.ts:142; packages/terminal-ghostty/src/surface.ts:1151 | MATCH | Needed once iPhone and desktop both watch one shell. |
| TERM-17 | Renderer | libghostty-vt compiled to WASM plus a Canvas 2D renderer (own package). One WASM instance per terminal so closing frees memory. Client scrollback cap 10 MB. Bundled symbols Nerd Font loaded lazily. | packages/terminal-ghostty/src/README.md; core.ts:9 | SKIP | A large custom renderer. Use xterm.js (or Ghostty web) off the shelf; do not maintain a VT surface. |
| TERM-18 | Theme follows app | Background/foreground from `--terminal-*` CSS vars, 16-colour palette per light/dark; live re-theme via a MutationObserver on the root class. | W/components/ThreadTerminalDrawer.tsx:271, 368 | MATCH | Use neutral greys for dark, not their blue-black fallback. |
| TERM-19 | Fonts | SF Mono, Menlo, Consolas then Nerd Font fallbacks; 12px default, 6-32 range; user override; proportional fonts rejected. Cursor blink 500ms, off under reduced motion. | packages/terminal-ghostty/src/surface.ts:32-47, 145 | MATCH | Nerd Font glyph fallback saves a common complaint. |
| TERM-20 | Links | URLs, `file://`, OSC 8 and paths with `:line:col` are detected across wrapped lines. A plain single click activates (Shift+click selects). Paths are stat-checked before being clickable, then open in the preferred editor. URLs open in the in-app browser or system browser per setting; mod+click forces the system browser. | packages/terminal-ghostty/src/links.ts:68; surface.ts:1849; W/components/ThreadTerminalDrawer.tsx:1239 | IMPROVE | Keep path checking. Require mod+click so selecting text never opens things. |
| TERM-21 | Find in terminal | Cmd+F (mac) / Ctrl+Shift+F. Searches scrollback and screen, starts at newest match, Enter / Shift+Enter step, count "n of m", Esc closes and returns focus. | W/components/ThreadTerminalDrawer.tsx:1402-1475 | MATCH | Daily use on build logs. |
| TERM-22 | Selection to chat | Right-click a selection, "Add to chat". Inserts an inline chip `Terminal 1 lines 12-18` at the cursor; chip popover shows the captured text. Line numbers are taken at click time and only if the same text is still selected. Context menu is the only path. | W/components/ThreadTerminalDrawer.tsx:458, 921; W/lib/terminalContext.ts:58; W/components/chat/TerminalContextInlineChip.tsx:17 | IMPROVE | Best feature here, hidden. Show a small "Add to chat" button on selection and give it a shortcut. |
| TERM-23 | Context menu | Add to chat, Copy, Paste, Select all, Jump to latest (disabled items when no selection / read-only). Native menu on desktop. | W/components/ThreadTerminalDrawer.tsx:458 | MATCH | Short and complete. |
| TERM-24 | Copy / paste keys | mac Cmd+C/V; Windows Ctrl+C copies when there is a selection else sends SIGINT; Linux Ctrl+Shift+C/V. Select all Cmd+A / Ctrl+Shift+A. Linux middle-click pastes the selection. | surface.ts:1413-1525 | MATCH | Platform conventions, no surprises. |
| TERM-25 | Safe large paste | Writes capped at 65,536 UTF-16 units and chunked in order with start/continue/end framing; Ctrl+C/D cancels queued input; a paste into a replaced process is rejected (`expectedPid`) with `Terminal paste interrupted. Paste again when the terminal is ready.` | C/terminal.ts:288-333; W/components/terminal/terminalInputWriter.ts | MATCH | Pasting into a restarted shell is a real danger. |
| TERM-26 | Editing chords | Mac Option+Left/Right = word, Cmd+Left/Right = line start/end, Cmd+Backspace = delete to line start, Cmd+K or Ctrl+L = clear. Not sent when a full-screen app is active (navigation). | W/keybindings.ts:624-745; ThreadTerminalDrawer.tsx `terminalPromptNavigationData` | MATCH | Mac users expect these. |
| TERM-27 | Scroll keys | Shift+PageUp/Down page; mod+Shift+Home/End top/bottom; wheel on alt screen sends arrow keys. | surface.ts:1424-1445, 2259 | MATCH | Standard. |
| TERM-28 | Running indicator | Server polls the process table (1s, backing off when quiet) for child processes; thread row shows a pulsing teal terminal icon `N terminal process(es) running. Open terminal`; click opens it. | S/terminal/Manager.ts:1046, 124-138; W/components/ThreadStatusIndicators.tsx:1120 | MATCH | Tells you a dev server is alive without opening anything. Skip the pulse; a steady dot is enough. |
| TERM-29 | Settle cleanup | When a thread settles: terminals flagged `stopOnSettle` are closed, then idle shells are closed. A busy terminal keeps the thread from settling. | S/terminal/Manager.ts:5129, 5146 | MATCH | Maps to "task done, free the VM". |
| TERM-30 | Shell choice and env | `T3CODE_TERMINAL_SHELL`, else `$SHELL`, with zsh/bash/sh fallbacks; login shell on macOS; pwsh first on Windows. Strips `T3CODE_*`, `VITE_*`, `PORT`, tmux/screen/Zellij vars; sets `TERM_PROGRAM=t3code`, `COLORTERM=truecolor`, `T3CODE_THREAD_ID`, `T3CODE_PROJECT_ROOT`, `T3CODE_WORKTREE_PATH`, a UTF-8 `LC_CTYPE` on mac. | S/terminal/Manager.ts:146, 797, 890, 2058; packages/shared/src/projectScripts.ts:42 | MATCH | The env hygiene list is worth copying exactly. |
| TERM-31 | `BROWSER` capture | On Linux hosts only, `gh auth login` or `--open` opens a tab in the thread's browser (script at `<state>/bin/t3-browser`). A user-set `BROWSER` wins. | S/terminal/browserCommand.ts:17 | MATCH | Bubble's agent VMs are Linux; sign-in links appear where you can see them. |
| TERM-32 | Who can open one | Open/attach/write/resize/clear/close need the `terminal:operate` scope; observe needs `terminal:read`. The drawer renders read-only without operate. MCP clients below full access never get it. | S/auth/RpcAuthorization.ts:245-252 | MATCH | Bubble: terminals only in agent VMs, behind a per-client permission. Never the person's own computer. |
| TERM-33 | Run a chat code block | A code block's run action opens or reuses an idle drawer terminal and types the command (kept in shell history). | W/components/chat/useChatTerminalActions.ts:323 | MATCH | One click from answer to execution. |
| TERM-34 | Retention cap for dead sessions | Only 128 exited/errored sessions kept in memory; oldest evicted. | S/terminal/Manager.ts:140, 3308 | MATCH | Bounded memory. |

#### Project actions (run buttons and setup scripts)

| ID | Feature | Exact behaviour | Source | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| TERM-35 | Run button | Split button in the thread details panel: main half runs the last-run action (else first non-setup one), chevron lists all with icon, shortcut, and a gear on hover to edit. Narrow widths show icon only. With none: "+ Add action". | W/components/ProjectScriptsControl.tsx:81-330; W/projectScripts.ts:124 | MATCH | The most valuable daily button. Put it in the task header. |
| TERM-36 | Action fields | Name, icon (play, test, lint, configure, build, debug), shortcut recorder, command, preview URL, and 5 switches (run on worktree create; wait before agent starts; run on settle; stop on settle; auto-open preview). Errors `Name is required.` / `Command is required.` | W/components/projectScriptEditor.tsx:55, 336-650 | IMPROVE | Keep name + command + preview URL + "run on new worktree". Hide the rest under one "More". |
| TERM-37 | Repo file `t3.json` | Up to 50 scripts checked into the repo. Not auto-run: they appear under "From t3.json" with an import arrow; duplicates (same command or name) hidden. Precedence: project override, environment, t3.json, default. | C/t3ProjectFile.ts:14, 144; W/components/ProjectScriptsControl.tsx:117 | MATCH | Explicit import before running a repo's commands is the right safety line. |
| TERM-38 | Terminal reuse | Runs in an idle drawer terminal (active one first); never a right-panel or setup shell; `stopOnSettle` or busy gets a new one. Command typed with a leading space to stay out of history. | W/lib/projectScriptTerminal.ts:8; packages/shared/src/projectScripts.ts:71 | MATCH | Avoids a pile of tabs. |
| TERM-39 | Auto-open preview | With `autoOpenPreview`, the browser panel opens at `previewUrl` right after the command is written (not waiting for the port). | W/components/chat/useChatTerminalActions.ts:299 | IMPROVE | Open when the port starts serving (the scanner already knows), not before. |
| TERM-40 | Setup script on new worktree | First script with `runOnWorktreeCreate` runs in `setup-<id>`; default async (agent starts at once), `async:false` blocks. Completion found by a random sentinel wrapper per shell; exit 0 closes the idle terminal, failure leaves it open. Skipped for agent-created worktrees below full access. | S/project/ProjectSetupScriptRunner.ts:146, 243, 487, 538, 715 | MATCH | Bubble already has per-task worktrees; this is the missing step. Simplify: run it as a plain subprocess with an exit code instead of the sentinel hack. |
| TERM-41 | Settle script | First `runOnSettle` script runs in a fresh `settle-<id>-xxxxxxxx` terminal, worktrees only, one at a time server-wide. | S/project/ProjectSetupScriptRunner.ts:545; docs/user/t3-json.md | LATER | Useful for cleanup; not v1. |
| TERM-42 | Setup progress in chat | A small "setup still running" chip in the timeline with a popover and "open terminal". | W/components/chat/TimelineWorkGroupRows.tsx:452 | MATCH | Explains why the first build fails early. |
| TERM-43 | Startup prompt handling | Waits for the shell's line editor (bracketed paste on) or 3s of quiet before typing, so an rc-file prompt (fnm, nvm) does not eat the command. | S/project/ProjectSetupScriptRunner.ts:173, 415-465 | IMPROVE | Avoid the whole class: run scripts non-interactively. |
| TERM-44 | Script shortcuts | Command id `script.<id>.run`; set in the action editor; shortcuts are environment-wide by id. | W/projectScripts.ts; W/components/projectScriptEditor.tsx:336 | LATER | Nice for "run dev" on a chord. |
| TERM-45 | Scripts missing from palette | docs/user/t3-json.md says actions run from the command palette. The palette code has no project-script rows. Code wins. | W/components/CommandPalette.tsx:1614-2238 | IMPROVE | Bubble: put every run action in the palette. |

#### Dev servers and in-app browser

| ID | Feature | Exact behaviour | Source | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| TERM-46 | Dev server detection | Every 3s while a client is watching: list listening TCP ports (lsof / `/proc` / Windows), attribute to thread terminals (process tree) or agents (`T3CODE_THREAD_ID` inherited by every child), keep those answering `text/html` within 1s. Configured preview URLs are probed too. | S/preview/PortScanner.ts:101, 121, 167, 1172 | MATCH | No regex on log output. The env-var tag survives the launching shell exiting. |
| TERM-47 | "Servers" list | In thread details, only while something runs: `localhost:5173`, `Terminal` or `Agent` · process name. Click opens in panel; mod/middle-click opens system browser; hover shows Stop and Forward-port; 4 shown, "Show N more". | W/components/chat/ThreadServersPanel.tsx:47, 115-175 | MATCH | Exactly what a user needs. Forward-port can wait. |
| TERM-48 | Stop a server | Signals the server's process group (3s grace). Refuses if the group is shared with the app, an agent or a terminal shell, with a plain-English reason. | S/preview/PortScanner.ts:176; C/preview.ts:360-377 | MATCH | Kill a stuck dev server without hunting PIDs. |
| TERM-49 | Open a browser | Right panel, "Open a surface" then B; or Servers list; or a link; or the agent. Several tabs, each with its own profile. | W/components/RightPanelTabs.tsx:400; W/components/preview/addBrowserSurface.ts | MATCH | |
| TERM-50 | Toolbar | Back, Forward, Refresh/Stop, URL field, Annotate, Screenshot (Shift-click records), Float over chat, More. "Open in system browser" appears inside the URL field on hover. Focus selects the URL; Esc restores; Enter navigates or searches. | W/components/preview/PreviewChromeRow.tsx:57 | IMPROVE | Keep back, reload, URL, annotate. Move screenshot, float and the rest into the menu. |
| TERM-51 | Search from address bar | Non-URL text searches; engines DuckDuckGo (default), Google, Bing, Brave, Kagi, Ecosia, custom. | C/settings.ts:347-357 | SKIP | One engine setting at most; this is a preview pane. |
| TERM-52 | Loading bar | 2px primary line under the toolbar eases to 90% over 5.3s, then snaps full and fades. | W/index.css:2768-2800 | MATCH | Motion that means something. |
| TERM-53 | More menu | Find on page, Hard reload, Toggle DevTools, separate window, move tab between this computer and the environment, Show/Hide device toolbar, Appearance (system/light/dark), Zoom (-, %, +, reset), Profile label, Clear cookies, Clear cache. | W/components/preview/PreviewMoreMenu.tsx:81 | MATCH | Right set. Drop separate window and profiles for v1. |
| TERM-54 | Empty state | `No preview yet` / `Type a URL above, or run a dev script. Local servers this thread starts will show up here automatically.` Otherwise "Recently used" (up to 8, removable) and "Local servers" rows. | W/components/preview/PreviewEmptyState.tsx:24 | MATCH | Servers one click away is ideal. Drop the helper sentences. |
| TERM-55 | Unreachable page | `This site can't be reached` / `host: Connection refused.` Details checklist; buttons Details, "Open in X's browser", Reload. Downloads show `This file can't be shown here` with Open in browser / Download. | W/components/preview/PreviewUnreachable.tsx:16, 59; previewConstants.ts:5 | IMPROVE | Also auto-reload when the scanner sees the port come up. |
| TERM-56 | Zoom | 17 steps 25% to 500%, default 100%; "125%" pill top-right for 1.5s after a change. | C/preview.ts:127-134; W/components/preview/ZoomIndicator.tsx:5 | MATCH | |
| TERM-57 | Find on page | mod+F in a desktop tab; not available for streamed tabs: `Find on page isn't available for this page`. | W/components/preview/PreviewView.tsx:467; PreviewFindBar.tsx | LATER | |
| TERM-58 | Responsive device toolbar | 38px bar: "Dimensions", preset select (Responsive + 17 phones/tablets), width x height inputs (240-3840, area up to 3840x2160), lock ratio, rotate, close. Drag handles on left, right, bottom and two corners; arrow keys resize too. Default is "fill". | W/browser/BrowserDeviceToolbar.tsx:47; W/browser/BrowserViewportResizeHandles.tsx:101; C/preview.ts:41-43; packages/shared/src/previewViewport.ts | IMPROVE | Offer Fill, Phone, Tablet, Desktop plus drag. Seventeen presets is noise. |
| TERM-59 | Element picker / annotate | Desktop tabs only. Page gets a floating toolbar Select (V), Region (R), Draw (D), Erase (E). Pick one or many elements, drag regions, draw freehand; a 360px editor asks `Describe the change…`; Enter = Attach, Cmd/Ctrl+Enter = attach and send, Esc cancels. | D/preview/PickPreload.ts:680, 1407, 1905; D/preview/AnnotationKeyboard.ts:12 | MATCH | The reason to have an in-app browser. Must also work on the streamed tab (Bubble's agent VM). |
| TERM-60 | What reaches the agent | Per element: page URL and title, tag, selector, HTML (max 8,000 chars), React component name, source file:line:column, computed styles (max 8,000); plus comment, region/stroke counts, style changes (max 200), up to 50 elements, and a cropped PNG as an image attachment. | C/composerContext.ts:43-53, 134-190; W/components/preview/PreviewView.tsx:842 | MATCH | Source location + screenshot is what makes "make this smaller" work. |
| TERM-61 | Live style tweaking | Expanded editor edits font, size, weight, line height, colours, opacity, border, width/height (ratio lock) on the live page; changes are sent as a list. | D/preview/PickPreload.ts:1160-1400 | SKIP | A mini design tool. The sentence plus screenshot is enough. |
| TERM-62 | Voice comment | Dictate into the annotation comment using the composer dictation shortcut. | W/components/preview/PreviewAnnotationSpeech.tsx | LATER | |
| TERM-63 | Screenshot | Camera saves a PNG, toast `Screenshot saved` with Attach to chat, Copy path, Reveal in Finder. Too-large files are attached by local path. Desktop tabs only. | W/components/preview/PreviewView.tsx:648-800 | IMPROVE | Put it straight into the composer; no toast step. Make it work on streamed tabs. |
| TERM-64 | Screen recording | Shift-click camera; red dot; 30 or 60 fps; optional key and mouse press overlays. | C/preview.ts:244-247; W/browser/browserRecording.ts | SKIP | Heavy (compositor, encoder). |
| TERM-65 | Agent browser tools | `preview_status, open, dialog, navigate, resize, set_appearance, snapshot, act, evaluate, wait_for, recording_start, recording_stop`. Snapshot returns accessibility tree with `aria-ref` ids, screenshot optional. | S/mcp/toolkits/preview/tools.ts:62-250 | MATCH | Agent and person share one tab. Trim to about 6 tools. |
| TERM-66 | Agent cursor | Pointer glyph moves to where the agent acts with a ping on click; dims after 700ms. | W/components/preview/AgentBrowserCursor.tsx:10 | MATCH | Shows what the agent is doing; motion carries meaning. |
| TERM-67 | Who has control | Streamed tab: status line `Agent has control` / `You have control` / `Another viewer has control` / `Watching` and a Take control / Release control button; agent calls fail while a person holds it. Desktop tab: any human input marks it human-controlled for 750ms. | packages/client-runtime/src/preview/serverBrowserStream.ts:39-48; S/preview/SessionControl.ts:26; D/preview/Manager.ts:1546 | IMPROVE | One rule everywhere: touching the page takes control, a single "Give back" button returns it. |
| TERM-68 | Floating preview | Agent-opened tabs float over chat (default on): default box 320x320, min 240x150, 12px edge gap and radius, drag and resize, hover pill with open-in-panel, window, close. Survives closing the panel. | W/components/preview/previewMiniPlayerLayout.ts:13-18; ThreadPreviewMiniPlayer.tsx:545-590; agentOpenedPreviews.ts:48 | IMPROVE | Default off. A floating window over chat is clutter; show a small thumbnail chip instead. |
| TERM-69 | Two runtimes | Desktop + local env: native webview. Web, phone or remote env: headless Chromium on the host (about 120 MB download), streamed as frames (quality 70, default 1280x800, up to 6 in flight). Desktop can load a remote env's localhost through a TCP-over-WebSocket tunnel needing `terminal:operate`. | W/browser/previewRuntime.ts:30; S/preview/ServerBrowserStream.ts:34, 120-122; PreviewFrameWindow.ts:1; PreviewTunnel.ts:172 | IMPROVE | Bubble should build one: the streamed browser in the agent VM, on all three clients. |
| TERM-70 | Tab limits and idle sweep | 8 tabs per agent, 32 per server; agent tabs with no viewer idle 30 min are closed (checked every minute). | S/preview/ServerBrowser.ts:548-553, 2052 | MATCH | Headless Chromium must be bounded. |
| TERM-71 | Host setup errors | Streamed tab prints the exact command to run when the sandbox or libraries are missing. | packages/client-runtime/src/preview/serverBrowserStream.ts:596; C/preview.ts:167 | MATCH | Bubble controls the VM image, so bake it in; keep the fallback. |
| TERM-72 | Profiles and cookie import | Default, Incognito, custom profiles; import cookies from Chrome, Safari, Firefox, Zen, Helium. | C/browserProfile.ts:32-33; D/preview/BrowserImport/*; docs/user/browser-import.md | SKIP | Large platform-specific surface; reads the user's browser data. |
| TERM-73 | Default browser, passkeys, PDF, HTTP auth, file chooser, page dialogs | macOS default-browser registration; passkeys bridge (streamed tabs fail after about 30s); PDF viewer; prompts for auth/files/dialogs on streamed tabs. | docs/user/default-browser.md; D/preview/Passkeys*.ts; W/browser/ServerBrowserSurface.tsx:1150-1225 | SKIP (dialogs and file chooser: MATCH) | Only dialogs and uploads matter for testing an app. |
| TERM-74 | Link target rule | Any modifier or middle click goes to the system browser; else follow the setting "Open links in" (default system). | W/browser/browserLinkTarget.ts:25; C/settings.ts:333 | MATCH | One predictable rule. |
| TERM-75 | History | 50 URLs per project; incognito not recorded. | W/browserHistoryStore.ts:51 | MATCH | |

#### Devices (iOS Simulator, Android)

| ID | Feature | Exact behaviour | Source | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| TERM-76 | Device panel | Right-panel tab streaming a simulator/emulator/phone; off until a 3-step setup (hub, tool check, "Allow agents to control devices", default off). | W/components/device/DeviceSetup.tsx; C/settings.ts:1641-1644 | SKIP | Large, macOS-host only for iOS. Not needed to build a web product. |
| TERM-77 | Controls rail | Right rail 56px: Home, Back, Recents, rotate, light/dark, text size, tools, screenshot, more (float, close, power off), 3D view. | W/components/device/DeviceControlsRail.tsx:64 | SKIP | |
| TERM-78 | Input | Click/drag on the frame, keyboard passes through, paste sends text. | W/components/device/DeviceStreamView.tsx:340-370 | SKIP | |
| TERM-79 | Device tools drawer | Foreground app, appearance, text size, accessibility toggles, location, permissions, push notification, network, orientation. | W/components/device/DeviceToolsPanel.tsx | SKIP | |
| TERM-80 | Agent device tools | `device_list, device_open, device_screenshot, device_close`; driving is done with the `agent-device` CLI that `device_open` returns. | S/mcp/toolkits/device/tools.ts:32-110 | LATER | The "return a CLI instead of 30 tools" pattern is worth copying elsewhere. |
| TERM-81 | Remote device hosts | SSH host, Simlock pool, Expo cloud. | S/device/SshDeviceHost.ts, SimlockDeviceHost.ts, EasDeviceHost.ts | SKIP | |
| TERM-82 | Two-step loading view | Device name, spinner line, and a 2-segment bar ("open device", "connect video"). | W/components/device/DeviceLoadingView.tsx:7 | MATCH | A good pattern for any slow start (booting an agent VM). |

#### Command palette

| ID | Feature | Exact behaviour | Source | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| TERM-83 | Three modes, one dialog | Commands (mod+K), Go to file (mod+P), Search contents (mod+Shift+F). Same chord closes; Esc from files/contents goes back to commands with the old query. | W/components/CommandPalette.tsx:359-475; W/shortcuts/commandPaletteCommands.ts:62 | MATCH | Bubble's palette should grow these two modes. |
| TERM-84 | Root view | "Actions" then "Recent Threads" (12, most recently written or opened, open thread excluded). Placeholder `Search commands, projects, and threads...`. | W/components/CommandPalette.tsx:1212; CommandPalette.logic.ts:50, 914 | MATCH | |
| TERM-85 | `>` actions only | Leading `>` filters to actions. Empty: `No matching actions.` | CommandPalette.logic.ts:648 | LATER | Ranking already puts commands first. |
| TERM-86 | Root actions | New thread in X; New thread in...; New thread without a project; Triage an issue; Custom frontend; Find in current thread; Find on page in browser; port forwarding; Copy prompt link (+ with repo and model); Copy thread reference/link; Link pull request; Show linked items; Show subagents; Share with guest; Restart agent session; current thread's menu actions; Go to file; Search project contents; New project; Add project; Open WSL folder; Change theme; Change appearance; theme editor; boring sidebar toggle; Open pull requests; Open issues; Use T3 Code in another app (MCP); Open workflows; Open usage; Open Wrapped 2026; Focus next/previous area; Open settings; Pin project; Project settings. | W/components/CommandPalette.tsx:1614-2238 | IMPROVE | Too long to scan. Bubble: about a dozen, context first. |
| TERM-87 | Thread actions in palette | The open thread's right-click menu (settle, pin, snooze, archive...) is mirrored as rows, with submenus. | W/components/CommandPaletteThreadActions.tsx:74 | MATCH | One definition, two surfaces. |
| TERM-88 | Sub-pages | A row with a chevron pushes a page (New thread in, Add project, Theme, Appearance, thread submenus, ports). Back arrow in the input; Backspace on empty query pops; footer shows Back. Parent query restored. | CommandPalette.tsx:1221, 3363; CommandPalette.logic.ts pushed-view reducer | MATCH | |
| TERM-89 | Submenu options in root search | Typing "theme dracula" surfaces `Change theme: Dracula` without entering the submenu ("Suggestions", max 3). | CommandPalette.logic.ts:786 | MATCH | Removes a step. |
| TERM-90 | Search groups | While typing: Threads (20), Projects, Settings (every setting as a row), "In messages" (server full-text, debounce 120ms, 180ms across machines; exact phrase hits float above). Other groups drop to 3 when threads match. | CommandPalette.logic.ts:613-780; W/state/queries.ts:60; packages/shared/src/paletteSearch.ts:2721 | MATCH | Settings as palette rows means fewer settings pages to browse. |
| TERM-91 | Ranking | Own scorer: whole word 1, whole name 1.5, mid word 0.3, typo (1 edit) 0.45, joined words 0.6; thread rank times use boost (recency and opens halve every 14 days, cap 2.5; pinned +0.15; settled penalised). Commands beat threads on ties. Matched letters are bold. | packages/shared/src/paletteSearch.ts:455-470, 1938, 2038-2065 | IMPROVE | Do prefix/word-start + recency. Skip the 2,800-line engine; use a small library. |
| TERM-92 | Row content | Icon, title (with live status and PR number for threads), second line (project, branch, model/environment or matching snippet), relative time, shortcut keys, chevron, pin button for projects, spinner while loading. | CommandPaletteResults.tsx | MATCH | |
| TERM-93 | Number jumps inside pages | In "New thread in...", rows get mod+1..9 numbered as shown. | CommandPalette.logic.ts:383 | MATCH | |
| TERM-94 | Pin from the row | Pin button or mod+Shift+P on the highlighted project; order is frozen while open so rows do not jump. | CommandPalette.tsx:3258; W/hooks/useOrderWhileOpen.ts:32 | MATCH | Order-frozen-while-open is a great small rule. |
| TERM-95 | Drag a thread out | Drag a thread row (6px) from the palette; palette closes and you drop it on the composer as context. | W/components/CommandPalette.drag.ts:11 | LATER | |
| TERM-96 | Add project flow | Environment, source (folder, new, clone by host), then filesystem browser in the palette: Tab completes, Enter opens folder, mod+Enter adds; "Open in Finder" footer. | CommandPalette.tsx:1288, 3375, 3447 | SKIP | Bubble has no projects yet; if added, use a plain folder picker. |
| TERM-97 | Footer hints | `↑↓ Navigate`, `Enter <action>`, `Backspace Back`, `Esc Close/Back`, plus "Searching messages…". | W/components/CommandPaletteContent.tsx:53 | IMPROVE | Drop the hint bar (the owner: no explanation text); keep only status. |
| TERM-98 | Focus return | Closing returns focus to the composer, or to the opener if a modal is up; commands that navigate keep their own focus. | W/commandPaletteStore.ts:40; CommandPalette.tsx:428-448 | MATCH | Easy to get wrong. |
| TERM-99 | Go to file | Fuzzy file search, up to 200 results, file icons, matched letters bold; opens in the right-panel viewer. Old rows stay while searching. | W/components/files/ProjectFilePicker.tsx; ProjectFilePicker.logic.ts:4 | MATCH | |
| TERM-100 | Search contents | Match case, whole word, regex toggles; `N results in M files`; `Invalid regular expression`. | W/components/search/ProjectContentSearchDialog.tsx:160-265 | MATCH | |

#### Keybindings

| ID | Feature | Exact behaviour | Source | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| TERM-101 | Context-aware bindings | Each rule is `{key, command, when}`; `when` supports `! && ||` and parentheses over 15 flags. Last matching rule wins across commands. | packages/shared/src/keybindings.ts:63; W/keybindings.ts:88-130 | MATCH | Hardcode a small context set (terminal, browser, composer, dialog). |
| TERM-102 | Config file | `~/.t3/userdata/keybindings.json` on the server, max 256 rules, watched live (symlinks too), invalid rules ignored with a warning, broken file falls back to defaults; new defaults added without overwriting, skipped if the chord is taken. | S/keybindings.ts:109, 526-620, 683-790; C/keybindings.ts:8 | LATER | A file format is not needed for v1. |
| TERM-103 | Settings page | Search (by name or by typed chord), groups Navigation, Threads, Composer, Terminal, Preview & diff, Appearance, Project scripts; press-to-record field; visual `when` builder; conflict warning `Conflicts with X. The most recent matching binding wins when both conditions can apply.`; Reset to default, Unassign, Add keybinding, Open keybindings.json; browser-may-steal-keys warning on web. | W/components/settings/KeybindingsSettings.tsx:809, 1479, 1700-1790; KeybindingsSettings.logic.ts:239, 270 | IMPROVE | List + record + conflict + reset. No condition builder. |
| TERM-104 | Layout-independent matching | Matches typed symbol first, physical key as fallback (non-US keyboards); IME composition never triggers. | W/keybindings.ts:220-330; W/shortcuts/dispatcher.ts | MATCH | |
| TERM-105 | Scoped dispatcher | One keydown listener; newest registered scope wins; capture scopes run before widgets; shortcuts are blocked inside alert dialogs; recorder fields opt out. | W/shortcuts/dispatcher.ts:63, 159 | MATCH | Copy this architecture, about 200 lines. |
| TERM-106 | Jump-number hints | Hold mod for 200ms and thread rows show 1-9. Not while a terminal is focused. | W/components/Sidebar.logic.ts:80; W/keybindings.ts:473 | MATCH | Teaches shortcuts with no text. |
| TERM-107 | Workspace area cycling | F6 / Shift+F6 cycles sidebar, chat, composer, panels, remembering focus in each. | docs/user/keyboard-focus.md; W/lib/workspaceFocus.ts | LATER | |
| TERM-108 | Quit hold | mod+Q: hold 1.2s or press twice within 500ms (setting). | D/window/QuitHold.ts:7-8 | MATCH | Agents running; accidental quit is costly. |

### Screens and layout

- **Terminal drawer.** Bottom of the chat column, 1px top border (`border-foreground/17`), z-45. Resize strip 6px (16px on touch). One terminal: floating button group top-right (8px inset). Two or more: terminal area plus 6px gap plus 144px list with a 22px button header and 24px rows. Splits are a CSS grid of equal `1fr` tracks with 1px dividers; the focused pane's divider is full-strength border. Terminal content padding 4px.
- **Persistence.** Drawer open/height/groups/active id per thread in localStorage `t3code:terminal-state:v1` (W/terminalUiStateStore.ts:832). Right panel tabs in `t3code:right-panel-state:v2`. Panel width in `t3code:preview-panel-width`: default 540px, min 360, max 70% (W/hooks/usePreviewPanelInlineSize.ts:13-18). At window width 980px or less the right panel becomes an overlay sheet (W/rightPanelLayout.ts:1).
- **Right panel "Open a surface".** A vertical list with single-letter keys while open: Browser B, Terminal T, Files F, Diff D, Pull request P, Linked items L, Device M, Subagents A, Side chat S (W/components/RightPanelTabs.tsx:395-475). Arrows move, Enter opens. Browser row has a profile menu when more than one profile.
- **Browser panel.** 40px toolbar (28px in inline mode), URL field 28px, icon buttons extra-small, then page; optional 38px device toolbar above the page; streamed tabs add a control bar (status text left, Take control right) that can sit at top or bottom.
- **Command palette.** Centred dialog, max width 36rem (576px), max height 26.25rem (420px); top offset about 25% of window height, clear of the window title controls (ui/command.tsx:49-58). Input 36-40px with search icon (folder or back arrow on sub-pages), virtualised list (40px estimated row, 8px padding), footer with hint keys. Content search uses a fixed 26.25rem height; file picker a taller list (max `min(34rem,76vh)`).
- **Action editor.** Modal: name with 36px icon picker (3x2 grid), keybinding field, command textarea (`bun test`), preview URL (`http://localhost:5173`), five bordered switch rows, footer Delete (left), Cancel, Save action / Save changes.
- **Settings, Keybindings.** One card with search, "Add keybinding", open-JSON button; then one card per group.

### Interactions

1. **Run the project.** Click Run in thread details, or press its chord. Terminal opens or an idle one is reused, command typed, preview opens if configured, the server shows in "Servers", the thread row gets the terminal icon.
2. **Fix from terminal output.** Drag to select (autoscrolls, up to 15 rows per tick near edges), right-click, Add to chat, type, send. Focus returns to the terminal after Copy; after Add to chat the selection is cleared.
3. **Fix from the page.** Click annotate (or button again / Esc to cancel). Page cursor becomes crosshair. Click elements or drag a region, type the change, Enter attaches (chip plus cropped image) or mod+Enter sends. Focus returns to what had it before.
4. **Agent opens the browser.** Tab appears as a floating preview (unless already shown in the panel), agent cursor moves, person can open it in the panel or take control.
5. **Close terminal.** mod+W (terminal focused) or trash or row icon; confirm; pane closes immediately in the UI while the server closes in the background (optimistic).
6. **Terminal focus rules.** Keys go to the shell except: terminal toggle/split/new/close/cycle, diff toggle, thread switching and find. So mod+K, mod+P do not open the palette from a terminal; Cmd+K clears the screen on mac. Opening or switching focuses the target terminal even if it is still loading (a pending focus request). If you start typing in the composer while a terminal loads, the composer keeps focus.
7. **Palette keys.** Up/Down move, Enter runs (row one is pre-selected), Esc back then close, Backspace pops a sub-page, Tab completes paths in folder browse, mod+Enter submits a typed path. Holding Esc does not cascade (repeat events ignored).
8. **Hover-only controls.** Terminal list close, Servers Stop/Forward, action edit gear, recent-URL remove and "open in system browser" all appear on hover or keyboard focus (always visible on touch for Servers).

### Motion

| Element | Trigger | Property | Duration | Easing | Reduced motion | Source |
|---|---|---|---|---|---|---|
| Terminal drawer | open/close | grid-template-rows 0fr to 1fr | `panelAnimationDurationMs`, default 0 (off), 0-400 | ease-out | gated by the panel animation setting | W/components/PersistentThreadTerminals.tsx:213; C/settings.ts:178-187 |
| Drawer resize drag | drag | height (CSS var, no React state) | none | none | n/a | W/components/ThreadTerminalDrawer.tsx:2002 |
| Command palette popup | open/close | scale .98 to 1, opacity | 200ms | ease-in-out | not handled in this class (not determined) | W/components/ui/dialog-styles.ts:11 |
| Palette backdrop | open/close | opacity, 4px blur | 200ms | default | as above | dialog-styles.ts:1; W/index.css:610 |
| Palette list highlight and scroll | keys | none | instant (`animated:false`) | none | deliberately not animated | CommandPaletteResults.tsx |
| Page loading line | loading | scaleX .04 to .9, then fade | 5.3s; finish 150ms + 220ms delay | cubic-bezier(0.1,0.5,0.2,1) | no animation, static 90% bar | W/index.css:2768-2800 |
| Zoom pill | zoom change | opacity, translateY | 200ms, hides after 1.5s | ease-out | not handled | ZoomIndicator.tsx |
| Agent cursor | agent move/click | transform, opacity; ping ring | 150ms; idle after 700ms | ease-out | transitions and ping off | AgentBrowserCursor.tsx |
| Running icon / record dot | while running | opacity steps | 2s loop | steps(6) | `motion-safe` only | W/index.css:266, 378 |
| Resize handle hairline | hover | colour | 150ms | default | n/a | RightPanelResizeHandle.tsx |
| Terminal cursor | focused | blink | 500ms | step | no blink | surface.ts:46, 145 |

Bubble: palette and drawer open instantly. Keep only the loading line and agent cursor.

### Visual details

- Terminal: 12px SF Mono stack, 4px padding, colour vars `--terminal-background/foreground/cursor/selection-background`; fallback dark `rgb(14,18,24)` on `rgb(237,241,247)`, light white on `rgb(28,33,41)`; light cursor `rgb(38 56 78)`, selection `rgb(37 63 99 / 20%)`.
- Toolbar icons 13px (`size-3.25`), group bordered `rounded-md` with 1px dividers, tooltips below. List rows `text-xs`, headers `text-2xs`.
- Lucide icons: TerminalSquare, SquareSplitHorizontal/Vertical, Plus, Trash2, X; browser ArrowLeft/Right, MousePointerClick, Camera, PictureInPicture2, MoreVertical; servers Globe, Cable, filled Square (stop); scripts Play, Flask, ListChecks, Wrench, Hammer, Bug.
- Palette: 16px muted row icons, `text-sm` titles, `text-xs` muted-70% second line, rows `rounded-lg py-1.5`, highlight `bg-accent` (dark `foreground/8%`), popup `rounded-2xl` with a glass (translucent blurred) surface, footer `bg-foreground/2.5%`.
- Density is compact throughout: 24-28px controls, 40px browser toolbar, 38px device bar.

### States

| Surface | State | Exact copy / behaviour |
|---|---|---|
| Drawer | empty | `No terminal sessions for this thread yet.` + button `New Terminal (⌘N)` |
| Drawer | unavailable toggle | tooltip `Terminal drawer is unavailable` |
| Terminal | renderer failed | `<message>. Close and reopen the terminal to retry.` (default message `Unable to initialize libghostty-vt`) |
| Terminal | exit / closed | `[terminal] Process exited` / `[terminal] Terminal closed`, then pane removed |
| Terminal | write errors | `[terminal] Terminal write failed`, `Failed to move cursor`, `Failed to clear terminal`, `Unable to open path`, `Unable to open link`, `Opening links is unavailable in this browser.`, once per batch |
| Terminal | bad folder | `Terminal folder does not exist: <cwd>. Restore the folder at this path before retrying.` (C/terminal.ts error classes) |
| Terminal | read-only | input `readOnly`; buttons at 64% opacity; Paste disabled |
| Terminal | split limit | `Split Terminal Horizontally (max 4 per group)` |
| Run button | no permission | tooltip `Pair this client again with permission to run terminal commands.` |
| Action editor | blocked | `This connection cannot change project actions.` / `...keyboard shortcuts.` / `Script not found.` |
| Browser | empty | `No preview yet` (above) |
| Browser | unreachable | `This site can't be reached` + mapped reason (`Connection refused`, `DNS address could not be found`, `Connection timed out`, `Certificate authority is not trusted`, `Too many redirects`, `Could not reach this port on the environment`, ...) |
| Browser | desktop-only tab on web | `This tab is open in the T3 Code desktop app.` |
| Browser | bad address | toast `Could not open this address` / `Enter an http or https URL.` |
| Browser | annotate disabled | `Page didn't load. Pick is unavailable until the page renders` |
| Browser | stream | `Connecting...`, `Read-only`, `Watching`, `Take control to respond.`, `Browser connection was refused.` + Reconnect |
| Browser | host missing deps | `This server's host is missing libraries its browser needs. Run this once on the host, then try again:` (similar for sandbox) |
| Server stop | refused | `This server is no longer running.` / `This server shares a process group with T3 Code, an agent, or a terminal shell, so it can't be stopped on its own.` / `Stopping servers is not supported on this environment's platform.` |
| Device | loading | `Finding devices…`, `Installing device support…`, `Starting device…`, `Opening device…`, `Connecting video…`, `Waiting for device video…`, `Input disconnected, reconnecting…` |
| Device | none / fail | `No simulators or emulators were found on this environment.` / `The device hub failed to start.` + Retry |
| Palette | empty | `No matching commands, projects, or threads.` / `No matching actions.` |
| Palette | pending / error | `Searching thread messages…`, `Couldn't search thread messages.`, `Loading folders...`; failed command toast `Unable to run command` |
| File picker | states | `Open a project to search its files.`, `Indexing workspace files…`, `Searching workspace files…`, `No matching files.`, `No files found.` |
| Content search | states | `Type to search across your project.`, `Searching…`, `No results found.`, `Invalid regular expression`, `Checking file access…` |
| Keybindings | states | `No keybindings match your search.`, `Loading…`, `Connect an environment to change keybindings.`, `This connection can view keybindings but cannot change them.` |

Offline: a terminal attach error keeps the last buffer on screen and prints the error line; there is no separate offline screen (W/components/ThreadTerminalDrawer.tsx `synchronizeTerminalSession`).

### Keyboard

`mod` = Cmd on macOS, Ctrl elsewhere. Complete default table from packages/shared/src/keybindings.ts:63 (later rules win):

| Key | Command | When |
|---|---|---|
| mod+B | sidebar.toggle | always (ignores Ctrl+B in terminals per docs) |
| F6 / Shift+F6 | workspace.focusNext / focusPrevious | always |
| mod+F6 / mod+Shift+F6 | workspace.focusNext / focusPrevious | always |
| mod+[ / mod+] | navigation.back / forward | !terminalFocus |
| mod+J | terminal.toggle | always |
| mod+Alt+B | rightPanel.toggle | always |
| mod+Alt+E | rightPanel.toggleMaximized | always |
| mod+Shift+B | threadPanel.toggle | !terminalFocus |
| mod+T | rightPanel.new | rightPanelOpen && !terminalFocus |
| mod+D | terminal.split | terminalFocus |
| mod+Shift+D | terminal.splitVertical | terminalFocus |
| mod+Shift+D | composer.dictation | !terminalFocus |
| mod+N | terminal.new | terminalFocus |
| mod+W | terminal.close | terminalFocus |
| Ctrl+Alt+[ / Ctrl+Alt+] | terminal.previous / next | terminalFocus && !isMac |
| mod+W | rightPanel.close | !terminalFocus |
| mod+Shift+T | view.reopenClosed | always |
| mod+D | diff.toggle | !terminalFocus |
| mod+Shift+J | preview.toggle | always |
| mod+R | preview.refresh | previewFocus |
| mod+L | preview.focusUrl | previewFocus |
| mod+= , mod++ | preview.zoomIn | previewFocus |
| mod+- | preview.zoomOut | previewFocus |
| mod+0 | preview.resetZoom | previewFocus |
| mod+F | preview.find | previewFocus |
| mod+K | commandPalette.toggle | !terminalFocus |
| mod+P | filePicker.toggle | !terminalFocus |
| mod+Shift+F | projectSearch.toggle | !terminalFocus |
| mod+U | usage.open | !terminalFocus |
| mod+Alt+A | theme.select | !terminalFocus |
| mod+Alt+Shift+A | appearance.cycle | !terminalFocus |
| mod+Alt+Shift+T | themeEditor.toggle | always |
| mod+S | composer.stash | !terminalFocus |
| Escape | thread.stop | !terminalFocus && !previewFocus && (!editableFocus \|\| (composerFocus && composerEmpty)) |
| mod+Shift+Enter | thread.steerQueuedMessage | !terminalFocus |
| Alt+Up | thread.editQueuedMessage | composerFocus |
| mod+Enter | composer.sendAlternate | composerFocus && turnRunning |
| mod+Enter | composer.sendBackground | composerFocus && draftThreadRoute |
| mod+Alt+Enter | composer.sendBackground | composerFocus && draftThreadRoute |
| mod+Alt+Enter | composer.sendAndNewThread | composerFocus && !draftThreadRoute |
| mod+Enter | composer.sendAndNextThread | composerFocus && !draftThreadRoute && !turnRunning |
| Ctrl+Enter | thread.steerQueuedMessage | !terminalFocus && (!editableFocus \|\| composerFocus) && (isMac \|\| !composerFocus \|\| composerEmpty) |
| mod+N , mod+Shift+O | chat.new | !terminalFocus |
| mod+Shift+N | chat.newLocal | !terminalFocus |
| mod+Alt+N | chat.newWithoutProject | !terminalFocus |
| mod+F | chat.find | !terminalFocus && !previewFocus |
| mod+Shift+M | modelPicker.toggle | !terminalFocus |
| mod+Shift+H | composer.host | !terminalFocus |
| mod+Shift+E | composer.effort | !terminalFocus |
| Ctrl+Shift+, / Ctrl+Shift+. | composer.decreaseEffort / increaseEffort | !terminalFocus && !previewFocus && (!editableFocus \|\| composerFocus) |
| mod+Shift+A | composer.mode | !terminalFocus |
| mod+Shift+X | composer.workspace | !terminalFocus |
| mod+Shift+G | composer.branch | !terminalFocus |
| mod+Shift+L | composer.previousWorktree | !terminalFocus |
| mod+Shift+K | pullRequest.copyNumber | !terminalFocus |
| mod+Shift+Up / Down | modelPicker.previousProvider / nextProvider | modelPickerOpen |
| mod+O | editor.openFavorite | always |
| mod+Shift+[ / mod+Shift+] | thread.previous / next | always |
| Cmd+Shift+[ / Cmd+Shift+] | terminal.previous / next | terminalFocus && isMac |
| Ctrl+Tab / Ctrl+Shift+Tab | thread.next / previous | isDesktop |
| mod+Shift+C | thread.copyReference | !terminalFocus |
| mod+Shift+S | thread.settle | !terminalFocus |
| mod+Shift+P | thread.pin | !terminalFocus |
| mod+Z | thread.undo | !terminalFocus && !editableFocus |
| mod+1..9 | thread.jump.1..9 | !modelPickerOpen && isDesktop |
| mod+1..9 | modelPicker.jump.1..9 | modelPickerOpen && isDesktop |
| C / T / L | usage.cost / tokens / limits | usagePageOpen |
| mod+Shift+1 / mod+Shift+2 | usage.period.day / week | usagePageOpen |
| mod+Shift+3 / mod+Shift+4 | usage.period.month / quarter | usagePageOpen && !isMac |
| mod+Alt+3 / mod+Alt+4 | usage.period.month / quarter | usagePageOpen && isMac |

Commands with no default key: thread.previousTurn/nextTurn, thread.recent.next/previous, thread.toggleRead, thread.popout, thread.regenerateTitle, composer.cycleHost, chat.citeSelection, script.<id>.run (C/keybindings.ts:37-170).
With the "mod+Enter sends" preference, plain mod+Enter for sendAlternate, sendBackground and sendAndNextThread becomes mod+Shift+Enter (packages/shared/src/keybindings.ts:441).
Condition flags: terminalFocus, terminalOpen, previewFocus, previewOpen, rightPanelOpen, modelPickerOpen, usagePageOpen, composerFocus, draftThreadRoute, turnRunning, composerEmpty, editableFocus, isMac, isWeb, isDesktop. Unknown names are false.

Fixed keys outside the table: terminal editing/scroll/find/clear keys (TERM-21, 24, 26, 27); annotation V R D E, Enter, mod+Enter, Esc; Shift+Escape leaves a streamed browser page; surface letters B T F D P L M A S; F2 renames and Shift+F10 opens the menu on sidebar rows; Shift+Enter newline; desktop menu mod+, Settings, mod+W close, mod+R reload app, zoom mod+= / mod+- / mod+0 (D/window/DesktopApplicationMenu.ts:283-440). While a browser page has focus the desktop forwards app shortcuts from the guest; find and zoom let the page handle them first (D/preview/Manager.ts:418, 1645).

Bubble v1 suggestion (about 15): mod+K palette, mod+P file, mod+Shift+F search, mod+J terminal, mod+D split/diff by focus, mod+N new by focus, mod+W close by focus, mod+B sidebar, mod+Alt+B panel, mod+Shift+J browser, mod+R/L in browser, mod+[ ], mod+1..9, Esc stop, mod+Enter alternate send.

### How it is built

- **Terminal server:** S/terminal/Manager.ts (5,191 lines) owns sessions keyed by thread+terminal id (ids chosen by the client), PTY through NodePtyAdapter.ts, bounded history class, persistence worker, process-table poller (one shared `ps` snapshot per tick, not one per terminal), viewer grids. OutputProtocol.ts does flow control. Wire types and escape-sequence-safe history trimming in C/terminal.ts.
- **Terminal client:** ThreadTerminalDrawer.tsx (2,298 lines) for UI; terminalUiStateStore.ts (zustand + localStorage) for layout, reconciled against the server's terminal list; session output is an atom subscribed imperatively so output never re-renders React; drag writes a CSS variable and commits once.
- **Renderer:** packages/terminal-ghostty (surface.ts 2,886 lines, renderer.ts, core.ts, WASM).
- **Scripts:** W/components/ProjectScriptsControl.tsx, projectScriptEditor.tsx, W/projectScripts.ts, packages/shared/src/projectScripts.ts, S/project/ProjectSetupScriptRunner.ts. Client runs an action as open terminal then write.
- **Preview:** S/preview (Manager for tab state, PortScanner, ServerBrowser on headless Chromium with CDP, SessionControl for agent/human turns, stream and tunnel routes); D/preview (Electron webview Manager, 4,423 lines; PickPreload injected annotation UI, 2,063 lines; CDP relay for agent control); W/components/preview + W/browser. Webviews are positioned over placeholder "slots" so tabs survive panel switches (W/browser/BrowserSurfaceSlot.tsx, HostedBrowserWebview.tsx).
- **Palette:** one pure logic file (CommandPalette.logic.ts: groups, views stack, filtering) plus a large component; rows are data `{kind:"action"|"submenu", value, title, searchTerms, run}`; highlight kept in a tiny store outside React state so arrow keys re-render two rows; list virtualised.
- **Keys:** defaults in a shared package, server resolves file + defaults and pushes to clients (overrides only, guarded by a digest), one client dispatcher.
- Techniques worth copying: server owns the PTY; sequence-numbered incremental attach with snapshot fallback; output coalescing + ACK window; env-var tagging to attribute ports; process-group stop with a safety check; command rows as data; contexts read only after a key matches.

### Weak spots

1. **Exit destroys output** (TERM-09). The single worst daily behaviour. Keep the pane.
2. **Add to chat is right-click only**, with no button or shortcut (TERM-22).
3. **Splits cannot be resized** and cannot be nested; floating toolbar sits on top of output.
4. **Terminal swallows mod+K / mod+P**, so the palette is unreachable from a focused terminal on all platforms (on mac Cmd is free of shell meaning; let the palette through).
5. **Single click on a terminal link opens it**, which fires while selecting or focusing.
6. **Two browsers, uneven features.** Annotate, screenshot button, recording, find and DevTools vanish on web, phone or streamed tabs. Bubble's agents work on VMs, so the streamed tab must be the full-featured one.
7. **Two control models** (explicit Take control vs silent 750ms override).
8. **Palette is a junk drawer** (about 40 root actions including Wrapped, guest share, boring sidebar) yet lacks project run actions (TERM-45, docs say otherwise).
9. **Keybindings are over-built:** 99 built-in commands, a rule language, a visual boolean builder, legacy default migrations.
10. **Setup scripts are typed into an interactive shell** and need several hundred lines of sentinel, quoting and prompt-detection work. Run them as subprocesses with an exit code and stream the log.
11. **Own terminal renderer, own search ranking, own device stack**: each is a product to maintain. Buy or skip.
12. **Auto-open preview fires before the port is up**, so the first load often hits "can't be reached" (inferred from code order; not observed).

### Not determined

- Nothing was run; all behaviour comes from reading code, so visual spacing at runtime and timing feel are unverified.
- Whether dialogs and the palette honour reduced motion elsewhere in CSS.
- Right-panel tab "Rename" applies to device tabs only per RightPanelTabs.tsx:1529; no terminal rename was found, but other entry points were not exhaustively searched.
- Exact pixel sizes of some shared primitives (`Button` size variants, `Kbd`).
- Mobile app (React Native / Nitro) versions of these surfaces: not covered here.
- Device stream codec, frame rate and latency behaviour (DeviceService/DeviceHub code only skimmed); DeviceToolsPanel read only for its labels.
- Browser import, passkey and recording internals: file list and docs only.

---

## Settings, onboarding, providers, usage and peripherals

T3 Code puts every knob behind one large modal (24 sidebar pages, about 190 settings), backed by a searchable index, and it puts first-run behind a single scrolling page that installs and signs in coding agents for you. What works: you never type a command to get a working agent, every setting is reachable by `/` search with a jump-and-pulse, defaults are almost all "off" or "do nothing", and usage limits show an even-pace line that answers "will I run out". What does not: the settings surface has grown to fit every team, OS and power user, many settings exist three times (environment, project, t3.json), and half of the pages are about infrastructure (environments, relay, worktrees, source control) rather than work. Bubble should copy the onboarding mechanics, the limits display and the settings-row discipline, and ship about a dozen settings.

Path aliases used in the tables:
- `C` = `packages/contracts/src/settings.ts`
- `W` = `apps/web/src/components/settings/`
- `O` = `apps/web/src/components/onboarding/`
- `U` = `apps/web/src/components/usage/`
- `R` = `apps/web/src/routes/`
- `D` = `docs/user/`

Each settings row gives: default, then effect. Source is the schema line plus the panel line where read.

### Feature inventory

#### Settings shell

| ID | Feature | Exact behaviour | Source (path:line) | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| SET-01 | Settings as a modal over the app | Settings and Usage are routes drawn as a large modal: max 80rem x 60rem, rounded-2xl, border, heavy shadow. Esc, the X, or a press on the backdrop returns to the page that opened it. A text selection that ends on the backdrop does not close it. | `apps/web/src/components/AppRouteModal.tsx:24`, popup class near `:190`; `R/_chat.settings.tsx:150` | MATCH | The chat stays put behind; no navigation loss. |
| SET-02 | Focus handling on open and close | Focus goes to the dialog surface, not its first control. On close, focus returns to the opener only after a keyboard close; after a click it is not restored (avoids a stray ring). Focused text fields are blurred before unmount so commit-on-blur rows keep typed text. | `AppRouteModal.tsx:48-90,170-190` | MATCH | Exactly the polish that makes a modal feel native. |
| SET-03 | Sidebar nav, grouped | Groups: (hidden) General, Appearance, Chat, Diffs & pull requests, Keybindings, Voice, SnapShots; Agents: Providers, Tools, Threads, Browser, Devices, Scheduled tasks; Code: Projects, Source control & issues, Worktrees; Connections: Environments, Sharing & access, Secrets; (hidden) Maintenance, Labs, About, Archive. Each has a line icon. Secrets appears only if a server enables secret providers. | `W/settingsSearch.ts:149,196`; `W/SettingsSidebarNav.tsx:96-121` | IMPROVE | Bubble should have 6 entries, no groups: General, Agents, Devices, Usage, Connections, About. |
| SET-04 | Settings search | Box at top of nav, placeholder "Search" with a `/` key hint. `/` or `mod+f` focuses it. Matches every query token against title, page name, translated title, and hidden search terms (synonyms). Ranks exact > prefix > substring > all tokens; keybinding rows sort after real settings. Results show title + page; empty: "No settings found". | `W/settingsSearch.ts:2017,2010`; `W/SettingsSidebarNav.tsx:180-230,330-470` | LATER | Needed only above ~30 settings. Bubble's command palette can carry setting names instead. |
| SET-05 | Jump to a result | Navigates to the page with a hash, opens any folded "Advanced" containing the row, scrolls it to centre (smooth unless reduced motion), focuses it, and pulses a 2px primary inset ring twice (650ms each). Reduced motion: focus outline instead of pulse. | `W/settingsLayout.tsx:78-180`; `apps/web/src/index.css:1112-1132` | MATCH | Cheap and removes "where did it take me". Use it for palette-to-setting jumps. |
| SET-06 | Nav prefetch on hover/focus | Hover or focus a nav item preloads its lazy route chunk and its slow query (source control discovery, scheduled tasks, linked environments). | `W/useSettingsSectionPrefetch.ts:17-41` | MATCH | Makes pages open instantly, which the owner asked for. |
| SET-07 | Narrow layout | Below 48rem the nav becomes a 56px icon rail; tapping search expands it over the page; Esc collapses it and refocuses the search button. | `W/SettingsSidebarNav.tsx:250-300` | SKIP | Bubble web is desktop; iPhone is native. |
| SET-08 | Breadcrumb header | 48px header: "Settings > Page", right side "Restore device defaults" (General only, disabled when nothing changed) and X. | `R/_chat.settings.tsx:150-180`; `W/SettingsBreadcrumb.tsx:24` | IMPROVE | A page title is enough; no breadcrumb. |
| SET-09 | Restore device defaults | Confirm dialog "Restore default settings?" / "This will reset: <list of changed setting names>." Resets all client settings; theme reset rolls back on failure with toast "Couldn't restore theme settings" / "Try again." | `W/SettingsPanels.tsx:468-780` | SKIP | Per-row reset is enough with few settings. |
| SET-10 | Per-row reset arrow | A 12px undo icon appears beside a title only when the value differs from default; tooltip "Reset to default". Focus stays on the row after reset. | `W/settingsLayout.tsx:705` | MATCH | Tiny, self-explanatory, no "Save" button anywhere. |
| SET-11 | Everything saves immediately | Switches, selects and sliders write at once; text fields commit on blur or Enter. No page-level Save (except OpenTelemetry export). | `W/settingsLayout.tsx`, `W/commitNumberFieldOnEnter.ts`, `W/TelemetryExportSettings.tsx:326` | MATCH | Simplest model. |
| SET-12 | Scope sentence | On server pages a sentence reads "Applying settings for [All projects] on [All environments]" (optionally "in [checkout]"); each bracket is a searchable menu. Device pages hide it. | `W/SettingsScopeSentence.tsx:66-130` | SKIP | Three axes of scope is the main source of settings confusion. Bubble has one hub; per-agent settings live on the agent profile. |
| SET-13 | Inheritance chain | Order: project override, environment, repo `t3.json`, built-in. A "layers" marker per row (hidden until hover when default) lists the chain, jumps to overriding projects, "Reset all", and "Apply to all". Bulk editing shows "Mixed". | `W/SettingInheritance.tsx:1-637`; `W/settingsLayout.tsx:331`; `D/project-settings.md` | SKIP | Large subsystem that only pays off for fleets. |
| SET-14 | Locked rows explain themselves | A control that cannot act stays visible, inert at 50% opacity, focusable, with a tooltip reason ("Managed by X.", "Reconnect the selected environment to change this setting.", "Saved on this device. Select All projects to change it."). | `W/settingsLayout.tsx:571,670` | IMPROVE | Keep: inert + reason. Drop the many reasons. |
| SET-15 | "Advanced" fold | A chevron "Advanced" row at the end of a section; collapsed by default; search opens it. Option to keep rows mounted (recording in progress). | `W/AdvancedSettings.tsx:18-53`; `W/FoldedSettingsSection.tsx` | IMPROVE | One fold is fine; Bubble should not need it on more than one page. |
| SET-16 | Old links redirect | Renamed/split pages redirect by anchor (`/integrations` to `/browser`, `/storage` to `/maintenance`, `/beta` to `/labs`). | `W/settingsSearch.ts:1874` | SKIP | No legacy yet. |
| SET-17 | Disconnected / loading | Per page: "Loading…" spinner; "Reconnect <machine> to change its settings."; "Connect an environment to set up its providers." | `R/_chat.settings.tsx:110-140`; `R/_chat.settings.providers.tsx:30-46` | IMPROVE | Bubble: hub offline banner once, not per page. |
| SET-18 | Sidebar entry points | Sidebar foot: Settings (orange dot when an MCP server failed), Pull requests, Issues, Usage, Wrapped; update pill. On a utility page it becomes a "Back" button. Desktop menu `mod+,` opens Settings. | `apps/web/src/components/sidebar/SidebarChrome.tsx:260-380`; `apps/desktop/src/window/DesktopApplicationMenu.ts:283` | IMPROVE | One gear and one usage meter; `mod+,`. |

#### Onboarding (welcome page, first run)

| ID | Feature | Exact behaviour | Source (path:line) | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| SET-19 | First-run gate | Opens `/welcome` by itself only from `/`, only on a fresh install (no onboarding stamp, at most one auto-created thread, no user projects). Older installs with work are stamped done silently. Direct links (Settings) still open. Blank screen while deciding; after 4 s "Still connecting" / "T3 Code could not confirm this workspace." + Reload. Settings read failure: "Could not read settings" + Retry. | `O/FirstRunGate.tsx:1-272` | MATCH | "Setup can never lock you out" is the right rule. |
| SET-20 | Optional cloud sign-in step | Desktop only, before agents: "Welcome to T3 Code" / "Sign in below for the best experience", buttons Sign in with GitHub, Google, email, passkey (rows drawn disabled while loading so Skip never moves), underlined "Skip for now" (remembered). Error toast "Could not sign in" / "Try again, or skip for now." | `O/DesktopSignInStep.tsx:40-316` | SKIP | Bubble's hub is the user's own; no vendor account at step one. Keep the "reserve rows so Skip does not jump" trick. |
| SET-21 | One scrolling page, not a wizard | Max width 768px. Headline: "Set up your agents. Install, sign in, paste a code." becoming "You're set. N agents ready." Bands "Agents", "Projects", "Phone" (label column 96px on the left). Bottom right: primary Start, "Start without an agent" link when none ready; bottom left "Projects · after your first agent is ready". Footer telemetry notice with privacy link. | `O/WelcomePage.tsx:215-520` | IMPROVE | Keep one page and the progressive unlock. Bubble order: first agent first, then send a first message; phone later. |
| SET-22 | Agent list and grouping | Claude Code, Codex, Antigravity always first, whatever their state; then agents already found (ready, then sign-in, then attention, then by name); the rest behind "Add more agents" (logo stack preview, 2-column grid, ACP Registry "Browse"). Fold opens itself if nothing is found. | `apps/web/src/onboarding/welcomePage.logic.ts:1-140`; `O/WelcomePage.tsx:700-960` | MATCH | Fixed order for the big two, everything else folded. |
| SET-23 | Agent detection | State per agent: checking, disabled, install, signIn, ready, attention; computed from server probe (`installed`, `auth.status`, `status`). "Checking <computer>…" while probing; providers refresh on mount. | `apps/web/src/onboarding/providerReadiness.logic.ts:33`; `O/WelcomePage.tsx:730-760` | MATCH | Bubble's node daemon should report these same six states per computer. |
| SET-24 | One row, one action | Closed row: logo, name, account label, and either "Ready" (green check) or one button: Set up / Turn on / Sign in / Install / Update / Details. The first unready agent gets the filled button. | `O/WelcomePage.tsx:780-860`; `O/WelcomeAgentSetup.tsx:521` | MATCH | The single best pattern on the page. |
| SET-25 | Numbered steps in place | Open row shows "Step n of m" with dash segments and a list: 1 Install, 2 Sign in at <host>, 3 Paste the code (device flow: Copy your code, then Enter it at <host>). Future steps at 45% opacity. Done steps collapse to "Installed · <version>" or "<host> opened · Open again". Only one agent open at a time. "Cancel" stops the install or sign-in. | `O/WelcomeAgentSetup.tsx:654,820`; `apps/web/src/onboarding/welcomeSetup.logic.ts:178` | MATCH | Rebuild this exactly. |
| SET-26 | Install by the vendor's script | Server runs the vendor installer; "Show command" reveals it. Claude: `curl -fsSL https://claude.ai/install.sh \| bash`; Codex: `curl -fsSL https://chatgpt.com/codex/install.sh \| CODEX_NON_INTERACTIVE=1 sh`; Antigravity: `curl -fsSL https://antigravity.google/cli/install.sh \| bash` (PowerShell `irm … \| iex` on Windows). Install dirs are appended to the provider PATH. Byte progress: "Installing · X of Y MB" with a 2px bar; else "Starting the official installer…". | `packages/shared/src/vendorCliInstall.ts:5-110`; `O/WelcomeAgentSetup.tsx:820` | MATCH | No Node or sudo needed. Bubble already bundles Node; same show-command transparency. Run it in the agent's VM too. |
| SET-27 | Sign-in without a terminal | Server drives the CLI's auth and streams an interaction: browser URL (button "Open <host>", nothing opens until pressed, popup-safe), optional pasted code (password field, sent as-is, never logged), device code (large mono, Copy code), typed credentials, or "Save your sign-in" plaintext consent when there is no keychain. Fallback "Copy link" if the browser could not open. | `O/WelcomeAgentSetup.tsx:888,1375,1317`; `welcomeSetup.logic.ts:204` | MATCH | Critical for remote computers where localhost callbacks fail. |
| SET-28 | Other ways to sign in | Quiet link expands to the server's other methods (e.g. API key, Anthropic Console) plus "Use a terminal"; switching cancels the running flow first. | `O/WelcomeAgentSetup.tsx:1420` | MATCH | Escape hatch without clutter. |
| SET-29 | Terminal fallback | Inline 256px terminal with the command pre-typed, not run: "Review the command, then press Enter to run it." Re-checks the agent when the command exits. Error: "Could not open the setup terminal." + Retry. | `O/WelcomePage.tsx:1465` | IMPROVE | Bubble removed terminals on personal computers; allow this only inside agent VMs, otherwise show the command to copy. |
| SET-30 | Set up all | Queues every unready guided agent; installs run in parallel; the page then opens them one by one; finishing or cancelling one opens the next. | `O/WelcomeAgentSetup.tsx:148` | LATER | Nice with 2+ agents. |
| SET-31 | Find my projects (consent first) | Row "Bring in your projects — T3 Code can read your Claude Code and Codex session history to find the folders you worked in, and their git remotes." + button "Find my projects" + checkbox (default checked) "Also show my usage stats from these agents, which can read their sign-in to check limits". Nothing is read before the click. | `O/WelcomePage.tsx:973` | MATCH | Consent at the moment of use, one click, honest copy. |
| SET-32 | Import list | Pre-selects git repos active in the last 30 days with at least 3 threads. Master checkbox "Import N projects and their threads", "Review all N" expands a tree grouped by repository with "Other folders", Select all / Select none, thread count and age per row, max height 320px. | `apps/web/src/onboarding/projectImport.logic.ts:8-27`; `O/WelcomePage.tsx:1052,1942` | IMPROVE | Bubble's key first-run win: offer recent repos as workspaces with git worktree support. Skip transcript import at first. |
| SET-33 | Transcript import limits | First user prompt + latest up to 200 messages, no tool activity or attachments; skips >4 GiB files, >32 MiB text, >100,000 records; 100 conversations and 4 GiB per project per pass. | `D/welcome-page.md` (limits not re-checked in server code) | LATER | "Continue my Claude Code session in Bubble" is strong, but not v1. |
| SET-34 | Import is resumable and guarded | Saved selection per computer in local storage; Start is busy ("Importing…"/"Starting…"); leaving is blocked with toast "Finishing setup" / "One moment."; partial failure shows "Some history was not imported"; success "Imported N threads". | `O/WelcomePage.tsx:1652,221` | MATCH | Right way to handle a long first-run job. |
| SET-35 | Phone step | Collapsed "Use T3 Code on your phone / Set up": QR (124px, white tile) to the app store, then T3 Connect state: "Your phone can reach this computer. Sign in to the app with the same account." | `O/WelcomePage.tsx:1246,1302` | IMPROVE | Bubble: one QR that installs and pairs, no cloud account. |
| SET-36 | PATH helper | "Use t3 from any terminal. Adds one line to <file>." + "Add to PATH"; after: "Added to <file>. Open a new terminal to use t3." | `O/WelcomePage.tsx:2194` | SKIP | No Bubble CLI for users. |
| SET-37 | Reopen and deep links | About > Welcome page > Open; Settings > Projects > Import; a chat banner "Set up" lands with that agent already opening. Esc = Back when opened from Settings or a banner. | `R/welcome.tsx:1-105`; `D/welcome-page.md` | MATCH | The banner-to-setup deep link is important: setup is a recurring repair flow, not a one-off. |
| SET-38 | Finish | Stamps `onboardingCompletedAt`, opens a new thread in the landing project; on failure toast "Could not finish setup" / "Your settings could not be saved. Try again." | `apps/web/src/onboarding/firstRun.ts:5`; `C:573` | MATCH | Land in a ready composer, never an empty home. |

#### Providers, accounts, models

| ID | Feature | Exact behaviour | Source (path:line) | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| SET-39 | Provider list and detail | Per environment: list of instances with icon, status dot, account (email redacted until clicked), "Checked <time> ago" + refresh; detail: Account, Launch settings, Environment variables, Models, Appearance, More actions (Remove provider / Reset to defaults). | `W/ProviderSettingsPanel.tsx:340-800`; `W/ProviderInstanceDetail.tsx:189-730` | IMPROVE | Bubble: a list of harnesses per computer with state + Sign in + Update. Nothing else visible. |
| SET-40 | Enabled by default | Codex and Claude on; Cursor/Grok Build, Copilot, fx, Kiro, Muse, Pi, OpenCode, Antigravity off until turned on. Legacy `grok` always off. | `C:2102` | IMPROVE | Bubble: on if detected installed and signed in. |
| SET-41 | Multiple instances per driver | "Add provider" wizard: pick driver, name, accent colour, instance ID, config, env vars, then sign in. | `W/AddProviderInstanceDialog.tsx:285-870` | LATER | Work + personal accounts is a real need; not v1. |
| SET-42 | Second Codex / Claude account | Codex: separate "Account folder" (CODEX_HOME shadow) sharing one config folder so threads continue across accounts. Claude: second `CLAUDE_CONFIG_DIR`. Dialog warns "We do not recommend managing multiple <X> accounts in T3 Code." | `D/providers-codex.md`; `D/providers-claude.md`; `W/MultipleAccountsNote.tsx:10-47` | LATER | Shared-session account switching mid-thread is clever; copy if accounts are added. |
| SET-43 | ChatGPT account connection | Alternative Codex mode: T3 installs its own Codex and signs in by browser; no 5h/weekly limits shown; "Manage usage" link. | `W/AddCodexAccountDialog.tsx:1-190` | SKIP | Two ways to run one harness confuses. |
| SET-44 | Install / update from the app | "Update" runs Homebrew, mise, npm/pnpm/Yarn/Bun/Volta, or the CLI's updater; otherwise "Run it in a terminal, then refresh." + Copy command. "Update all" across machines; sidebar pill. | `W/ProviderInstanceDetail.tsx:103-160`; `apps/web/src/components/sidebar/SidebarProviderUpdatePill.tsx`; `D/updating.md` | IMPROVE | The daemon should just keep harnesses current when idle, with one line in the computer's page. |
| SET-45 | Sign out | Confirm: "Sign out of <X> on <env>? This stops running threads that share this sign-in. Thread history is kept." | `W/ProviderAuthenticationSection.tsx:269` | MATCH | Says what is lost. |
| SET-46 | Environment variables per instance | Name/value rows, each can be marked secret (hidden once saved) or come from 1Password. Rules: "Not saved yet. Enter a name.", "Another variable has this name. Only the last one is used." | `W/ProviderEnvironmentSection.tsx:140-390` | LATER | Needed for routers and gateways only. |
| SET-47 | Model list management | Filter; toggle hides a model from the picker; favorite star; move up/down; custom model ID with options; remove with "Undo" toast. "Turn a model off to hide it from the model picker." | `W/ProviderModelsSection.tsx:190-720` | IMPROVE | Keep only favorite and hide, in the picker itself; no settings page. |
| SET-48 | Provider check timeouts | Env vars like `T3CODE_CLAUDE_PROBE_TIMEOUT_MS`. | `D/install.md` | SKIP | Should never be a user concern. |
| SET-49 | Text generators | Extra OpenAI-compatible or Anthropic endpoints used only for titles, commit text, cleanup; dialog tests the key with a tiny prompt. | `C:1103-1145`; `W/TextGeneratorsSettings.tsx` | SKIP | Bubble uses the agent's own model for titles. |
| SET-50 | Usage sources | CLIProxyAPI hub or HTTP JSON quota source with bearer key. | `C:1070-1081`; `W/UsageProviderSettings.tsx`; `D/usage.md` | SKIP | Niche. |
| SET-51 | Unsigned-in / missing agent in chat | Banner with "Set up" that deep-links to the welcome page for that agent. | `D/welcome-page.md`; `R/welcome.tsx:25-40` | MATCH | Repair where the failure is seen. |

#### Usage and limits

| ID | Feature | Exact behaviour | Source (path:line) | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| SET-52 | Usage modal | Header breadcrumb "Usage > [environments] > [providers]", segmented period (Past 24h / 7 days / 30 days / 90 days, hidden on Limits), segmented Cost / Tokens / Limits, refresh. Last choice stored; first open is Limits, 30 days. | `U/UsagePage.tsx:400-540`; `U/usagePagePreferences.ts:16`; `U/usageShortcuts.ts` | IMPROVE | Bubble: one page, Limits on top, small history below. No environment/provider filters. |
| SET-53 | Consent before reading agent logs | Dialog "Show agent usage?" / "T3 Code reads these from each agent, system-wide. Pick which agents to allow." checkboxes, Don't allow / Allow. Per-agent "Show in Usage" switch later. | `U/UsageAccessDialog.tsx:60-120`; `W/ProviderInstanceDetail.tsx:611` | MATCH | Reading credentials needs a yes. |
| SET-54 | Limit bars with even-pace line | Per account and window (5-hour, weekly, monthly): 24px hit area, 12px rounded bar in provider colour, drains "% left" (or fills "% used" by setting), a 2px vertical tick marking where even spending would be. Tooltip: "68% left · 40% of the window left", "The line is where even spending would be.", "Resets <time> · in 2h". Keyboard focusable with full aria label. | `U/UsageLimits.tsx:124-225` | MATCH | The most useful thing on the page. Put a mini version in the composer/agent header. |
| SET-55 | Pooled accounts | Same account seen on several machines is counted once; pooled segments per provider with an account popover (plan, even pace). Empty: "No provider on the selected environments reports subscription limits." | `U/UsageLimitsPooled.tsx:176-970`; `packages/shared/src/usageLimits.ts:435-750` | MATCH | Bubble has many computers on one login: dedupe by account or numbers double. |
| SET-56 | Reset credits | Confirm "Use a reset credit?" / Use credit; shows "Using…". | `U/UsageLimits.tsx:325-400` | LATER | Vendor-specific but valuable when stuck. |
| SET-57 | `/usage-limits` in chat | A composer banner with the current account's bars, without running the agent; also an optional thread details card row. | `apps/web/src/components/chat/ComposerUsageLimits.tsx:60-200` | MATCH | One slash command, no page visit. |
| SET-58 | Limit-hit recovery banner | When a run stops on a limit: inline links "Resume at reset" / "Cancel auto-resume", "Snooze until reset" / "Wake now", "Resumes <time>", "Copy request for admin". | `apps/web/src/components/chat/UsageLimitRecoveryBanner.tsx:110-230` | MATCH | For a daily user this is the moment that matters. Bubble: auto-resume on by default. |
| SET-59 | Fallback model notice | "Using <model>" / "<provider> is out of usage · resets <time>" + "Use <default>". | `ComposerUsageLimits.tsx:85` | LATER | Good once two harnesses are common. |
| SET-60 | Cost/token history | Totals (processed tokens, cached, uncached, cache savings, by type, by speed), hourly/daily chart, breakdown by Model or Hour/Day; "API estimate"; "Unpriced" rows with "Set price". Skeletons while loading; partial: "Totals are partial while selected environments scan." | `U/UsagePage.tsx:630-1540`; `U/UsageProviderChart.tsx` | LATER | Vanity for subscription users. |
| SET-61 | Model prices and aliases | Table to set $/M tokens per model and "Map to" aliases. | `U/UsagePriceOverrides.tsx:400-460`; `C:1820,1824` | SKIP | Maintenance chore. |
| SET-62 | History retention | 92 days by default, `usageHistoryRetentionDays` in settings.json only; views cap at 90. | `C:1816`; `D/usage.md` | MATCH | Hard-coded. Keep 90 days, no setting. |
| SET-63 | CLI JSON usage | `t3 usage limits\|tokens\|cost`. | `D/usage.md` | SKIP | Agents can ask the hub. |
| SET-64 | Wrapped 2026 | Year-in-review story (about 16 slides, titles like "Night Shift", share card), gift icon with dot in the sidebar, `/wrapped`. "Not enough prompts." below a minimum. Transport: Back / Pause-Play / Replay / Next. | `apps/web/src/components/wrapped/WrappedPage.tsx:215-330`; `slides.tsx`; `titles.ts` | SKIP | Marketing. About 6,700 lines. |

#### Tools (MCP), skills, secrets, permissions

| ID | Feature | Exact behaviour | Source (path:line) | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| SET-65 | One MCP list for every agent | Settings > Tools > "MCP servers" + "Add server"; T3 injects them into every harness session; never edits the harness's own config. | `W/ToolsSettingsPanel.tsx:105-320`; `D/tools.md` | MATCH | Same as Bubble's "agents add their own tools" layer; one list on the hub. |
| SET-66 | Found in your agents | Lists servers from Claude/Codex/etc. config files; "Add" copies one; badges "Already in T3 Code.", "Uses SSE, which T3 Code doesn't support."; keys must be re-entered. | `W/ToolsSettingsPanel.tsx:1056-1250` | MATCH | Great first-run aid: import, do not retype. |
| SET-67 | Needs attention | Failed servers section with "Failed to start in <provider>" + "Open thread"; nav row and sidebar dot "N MCP servers need attention". | `W/ToolsSettingsPanel.tsx:186-230`; `W/SettingsSidebarNav.tsx:480-520` | MATCH | Surface failures where the user already is. |
| SET-68 | OAuth sign-in through a gateway | "Sign in" on a server; T3 holds the token and proxies; manual "Finish sign-in" paste for remote. Remove: "Remove <server>?"; "Signed out of <server>". | `W/ToolsSettingsPanel.tsx:600-740`; `D/tools.md` | MATCH | Tokens live on the hub, not in each agent. |
| SET-69 | Lazy start of command servers | Tool list cached; server starts on first call; per-server "Start with every session". | `D/tools.md`; `C:1693` | LATER | Performance detail; no visible toggle needed. |
| SET-70 | Remembered tool approvals | "T3 Code tools" fold lists Codex "Always allow in this project" grants; revoke / Reset all. | `W/ToolsSettingsPanel.tsx:320-330`; `C:1832` | IMPROVE | Show grants on the agent profile. |
| SET-71 | Skills hidden per environment | `disabledSkills` array, file only; only some harnesses obey. | `C:1836`; `D/tools.md` | LATER | Per-agent skill switches belong on the agent profile. |
| SET-72 | Permission modes | Supervised, Auto-accept edits, Auto, Full access; per thread via composer (`mod+shift+a`); default for new threads is Full access. | `packages/contracts/src/providerPolicy.ts:32`; `D/permission-modes.md` | IMPROVE | Same four are understandable; Bubble's default should be Full only inside agent VMs, ask-first on a person's computer. |
| SET-73 | Git hook prompt | Below Full access, a PR push that would run local hooks asks every time, naming the hooks; no "always allow". | `D/permission-modes.md` | MATCH | Bubble already treats repo hooks as a risk. |
| SET-74 | Secret request card | Agent calls `request_secret`; private card in the thread; "Save securely" / "Decline"; value never in history; for shell use written to a private temp file readable ~24 h. | `D/secrets.md` | MATCH | Bubble has a vault; the in-chat card is the right UI. |
| SET-75 | Pasted keys become chips | Pasting keys (OpenRouter, Anthropic, OpenAI, GitHub formats) makes chips; "Secure key"/"Secure all" or "Paste as is" with confirm; `mod+shift+v` skips detection. | `D/secrets.md` | MATCH | Stops keys landing in transcripts. Owned by the composer section, listed for completeness. |
| SET-76 | 1Password providers | Settings > Secrets > Add provider; credential fields accept `op://vault/item/field` with a check button. Empty: "No secret providers configured." / "Add a 1Password account, then pick it as the source of a provider variable." | `W/SecretsSettings.tsx:54-180`; `W/SecretSourceInput.tsx` | LATER | Bubble's own vault first. |
| SET-77 | Managed policy (MDM) | Admin JSON locks settings, caps permission mode, providers, clients, telemetry; signed remote policy; server refuses to start on a bad one. Rows show "Managed by <org>". | `D/managed-policy.md`; `W/settingsLayout.tsx` | SKIP | Enterprise. |
| SET-78 | Broadcast mode (screen redaction) | Blurs detected emails, IPs and API keys on screen; copied text unchanged. Emails are also click-to-reveal everywhere by default. | `C:700`; `W/LabsSettingsPanel.tsx:204`; `W/RedactedSensitiveText.tsx` | IMPROVE | Keep click-to-reveal for emails; drop the mode. |

#### Connections, devices, sharing, access

| ID | Feature | Exact behaviour | Source (path:line) | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| SET-79 | Environments page as a map | A pannable canvas of machines and links: drag a plus onto a machine to link, Shift-click/Shift-drag multi-select, "Find a machine", detail panel with addresses, "Last reached", Forget. Hints: "Select a machine to manage it." | `W/EnvironmentsMap.tsx:200-1012`; `W/EnvironmentsMapDetails.tsx` | SKIP | About 3,300 lines for something a list does. |
| SET-80 | Environment row | Status text (This device, In use, Connecting, Not connected, Sign-in refused), version, "Update available: a → b", pin, switch off, routes, remove from this device, copy MCP URL, copy trace ID. | `W/SavedEnvironmentRows.tsx:150-590` | IMPROVE | Computer row: name, icon, online, version, Update, Remove. |
| SET-81 | Add environment | Dialog tabs "Remote link" (Host + Pairing code; pasting a full pairing URL fills both) and "SSH" (host suggestions, username, port; app downloads runtime and starts the server). Toasts "Environment connected" / "Route added" / "Could not add backend". | `W/AddEnvironmentDialog.tsx:190-710` | IMPROVE | Bubble's daemon dials out: one "Add computer" with a single command or QR. |
| SET-82 | Pairing link | "Create link" dialog: optional label ("e.g. Living room iPad"), permissions with presets (Read only, Standard), then QR + copy link + copy code; one-time, 5 minutes; Revoke; "It may have been used already. This connection can't tell." | `W/AuthorizedClientsSettings.tsx:113-620`; `apps/server/src/auth/PairingGrantStore.ts:326` | MATCH | Same flow for pairing the iPhone. Drop the scope editor. |
| SET-83 | Pair screen | `/pair`: "Pair with this environment", "Pairing token" field, Continue / Reload app; token from URL is stripped then auto-submitted; error "This one-time pairing token was already submitted. Request a new pairing link." | `apps/web/src/components/auth/PairingRouteSurface.tsx:27-290` | MATCH | Auto-submit + strip from URL is the right handling. |
| SET-84 | Client list | One table of every device/browser (Devices, Other clients, Pairing links), last seen per environment, revoke one or "Sign out all other clients". Sessions expire after 30 days unused. | `W/AccessClientsSettings.tsx:179-750`; `apps/server/src/auth/SessionStore.ts:496` | MATCH | One list with revoke is essential. |
| SET-85 | 20 permission scopes | Per client scopes (orchestration, settings, providers, terminal, filesystem, access, relay...); "Your permissions" table. | `packages/contracts/src/auth.ts:31-75`; `W/AccessSettingsSection.tsx:195-260` | SKIP | One person: a device is trusted or it is not. Keep at most "read-only". |
| SET-86 | Network access / Tailscale HTTPS | Switches that restart the desktop server, each with a confirm dialog explaining who loses access. | `W/ConnectionsSettings.tsx:520-630,1335-1580` | LATER | Bubble's Tailscale onboarding already covers reach. |
| SET-87 | T3 Connect relay | Vendor cloud tunnel: every signed-in device reaches the host; device approval with short code; free tier 3 hosts. | `W/AccessSettingsSection.tsx:100-160`; `D/remote-access.md` | SKIP | Bubble is self-hosted. |
| SET-88 | Load balancing | Per machine Prefer / Normal / Less often / Manual only, to pick a host for new threads. | `W/LoadBalancingSettings.tsx`; `C:484-485` | SKIP | Agents are bound to a computer in Bubble. |
| SET-89 | Linked environments | Agents on one server drive threads on another; one-way or two-way links with pairing code. | `W/LinkedEnvironmentsSettings.tsx:134-780` | SKIP | The hub already does this. |
| SET-90 | Guest links | Labs. Share one thread; guest types a name; each message waits for owner approval; 24 h; "This link has ended or is not valid" / "Ask the owner for a new link. Each link works in one browser." | `apps/web/src/components/guest/GuestPage.tsx:256-800`; `D/guest-links.md` | SKIP | Single user product. |
| SET-91 | Devices (simulators) | Use iOS/Android simulators from chat; local, SSH, EAS, simlock hosts; separate "Agents can use devices". | `W/IntegrationsSettings.tsx:885-1060`; `W/DeviceSourcesSettings.tsx:632` | LATER | Useful only when building the Bubble iPhone app; not a v1 settings page. |
| SET-92 | WSL backend | Windows-only toggles with confirm dialogs. | `W/ConnectionsSettings.tsx:870-1000` | SKIP | Not a platform concern yet. |

#### Maintenance, diagnostics, updates, about

| ID | Feature | Exact behaviour | Source (path:line) | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| SET-93 | Storage cleanup report | "Delete now" (disabled: "Turn on a cleanup rule to use this."); "Last run <ago>. X recovered." or "Cleanup hasn't run yet."; list of removed / kept / failed with reasons. | `W/StorageSettings.tsx:340-580`; `C:1455-1490` | IMPROVE | Bubble worktrees: remove automatically when merged and clean; show disk used per computer. |
| SET-94 | Worktree safety rules | Never removes active or shared worktrees; default keeps anything uncommitted; kept worktrees still lose ignored `node_modules` and CACHEDIR-tagged caches (only if over 50 MB). | `D/project-settings.md`; `C:1270-1300` | MATCH | Exactly the rules Bubble needs, with no settings. |
| SET-95 | Database reclaim | "Reclaim freed database space" offered from 1 GiB reclaimable; "Restarts T3 Code there. It will be offline for about N min." | `W/DatabaseStorageNotice.tsx:53-160`; `C:1413-1455` | LATER | SQLite hub will need it eventually; do it automatically. |
| SET-96 | Process diagnostics | Live child processes with CPU/memory; send signals ("Send SIGKILL to process N? This cannot be handled by the process."); resource history; trace spans; logs folder. | `W/DiagnosticsSettings.tsx:230-1420`; `W/ResourceTelemetryDiagnostics.tsx` | IMPROVE | One "what is running on this computer" list with Stop, on the computer page. No charts. |
| SET-97 | OTLP export | Three URL fields + Save; "Saved. Restart the server to apply." | `W/TelemetryExportSettings.tsx:181-330` | SKIP | Developer-of-the-app tool. |
| SET-98 | Copy version / trace ID | Version is a click-to-copy code label; failures carry a copyable trace ID. | `W/AboutVersionTitle.tsx`; `W/SavedEnvironmentRows.tsx:200` | MATCH | Cheap support aid. |
| SET-99 | Update everything | Sidebar pill: hover previews what will update, click runs app + servers + providers, confirm lists skipped machines and active threads that pause/resume; restart countdown with "Later". | `apps/web/src/components/sidebar/SidebarUpdatePill.tsx:250-490`; `UpdateEverythingDialog.tsx`; `D/updating.md` | MATCH | One button for hub + daemons + harnesses. |
| SET-100 | Background download of updates | Always-on machines pre-download; laptops download on click; never restarts by itself; metered networks wait. | `D/updating.md` | MATCH | Do not interrupt work. |
| SET-101 | Continue threads after restarts | On by default; resumes after update/crash/reboot; not those waiting on you; stops after 3 crash recoveries of one turn. | `C:1576`; `D/updating.md` | MATCH | Must-have for agents; no setting needed. |
| SET-102 | Keep awake while agents work | On by default; OS sleep inhibitor; lid close still sleeps. | `C:1580`; `D/diagnostics.md` | MATCH | Same on the node daemon, no setting. |
| SET-103 | Background service and `t3` CLI | `t3 service install/status/restart`, `t3 up`, `t3 pair`, `t3 doctor`, `t3 triage`. | `D/cli.md`; `D/background-service.md` | LATER | Daemon service yes; a large CLI no. |
| SET-104 | Agent feedback | Agents can file a report the user previews and approves; Off / On request (default) / Auto. | `C:1566`; `W/SettingsPanels.tsx:2594` | SKIP | Bubble has its problem report form. |
| SET-105 | About page | Version + Check for Updates, update track, `t3` command, mobile app QR popovers, welcome page, privacy policy, open source licences; "Organization" row when managed. | `W/SettingsPanels.tsx:2792-2886` | IMPROVE | Version, Update, Phone QR, licences. |

#### SnapShots (window capture) and archive

| ID | Feature | Exact behaviour | Source (path:line) | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| SET-106 | Capture any window into the draft | Global shortcut (default both Shift keys) captures the window plus app name, title and accessibility text, attaches to the current or a new draft, raises the app. macOS needs Screen Recording (and Accessibility for text). | `C:229-280,686-698`; `D/snap-shot.md` | LATER | Very useful for "fix this screen" while building a product. Make it a Mac app shortcut, no settings page beyond on/off. |
| SET-107 | Setup assistant | Step dialog: "Check capture access", "Allow snapshots", "Capture is ready / Next, choose your shortcut", test capture; per Linux compositor variants. | `W/SnapShotSetupDialog.tsx:148-200`; `W/SnapShotSettings.logic.ts` | LATER | Keep the Mac path only. |
| SET-108 | Archive page | Search "Search archived threads", grouped by project with favicon, restore/delete. Empty: "No archived threads" / "Threads you archive stay here and can be restored at any time." with two tiles ("Archive a thread: From its menu in the sidebar." / "Settled threads: Cleared from Settled.") | `W/ArchivedThreadsPanel.tsx:390-500` | IMPROVE | Archive belongs in the sidebar or chat search, not Settings. |
| SET-109 | Projects page | Pick a project: name, icon (emoji, monogram, image), pin, archive, checkouts, actions (scripts), repositories, Danger zone. Invalid t3.json: "t3.json is invalid". | `W/ProjectsSettings.tsx:70-150`; `W/ProjectSettingsPanel.tsx:384-640` | IMPROVE | A project page reached from the project, not from Settings. |
| SET-110 | Scheduled tasks page | Task list/editor with examples tiles; "Delete \"<title>\"? This cannot be undone."; webhook URL rotate and delivery log. | `W/ScheduledTasksSettings.tsx:528-1600` | SKIP | Not a setting here. Bubble routines are a top-level feature, not a setting. |
| SET-111 | Keybinding editor | Searchable table, record a shortcut, "when" condition builder, conflict warnings "Conflicts with X.", Unassign / Reset; edits `keybindings.json`. | `W/KeybindingsSettings.tsx:150-1760` | SKIP | A read-only shortcut sheet is enough. |

### Settings catalogue

Every user-facing setting. "Device" = saved per browser/app (ClientSettings); "Server" = per environment.

#### General (device unless noted)

| ID | Setting | Default and effect | Source | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| SET-120 | Thread notifications | Off. Off / Notifications only / Sound only / Notifications with sound; finish, fail, needs input. | `C:465`; `W/NotificationSettings.tsx:10-51`; `apps/web/src/threadNotifications.ts:9` | IMPROVE | One switch, default ON after OS permission. |
| SET-121 | Only when a thread needs you | Off. Mutes finished turns; disabled when notifications Off. | `C:472`; `W/SettingsPanels.tsx:896` | IMPROVE | Make this the built-in behaviour. |
| SET-122 | In-app notifications | Off. Toast for other threads while focused. | `C:471` | SKIP | Sidebar state shows it. |
| SET-123 | T3 Connect join requests | On. OS notification when a machine asks to join; dismiss mutes 24 h. | `C:468` | SKIP | No relay. |
| SET-124 | Navigation entries | All shown. Hide Pull requests / Issues / Usage etc. | `W/SidebarNavigationSettings.tsx:30-91` | SKIP | Few entries. |
| SET-125 | Project grouping | On ("repository"). Merge same repo across machines. | `C:648`; panel `:950` | SKIP | Always on. One right answer. |
| SET-126 | Project order | Last message (`updated_at`); created, manual. | `C:655` | SKIP | Recency. |
| SET-127 | Working section | On. Sidebar shelf for running threads. | `C:646` | SKIP | Always on. Fixed layout. |
| SET-128 | Unpin confirmation | Off. | `C:544` | SKIP | Undo instead. |
| SET-129 | Archive confirmation | Off. | `C:541` | SKIP | Undo instead. |
| SET-130 | Delete confirmation | On. | `C:543` | SKIP | Always confirm. Destructive stays confirmed. |
| SET-131 | Terminal close confirmation | On. | `C:542` | SKIP | Confirm only if a process runs. Behaviour, not setting. |
| SET-132 | Quit shortcut | Hold (also two quick presses); Direct, Double press. | `C:537`; panel `:1166` | SKIP | Hold. Keep hold-to-quit, no choice. |
| SET-133 | Show usage consumed | Off. Bars fill to used instead of draining. | `C:482` | SKIP | Show left. One convention. |
| SET-134 | Language | `en`; "System default" follows OS. | `C:685` | LATER | English first. |
| SET-135 | Time format | locale / 12h / 24h. | `C:661` | SKIP | Follow the OS. |
| SET-136 | Telemetry level | Minimal (Off/Minimal/Full); turning off asks "Turn telemetry off?"; unreadable value counts as Off. Server also stores one; lower wins. | `C:705,1572`; `W/TelemetrySettings.tsx:150-305` | SKIP | Bubble sends only opt-in problem reports. |

#### Chat (device)

| ID | Setting | Default and effect | Source | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| SET-137 | Rich text composer | On. Live Markdown while typing. | `C:595` | SKIP | On. Pick one composer. |
| SET-138 | Send shortcut | Enter. Or mod+Enter for multiline, or always mod+Enter. | `C:596` | MATCH | The one composer preference people fight about. |
| SET-139 | Resize image attachments | On: max 2000px edge. | `W/SettingsPanels.tsx:1427` | SKIP | Always. Internal. |
| SET-140 | Show skills in slash menu | On. `$` always lists skills. | `C:609` | SKIP | Just show them. |
| SET-141 | Follow-up behavior | Steer (or Queue); modifier does the opposite once. | `C:599` | MATCH | Steer, modifier queues. Keep the behaviour; setting optional later. |
| SET-142 | Open subagents and side chats in | Side panel / Main view; mod-click does the other. | `C:602` | SKIP | Side panel + mod-click. |
| SET-143 | Open file links in | Dialog / Side panel. | `C:605` | SKIP | Side panel. |
| SET-144 | Open threads at your last message | Off. | `C:620` | IMPROVE | Make it the behaviour. Reading a long reply from its start is better; no toggle. |
| SET-145 | Tool calls in chat | Show all / Hide successful / Hide all / Zen; approvals and errors always show. | `C:617`; panel `:1684` | IMPROVE | Default collapsed groups; per-thread expand instead. |
| SET-146 | Screen reader announcements | Status only / Status and messages / Everything. | `C:623` | LATER | Accessibility; do status by default. |
| SET-147 | Screen reader window title | Off. Status + thread name in window title. | `C:626` | LATER | Same. |

#### Appearance (device)

| ID | Setting | Default and effect | Source | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| SET-148 | Color scheme | System / Light / Dark (3 preview tiles); `mod+alt+shift+a` cycles. | `W/ThemeSettings.tsx:721-755` | MATCH | Required. |
| SET-149 | Themes | Built-in and custom themes, light/dark mix, editor with custom CSS, VS Code import, server-published themes. `mod+alt+a`. | `W/ThemeSettings.tsx`; `ThemeEditorPanel.tsx`; `D/appearance.md` | SKIP | One designed neutral theme. |
| SET-150 | Contrast | 100% (50-200, step 5). | `C:171-177,486`; `W/AppearanceSettingsPanel.tsx:178` | SKIP | Get contrast right; honour OS increase-contrast. |
| SET-151 | Glass opacity | 80% (40-100, step 5) for menus, dialogs, composer. | `C:160-169,551` | SKIP | Taste knob. |
| SET-152 | Shared panel width | Off: each thread keeps its panel width. | `C:582` | SKIP | One shared width. Less surprise. |
| SET-153 | Chat width | Comfortable / Wide / Full. | `C:478` | LATER | Bubble already caps the pill. |
| SET-154 | HTML preview width | Match chat / Wide / Full. | `C:479` | SKIP | Auto. |
| SET-155 | Effort display | Word / Bars. | `C:483` | SKIP | Word. |
| SET-156 | Render math | Off. | `C:703` | SKIP | Always on if cheap. Not a choice. |
| SET-157 | Panel animations (Advanced) | 0 ms (0-400, step 25) with live preview. | `C:178-186,490` | SKIP | 0. Matches the owner: working UI does not animate. |
| SET-158 | Environment identification (Advanced) | Artwork; nightly/dev artwork, version pill, none. | `C:206-216,548` | SKIP | Internal builds only. |
| SET-159 | Composer context (Advanced) | Off: branch/worktree strip hides after thread starts. | `C:579` | SKIP | Always visible. For coding you always want the branch. |
| SET-160 | Sidebar thread rows | Drag items between top/title/bottom lines, live preview. | `C:641`; `W/SidebarRowLayoutRow.tsx` | SKIP | About 1,000 lines to avoid a design decision. |
| SET-161 | Thread details items | Show/hide and reorder card rows. | `C:631-636`; `W/ThreadDetailsItemsRow.tsx` | SKIP | Same. |
| SET-162 | Interface font + size | System; 16px (12-20). | `C:554,568`; `W/TypographySettings.tsx:80-110` | SKIP | Use zoom (`mod +/-`). |
| SET-163 | Monospace / Code font + size | System mono; 13px (10-18). | `C:560,566` | LATER | Developers do ask. |
| SET-164 | Separate fonts | Off; splits prompt/code/terminal. | `W/TypographySettings.tsx:311` | SKIP | |
| SET-165 | Prompt font + size | 14px (12-20). | `C:557,567` | SKIP | |
| SET-166 | Terminal font + size | 12px (8-20). | `C:563,569` | LATER | With terminal. |
| SET-167 | Font smoothing | On (grayscale on macOS). | `C:571` | SKIP | |
| SET-168 | Word wrap | On for code, diffs, previews. | `C:699` | SKIP | Toolbar toggle. Set in place. |

#### Diffs and pull requests (device)

| ID | Setting | Default and effect | Source | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| SET-169 | Diff layout | Stacked / Side by side; toolbar changes it too. | `C:547` | SKIP | Not in Settings. Toolbar toggle, remembered. |
| SET-170 | Hide whitespace changes | On. | `C:546` | SKIP | Not in Settings. Same. |
| SET-171 | Default diff file state | Collapsed. | `C:545` | SKIP | Auto by size. |
| SET-172 | Diff colors | Red & green / Blue & orange. | `C:475` | LATER | Colour-blind option. |
| SET-173 | Open panels proactively | Off; else subagents/PRs, or Changes for 3+ files or 50+ lines. | `C:608`; panel `:1992` | SKIP | Never open panels by itself. |
| SET-174 | Open pull requests in T3 Code | On. | `C:593` | SKIP | mod-click opens browser. |

#### Threads (server unless noted)

| ID | Setting | Default and effect | Source | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| SET-175 | Default model | null = automatic. Per project. | `C:1620`; `W/ProjectDefaultsSettings.tsx:158-245` | IMPROVE | Per agent on its profile; "last used" otherwise. |
| SET-176 | Fallback model | None; used when default provider is out of usage. | `C:1623`; `:290` | LATER | |
| SET-177 | Permissions | Full access. | `C:1626`; `:388` | IMPROVE | Per agent, safe on personal computers. |
| SET-178 | Workspace for new threads | Inherit t3.json else local checkout; or new worktree. | `C:1745`; `:242` | MATCH | As a composer control. Needed daily, but in the composer, remembered per project. |
| SET-179 | Add project starts in | empty = `~/`. | `C:1753` | SKIP | |
| SET-180 | Clone into host folders | Off (`host/owner/repo`). | `C:1755` | SKIP | |
| SET-181 | Snooze options | 1 h, 3 h, today 18:00, tomorrow 09:00, Monday 09:00; max 8. | `C:150-157,1658`; `W/SnoozePresetsSettings.tsx` | SKIP | Fixed list. |
| SET-182 | Resume after usage limits | Off. | `C:1657` | IMPROVE | Default on, no setting. |
| SET-183 | Snooze until limits reset | Off. | `C:1656` | SKIP | Covered by 182. |
| SET-184 | Auto-settle merged threads | On. | `C:1705` | SKIP | Always. Merged = done. |
| SET-185 | Auto-settle inactive threads | On, 7 days (1-90). | `C:1649`; `C:118` | SKIP | Fixed. |
| SET-186 | Keep threads with a PR | Off. | `C:1702` | SKIP | |
| SET-187 | Text generation model | codex `gpt-6-luna`, effort low. | `C:1756`; `packages/contracts/src/model.ts:150-153` | SKIP | Pick automatically the cheapest signed-in model. |
| SET-188 | Suggest next prompt | On; ghost text, Tab accepts; costs an extra cached request. | `C:1687` | LATER | Default off. Costs usage. |
| SET-189 | Thread title instructions | Empty. | `C:1770` | SKIP | |
| SET-190 | Response streaming | "Show finished paragraphs" (or "Wait for the full response"). | `C:1563` | SKIP | Paragraphs. |
| SET-191 | Compact idle threads | "When you return" (chip next to Send); "Before the cache expires (beta)"; Never. Claude over 200k tokens; per instance override. | `C:1652-1655`; `D/providers-claude.md` | IMPROVE | Copy the "Compact" chip; no setting. |

#### Worktrees and source control (server, per project)

| ID | Setting | Default and effect | Source | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| SET-192 | Worktree location | T3 home. | `C:1554`; `W/StorageSettings.tsx:77` | SKIP | |
| SET-193 | Start from remote | On: base on tracked remote branch. | `C:1746`; `W/WorktreesSettings.tsx:29` | SKIP | Always. |
| SET-194 | Submodules | Recursive; top only; skip. | `C:1750` | LATER | Auto. |
| SET-195 | Branch naming | Static prefix `t3`; or semantic; or custom instructions. | `C:1771-1775`; `W/BranchNamingSettings.tsx` | SKIP | Fixed `bubble/<slug>`; an agent can be told otherwise. |
| SET-196 | Cleanup: delete after idle days / after settled / on merge / on delete / unchanged; keep-when | All off/null; keep-when "uncommitted changes". | `C:1493-1502` | IMPROVE | Automatic on merge, no settings. |
| SET-197 | Browser captures and logs retention | Never. | `C:1503-1506` | SKIP | Fixed 30 days. |
| SET-198 | Automatically pull | Off: fast-forward clean default branch. | `C:1610` | LATER | Agents can pull. |
| SET-199 | Remove agent credits when merging | Off. | `C:1776` | LATER | |
| SET-200 | Default merge method | null = last selected on this device. | `C:1789` | SKIP | Last used. |
| SET-201 | Commit and PR writing style | Repository conventions; conventional commits; custom. | `C:1190-1200,1777` | SKIP | The agent follows the repo. |
| SET-202 | Follow pull request templates | On. | `C:1198` | SKIP | Always. |
| SET-203 | Source control writer model | Off = text generation model. | `C:1780` | SKIP | |
| SET-204 | Review guides, guide model, instructions | Off. Adds a "Guide" tab to PRs. | `C:1783-1787` | LATER | Idea worth keeping for review. |
| SET-205 | Source control accounts/tokens per host | Detected from `gh`, `glab` etc.; tokens optional; per owner/repo account choice; Rescan. Empty: "Nothing detected yet". | `W/SourceControlSettings.tsx:430-650`; `D/source-control.md` | IMPROVE | GitHub only: use `gh` login, show account, done. |
| SET-206 | Issue trackers, pull request sharing | Linear/Jira connect and project binding; routing across machines. | `W/IssueTrackerSettings.tsx`; `W/PullRequestRoutingSettings.tsx` | SKIP | Agents reach these via connectors. |

#### Providers, tools, browser, devices (server unless noted)

| ID | Setting | Default and effect | Source | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| SET-207 | Command (binary path) | `codex` / `claude` / automatic. | `C:830,908` | LATER | Only when detection fails. |
| SET-208 | Config folder / Account folder / Launch arguments / Auto-compact after | Empty. | same block | SKIP | Bubble deliberately ignores personal harness config. |
| SET-209 | Display name, accent colour, Show in Usage | Driver name; none; asked. | `W/ProviderInstanceDetail.tsx:611-730` | SKIP | |
| SET-210 | Provider update checks | On. | `C:1574` | SKIP | Always. |
| SET-211 | Automatically update provider CLIs | Off; else when idle, release at least a day old, one retry a day later. | `C:1575`; `D/updating.md` | IMPROVE | Default on. Copy the idle + 1-day rule. |
| SET-212 | Health check interval | 5 min; 0 disables. | `C:1254-1255,1713` | SKIP | |
| SET-213 | Agent browser access | On. | `C:1586` | MATCH | Per agent. |
| SET-214 | Default browser profile / profiles | "default"; separate cookie jars, import from browsers. | `C:529-533`; `W/IntegrationsSettings.tsx:1388` | LATER | |
| SET-215 | Default viewport, zoom, appearance | Fill; 100%; system. | `C:493-499` | SKIP | Not in Settings. Browser toolbar. |
| SET-216 | Recording frame rate, key presses, mouse presses | 30 fps; off; off. | `C:502-508` | SKIP | |
| SET-217 | Open links in | System browser (or in-app). | `C:512` | SKIP | System; in-app for localhost. |
| SET-218 | Search engine / custom URL | DuckDuckGo. | `C:516-521` | SKIP | |
| SET-219 | Auto-show floating preview | On. | `C:525` | SKIP | |
| SET-220 | Use devices / Agents can use devices / Device sources | Off; off; none. | `C:1641-1648` | LATER | |

#### Voice (mixed)

| ID | Setting | Default and effect | Source | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| SET-221 | Transcribe with | Auto on same computer; else unset until chosen; Apple, environment, OpenAI, xAI, OpenRouter, ElevenLabs. | `W/VoiceSettingsPanel.tsx:1586`; `D/voice-input.md` | IMPROVE | Apple/Mac built-in by default, no picker. |
| SET-222 | Model + download; Models list; Use existing | Parakeet unified en 0.6b (local). | `C:1594`; panel `:1188` | SKIP | Ship one model. |
| SET-223 | Language / Translate to English | Auto; off. | `C:672-673` | MATCH | Language only. |
| SET-224 | Your dictionary / project dictionary | Empty; max 100 entries. | `C:674,1602` | LATER | Auto from project names. |
| SET-225 | Clean up transcripts / instructions / cleanup model / correction cue | Off; default; follows text model; empty. | `C:678-683,1604` | LATER | On/off only. |
| SET-226 | Raw audio | Off: attach the recording for audio models. | `W/VoiceSettingsPanel.tsx:1857` | SKIP | |
| SET-227 | Microphone priority, test | Empty list (system default). | `C:667` | SKIP | System default. |
| SET-228 | Dictation shortcut mode | Auto (tap toggles, hold to talk). | `C:670` | MATCH | The Auto behaviour, no setting. |
| SET-229 | Silence filtering, filler removal, streaming | On, on, on. | `C:675-677` | SKIP | On. |
| SET-230 | Hardware, unload model | Auto; 15 min. | `C:1597-1598` | SKIP | |
| SET-231 | Read aloud | Off; provider, voice, speed 0.7-1.5 (1.0). | `packages/contracts/src/readAloud.ts:45-66` | LATER | Bubble has its own voices. |

#### SnapShots (device)

| ID | Setting | Default and effect | Source | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| SET-232 | Enable | Off. | `C:686` | LATER | |
| SET-233 | Include app text | On. | `C:687` | SKIP | On. |
| SET-234 | Capture shortcut | Both Shift keys (or modifier pair / chord). | `C:229-270,690` | LATER | Fixed. |
| SET-235 | Sound on/off and choice, flash, animations | On, soft-pop, on, on. | `C:693-698` | SKIP | One sound, one flash. |

#### Sharing, maintenance, about, labs

| ID | Setting | Default and effect | Source | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| SET-236 | Environment name and icon | Machine name; auto icon. | `C:1739-1743` | MATCH | Naming computers helps. |
| SET-237 | Require approval for new devices | Off. | `C:1582` | IMPROVE | Always for new devices. |
| SET-238 | Preview tunnel | On: other devices can open this machine's localhost. | `C:1588` | MATCH | Behaviour, no setting. Essential for seeing dev servers from the Mac app/phone. |
| SET-239 | Publish agent activity, Hold webhooks, T3 Connect, Network access, Tailscale HTTPS, WSL | Relay and exposure switches. | `W/AccessSettingsSection.tsx:100-160`; `W/ConnectionsSettings.tsx` | SKIP | |
| SET-240 | Load balancing | Off. | `C:484` | SKIP | |
| SET-241 | Continue threads after restarts | On. | `C:1576` | MATCH | No setting. |
| SET-242 | Keep awake while agents work | On. | `C:1580` | MATCH | No setting. |
| SET-243 | Background activity profile | Balanced (Performance, Battery saver, Advanced with 4 pause switches and 2 intervals; git fetch 30 s, probe 5 min). | `C:1250-1275,1706`; `packages/shared/src/backgroundActivitySettings.ts:24-57` | SKIP | Pick Balanced and hard-code it. |
| SET-244 | OpenTelemetry URLs | Empty. | `C:1180-1182` | SKIP | |
| SET-245 | Agent feedback | On request. | `C:1566` | SKIP | |
| SET-246 | Update track | Stable / Nightly; switching moves connected machines together. | `W/SettingsPanels.tsx:356-462` | LATER | Beta switch. |
| SET-247 | Boring sidebar; Two-line rows | Off; off. Group threads in project folders. | `C:610-611`; `W/LabsSettingsPanel.tsx:107,181` | IMPROVE | Make folders the only layout. A coding sidebar should be by project by default. |
| SET-248 | Thread groups; Group tint | Off; off. | `C:1679,647` | SKIP | |
| SET-249 | Broadcast mode | Off. | `C:700` | SKIP | |
| SET-250 | Keep running in tray | Off (Windows/Linux). | `C:540` | SKIP | Daemon is a service. |
| SET-251 | Thread pop-out windows | Off. | `C:614` | LATER | Always available. |
| SET-252 | Guest links | Off. | `C:1674` | SKIP | |
| SET-253 | Workflows; Skipped runs kept | Off; 500 (0-10,000). | `C:1681-1683` | SKIP | |
| SET-254 | Background compaction | Off. | `C:1689` | LATER | Auto. |
| SET-255 | Fast worktree checkout | Off: pre-create while typing; APFS clone on Mac. | `C:1556`; `D/project-settings.md` | MATCH | On, no setting. Makes "new task" feel instant. |
| SET-256 | Delete old tool calls | Off; only when DB over 1 GiB. | `C:1558`; `W/LabsSettingsPanel.tsx:505` | LATER | Automatic. |

Settings that exist with no UI: hidden thread tags (`C:1662-1672`), dismissed MCP sign-ins and disabled agent MCP servers (`C:1695-1699`), default theme/appearance/row layout pushed by `t3 theme` or agents (`C:1721-1736`), usage model filter (`C:1829`), `persist` flags (labs warning accepted `C:578`, star prompt `C:577`).

#### What Bubble should ship instead (the whole list)

Appearance (System/Light/Dark); Notifications on/off; Send with Enter / mod+Enter; Voice language; Computers (name, agents signed in, update, remove); Phone pairing; Per agent on its profile: model, permission, tools, skills. Everything else is a fixed behaviour or a toolbar toggle remembered in place.

### Screens and layout

- Settings modal: viewport padding `sm:p-6`, `lg:p-10`, top inset at least the native titlebar height; popup `sm:max-w-[80rem] sm:max-h-[60rem] sm:rounded-2xl sm:border sm:shadow-2xl/40`; full screen below sm (`AppRouteModal.tsx:150-200`). Left nav 240px (`w-60`), 56px under 48rem; header 48px with bottom border.
- Page body: `max-w-4xl` (896px), `px-5 sm:px-6 pt-6 pb-12`, sections `gap-8`, scroll area with top fade and stable scrollbar gutters (`WorkspacePageContainer.tsx`; `W/settingsLayout.tsx:755`). Usage uses the same modal, wider content.
- Section: title `text-base font-semibold`, min height 28px, optional header action on the right, optional one-line `text-xs` description; body is a bordered group `rounded-xl border-border/60 bg-card/40 shadow-xs/5` with hairline dividers (`W/SettingsGroup.tsx`).
- Row: `px-3 sm:px-4 py-3`; at container width 32rem or more a grid `minmax(0,1fr) auto` with 32px gap, control right-aligned, selects at least 160px; below it the control wraps under. Title `text-sm font-medium`, description `text-xs` muted `max-w-2xl`, status line below.
- Welcome: centred `max-w-3xl px-6 pt-12 sm:pt-20 pb-8`; headline `text-2xl font-semibold tracking-tight` with second sentence muted; bands separated by hairlines, label column 96px; rows min 40px; 20px icon column shared by logos, checkboxes and step numbers; steps indented 32px.
- Sign-in step: centred column `max-w-98`, h1 `text-3xl`, tightened for windows under 30rem tall.
- Provider page: list then detail inside the same column. Environments: full canvas plus detail panel.
- Usage header is a container query: segmented controls at `@4xl` and up, compact selects below (`U/UsagePage.tsx:470-540`).
- Persisted: usage metric/period/hidden providers (localStorage `t3code:usage-page-preferences:v1`), welcome import selection per computer, skipped sign-in, typography "separate fonts" fold.

### Interactions

1. Open settings: sidebar gear or `mod+,`; lands on General (or last redirect); previous page stays mounted behind.
2. Search: `/` or `mod+f`, type, Up/Down wraps and preloads the target page, Enter jumps and pulses, Esc clears (second Esc closes the modal; held Esc repeats are ignored).
3. Nav keyboard: Up/Down/Home/End move focus between sections without opening them (`W/settingsSectionNavigation.ts`).
4. Change a setting: optimistic write, no save button; failure shows a toast "... not saved".
5. Agent setup: Set up → turn on → install (progress) → sign-in flow starts automatically so the link is ready → Open <host> → paste code → Finish → row collapses to Ready and the next queued agent opens. Each step waits up to 45 s for server status to catch up (`O/WelcomeAgentSetup.tsx:60`).
6. Import: Find my projects → list appears pre-selected → Review all → Start becomes "Import N projects and start" → blocked navigation while importing → toast → opens a new thread in the landing project.
7. Pair a phone: Sharing & access → Create link → label → QR and link shown once; used or expired links say so.
8. Dangerous actions use confirm dialogs that name what stops and what is kept (sign out, disable network, remove MCP server, delete task, restart to switch track). Reversible ones use toast Undo (model removal, thread actions).

### Motion

| Element | Trigger | Property | Duration | Easing | Reduced motion | Source |
|---|---|---|---|---|---|---|
| Settings/Usage modal | open, close | opacity, scale 0.985 | 150ms | ease-out | no explicit override in the class | `AppRouteModal.tsx` popup class |
| Advanced / folded sections | toggle | height | 200ms | default | none | `components/ui/collapsible.tsx:29` |
| Fold chevron | toggle | rotate 90 | 150ms | default | none | `W/AdvancedSettings.tsx:47` |
| Search target | jump | inset 2px ring | 650ms x2 | ease-in-out | no pulse, focus outline | `index.css:1112-1132` |
| Search scroll | jump | scroll | native smooth | native | instant | `W/settingsLayout.tsx:86-100` |
| Popovers, tooltips | open, close | scale 0.98, opacity | default | default | tooltips: none | `components/ui/popover.tsx:108`; `tooltip.tsx:155,227` |
| Switch thumb | toggle | translate, radius | 150ms | default | not handled | `components/ui/switch.tsx:29` |
| Buttons | press | scale 0.97 | default | default | not handled | `components/ui/button.tsx:12` |
| Map glide / fades | programmatic move, hover | transform, height, opacity | 150-200ms | ease-out | none | `W/EnvironmentsMap.tsx:1030,1057,1422,1886,2270` |
| App panels | open, close | width | 0ms by default (deliberately not animated) | n/a | n/a | `C:178-186,489` |
| Welcome "Add more agents" chevron | toggle | rotate 180 | not animated | | | `O/WelcomePage.tsx:~880` |
| Install progress bar | bytes | width | not animated | | | `O/WelcomeAgentSetup.tsx:820` |
| Wrapped slides | advance | rise, fade, grow | 380-900ms, 7 s progress | `cubic-bezier(.22,1,.36,1)` | only checked for `.wr-mark` (1ms) | `components/wrapped/styles.ts:20-37`; `WrappedPage.tsx:47` |

The welcome page itself has no entrance animation.

### Visual details

- Radius base 0.5rem (`index.css:1310`); cards `rounded-xl` (12px), modal `rounded-2xl` (16px).
- Type: 14px titles, 12px descriptions, 11px (`text-2xs`) for meta and telemetry footnote (`index.css:218-224`).
- Buttons in rows are `xs` (24px high on desktop) outline; one filled button per context. Reset and info buttons are "micro" 20px ghost.
- Switch: 16px thumb on desktop. Sliders: 6px track, value chip in mono left of the slider.
- Icons: lucide line icons everywhere (nav: gear, mic, palette, bot, plug, globe, phone, calendar, git branch, folder tree, server, shield, key, wrench, flask, info, archive; one custom SnapShot glyph). Agent rows use vendor logos; folded logo stack is greyscale at 60%.
- Provider colours on usage: Claude `#d97757`, Grok Build `#8b8b8b`, OpenCode `#5b9bbd`, Antigravity `#8c7bd1`, Pi `#4d9f8a`, Copilot `#be62bb`, Muse `#0866ff`, Codex = foreground (`U/usageProviders.ts:14-66`).
- Status is colour plus words ("Ready" with check in success colour; warning triangle for MCP).

### States

| State | Exact copy | Source |
|---|---|---|
| Settings loading | "Loading…" | `W/settingsLayout.tsx:746` |
| Machine offline | "Reconnect {name} to change its settings." | `R/_chat.settings.tsx:132` |
| Feature needs newer server | "{title} requires a supporting environment. Choose one to continue." | `R/_chat.settings.tsx:90` |
| No permission | "This connection lacks permission to change settings on {env}." | `W/settingsLayout.tsx` |
| Search empty | "No settings found" | `W/SettingsSidebarNav.tsx` |
| Welcome stalled | "Still connecting" / "T3 Code could not confirm this workspace." | `O/FirstRunGate.tsx:245-260` |
| Agent checking | "Checking…", "Checking {computer}…" | `O/WelcomePage.tsx` |
| Agent not set up | "Not set up", "Installed · up next", "Up next" | `O/WelcomeAgentSetup.tsx:521` |
| Install failed | "Could not install." + Retry | `O/WelcomeAgentSetup.tsx:820` |
| Sign-in | "Getting the sign-in page ready…", "Checking your sign-in…", "Sign-in stopped." + Start again, "Could not sign in." | `O/WelcomeAgentSetup.tsx:820` |
| No rights | "This connection cannot control terminals." / "This connection cannot manage agents." | `O/WelcomePage.tsx` |
| Project scan | "Looking for projects in your {sources} history…", "Could not check projects. {error}" + Retry, "Scan limit reached. Some projects or conversations may be missing." | `O/WelcomePage.tsx:1052` |
| Codex device code | "First time? Turn on device code sign-in in ChatGPT security settings." | `O/WelcomeAgentSetup.tsx:820` |
| Provider page | "Device unavailable" / "Loading devices"; "This session can view {env}'s providers but can't change their settings." | `W/ProviderSettingsPanel.tsx:289,717` |
| Usage | "Connect an environment to see usage." / "...limits."; "No activity in this window." | `U/UsagePage.tsx:557,972` |
| Access | "Couldn't check who has access" + Try again; "Tunnel not working" | `W/AccessClientsSettings.tsx:237`; `W/AccessSettingsSection.tsx:154` |
| Scheduled tasks | "No scheduled tasks yet" / "A task runs a prompt on a schedule, in a project checkout or a new worktree, and shows up in the sidebar as a thread when it runs." | `W/ScheduledTasksSettings.tsx:847` |
| Source control | "Nothing detected yet" / "Could not scan the server environment" | `W/SourceControlSettings.tsx:441` |

Long content: emails truncate and are redacted until clicked; project paths keep the folder name and truncate the parent; variable and model lists fold ("Show all N models").

### Keyboard

| Keys | When | Action | Source |
|---|---|---|---|
| `mod+,` | desktop app | open Settings | `DesktopApplicationMenu.ts:283` |
| `/` or `mod+f` | in Settings, not typing | focus settings search | `W/SettingsSidebarNav.tsx:185-220` |
| Up/Down/Enter/Esc | search results | move (wraps), open, clear | same `:240-270` |
| Up/Down/Home/End | nav focused | move focus | `W/settingsSectionNavigation.ts` |
| Esc | modal | close (not during IME, not on repeat) | `AppRouteModal.tsx:110-140` |
| `mod+u` | not in terminal | open Usage | `packages/shared/src/keybindings.ts:98` |
| `c` / `t` / `l` | Usage open, not typing | Cost / Tokens / Limits | same `:182-184` |
| `mod+shift+1`, `mod+shift+2` | Usage | 24 h, 7 days | same `:185-186` |
| `mod+shift+3/4` (non-Mac), `mod+alt+3/4` (Mac) | Usage | 30, 90 days. Docs say `mod+Shift+3/4` everywhere; code differs on Mac | same `:188-191`; `D/usage.md` |
| `mod+alt+a`, `mod+alt+shift+a` | not in terminal | theme picker, cycle appearance | same `:99-100` |
| Esc | Welcome opened from Settings or a banner | Back | `O/WelcomePage.tsx:~400` |
| Enter | pairing label field | create link | `W/AuthorizedClientsSettings.tsx:~640` |

### How it is built

- Two settings stores: `ClientSettingsSchema` (per device) and `ServerSettings` (per environment, `settings.json`, secrets split into a secret store). Every key has a decoding default, so missing keys are never errors and defaults live in exactly one place (`C:465-707`, `C:1545-1840`).
- The server sends only non-default values over the wire, guarded by a digest of the compiled defaults (`C:1952`). Worth copying: small config payloads, no migrations.
- Unknown or future values decode safely (telemetry unreadable = off; unknown drivers round-trip).
- `settingsSearch.ts` is one static index (id, title, page, synonyms, availability flags); rows reuse the same id, so search, deep links and titles cannot drift. Copy this if Bubble ever needs settings search.
- Setup flow: server-side install and auth are long-running operations with ids; the client subscribes to state streams, cancels by id, and derives numbered steps from the server's current "interaction" with a pure function (`welcomeSetup.logic.ts`). This is the piece to port: daemon emits interactions (browser URL, device code, credentials), hub relays, any client (web or iPhone) renders them.
- Pure logic files next to each screen (`*.logic.ts`) carry the decisions and tests.
- Settings pages are lazy route chunks prefetched on hover.

### Weak spots

- About 190 settings across 24 pages. The long tail (Labs, Worktrees, Source control, Voice, Browser, Appearance) is mostly indecision shipped as options. Bubble should ship about 8.
- Scope is three axes (project, environment, checkout) plus four inheritance tiers plus managed policy. Users must check the sentence at the top before every change.
- Sharing & access and Environments overlap; "Environment" vs "Device" vs "Machine" vs "Backend" are used for the same thing.
- Settings hosts things that are not settings: scheduled tasks, archive, projects, diagnostics.
- Notifications default Off: a new user misses approvals. Bubble should default on.
- Permission default is Full access everywhere, including the user's own laptop.
- Onboarding puts projects and phone before the user has sent one message; and the phone step needs a vendor account.
- The multiple-accounts feature is offered and then discouraged in the same dialog.
- Provider installation runs `curl | bash` from vendors; fine, but show it and keep it inside the daemon's sandboxed environment.
- The Environments map, Wrapped, theme editor and row-layout editor are large, low-value surfaces (together well over 10,000 lines).
- Where Bubble can beat it: phone pairing by one QR with no account; limits visible in the chat header without opening anything; auto-resume after limit reset by default; setup that can be finished from the iPhone while the computer is elsewhere; no settings page for computers at all beyond their row.

### Not determined

- Exact values of Tailwind's default transition duration/easing as built (not set in these files).
- Whether the modal transition honours reduced motion through a global rule (`index.css` has reduced-motion blocks at 784, 797, 2791 that were not read).
- Transcript import limits (SET-33) were taken from `D/welcome-page.md`, not re-checked in server code.
- Lifetime of guest links (24 h) and secret temp files (~24 h) taken from docs.
- Mobile settings screens (out of scope; not read).
- Runtime look and feel: nothing was launched; all layout facts come from class names.
- The keybinding editor, scheduled task editor, theme editor, source control panels and most of diagnostics were surveyed by their strings, not read line by line.

---

## Design system and motion

T3 Code's look is a dense, quiet tool UI: a 14px body (rem based, user scalable), 24-32px controls on desktop, neutral zinc/neutral greys, one blue accent, hairline borders, soft shadows, and Lucide line icons at a 1.75 stroke. The controls are Base UI primitives styled in the shadcn/coss manner (`apps/web/components.json`: style `base-mira`, base colour zinc, lucide), themed through 61 colour roles. It feels fast for concrete reasons: menus, selects, context menus and route switches have no animation at all; panels are instant unless the user raises a slider from its default of 0 ms; there is no motion library; and loading labels are held back 400 ms. What motion exists is short (150-200 ms), mostly opacity, and is turned off under reduced motion in most places. The weak side is sprawl: dozens of hand-written timings, five built-in tinted themes, glass, grain and sidebar artwork on top of a very good plain core.

Path shorthand: `W/` = `apps/web/src/`, `UI/` = `apps/web/src/components/ui/`, `C/` = `apps/web/src/components/`.
Timing shorthand: `tw-default` = a Tailwind `transition*` class with no `duration-`/`ease-`: Tailwind v4 library defaults 150 ms, cubic-bezier(0.4,0,0.2,1). `tw-ease-out` = cubic-bezier(0,0,0.2,1); `tw-ease-in-out` = cubic-bezier(0.4,0,0.2,1); `css ease-out` (plain stylesheet) = cubic-bezier(0,0,0.58,1). Tailwind is not installed in the clone, so these three library values are not read from the repo.

### Feature inventory

#### Tokens, theme, colour

| ID | Feature | Exact behaviour | Source (path:line) | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| VIS-01 | Semantic colour tokens | `--background, --foreground, --card, --popover, --primary, --secondary, --muted, --accent, --border, --input, --ring`, status sets, sidebar set, code, terminal, message surface; components never name raw colours | `W/index.css:1308-1440` | MATCH | The right base; small subset is enough |
| VIS-02 | Default light neutrals | canvas zinc-25 = oklch(99.2% 0 0); card/popover white; text zinc-900; muted text zinc-500; border zinc-200; input zinc-300; secondary/muted zinc-50; accent zinc-100; sidebar zinc-50 | `W/index.css:1308-1386`, `:262` | IMPROVE | Near-white canvas with white cards is a good idea; use Bubble's own pure neutrals, not zinc (blue-tinted) |
| VIS-03 | Default dark neutrals | canvas and sidebar true black `#000`; card/popover = neutral-950 97% + white; text neutral-100; muted text neutral-400; accent white 4%; secondary/muted white 3%; border white 8%; input white 11% | `W/index.css:1387-1439` | IMPROVE | Owner wants neutral grey dark, not OLED black. Keep the method (white-alpha lines and hovers over one canvas) |
| VIS-04 | Sidebar own hierarchy | `[data-app-sidebar]` redefines tokens. Dark: fg `#f1f3f7`, accent `#191a1d`, row hover/active/selected = foreground 8% / 11% / 7%, metadata `#8f8f8f` | `W/index.css:1440-1487` | IMPROVE | Good that hover < active; but `#191a1d`/`#f7f9ff` are blue-tinted. Neutral only |
| VIS-05 | Accent | one blue: light oklch(0.488 0.217 264), dark oklch(0.571 0.21 264); used for primary button, send, focus ring, update, links-as-primary | `W/index.css:1325,1399` | IMPROVE | One accent: yes. This blue is T3's default identity; pick Bubble's |
| VIS-06 | Status colours | error red-500, warning amber-500, success emerald-500, info blue-500, guest fuchsia-500; foregrounds -700 light / -400 dark; surfaces 8% light / 16% dark tint | `W/index.css:1330-1365,1406-1430` | MATCH | Generic and legible: base colour + readable foreground + faint surface |
| VIS-07 | Full palette role list | 61 roles (canvas ... terminalScrollbarHover), default light/dark hex sets | `packages/shared/src/themePalettes.ts:30-92,118-308` | SKIP | Far too many knobs for one owner. ~20 roles |
| VIS-08 | Built-in themes | "T3 Chat" (pink), Grove, Ocean, Ember, Iris, each light+dark; default is the neutral unthemed look | `packages/shared/src/themePalettes.ts:1,310-739` | SKIP | Brand/trade dress. Bubble: system / light / dark only |
| VIS-09 | Mix halves | a different theme may be chosen for light and for dark | `apps/web/index.html:275-300`; `docs/user/appearance.md` | SKIP | Follows from VIS-08 |
| VIS-10 | Theme editor, VS Code import, Open VSX search, JSON export, custom CSS, environment themes from server, agent restyles app | large subsystem; CSS is parsed and external fetches stripped | `C/settings/ThemeEditorPanel.tsx`, `W/themeCss.ts:3-10`, `packages/shared/src/vscodeThemeImport.ts` | SKIP | Owner wants tight. Not a coding need |
| VIS-11 | Contrast slider | 50-200%, default 100: below 100 mixes text/lines toward background; above mixes toward black (light) / white (dark); borders get a quarter of the boost | `packages/contracts/src/settings.ts:171-177`; `W/appearanceContrast.ts:3-10`; `W/index.css:1797-1942` | LATER | One elegant mechanism via `color-mix`; worth it after v1. Honour OS "Increase contrast" first |
| VIS-12 | Glass | popups, dialogs, composer use `color-mix(bg, --glass-opacity)` + backdrop blur 12px (16px dark), saturate 1.14/1.08; opaque fallback when unsupported; opacity setting default 80% | `W/index.css:152-154,189-190,459-478,584-642`; `W/appInit.tsx:111`; `packages/contracts/src/settings.ts` (DEFAULT_GLASS_OPACITY 80) | IMPROVE | Opaque menus. Glass costs GPU, needs fallbacks and a setting |
| VIS-13 | Surface grain | fractal-noise SVG at 0.035 alpha, 256px tile, baked into body and raised surfaces (not an overlay, to save compositor work) | `W/index.css:2019-2045` | SKIP | Their texture; adds nothing |
| VIS-14 | Sidebar stage artwork | themed line-art gradient behind sidebar header and send button | `W/index.css:700-724,866-1063`; `C/SidebarStageBackdrop.tsx` | SKIP | Pure T3 trade dress. Do not imitate |
| VIS-15 | Theme switch without flash of transitions | adds `.no-transitions` (all durations 0), forces reflow, removes next frame | `W/hooks/useTheme.ts:311-340`; `W/index.css:1300-1306` | MATCH | Small, prevents colour smear on toggle |
| VIS-16 | Appearance hotkeys | picker `mod+alt+a`; cycle system/light/dark `mod+alt+shift+a`; editor `mod+alt+shift+t` | `packages/shared/src/keybindings.ts:99-101` | SKIP | Command palette entry is enough |
| VIS-17 | Forced colours (Windows High Contrast) | focus ring becomes real outline; menu/select/toggle highlights use `Highlight`; shimmer hidden | `W/index.css:923-927`; `UI/menu.tsx:139-147`; 78 `forced-colors` uses in `W/` | LATER | Cheap if done in primitives from day one |

#### Type, space, shape, chrome

| ID | Feature | Exact behaviour | Source (path:line) | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| VIS-18 | System font first | UI stack `-apple-system, BlinkMacSystemFont, "Inter Variable", "Segoe UI", system-ui`; Inter is bundled but on Apple the system face wins | `W/index.css:210-215`; `W/main.tsx:5` | IMPROVE | Use system stack only; skip shipping Inter unless Linux/Windows needs it |
| VIS-19 | Mono stack | `ui-monospace, "SF Mono", Menlo, Consolas, "Liberation Mono"`; appearance stack leaves out `ui-monospace` because some engines map it to proportional | `W/index.css:213`; `W/appearanceFonts.ts:16-18` | MATCH | |
| VIS-20 | Dense type scale | added steps 2xs 11px, 3xs 10px, 4xs 8px, 5xs 7px under xs 12 / sm 14 / base 16. Use counts: xs 1186, sm 642, 2xs 178, 3xs 66, base 55, xl+ ~36 | `W/index.css:223-232` | IMPROVE | Bubble: 11, 12, 13, 14, 16, 20 only. Never below 11px |
| VIS-21 | Weights | medium 500 (502 uses), semibold 600 (128), normal (89), bold (6) | counted across `W/` | MATCH | 400/500/600 only |
| VIS-22 | User font settings | interface 12-20 (16), prompt 12-20 (14), code 10-18 (13), 4 custom families, smoothing toggle on; interface size sets root px so all rem UI scales; prompt/code in px to avoid double scaling; non-monospace fonts detected by canvas probe | `packages/contracts/src/settings.ts:189-211,555-571`; `W/appearanceFonts.ts:75-110` | IMPROVE | Keep root-size zoom + code size. Skip family pickers |
| VIS-23 | Reply prose | `text-sm leading-relaxed` (14px/1.625), text at 90% foreground; h1 20px, h2 18, h3 16, h4-6 14, weight 600, margin 1.25rem/0.5rem; blocks 0.65rem apart; tables 14px | `C/ChatMarkdown.tsx:2715-2717`; `W/index.css:2141-2175,2585` | MATCH | Readable and compact. (Comment at table rule says "15px prose": stale) |
| VIS-24 | Code size | chat code blocks and diffs read `--font-size-code` (13); inline code 0.85em with 10% foreground fill, radius 4px | `W/index.css:2051-2058,2430-2445`; `W/appearanceFonts.ts:102-104` | MATCH | |
| VIS-25 | Chat column width | 46rem (736px) comfortable; wide 72rem; full 100% | `W/index.css:168,2653-2663` | MATCH | 46rem default; LATER for the setting |
| VIS-26 | Gutters | page/composer gutter 12px, 20px from 640px; chat lane 48px padding from 640px; safe-area added | `W/index.css:172-182,2842-2885` | MATCH | |
| VIS-27 | Titlebar height | 52px; Window Controls Overlay: max(40px, env) ; Windows native bar 40px; macOS traffic lights x=16, centred, re-centred on zoom | `W/index.css:156,196`; `apps/desktop/src/window/DesktopWindow.ts:67,78,442-460` | IMPROVE | 52 is roomy for a dense tool; 40-44 fits Bubble. Keep the single variable and zoom re-centring |
| VIS-28 | Control heights (desktop, >=640px) | micro 20, xs 24, sm/compact 28, default/icon 32, lg 36, xl 40; each +4px below 640px | `UI/button.tsx:18-55` | MATCH | Two defaults are enough: 28 and 32 |
| VIS-29 | Row heights | sidebar button 32px (sm 28), menu item 28px desktop (32 touch width), section header 32px, banner icons etc. | `UI/sidebar.tsx:900-906`; `UI/menu.tsx:156`; `UI/collapsible-section-header.tsx:25` | MATCH | 28px menus, 28-32px rows |
| VIS-30 | Icon sizes | 14px (535 uses), 16 (363), 12 (334); empty-state tiles 18; button icons 16 desktop / 18 mobile | counted; `UI/button.tsx:12` | MATCH | Three sizes: 12, 14, 16 |
| VIS-31 | Icon set and stroke | Lucide line icons (403 import lines), global stroke 1.75 instead of 2; brand icons for providers/editors in own files | `W/index.css:1955-1964`; `C/Icons.tsx` | MATCH | Exactly the owner's "plain line icons". Lucide is ISC: free to use |
| VIS-32 | Spacing rhythm | 4px grid: gap 8 (672), 6 (324), 4 (315), 12 (269), 2 (100) | counted across `W/` | MATCH | 2/4/6/8/12/16 |
| VIS-33 | Radii | base 8px: sm 4, md 6, lg 8, xl 12, 2xl 16, 3xl 20; controls 8, menu items 4, menus/popovers 8, dialogs and composer 16, send button and many pills full | `W/index.css:1310,327-332`; `UI/dialog-styles.ts:13`; `C/chat/ChatComposer.tsx:5190` | IMPROVE | Owner dislikes over-rounding: 4/6/8, dialogs 12. Pills only for chips and dots |
| VIS-34 | Borders | 1px hairlines; global `border-color: var(--border)`; dialog footer separated by top border + muted fill | `W/index.css:892-895`; `UI/dialog.tsx:250-269` | MATCH | |
| VIS-35 | Shadows | controls `shadow-xs/5` plus 1px inner highlight; primary button inset white 16% top, pressed inset black 8%; menus `0 16px 40px -18px rgb(0 0 0/55%)` (dark 0 18px 44px, 80%); dialogs `0 24px 64px -24px /65%`; composer `0 1px 2px /5%`, none in dark | `UI/button.tsx:58-62`; `UI/menu.tsx:69`; `W/index.css:238-239,584-609` | IMPROVE | Keep two: popup shadow and dialog shadow. The skeuomorphic button inner lines are shadcn/coss styling; drop |
| VIS-36 | Scrollbars | 6px, transparent track, 3px radius thumb; light rgb(217)/rgb(191) hover; dark white 36%/45% (chosen to pass 3:1 on black). ScrollArea overlay bar hidden until hover/scroll, 300ms delay before fade out | `W/index.css:124-130,185-188,2124-2139`; `UI/scroll-area.tsx:110-130` | MATCH | |
| VIS-37 | Scroll edge fades | 24px mask fade on scrollers that have overflow, scrollbar lane kept opaque; titlebar fade 24px | `UI/scroll-area.tsx:70-90`; `W/index.css:644-701` | MATCH | Replaces divider lines; note they fixed a Chromium raster cost by using one gradient for tall horizontal content |
| VIS-38 | Text selection | `::selection` rgb(75 130 255 / 40%), background only; chrome labels `select-none` | `W/hooks/broadcast.css:2-4` | MATCH | |
| VIS-39 | Cursors | `cursor-pointer` on buttons (206 uses), default in menus' context fallback, grab/grabbing for drag, col/ew-resize on rails, zoom-in on images, not-allowed disabled | counted across `W/` | IMPROVE | macOS convention is arrow on buttons; decide once. Suggest arrow, pointer only on links |
| VIS-40 | No window transparency | main window is opaque with `backgroundColor` #000/#fff, `show:false` until ready; no vibrancy; `titleBarStyle hiddenInset` (mac), hidden + overlay (Win/Linux) | `apps/desktop/src/window/DesktopWindow.ts:442-460,613-616` | MATCH | Opaque, themed window colour, reveal once painted |
| VIS-41 | Drag regions | `.drag-region`, children reset, buttons/inputs `no-drag`; portaled popups marked no-drag because Electron ignores z-index; fullscreen disables drag | `W/index.css:2059-2123`; `UI/menu.tsx:72` | MATCH | Bubble Electron will hit these exact bugs |
| VIS-42 | Overscroll | `overscroll-behavior: none` on page; contain in Electron; released while pinch-zoomed | `W/index.css:1975-2006` | MATCH | |
| VIS-43 | RTL-safe truncation | `truncate`/`line-clamp` use `unicode-bidi: plaintext`; mono stays LTR; tooltips and inputs `dir=auto` | `W/index.css:437-458`; `UI/input.tsx:40-55` | LATER | Nice; not needed for a single English user |
| VIS-44 | Density | no density setting. Only chat width, sidebar row layout and thread-detail options | `C/settings/AppearanceSettingsPanel.tsx:160-560` | SKIP | One good density |

#### Primitives

| ID | Feature | Exact behaviour | Source (path:line) | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| VIS-45 | Primitive-only styling rule | features pick `variant`/`size`, never restyle; lint rule `shadcn/no-restyle`; no raw styled `<button>` | `docs/internals/10_web-ui.md` (Primitives) | MATCH | Best defence against drift with agent-written code |
| VIS-46 | Button | variants default, destructive, destructive-outline, ghost, ghost-muted, outline, secondary, link, glass, warning..., media...; 23 sizes; press `scale 0.97` (not for menu triggers); disabled 64% opacity; 44px hit area on coarse pointers via `::after` | `UI/button.tsx:11-117` | IMPROVE | Keep 4 variants (primary, outline, ghost, destructive), 5 sizes. Keep the hit-area trick; press scale optional |
| VIS-47 | InlineButton | text-like button, underline on hover, tones default/muted/destructive/picker | `UI/button.tsx:118-158` | MATCH | |
| VIS-48 | Segmented toggle group | track `input/40`, 2px padding, 24px segments, selected = canvas + tiny shadow | `UI/toggle-group.tsx:30-45`; `UI/toggle.tsx:25-45` | MATCH | |
| VIS-49 | Menu | Base UI; opens instantly (no transition classes); opaque-ish glass, radius 8, padding 4, min width 160, max viewport-32; submenu `inline-end`; positioner keeps last placement while closing | `UI/menu.tsx:30-92,380-400`; `UI/closing-positioner.tsx` | MATCH | Instant menus = owner's rule |
| VIS-50 | Menu filter field | search row inside a menu; letters do not trigger typeahead, arrows/Escape still pass | `UI/menu.tsx:94-136` | MATCH | Needed for branch/model lists |
| VIS-51 | Menu item kinds | item, destructive, checkbox (check or mini switch), radio, submenu, shortcut text, right-aligned detail, group label | `UI/menu.tsx:139-360` | MATCH | |
| VIS-52 | Select | opens over the trigger (`alignItemWithTrigger`), no animation, scroll arrows | `UI/select.tsx:109-200` | MATCH | |
| VIS-53 | Popover | scale .98 + fade 150ms; shared viewport cross-fades and resizes between triggers; touch backdrop swallows the closing tap | `UI/popover.tsx:38-160` | IMPROVE | Open instantly; keep the touch-backdrop idea |
| VIS-54 | Only one popup layer | opening the command palette or mobile sidebar closes open popups first | `UI/command.tsx:75-90`; `UI/sidebar.tsx:190-195` | MATCH | Stops stacked-popup bugs |
| VIS-55 | Dialog | centred grid row, max 512px, radius 16, glass, backdrop bg 60/64% + blur 4; bottom sheet under 640px; nested dialogs shrink the one below by 10% and lift 20px | `UI/dialog.tsx`; `UI/dialog-styles.ts:1-19` | IMPROVE | Drop blur, nesting stack effect and motion |
| VIS-56 | Dialog initial focus | focus goes to first enabled `dialog-action` (not the X); touch focuses popup to avoid keyboard; destructive variants cannot be a DialogAction (type forbids) | `UI/dialog.tsx:78-90,262-270` | MATCH | Excellent: Enter confirms safely |
| VIS-57 | Return focus | opener captured before commit; not stolen if focus already moved | `UI/dialog.tsx:30-75,150-165`; `UI/command.tsx:100-128` | MATCH | |
| VIS-58 | Content retained while closing | popup keeps last open children so exit never shows an empty box | `UI/dialog.tsx:35-55` | MATCH | |
| VIS-59 | Sheet | side panel: 200ms fade + 32px slide; `transitionDurationMs: 0` makes it fully instant | `UI/sheet.tsx:60-140` | MATCH | One switch to kill motion |
| VIS-60 | Tooltip | 12px, max 320px, delay from provider; variants default/glass/code/path (path wraps at slashes); wires `aria-describedby`; popup itself `aria-hidden` portal; dismissed on scroll unless keyboard focused; avoids native titlebar | `UI/tooltip.tsx:18-280` | MATCH | |
| VIS-61 | Shared tooltip | one popup for many triggers: open after 600ms, instant again within 400ms of closing, 100ms close grace, safe-polygon to move into it, never opens on touch, keyboard focus instant; glides only between same side/align/variant | `UI/shared-tooltip.tsx:35-40,100-105,200-500` | MATCH | Great toolbar behaviour; also saves hundreds of mounts in long timelines |
| VIS-62 | Preview card | hover card, radius 8, scale/fade 150ms | `UI/preview-card.tsx:20-45` | LATER | |
| VIS-63 | Toast | top-right under titlebar, 360px max; stacked with 10% scale steps, expands on hover; swipe to dismiss; corner X; Escape dismisses focused toast; region labelled "Notifications" | `UI/toast.tsx:619-780` | IMPROVE | One corner, no stacked-deck transforms. Use for errors and undo only |
| VIS-64 | Toast details | error toasts get copy button ("Copy error"/"Copied error"); >=180 chars clamp 4 lines with "Show more"/"Show less"; "Show details"/"Hide details"; dismiss timers count only while window visible and focused; toasts scoped to their thread; buffered before provider mounts | `UI/toast.tsx:90-115,152-200,237-260,536-615`; `UI/toast.logic.ts:17-30,115-140` | MATCH | All small, all valuable |
| VIS-65 | Anchored toast | tiny toast pinned to a button (copy failed: "Failed to copy"), 1000ms | `UI/anchoredCopyToast.ts` | SKIP | Icon swap to a check on the button is enough |
| VIS-66 | Switch | 16px thumb desktop, thumb stretches 10% while held; `mixed` state | `UI/switch.tsx:5-55` | MATCH | Mixed state useful for multi-computer settings |
| VIS-67 | Input/textarea | 30px desktop (34 mobile), radius 8, focus = border ring colour + 3px inset ring 24%; autofill tint; textarea auto grows (`field-sizing`) to 256px | `UI/input.tsx:22-75`; `UI/textarea.tsx` | MATCH | |
| VIS-68 | Checkbox, radio, number field, combobox, autocomplete, calendar, colour picker, table, wizard, QR | standard set, same focus ring | `UI/*.tsx` | LATER | Take only as needed |
| VIS-69 | Command palette shell | max 576px x 420px, top at ~25vh (min 10vh, below native buttons), list grouped, footer with key hints; shortcuts split into keycaps | `UI/command.tsx:47-60,297-330` | IMPROVE | Open instantly (it inherits the 200ms dialog scale today) |
| VIS-70 | Kbd | 20px, filled `foreground/7%` or outlined "physical key" | `UI/kbd.tsx:5-40` | MATCH | |
| VIS-71 | Skeleton | `muted-foreground/15`, one stepped opacity breath per 2.4s | `UI/skeleton.tsx:5-20`; `W/index.css:341-358` | MATCH | Cheap on 120Hz |
| VIS-72 | Spinner | Lucide loader, `role=status` "Loading"; runs only while on screen, page visible and not reduced motion | `UI/spinner.tsx:8-40`; `W/lib/visibleAnimation.ts` | MATCH | Copy the visibility gating |
| VIS-73 | Empty states | centred; `PageEmptyState` = icon tile + 14px title + 14px muted line + up to a row of hint tiles; `Empty` icon variant draws two tilted cards behind | `UI/empty.tsx:5-75`; `C/PageEmptyState.tsx:25-100` | IMPROVE | Icon + one line + one button. No hint tiles, no card fan (owner: no explanation text) |
| VIS-74 | Collapsible section header | 12px label, hairline filling to chevron; tones muted/emphasized/accent | `UI/collapsible-section-header.tsx` | IMPROVE | Label + chevron; drop the rule line |
| VIS-75 | Sidebar primitive | 16rem default, 3rem icon mode, drag rail resize (min 16rem) with collapse at 75% drag; sheet under 768px; focus moved to trigger when collapsing; "Sidebar shown/hidden" announced; open state persisted | `UI/sidebar.tsx:34-40,128,145-200,510-690`; `W/lib/accessibilityAnnouncements.ts:7` | MATCH | Details of panels belong to the shell area |
| VIS-76 | Right-click menu fallback | DOM menu with same look, no animation, colour transition only (desktop uses native menus) | `W/contextMenuFallback.ts:518` | MATCH | Native in Electron, same look in browser |

#### Perceived performance and accessibility

| ID | Feature | Exact behaviour | Source (path:line) | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| VIS-77 | Pre-paint theme boot | inline script in index.html reads theme from localStorage, sets `.dark`, html background, theme-color and splash colours before any JS; falls back to system | `apps/web/index.html:13-350` | MATCH | No white flash. Bubble needs only mode + bg colour |
| VIS-78 | Splash | 64px app icon centred; migration progress bar only for DB upgrades or a connect wait over 5s; boot failure renders a plain error page with Reload and details | `apps/web/index.html` (#boot-shell, #boot-error) | IMPROVE | Keep the real boot-error screen; no splash logo once the shell cache exists |
| VIS-79 | Cached shell | shell, thread, server config, refs and query results persisted in IndexedDB | `W/connection/storage.ts:60-66` | MATCH | Sidebar and last thread paint before the hub answers |
| VIS-80 | Delayed status | loading/syncing label appears only after 400ms and then stays >=400ms; server-resume "syncing" after 180ms; per-thread key | `packages/client-runtime/src/delayedStatus.ts:1-2`; `W/hooks/useDelayedStatus.ts`; `C/ChatView.tsx:778`; `packages/client-runtime/src/state/steadyShells.ts:32` | MATCH | Best single anti-flicker rule. Copy it |
| VIS-81 | Other show delays | modifier-held jump hints 200ms; recent-thread switcher 200ms; slow-save spinner 500ms; remote screen "waiting" fades in after 2000ms; save "saving" text after 400ms | `C/Sidebar.logic.ts:80`; `C/recentThreads/RecentThreadSwitcher.tsx:68`; `C/settings/AccessSettingsSection.tsx:321`; `C/device/DeviceStreamView.tsx:496`; `C/settings/SaveFeedback.tsx:70` | MATCH | |
| VIS-82 | Intent preloading | router `defaultPreload: "intent"`; lazy panels (terminal, PR, issue) preloaded on pointerenter/focus of their triggers; folder browse prefetched | `W/router.ts:11`; `C/chat/PanelLayoutControls.tsx:118`; `C/RightPanelTabs.tsx:1224`; `C/CommandPalette.tsx:1045` | MATCH | |
| VIS-83 | Startup budget | CI fails if startup needs more than 24 JS chunks; server wire budgets in CI; client switch benchmarks | `apps/web/scripts/verify-eager-chunks.ts:14`; `docs/internals/16_performance-regressions.md` | LATER | A single size check is worth it |
| VIS-84 | Skeletons shaped like content | diff loading = file header + code line skeletons; PR/issue "ghosts" reuse known title/meta and only pulse unknown parts | `C/DiffPanelShell.tsx:90-120`; `C/pullRequest/PullRequestGhosts.tsx:78,170`; `C/issue/IssueDetailGhost.tsx:30` | MATCH | Show what you already know, shimmer the rest |
| VIS-85 | Optimistic messages | sent message (with attachment previews) drawn at once from local state, reconciled with server | `C/ChatView.tsx:948-960,1934` | MATCH | |
| VIS-86 | No layout jump | composer resting overlay height pinned during animation; `contain-intrinsic-size` on PR rows; panel switch waits two frames before re-enabling animation; `--resizable-width` and scroll vars declared non-inheriting to avoid full restyles | `C/chat/useComposerRestingTransition.ts:150-200`; `C/pullRequest/PullRequestRow.tsx:219`; `W/panelAnimations.ts:15-33`; `W/index.css:6-36` | MATCH | Concrete techniques |
| VIS-87 | Elapsed timers without re-render | running durations write `textContent` from one ticker; `tabular-nums` | `C/chat/AgentElapsed.tsx:9,60-85` | MATCH | |
| VIS-88 | One tooltip/highlight economy | shared tooltip; `::highlight` rules gated by a data attribute so idle restyles are free | `UI/shared-tooltip.tsx`; `W/index.css:509-515` | LATER | Matters only for very long timelines |
| VIS-89 | Streaming announcements | visually hidden polite regions: turn status in one, messages/steps in another; >=2s between steps; message hold 50ms per char, max 15s; verbosity setting; background threads announced from outside the sidebar | `C/chat/ThreadActivityAnnouncer.tsx:22-27`; `C/BackgroundThreadAnnouncer.tsx:90-95` | IMPROVE | Announce status changes and finished replies only; no verbosity setting. Never put aria-live on the streaming text |
| VIS-90 | Generic announcer | two alternating atomic regions, waits 250ms for focus to settle, clears after 7s | `W/lib/announce.ts:1-85` | MATCH | 40 lines, reusable |
| VIS-91 | Focus ring | 2px inset ring (`outline-offset:-2px` globally so it is never clipped); outline `ring/50`; `:focus-visible` only; popups show none | `W/index.css:892-912`; `UI/button.tsx:12` | MATCH | |
| VIS-92 | F6 area cycling | sidebar, conversation, composer, panels; each remembers its last focused control; area outline only when reached by keyboard | `W/lib/workspaceFocus.ts:22-145`; `W/index.css:2990-3009`; `packages/shared/src/keybindings.ts:65-69` | LATER | Nice for keyboard users; not v1 |
| VIS-93 | Syntax contrast floor | light syntax (pierre-light) darkened in 4% steps to >=4.5:1 against the darkest light code surface (6:1 for paired colours); dark uses pierre-dark | `W/lib/readableSyntaxTheme.ts:6-40`; `W/lib/diffRendering.ts:23-27` | MATCH | Check syntax against diff-tinted rows, not just plain background |
| VIS-94 | Diff colours | add = success, delete = destructive; line tint override is a code-bg/diff-colour mix of 50/50 light and 70/30 dark (the number is the code-bg share), gutter 35/65 light and 60/40 dark, hover 85/15; emphasis 15% light, 20% dark; option blue-orange (blue 600/400, orange 600/400); modified icon muted blue; change bars named for screen readers | `W/lib/diffTheme.css:30-130`; `W/index.css:1488-1510,2646-2700`; `C/diffs/diffLineLabels.css` | MATCH | Keep colour-blind option (one toggle) and the SR labels. Percentages: tune in own design |
| VIS-95 | Touch targets | `pointer-coarse` adds 44px invisible hit areas in buttons, toggles, selects; prompt >=16px on phones to stop iOS zoom | `UI/button.tsx:12`; `W/index.css:171-172` | MATCH | Bubble web is used on phones |
| VIS-96 | Celebration confetti | GitHub-star prompt fires 160-particle burst, disabled for reduced motion, library lazy loaded | `C/GitHubStarPrompt.tsx:205-225` | SKIP | Childish |
| VIS-97 | Year-in-review "Wrapped" | full-screen animated slides (keyframes 140-420ms+) | `C/wrapped/styles.ts`; `C/wrapped/slides.tsx` | SKIP | Not a work feature; excluded from the motion table |

### Screens and layout

Shared frame values (panel contents belong to other teardown areas):

- Root: `body` does not scroll; `#root` clips; each pane owns its scroller (`W/index.css:1975-2000`).
- Breakpoints: 640px (`sm`: desktop control sizes, wider gutters, dialog stops being a bottom sheet), 768px (`max-md`: sidebar becomes a sheet), 639px (mobile composer view transition).
- Header: exactly `--workspace-topbar-height` (52px), flex row, gap 12px, gutter padding from CSS vars, drag region in Electron (`C/WorkspacePageHeader.tsx:18`). Titlebar buttons 32px (28px from 640px), gap 12px (`W/index.css:157-166`).
- Sidebar: 16rem, resizable, persisted; icon mode 3rem; mobile width 100vw-12px.
- Chat lane: max 46rem, centred; padding 12px, 48px from 640px.
- Composer: radius 16, 1px outline `rgb(0 0 0/8%)` (theme border when themed), glass card fill, soft 1px shadow light, none plus top inner highlight dark; context strip tucked under with 22px inset (`C/chat/ComposerSurface.tsx:16-58`). Send button 36px circle mobile, 32px desktop (`C/chat/ComposerPrimaryActions.tsx:512`).
- Thread details card 17.5rem (`W/index.css:170`). Toast column 360px, inset 32px (16 mobile), below header.
- Dialog max 512px; palette 576x420; menu min 160px; popover widths 256/320/384 (`UI/popover.tsx:30-35`).
- Z order: sheets 46, mini player 47-49, dialogs 50, toasts 100, menus/popovers 130, tooltips 140 (`W/index.css:148-151`).

### Interactions

Hover reveal
1. Row actions and timestamps are `opacity-0` until row hover or focus-within, always visible on coarse pointers (`C/chat/TimelineUserMessageRow.tsx:1399`, `TimelineWorkEntryRow.tsx:906`). Some fade (200 ms), timeline timestamps swap instantly (`C/chat/TimelineRowParts.tsx:35`).

Tooltip
1. Rest pointer 600 ms, popup appears. Move to the next toolbar button within 400 ms: it opens at once and glides.
2. Leave: 100 ms grace; a safe polygon lets the pointer travel into the popup; selectable text keeps it open.
3. Press closes it. Scrolling the timeline closes it unless the trigger has keyboard focus. Touch never opens it.

Dialog
1. Open: opener saved; focus to the primary action (touch: the popup itself).
2. Escape or backdrop closes; focus returns to opener unless something else already took focus.
3. Under 640px it docks to the bottom edge with square lower corners.

Menu
1. Opens instantly at the trigger, highlight follows pointer or arrows; typeahead unless a filter field is focused; submenu opens to the inline end with a chevron; Escape closes one level.

Command palette
1. Opening closes any open popup and remembers which trigger it came from.
2. Focus to the first enabled input; first row always highlighted (`autoHighlight="always"`, `keepHighlight`).
3. Close returns focus to the composer in chat, else previous control (`docs/user/keyboard-focus.md`).

Sidebar resize and collapse
1. Drag the rail; transitions forced to 0 ms while dragging (`UI/sidebar.tsx:531,641`).
2. Past 75% of minimum width it previews collapsed; releasing commits, dragging back restores.
3. Collapsing moves focus to the toggle and announces "Sidebar hidden".

Toast
1. Appears top-right; hover expands the stack; swipe right or up dismisses; timers pause when the window is hidden or unfocused.
2. Undo is preferred over confirm for thread actions (sidebar has an inline undo notice, `C/sidebar/SidebarThreadUndoNotice.tsx`); destructive dialogs exist for real destruction.

Status text
1. State changes; nothing for 400 ms; label shows; stays at least 400 ms even if the work finished.

### Motion

Global rules
- No motion library, no springs, no number tickers, no count-up (checked `apps/web/package.json`; only `canvas-confetti`). Everything is CSS, Tailwind `starting:`/`data-starting-style`, or the Web Animations API.
- `--ease-drawer` = cubic-bezier(0.32,0.72,0,1), "the decelerating curve for surfaces that slide or pop in" (`W/index.css:233-235`).
- Panel animation setting: 0-400 ms, DEFAULT 0, forced off by OS reduced motion and for two frames after navigation (`packages/contracts/src/settings.ts:178-187`; `W/panelAnimations.ts:15-43`). "P ms" below = that setting. This is the deliberate instant-by-default (`docs/user/appearance.md`, Motion).
- Looping indicators are stepped (`steps()`) so the compositor draws a few frames per cycle (comments at `W/index.css:261-263,341-345`).

Appears instantly, deliberately:
- Route and thread switches (no page transition on desktop). Sidebar, right panel, terminal drawer (P=0).
- Replayed or revisited replies never re-fade: `data-streaming` is left off until new text arrives (comment, `W/index.css:2555-2561`).
- Follow-to-bottom while streaming jumps, because an animated follow "only chases" new height (`C/chat/MessagesTimeline.tsx:788-790`); find-in-thread, palette, pickers and position restore scroll with `animated: false`.
- Composer server-update status is static: "spinners repaint every frame" (`C/chat/ComposerServerUpdateStatus.tsx:4`).
- Maximize toggle does not fade out on close, to avoid doubling with the toggle that replaces it (`C/chat/PanelLayoutControls.tsx:266`).
- Thread details card skips its return transition to avoid overlapping the preview (`C/chat/ThreadDetailsCard.tsx:203`).
- Diff content that leaves just cuts; only arriving content fades (`C/diffs/styledDiffCodeView.css:178-182`).
- Inside an AnimatedHeight, nested collapsibles are forced to `transition:none` (`W/index.css:930-944`).
Appears instantly, by omission (no comment): menus, submenus, selects, context menus, tooltips' open delay aside, row hover backgrounds where no `transition` class is set, tool-call rows and user messages on arrival.

Complete table (excluding Wrapped slides, VIS-97, and the marketing/mobile apps). Reduced-motion column: "none"/"off"/"removed" = no motion under reduced motion; "not handled" = still animates. Durations in ms unless marked.

| # | Element | Trigger | Property | Duration | Easing | Reduced motion | Source |
|---|---|---|---|---|---|---|---|
| M1 | Button press (no popup) | `:active` | scale to 0.97, box-shadow | 150 | tw-default | not handled | `UI/button.tsx:12` |
| M2 | Toggle, select trigger, inputs, checkbox, radio, number field, badge | state/focus | box-shadow (select also colour/bg) | 150 | tw-default | not handled | `UI/toggle.tsx`, `UI/input.tsx`, `UI/select.tsx:20` |
| M3 | Switch track | checked | background, shadow | 200 | tw-default | not handled | `UI/switch.tsx:18` |
| M4 | Switch thumb | checked/held | translate .15s, radius .15s, scale .1s delay .1s, origin .15s | 150/100 | CSS default `ease` | not handled | `UI/switch.tsx:29`, `UI/menu.tsx:230` |
| M5 | Menu, submenu, select popup, context menu | open/close | none | 0 | - | - | `UI/menu.tsx:69`, `UI/select.tsx:150` |
| M6 | Popover | open/close | scale .98, opacity, width, height | 150 | tw-default | not handled | `UI/popover.tsx:108` |
| M7 | Popover positioner / content | trigger change | transform; content opacity | 150 | tw-default | not handled (`panel` variant: top 150 ease-out, reduced = none) | `UI/popover.tsx:94-140` |
| M8 | Tooltip popup | open/close | scale .98, opacity | 150 (0 when `data-instant`) | tw-default | not handled | `UI/tooltip.tsx:227` |
| M9 | Tooltip position | glide to next trigger | top/left/right/bottom/transform | 150 | tw-default | none | `UI/tooltip.tsx:155` |
| M10 | Preview card, combobox, autocomplete popup, anchored toast | open/close | scale .98, opacity | 150 | tw-default | not handled | `UI/preview-card.tsx:34`, `UI/combobox.tsx:192`, `UI/autocomplete.tsx:106` |
| M11 | Dialog, alert dialog, command palette popup | open/close | scale .98, opacity, translate | 200 | tw-ease-in-out | not handled | `UI/dialog-styles.ts:11` |
| M12 | Dialog backdrop | open/close | all (opacity) | 200 | tw-default | not handled | `UI/dialog-styles.ts:1-2` |
| M13 | Nested dialog | second dialog | lower one scales .9, lifts 20px; new one from +32px | 200 | tw-ease-in-out | not handled | `UI/dialog-styles.ts:11` |
| M14 | Mobile dialog | open/close under 640 | translateY 16px | 200 | tw-ease-in-out | not handled | `UI/dialog-styles.ts:17` |
| M15 | Route modal | open/close | opacity, scale .985 | 150 | tw-ease-out | not handled | `C/AppRouteModal.tsx:163` |
| M16 | Sheet + backdrop | open/close | opacity, translate 32px | 200 (or given value, 0 = none) | tw-ease-in-out | mobile sidebar passes 0 | `UI/sheet.tsx:28,66-110`; `UI/sidebar.tsx:361` |
| M17 | Toast | enter/stack/exit/swipe | transform .5s cubic-bezier(.22,1,.36,1); opacity .5s; height .15s | 500/150 | as listed | `transition: none` | `UI/toast.tsx:705` |
| M18 | Toast content when stack expands | hover | opacity | 250 | tw-default | not handled | `UI/toast.tsx:782` |
| M19 | Collapsible panel | toggle | height | 200 | tw-default | none | `UI/collapsible.tsx:29` |
| M20 | Section chevrons, disclosure arrows (many) | toggle | rotate | 150 (150 explicit or default; tool row 200) | tw-default | mixed: some `motion-reduce:transition-none`, many not | `UI/collapsible-section-header.tsx:52`, `C/chat/TimelineWorkEntryRow.tsx:912` |
| M21 | Text/bg colour hover (many) | hover | colors | 150 | tw-default | not handled (harmless) | e.g. `C/ThreadTerminalDrawer.tsx:1967`, `C/Sidebar.tsx:3970` |
| M22 | Hover-reveal actions | row hover/focus | opacity | 150 default; timeline meta and queued 200 | tw-default | partly | `C/chat/TimelineUserMessageRow.tsx:1399`, `QueuedRunsControl.tsx:363` |
| M23 | Scrollbar | hover/scroll | opacity | in 100 / out 150 after 300 delay | tw-default | not handled | `UI/scroll-area.tsx:116` |
| M24 | Settings slider thumb | hover/press | transform 1.08 / .94, shadow | 120 | css `ease` | not handled | `W/index.css:1195-1235` |
| M25 | Colour picker thumb | pick | transition var | not determined | - | - | `UI/color-picker.tsx:54` |
| M26 | Sidebar width, page header padding, chat padding | panel toggle | width/left/padding | P (default 0) | tw-ease-out | off | `UI/sidebar.tsx:413`, `C/WorkspacePageHeader.tsx:18`, `C/ChatView.tsx:4219` |
| M27 | Right panel, terminal drawer, PR page split | toggle | width / grid-template-rows / margin | P | tw-ease-out | off | `C/preview/PreviewPanelShell.tsx:199`, `C/PersistentThreadTerminals.tsx:213`, `C/pullRequest/PullRequestsPage.tsx:1575` |
| M28 | Panel toggle button slide, maximize fade | panel close/open | translateX (WAAPI, copies panel timing); opacity | P | panel's | off | `C/chat/PanelLayoutControls.tsx:251,276` |
| M29 | Composer dock/rest morph | scroll/focus/collapse | height + prompt/action translate, clip-path; new controls fade, drift | P; arriving controls P/2 after P/2 delay | cubic-bezier(.32,.72,0,1) | off via P | `C/chat/useComposerRestingTransition.ts:6,196-330` |
| M30 | Composer hero to docked (first send) | new thread | translate3d FLIP (WAAPI) | P | cubic-bezier(.4,0,.2,1) | off via P | `C/chat/useDraftHeroLayoutTransition.ts:41` |
| M31 | Same, under 640px | route change | View Transition: composer group move + crossfade 35-65%, headline fade up 6px | P | group (.4,0,.2,1); headline (.4,0,1,1) | skipped | `C/chat/draftHeroTransition.ts:4,40-75`; `W/index.css:58-121` |
| M32 | Composer context labels to icons | strip overflow | width (WAAPI); label opacity | 180 | cubic-bezier(.32,.72,0,1) | none | `C/BranchToolbar.tsx:577-630`; `C/ComposerContextLabel.tsx:29` |
| M33 | Composer drop/context highlight | drag over | background | 200 | tw-default | not handled | `C/chat/ChatComposer.tsx:5190` |
| M34 | Composer inner fade | state | opacity | 150 | tw-default | not handled | `C/chat/ChatComposer.tsx:5363` |
| M35 | Attachment thumbnail arrives | attach | opacity, scale .95 | 300 | ease-drawer | none | `C/chat/ComposerAttachmentStrip.tsx:183` |
| M36 | Composer banners, find bar, read-aloud bar, "thread now" line | mount | opacity from 0 | 150 | tw-ease-out | none | `C/chat/ComposerBannerStack.tsx:32`, `ThreadFindBar.tsx:90`, `ReadAloudBar.tsx:50`, `ThreadNow.tsx:53` |
| M37 | Image lightbox picture | open | opacity | 140 | tw-ease-out | not handled | `C/chat/ExpandedImageDialog.tsx:422` |
| M38 | Voice capsules | mount | opacity, translate 3px, scale .94 | 260 | tw-ease-out | none | `C/chat/ComposerSpeechButton.tsx:300`, `GlobalVoiceInputIndicator.tsx:50` |
| M39 | Voice bars | audio level; first mount | transform, opacity; scaleY .2 grow | 100; 240 | ease-out | none | `C/chat/VoiceInputPill.tsx:38,59`; `W/index.css:414` |
| M40 | Send / stop button | hover | all, scale 1.05; stop colours | 150 | tw-default | not handled | `C/chat/ComposerPrimaryActions.tsx:187,512` |
| M41 | Stash badge | stash | count in (opacity, 2px); highlight held then released | 180; 1400 (hold 85.7%) | ease-out; step-start | badge none; pulse not handled | `C/chat/ComposerStashBadge.tsx:25,45-51`; `W/index.css:268-272,360-377` |
| M42 | Streaming reply blocks | new paragraph/code block inserted while streaming | opacity 0 to 1 | 600 | css ease-out | only under `no-preference` | `W/index.css:2555-2570` |
| M43 | Working tool row shimmer | tool running | masked bright text sweeps (two counter-translating layers) | 2.2s loop | steps(30) | removed (also forced colours) | `W/index.css:732-835`; `C/chat/TimelineRowParts.tsx:48-66`; `TimelineWorkGroupRows.tsx:670` |
| M44 | HTML render frame reveal | iframe ready | opacity cut after delay | 0 after 50 | - | same | `W/hooks/useHtmlRenderReveal.ts:30` |
| M45 | Scroll to message / end / citation | user action | smooth scroll | library/native | native | instant | `C/chat/MessagesTimeline.tsx:811`, `useTimelineFollow.ts:361-375` |
| M46 | Citation flash | jump to quoted text | highlight opacity two pulses, hold, fade | 650 per pulse + hold + fade | ease-in-out | handled (reduced check) | `C/chat/AssistantCitationSource.tsx:14-18,272-295` |
| M47 | Fork icon busy | forking | opacity pulse | 2s loop (Tailwind pulse) | library | `motion-safe` only | `C/chat/TimelineAssistantRows.tsx:242` |
| M48 | Timeline minimap | hover | opacity, tick scaleX | 150 | tw-default | not handled | `C/chat/TimelineMinimap.tsx:309,348,474` |
| M49 | Model picker selected bar | provider change | top | 200 | tw-ease-out | none | `C/chat/ModelPickerSidebar.tsx:202` |
| M50 | Thread details card | top inset change | top | 150 | tw-ease-out | none | `C/chat/ThreadDetailsCard.tsx:206` |
| M51 | Background work block | appears | grid-rows 0fr to 1fr, opacity | 200 | tw-ease-out | none | `C/chat/BackgroundWorkDetails.tsx:267` |
| M52 | Git action / PR chrome folds | phase change | grid-rows, opacity, 4px translate | 200 rows; 150 in after 50, 100 out | tw-ease-out | none | `C/GitActionsControl.tsx:376,415`; `C/pullRequest/PullRequestDetailPanel.tsx:1981-2081`; `PullRequestDetailCrumbs.tsx:37-201` |
| M53 | AnimatedHeight / AnimatedWidth | content size change (wizard, dialogs, PR buttons) | height / width | 200 / 150 | tw-ease-out | none | `C/AnimatedHeight.tsx:86`; `C/AnimatedWidth.tsx:30` |
| M54 | Sidebar list reorder (FLIP) | rows added, removed, moved | translateY; enter/exit fade with <=40px travel; crossing "working" section fades instead of sliding; skipped if >40 rows fade | 150 | ease-out (WAAPI) | none | `C/Sidebar.motion.ts:1-26,110-300` |
| M55 | Drag sorting (sidebar, tabs, lists) | dnd-kit drag | transform | 200 (library default per comment); dragged thread row 150 ease-out | library | not handled | `W/index.css:2800-2815`; `C/sidebar/SidebarThreadRow.tsx:657` |
| M56 | Drag boundary labels | pickup | visibility on after delay | 200 | step-end | not handled | `W/index.css:2800-2815` |
| M57 | Sidebar undo notice, save feedback, usage refresh dim | mount/state | opacity (usage: to 40% after 150 delay) | 200; 200 (+400 delay); 150 | tw-ease-out/default | partly | `C/sidebar/SidebarThreadUndoNotice.tsx:87`; `C/settings/SaveFeedback.tsx:70-80`; `C/usage/UsagePage.tsx:1144` |
| M58 | Update capsule / provider pill | update state | width; exit translate 6px + fade; dismiss progress bar shrink | 200; 180; visible-time linear | ease-out; drawer; linear | capsule handled | `C/sidebar/SidebarUpdateCapsule.tsx:128-165`; `SidebarProviderUpdatePill.tsx:20,160-178` |
| M59 | Download ring | progress | stroke-dashoffset | 300 | tw-ease-out | none | `C/sidebar/DesktopUpdateStatusIcon.tsx:84` |
| M60 | Working status dots | thread running | opacity to .5 | 2s loop | steps(6) | `motion-safe` only | `W/index.css:378-392`; `C/ThreadStatusIndicators.tsx:1170,1227,1382` |
| M61 | Connecting ping | connecting | scale .75 to 2, fade, then hidden 60% of cycle | 2s loop (some `duration-2000`) | steps(8) | `motion-safe` | `W/index.css:420-434`; `C/ConnectionStatusDot.tsx:39` |
| M62 | Skeletons | loading | opacity 1 to .55 | 2.4s loop | steps(4) | `motion-safe` | `W/index.css:341-358` |
| M63 | Spinner | loading | rotate; paused offscreen/hidden | 1s (Tailwind spin) | linear | removed | `UI/spinner.tsx:8`; `W/lib/visibleAnimation.ts:10-25` |
| M64 | File tree loading icon | loading | rotate | 1s loop | linear | only `no-preference` | `W/pierre-tree-theme.css:36-45` |
| M65 | Workflow steps | new step / live / done | rise 4px + fade; ring ping .7 to 1.45; check stroke draw | 180; 520; 200 | ease-out | `motion-safe` | `W/index.css:274-276,393-413`; `C/workflows/WorkflowRunFeed.tsx:758,795,868` |
| M66 | Settings search hit | jump from search | inset ring pulse x2 | 650 each | ease-in-out | replaced by focus outline | `W/index.css:1112-1132` |
| M67 | Settings page scroll, theme editor, right-panel tabs, read-aloud | navigate | smooth scroll | native | native | `auto` | `C/settings/settingsLayout.tsx:104`; `C/RightPanelTabs.tsx:1366` |
| M68 | Preview page load bar | loading | scaleX .04 to .9; then 1 and fade | 5300; 150 + opacity 220 delay | cubic-bezier(.1,.5,.2,1); ease-out | none | `W/index.css:2768-2800` |
| M69 | Resize handles | hover/drag | colour | 150 | tw-default | not handled | `C/preview/RightPanelResizeHandle.tsx:29` |
| M70 | Zoom badge | zoom | all | 200 | tw-ease-out | not handled | `C/preview/ZoomIndicator.tsx:41` |
| M71 | Agent cursor in preview | agent moves | opacity, transform; ping | 150; 2s | ease-out; steps | none | `C/preview/AgentBrowserCursor.tsx:77-90` |
| M72 | Trackpad back/forward bubble | horizontal swipe | opacity, transform (off while tracking); icon opacity | 200; 100 | tw-ease-out | not handled | `C/HistorySwipeNavigation.tsx:249,259` |
| M73 | Diff body arrival; file title | expand; hover | opacity 0 to 1; colour | 200; 120 | css ease-out; ease | fade handled | `C/diffs/styledDiffCodeView.css:171,178-199` |
| M74 | Environments map | zoom to fit; hover | transform/height glide; opacity | 200; 150 | tw-ease-out | none | `C/settings/EnvironmentsMap.tsx:1030,1057,1422-1436` |
| M75 | Boot progress bar | DB migration | width | 400 | css ease-out | not handled | `apps/web/index.html` (#boot-shell-progress-track) |
| M76 | Snap Shot fly-in (desktop OS window) | screenshot captured | card flies to composer | 300; distance-based; fade 125 at end | cubic-bezier(.2,.8,.2,1); ease-in | skipped | `apps/desktop/src/snapShot/transition.html:127,161,221,250`; `W/lib/snapShotAnimation.ts` |
| M77 | Confetti | star prompt | particles | library | library | disabled | `C/GitHubStarPrompt.tsx:212` |
| M78 | Mermaid diagrams | view | all animation killed | 0 | - | - | `C/files/MermaidViewer.tsx:30` |

Bubble motion rule to take from this: instant for menus, selects, popovers, palette, dialogs, tabs, routes and panels; 150 ms opacity for things that arrive on their own (banner, find bar); 150 ms FLIP for list reorder; one stepped "working" signal; 400/400 delay rule for status. Drop everything else (M1, M11-M18, M28-M32, M40, M76, M77).

### Visual details

Type (rem; root = interface size, default 16px)

| Use | Size / weight |
|---|---|
| Dense meta, badges, counters | 10-11px, 500 |
| Secondary rows, menus' group labels, tooltips | 12px |
| Body UI, menus, buttons, chat prose, composer | 14px, 400/500 (buttons 500) |
| Mobile controls and inputs | 16px |
| Dialog/sheet title, Empty title | 20px, 600 |
| Draft hero / `Empty size=hero` | 24-30px |
| Code, diffs | 13px mono |
| Diff header counts | 11px mono, tabular |

- Numbers use `tabular-nums` for timers, counters, diff stats, usage.
- `text-wrap: balance` on empty states, `pretty` on table cells.
- Font smoothing antialiased by default (`W/appearanceFonts.ts:106-110`).

Colour essentials (default, no theme)

| Token | Light | Dark |
|---|---|---|
| canvas | oklch(99.2% 0 0) | #000 |
| card/popover | white | neutral-950 97% + white |
| text | zinc-900 | neutral-100 |
| muted text | zinc-500 | neutral-400 |
| border | zinc-200 | white 8% |
| input border | zinc-300 | white 11% |
| hover (accent) | zinc-100 | white 4% |
| user message | 55% zinc-200 / zinc-100 mix | neutral-950 92% + white |
| primary | oklch(.488 .217 264) | oklch(.571 .21 264) |
| terminal cursor / selection | rgb(38 56 78) / rgb(37 63 99 / 20%) | rgb(180 203 255) / 25% |
| search match / active | oklch(.915 .11 85) / oklch(.774 .152 74) | oklch(.55 .1 85) / same |

Note the shared palette file gives dark canvas `#0a0a0a` with `getStandardThemeColors` overriding it to `#000` (`packages/shared/src/themeColors.ts:23-30`); the live CSS is `#000` (code wins).

Trade dress: adopt vs avoid

| Decision | General principle Bubble can adopt | T3's own look to avoid |
|---|---|---|
| Palette | neutral canvas, white-alpha lines in dark, one accent, semantic tokens | their zinc + true-black pairing with that exact blue; the five named themes, above all pink "T3 Chat" |
| Surfaces | hairline borders, two shadow levels | glass popups + film grain + sidebar line art |
| Controls | 28/32px, 1.75 Lucide strokes, inset focus ring | the top-highlight/pressed-shadow button finish if copied value for value |
| Composer | one bordered surface with controls inside, context below | same 16px frosted card + tucked context strip with 22px inset + circular send |
| Brand bits | none needed | wordmark, app icon, boot logo, "ultrathink" rainbow frame (`W/index.css:2725-2765`), Wrapped |
| Motion | instant by default, delayed status, stepped indicators | the two-layer text sweep is a common effect; write our own values |

The primitives themselves come from open registries (shadcn `base-mira`, coss, spell.sh; `apps/web/components.json`) and Lucide, so building on the same libraries is fine; copying T3-written files needs the MIT notice.

### States

| State | Behaviour and exact copy | Source |
|---|---|---|
| Loading (button/icon) | spinner, SR label "Loading" | `UI/spinner.tsx:30` |
| Loading work history | `role=status`, aria-label "Loading work history" + skeletons | `C/chat/MessagesTimeline.tsx:2373` |
| Syncing | nothing for 400ms, then a line at timeline end | `C/ChatView.tsx:778,3947` |
| Boot, long upgrade | "Finishing update", "Step N of M · m:ss", "This step can take a while with a lot of chat history. T3 Code opens when it's done." | `apps/web/index.html` |
| Disabled | 64% opacity; `aria-disabled` shows not-allowed cursor; tooltip closes | `UI/button.tsx:12`; `UI/shared-tooltip.tsx` |
| Error toast | icon in error colour, copy button, "Show more"/"Show less", "Show details"/"Hide details", "Dismiss notification" | `UI/toast.tsx` |
| Copy failed | "Failed to copy" + message, 1s, anchored | `UI/anchoredCopyToast.ts` |
| Empty | icon tile, title (14px semibold), one muted line; copy is per feature | `C/PageEmptyState.tsx` |
| Long content | truncate or `line-clamp`; alert dialog description scrolls at min(24rem,60dvh) and stays selectable; dialog titles `wrap-anywhere`; tooltip 320px wraps | `UI/alert-dialog.tsx`, `UI/tooltip.tsx` |
| No backdrop-filter support | every glass surface falls back to solid | `W/index.css:475,636` |

Offline and permission-denied copy belong to the connection and feature areas.

### Keyboard

| Keys | Action | When |
|---|---|---|
| mod+k | command palette | not in terminal |
| mod+b / mod+alt+b / mod+j | sidebar / right panel / terminal drawer | always |
| F6, shift+F6, mod+F6, mod+shift+F6 | next/previous workspace area | browsers keep plain F6 sometimes |
| mod+alt+a / mod+alt+shift+a / mod+alt+shift+t | theme picker / cycle mode / theme editor | first two not in terminal |
| Escape | closes one layer; focused toast consumes it | |
| Enter in dialog | primary action (initial focus) | |
| Tab / arrows / Enter / F2 / shift+F10 | sidebar row navigation, rename, row menu | `docs/user/keyboard-focus.md` |

Source for bindings: `packages/shared/src/keybindings.ts:64-101`.

### How it is built

- `W/index.css` (3009 lines): Tailwind v4 `@theme`, tokens, utilities (`glass-*`, `dialog-*`, fades, live shimmer), markdown styles, drag regions, scrollbars. Layer order `theme, base, clerk, components, utilities`.
- Rule: style with classes in the owning component; global CSS only for generated DOM, keyframes, runtime variables, Electron glue (`docs/internals/10_web-ui.md`).
- `UI/` (about 60 files): Base UI behaviour + `class-variance-authority` variants + `cn`. Popups register so others can be closed; all portal through `usePortalContainer` so pop-out windows work.
- Theme: `W/themePalette.ts` (963 lines) applies `--app-theme-*`, `html[data-theme-id]` maps them to tokens; `packages/shared/src/theme*.ts` shares roles with mobile and CLI. `W/hooks/useTheme.ts` owns mode.
- Appearance settings are per device; `appearanceFonts.ts`/`appearanceContrast.ts`/`appInit.tsx` write CSS variables on the root.
- Motion: CSS first; WAAPI only for measured FLIP (sidebar list, composer, draft hero, toggle slide) with wall-clock cleanup timers because a suspended timeline may never resolve `finished` (comment in `useComposerRestingTransition.ts`).
- Perf techniques worth copying: non-inherited `@property` for per-frame variables; stepped loops; pause offscreen spinners; no full-screen overlay for texture; delayed status; intent preload; shared tooltip; `textContent` tickers; React Compiler on every file; lint for `no-manual-memo`.

### Weak spots

1. Timing chaos: 100, 120, 140, 150, 180, 200, 220, 250, 260, 300, 380, 500, 520, 600, 650 ms and seven curves. Bubble: two durations (0 and 150) plus loops.
2. "Instant by default" covers panels only; dialogs, popovers, tooltips, palette still scale and fade and ignore the slider and (mostly) reduced motion. There is no global `prefers-reduced-motion` rule. Bubble: one global rule, and instant popups.
3. Command palette animates 200ms on the most-used shortcut.
4. Theming is a product inside the product (editor, import, marketplace search, custom CSS, agent restyle, environment themes, contrast, glass, five themes). It forces 61 colour roles and glue like `[data-chat-header]` overrides (`W/index.css:1604-1690`) and a boot script duplicating palettes by hand (`apps/web/index.html`, "Keep this small boot-time copy in sync"). Bubble: one theme, boot script of 10 lines.
5. Two sources of default neutrals (index.css vs palette file; black vs #0a0a0a) and blue-tinted sidebar darks.
6. Too many sizes: 20 button sizes; type down to 7px; 8-10px text is hard to read.
7. Glass + grain + art + mask fades cost GPU and needed many Chromium/WebKit workarounds (comments throughout `index.css`).
8. Rounding grows with surface (16px composer and dialogs, pill send) which reads softer than the owner likes.
9. Toasts carry a lot: expandable details, multiple actions, stacked transforms. Bubble: error + undo, one line, one action.
10. Reply fade is 600ms: a finished block can look dim for over half a second. Bubble: none, or 150ms.
11. `transition-all` on several elements (send button, backdrop, zoom badge) animates unintended properties.
12. Accessibility is strong but uneven: hit-area trick is in primitives, yet many hand-rolled `p-1` terminal buttons skip it (`C/ThreadTerminalDrawer.tsx:1967-2270`).

### Not determined

- Exact Tailwind default and built-in keyframe values (library not present in the clone).
- Colour picker `thumbTransition` value.
- Measured contrast ratios of muted text on each surface (only the scrollbar and light syntax have stated targets).
- Tooltip provider delay used outside the shared tooltip (Base UI default; the file comment says shared mirrors Base UI's 600/400).
- dnd-kit's default sortable easing (library; the repo comment states 200ms only).
- Rendered appearance: nothing was run or screenshotted for this area; values are from source.
- Whether any global stylesheet of `@pierre/diffs`/`@pierre/trees` (shadow DOM) adds its own motion beyond the overrides listed.

---

## Server architecture, data model, protocol and security (ARCH)

T3 Code v0.1.18 is one server per machine that owns everything: database, Git, worktrees, terminals and harness processes. Clients (web, desktop, mobile) are thin and can hold connections to several such servers ("environments"). The server is a command -> event -> projection system in one SQLite file, with a transactional outbox that performs side effects after commit (`docs/internals/01_architecture.md`). Harness differences sit behind one adapter interface plus a declared capability record (`packages/provider-core/src/server/ProviderAdapter.ts`). It works because the decider, the disk and the processes share one machine; Bubble's hub and node usually do not, and that changes several designs below.

Short path names used here: `orch/` = `apps/server/src/orchestration-v2/`, `srv/` = `apps/server/src/`, `contracts/` = `packages/contracts/src/`.

### Feature inventory

| ID | Feature | Exact behaviour | Source | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| ARCH-01 | Single-writer orchestrator | Commands serialize per thread (keyed lock; extra locks for fork, delete cascade, native import); decider does no I/O | orch/Orchestrator.ts:20392-20461; orch/ThreadCommandExecutor.ts | MATCH | The hub is the only place that sees every client and node, so it must be the single writer |
| ARCH-02 | Atomic commit | Events, projections, command receipt and outbox effects commit in one SQLite transaction; publish after commit, in sequence order (1-permit publish lane) | orch/EventSink.ts:433-470, 925-999 | MATCH | Same SQLite hub; this is the cheapest way to never lose or double a run |
| ARCH-03 | Full event sourcing | Every record change is an event; log is pruned after about 1 day, so projections cannot be rebuilt from it | orch/ProjectionMaintenance.ts:71, 839-890; 01_architecture.md | IMPROVE | Bubble needs only a per-session change log with a sequence for resume, not "events as truth" |
| ARCH-04 | Command receipts | `commandId` is the primary key; a repeat returns the stored result; rejected stays rejected; same id on another thread is a conflict | orch/Orchestrator.ts:19842-19870, 19945-19958 | MATCH | Phone and laptop retry over bad links |
| ARCH-05 | Effect outbox | Side effects are rows with status, attempt_count, available_at, lease owner/expiry; 4 lanes (control, turns, titles, housekeeping) so a hung start cannot block Stop; one thread's effects stay ordered | orch/EffectOutbox.ts:60-200; orch/EffectWorker.ts:1156-1165 | IMPROVE | Same idea, but the executor is a remote node: effects need a target node, ack and node-side receipts |
| ARCH-06 | Effect retry | Max 5 attempts; delay min(30 s, 100 ms * 2^(n-1)); some turn-control failures are marked done, not retried | orch/EffectWorker.ts:878, 1072-1090 | IMPROVE | "Node offline" must park the effect, not burn attempts |
| ARCH-07 | Deterministic ids | Run id = thread + ordinal; provider-derived ids = driver + native id; event ids uuidv7; client command ids uuidv4 | packages/provider-core/src/server/IdAllocator.ts:300-395; packages/client-runtime/src/operations/commands.ts:342 | MATCH | Lets a node resend the same harness event without making duplicates |
| ARCH-08 | Four-layer turn model | thread -> run -> run attempt -> provider turn, plus execution nodes and turn items | contracts/orchestrationV2.ts:973-1105, 1573 | IMPROVE | Keep thread, run, attempt, item. Drop the node tree (it repeats items; T3 itself deletes it) |
| ARCH-09 | Queue | A queued message is a run with status `queued`, `queuePosition`, `queueHeld`; edit, reorder, cancel, promote-to-steer | contracts/orchestrationV2.ts:4075-4130; orch/QueuedRunOrder.ts | MATCH | Bubble today merges extra messages into one next reply; an editable queue is far better |
| ARCH-10 | Delivery intent | `auto`, `steer`, `restart`; auto = steer if supported, else queue, else restart | orch/CommandPolicy.ts:272-318 | MATCH | One send button that does the right thing per harness |
| ARCH-11 | Held queue | Queue stops after a stop/failure until `queue.resume` | orch/Orchestrator.ts:3210-3230, 16293-16300 | MATCH | Prevents a queued prompt running into a broken tree |
| ARCH-12 | Capability record | Each adapter declares about 60 booleans (steer, fork, rollback, resume, subagents, enforcement); UI and policy read only these | packages/provider-acp/src/server/capabilities.ts; orch/Adapters/ClaudeAdapterSupport.ts; CodexAdapterSupport.ts | MATCH | Bubble has many ACP apps; the node should send the record at hello |
| ARCH-13 | Provider instances | Several configured accounts per driver, each with own env and home; ambient credentials stripped | docs/internals/03_providers.md; contracts/providerInstance.ts | LATER | Useful per node ("work" and "personal" Claude); not v1 |
| ARCH-14 | Idle process release | Live session closed after 2 min idle if resumable, 30 min if not; pinned up to 4 h for background work; a watching client keeps it warm | orch/ProviderSessionManager.ts:109-133, 765-830 | IMPROVE | Bubble keeps live sessions already; add the "background work and dev server" pin |
| ARCH-15 | Resume fallback | If native resume fails or lost history, start fresh and send a budgeted summary of the thread; shown as a handoff | orch/ProviderTurnStartService.ts:2425-2440, 2867-2915; docs/user/portable-handoffs.md | MATCH | Critical for Bubble: the harness transcript lives on one node, the chat lives on the hub |
| ARCH-16 | Provider/model switch mid-thread | Context transfer (`provider_handoff`), default history cap 16k tokens | contracts/orchestrationV2.ts:281-330; portable-handoffs.md | MATCH | Same mechanism also moves a session to another node |
| ARCH-17 | Restart recovery | On boot: terminalize runs, expire approvals, retire process-bound effects, optionally continue the turn with a "verify before repeating" prompt; max 3 chained continuations, 5 min loop window | orch/ProviderRuntimeRecoveryService.ts:275-1200; orch/RestartContinuation.ts | IMPROVE | A hub restart must NOT kill node work; apply this per node boot, not per hub boot |
| ARCH-18 | Stall detection | A provider retry that never resumes is failed after 15 min; app-server request deadlines | orch/ProviderSessionManager.ts:133; orch/Adapters/CodexAdapter.ts:631-648 | MATCH | Silent hangs are worse with a network in between |
| ARCH-19 | Approvals as records | `runtime_requests` row + approval item; `responseCapability` = live / message / not_resumable; statuses pending, resolved, expired, cancelled | contracts/orchestrationV2.ts:1637-1660 | IMPROVE | Bubble today ends the turn and starts a new run after "yes"; adopt live callbacks, keep card fallback |
| ARCH-20 | Approval decisions | accept, acceptForSession, acceptAlways, decline, cancel; decline can carry feedback | contracts/providerPolicy.ts:58-70 | MATCH | Small and complete |
| ARCH-21 | Runtime modes | approval-required, auto-accept-edits, auto, full-access; default **full-access** | contracts/providerPolicy.ts:25-32 | IMPROVE | Keep the four; never default to full; full is granted at the computer (Bubble rule) |
| ARCH-22 | Plan mode | Separate `interactionMode` default/plan; proposed-plan item; `sourcePlanRef` on the implementing run | contracts/providerPolicy.ts:45; orchestrationV2.ts:1011-1016 | MATCH | Orthogonal to permissions |
| ARCH-23 | Hidden-ref checkpoints | Each turn: scratch index, `git add -A`, `write-tree`, `commit-tree`, `update-ref refs/t3/orchestration-v2/checkpoints/...`, hooks off | srv/vcs/VcsDriver.ts:15; srv/vcs/GitVcsDriver.ts:1301, 2425-2445, 2785 | MATCH | Runs on the node; hub stores only metadata and capped patches |
| ARCH-24 | Capture index cache | Per-scope scratch index in the git common dir so the next capture only hashes changes; 14 days idle, max 32 | srv/vcs/checkpointCaptureIndex.ts:20-40 | LATER | Needed only once large repos feel slow |
| ARCH-25 | Safe rewind | File restore only in an isolated worktree; conversation-only rewind otherwise; provider that cannot rewind rejects before files are touched; pre-rewind ref kept | orch/CheckpointRestoreSafety.ts; orch/CheckpointRollbackService.ts:480-505; checkpointCaptureIndex.ts:68-72 | MATCH | Bubble sessions should always own a worktree, which makes this rule free |
| ARCH-26 | Worktree per thread | Branch `t3/<8 hex>`, later renamed; path `<worktrees>/<repo>/<branch, max 23 bytes>-<16 hex>`; submodules, sparse patterns | packages/shared/src/git.ts:15, 135-143; srv/vcs/GitVcsDriverCore.ts:10905-10932 | MATCH | Bubble already has per-task worktrees; generalize to sessions |
| ARCH-27 | Launch workflow | `thread.launchThread` creates thread, worktree, setup script and first message as one resumable workflow with progress stages | orch/ThreadLaunchService.ts; table `orchestration_v2_thread_launch_workflows` | MATCH | Each step can fail on a remote node; progress and retry must be durable on the hub |
| ARCH-28 | Project scripts | setup/dev/test actions in `t3.json`, `runOnWorktreeCreate`, `runOnSettle`; saving needs operate scope | contracts/project.ts:36-50; docs/user/t3-json.md | IMPROVE | A repo file that runs on a node needs the at-the-computer yes, bound to the exact text |
| ARCH-29 | Push-hook approval by digest | Below full access, git push hooks run only after a person approves a digest of their contents | docs/internals/04_environment-auth.md | LATER | Good model for any "repo content executes as the user" case |
| ARCH-30 | Multi-repo projects | Tracked folders (max 128), one checkpoint scope per repository, task folders | contracts/project.ts:52-70; srv/workspace/TaskFolders.ts | SKIP | 2,245 lines of special cases; v1 is one repo per project |
| ARCH-31 | App-owned subagents | `delegate_task` MCP tool makes a child thread (any harness, own worktree); result returns as a context transfer and wakes the parent; modes only narrow | docs/user/subagents.md; contracts/orchestrationV2.ts:281-286, 4130-4160 | IMPROVE | Bubble agents are already persistent; map this to "ask agent", one mechanism |
| ARCH-32 | Native subagents | Provider's own helpers projected read-only as child threads; their approvals bubble to parent | docs/user/subagents.md | LATER | Show progress only in v1 (Bubble does today) |
| ARCH-33 | Fork and merge-back | Fork from latest stable, a run, or a checkpoint; native fork if possible else portable context | contracts/orchestrationV2.ts:300-330; srv/orchestration-v2/ThreadForkService.ts | LATER | Fork yes later; merge-back and side chats SKIP |
| ARCH-34 | Agent tool server | Each provider session gets an MCP server with a 32-byte bearer token, stored hashed, revoked with the session; access level declared per tool | srv/mcp/McpSessionRegistry.ts:80-166; 04_environment-auth.md | MATCH | Bubble has per-agent tokens over HTTP; bind them to a run and expire them |
| ARCH-35 | Two subscriptions | `subscribeShell` (all threads, slim rows) and `subscribeThread` (one thread, full); no firehose | srv/ws.ts:3207-3215; contracts/orchestrationV2.ts:4712-4740, 4862-4885 | MATCH | Phone must not receive every tool token of every session |
| ARCH-36 | Cursor resume | `afterSequence` + `eventLogId`; server replays small gaps, else sends a snapshot | orch/ThreadStream.ts:31-36, 137-138; orch/ShellStream.ts:60-110 | MATCH | The single most valuable protocol idea here |
| ARCH-37 | Bounded snapshots | Opening view: 10 user turns, 75 items, 500 turn items, 1 MiB; cursor pages older | orch/threadHistoryPaging.ts:26-34 | MATCH | Fixes long-chat cost on phone |
| ARCH-38 | Text deltas and coalescing | Opt-in append-only deltas; 50 ms coalesce window, 512 pending; live buffer 1000 items / 8 MiB then "resume from last sequence" | orch/ThreadLiveEventCoalescer.ts:18-19; orch/LiveStreamBudget.ts:19-20, 175 | MATCH | Back-pressure matters on two hops (node->hub->client) |
| ARCH-39 | Lazy bodies | Large reasoning, command output, subagent results omitted with `*Omitted` flags, fetched by `getTurnItem`; command output has its own stream | orch/WireProjection.ts:43-215; contracts orchestrationV2.ts:5267-5280 | MATCH | Hub should also keep large output out of list rows |
| ARCH-40 | ID-table wire compression | Opt-in: repeated ids replaced by indexes | contracts/orchestrationV2IdTable.ts | SKIP | permessage-deflate is enough |
| ARCH-41 | Capability flags on the wire | Every new wire shape is an `accept*` opt-in or server-advertised capability | contracts/orchestrationV2.ts:4862-4885 | IMPROVE | One protocol version number plus a short feature list; Bubble controls its clients |
| ARCH-42 | Client send outbox | Messages queued offline are persisted and retried 1,2,4,8,16 s; dispatch/auth rejections drop them | packages/client-runtime/src/state/threadOutbox.ts:20-85 | MATCH | iPhone needs it |
| ARCH-43 | Offline triage | Settle/snooze done offline, replayed with the "seen" state; dropped if the thread changed | packages/client-runtime/src/platform/threadTriageOutboxStore.ts | LATER | Nice; not v1 |
| ARCH-44 | Reconnect supervisor | One retry owner; 1 s base, 5 min cap, jitter; reset after 30 s stable; probe before replacing a socket (15 s, 3 s, 1.5 s after sleep); server heartbeat every 20 s | packages/client-runtime/src/connection/supervisor.ts:54-108, 242-245; srv/socketHeartbeat.ts | MATCH | Apply to the node->hub link too |
| ARCH-45 | Multi-environment client | One UI holds N server connections, keys everything by (environmentId, id), ranks routes (LAN, Tailscale, SSH, tunnel) | packages/client-runtime/src/connection/*; state/entities.ts:44-49 | SKIP | Bubble has one hub; nodes are rows on it. Large simplification |
| ARCH-46 | Pairing codes | 12 chars from a 32-symbol alphabet, 5 min, one-time; exchange can only narrow scopes | contracts/auth.ts:293-294; srv/auth/PairingGrantStore.ts:326 | MATCH | For pairing phones and nodes |
| ARCH-47 | Scoped sessions | 18 scopes, every RPC declares one; 30 day sessions; 5 min WebSocket tickets; optional DPoP proof-key binding | contracts/auth.ts:31-75; srv/auth/RpcAuthorization.ts; SessionStore.ts:496-497 | IMPROVE | 3 roles (owner, member, guest) suffice; keep WS tickets and per-route checks |
| ARCH-48 | T3 Connect relay | Cloud broker (Clerk login) plus managed tunnel; relay not in data path | docs/internals/06_t3-connect.md | SKIP | Node already dials out to the hub; users host the hub |
| ARCH-49 | Push relay content | Relay receives ids, project title, thread title, model, phase, headline, short canned detail (max 160); no message text | srv/relay/AgentAwarenessRelay.ts:217-244; packages/shared/src/agentAwareness.ts:183-196 | MATCH | Bubble's push relay should carry no more than this |
| ARCH-50 | Tailscale / SSH routes | `tailscale serve` HTTPS; desktop can install and start a server over SSH and port-forward | packages/tailscale/src/tailscale.ts; packages/ssh/src/tunnel.ts; docs/user/remote-access.md | LATER | SSH "install a node on my server" is worth copying later |
| ARCH-51 | Peer links | Server-to-server OAuth on `/mcp`; delegate or move threads between machines with narrowing mode ceilings | srv/peer/*; 05_remote.md | SKIP | The hub already joins nodes; only "move session to node B" matters |
| ARCH-52 | Guest links | 24 h, one browser, HMAC from share id (never stored); view one thread; max 3 pending messages of 4000 chars, 4 files/10 MB, owner must approve each | contracts/guestShare.ts:1-40; srv/guest/GuestShareService.ts:400-435 | LATER | Excellent design if Bubble Code adds sharing |
| ARCH-53 | Secrets | One file per secret, dir 0700, file 0600, atomic rename; **not encrypted**; optional 1Password references | srv/auth/ServerSecretStore.ts:135-196; docs/user/secrets.md | SKIP | Bubble already encrypts; keep encryption |
| ARCH-54 | In-thread secret request | Agent calls `request_secret`; private card; value never enters history; shell use gets a temp file for about 24 h | docs/user/secrets.md; srv/secrets/SecretRequests.ts | MATCH | Value must travel hub->node once and never be logged |
| ARCH-55 | Orphan reaping | Each spawned harness recorded as {pid, boot id + start time, pgid}; next start SIGKILLs survivors of dead owners only; never matches by name | srv/process/providerProcesses.ts:20-150 | MATCH | Put this in the node daemon |
| ARCH-56 | Resource fencing | Linux: agents run in a low-priority systemd slice with memory high/max so server and sshd survive | srv/process/agentScope.ts:20-55 | LATER | Worth it on cloud nodes |
| ARCH-57 | Terminals | Server-side PTY with history 5,000 lines / 8 MiB, persisted debounce 250 ms, sequence-numbered output | srv/terminal/Manager.ts:117-143 | IMPROVE | Bubble: VM and session-sandbox terminals only; no raw host shell |
| ARCH-58 | Storage cleanup | Opt-in rules remove worktrees (default keep if uncommitted), checkpoint refs, logs; per-worktree keep reason reported | srv/storageCleanup.ts:163, 2045-2095; contracts/settings.ts:1492-1508 | IMPROVE | Needed on nodes; one simple rule and a visible list |
| ARCH-59 | Step retention | Optional background delete of old tool steps and output; text lives in messages | 01_architecture.md; orch/StepRetention.ts | MATCH | Decide early that nothing depends on old tool rows |
| ARCH-60 | Replay testing | NDJSON transcripts (`expect_outbound`, `emit_inbound`, `runtime_exit`) recorded from real harnesses, replayed through real orchestrator and projections; no sleeps allowed | contracts/orchestrationV2.ts:5470-5514; apps/server/testkit/fixtures; docs/internals/15_testing.md | MATCH | Best protection against harness updates; extend to node<->hub faults |
| ARCH-61 | Evals | Real-model checks for tool use, titles, PR text; not in CI | evals/README.md | LATER | Add once tool descriptions churn |
| ARCH-62 | Managed policy | Admin can cap modes and limit providers | srv/policy/* | SKIP | Enterprise feature |

### Architecture

Layers (top to bottom)

1. RPC over one WebSocket (`srv/ws.ts`, 5,358 lines) plus HTTP for snapshots, uploads, auth and `/mcp`. A socket that authenticates gains no authority by itself; each method has a required scope (`srv/auth/RpcAuthorization.ts`).
2. Orchestrator: validates a command against projections, returns `{events, effects}`. No I/O (`orch/Orchestrator.ts`, 21,707 lines).
3. EventSink: one transaction for events + projections + receipt + outbox; then publish.
4. EffectWorker: executes outbox rows per lane and feeds results back as commands or events.
5. ProviderSessionManager + adapters: own live harness processes; ProviderEventIngestor turns harness events into domain events.
6. Reactors: checkpoint capture, queue start, delegated-task wake, PR sync, push publish.

Effect lanes (`orch/EffectWorker.ts:1156-1165`): control 8 (hard cap 16), turns 20 (64), titles 3, housekeeping 4 (8). Effect types (`orch/EffectOutbox.ts:60-178`): provider-turn.start/interrupt/steer/restart, runtime-request.respond, provider-session.detach/apply-model-selection/apply-thread-title, provider-runtime.continue, checkpoint.capture, provider-thread.rollback, thread-title.generate, delegated-tasks.stop, terminal/preview/attachment/scheduled-tasks cleanup, thread-content.purge. Each is classed as process-bound (dies with the harness process) or replay-safe after process loss. Copy that classification.

Command -> event -> projection

```
client: dispatchCommand{commandId, type, threadId, ...}
server: receipt exists? -> replay stored result
        take per-thread lock; requeue unread steers; decide
        tx { append events(sequence); apply projections; insert receipt; enqueue effects }
        publish events in order; wake effect lanes
client: ack = {sequence} meaning "intent committed", not "done"
```

Command families (`contracts/orchestrationV2.ts:3643-4545`): thread.create/stop/archive/unarchive/delete/settle/unsettle/snooze/pin/visit/metadata.update/fork/merge_back; thread.runtime-mode.set, interaction-mode.set, model-selection.set; message.dispatch; queued-run.start/reorder/cancel/edit, queue.resume, queued-message.promote-to-steer; run.interrupt, subagent.stop; prepared-run.release/progress/fail/retry; runtime-request.respond; checkpoint.rollback; provider.switch, provider-session.detach; delegated_task.*; thread.guest-share.*; thread.workspace.move.

`message.dispatch` carries `messageId`, `text`, `attachments`, `context`, optional `modelSelection`, `deliveryIntent`, and `dispatchMode` = start_immediately | queue_after_active | steer_active{targetRunId} | restart_active{targetRunId} | defer_start{workspaceStrategy}. Commands may carry `expected*` fields (worktree path, branch, latest run) for optimistic concurrency.

Event types (`contracts/orchestrationV2.ts:2591-2750`): thread.* , run.created/updated/background-work-cancelled/output-submitted, run-attempt.created/updated, node.updated, subagent.updated, provider-session.attached/updated/detached, provider-thread.updated, provider-turn.updated, runtime-request.updated, message.updated, turn-item.updated, plan.updated, checkpoint-scope.created, checkpoint.captured, checkpoint.rollback-requested, context-handoff.updated, context-transfer.created/updated. Events carry the whole record (upsert), not a diff. That makes resume and client reducers trivial. Copy it.

### Data model

Built from all 185 migrations by applying their DDL to an in-memory SQLite (no T3 code was run; 7 index/trigger statements with interpolation were skipped, and 3 drops of absent triggers failed harmlessly). `payload_json` holds the full contract record; the columns exist for querying. Migrations: `srv/persistence/Migrations.ts` and `Migrations/`.

Core log and plumbing

| Table | Columns |
|---|---|
| orchestration_events (the live log; v2 shares it via `application_event_version`) | sequence PK, event_id UNIQUE, aggregate_kind, stream_id, stream_version, event_type, occurred_at, command_id, causation_event_id, correlation_id, actor_kind, payload_json, metadata_json, application_event_version. UNIQUE(aggregate_kind, stream_id, stream_version) |
| orchestration_command_receipts (live) | command_id PK, aggregate_kind, aggregate_id, accepted_at, result_sequence, status, error, command_type |
| orchestration_v2_effect_outbox | effect_id PK, command_id, thread_id, effect_type, payload_json, status, attempt_count, available_at, lease_owner, lease_expires_at, created_at, updated_at, completed_at, last_error, deleted_thread_cleanup |
| orchestration_v2_projection_metadata | projection_name PK, schema_version, last_sequence, updated_at |
| orchestration_v2_events, orchestration_v2_command_receipts | exist in the schema; I found no live code reading them |

Projects

| Table | Columns |
|---|---|
| projection_projects | project_id PK, title, workspace_root, scripts_json, created_at, updated_at, deleted_at, default_model_selection_json, default_thread_env_mode, favicon_path, auto_pull, project_icon_json, pinned_at, archived_at, has_custom_title, tracked_folders_json |
| layout_command_approvals | project_id + kind PK, command_hash, approved_at |
| issue_tracker_bindings | project_id PK, tracker, scope, additional_scopes, account_id, updated_at |

Wire `Project` (`contracts/project.ts:181-200`): id, title, workspaceRoot, repositoryIdentity, faviconPath, projectIcon, defaultModelSelection, defaultThreadEnvMode, autoPull, scripts[], trackedFolders, pinnedAt, archivedAt, timestamps. Script: id, name, command, icon, runOnWorktreeCreate, runOnSettle, stopOnSettle, async, previewUrl, autoOpenPreview.

Threads, runs, messages, items

| Table (prefix orchestration_v2_projection_) | Columns |
|---|---|
| threads | thread_id PK, project_id, title, default_provider, provider_instance_id, runtime_mode, interaction_mode, active_provider_thread_id, created_at, updated_at, archived_at, deleted_at, fork_run_ids_json, payload_json |
| runs | run_id PK, thread_id, ordinal UNIQUE per thread, provider, provider_instance_id, provider_thread_id, status, requested_at, completed_at, model_anchor, payload_json |
| run_attempts | attempt_id PK, thread_id, run_id, attempt_ordinal UNIQUE per run, root_node_id, provider, provider_instance_id, provider_thread_id, provider_turn_id, status, payload_json |
| provider_turns | provider_turn_id PK, thread_id, provider_thread_id, node_id, run_attempt_id, ordinal UNIQUE per provider thread, status, started_at, completed_at, payload_json |
| messages | message_id PK, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json, search_text, cjk_bigrams |
| turn_items | turn_item_id PK, thread_id, run_id, node_id, provider_thread_id, provider_turn_id, parent_item_id, ordinal, type, status, updated_at, payload_json, inline_work_output |
| orchestration_v2_turn_item_positions | thread_id + turn_item_id PK, ordinal UNIQUE per thread |
| nodes | node_id PK, thread_id, run_id, parent_node_id, root_node_id, kind, status, provider_thread_id, provider_turn_id, runtime_request_id, checkpoint_scope_id, started_at, completed_at, payload_json |
| plans | plan_id PK, thread_id, run_id, node_id, kind, status, payload_json |
| thread_item_counts / turn_item_counts / turn_item_ordinal_buckets | trigger-maintained counters for paging |
| message_search, message_cjk_search | FTS5 (trigram; unicode61 for CJK) |

Thread record beyond columns (`contracts/orchestrationV2.ts:613-712`): createdBy, creationSource, modelSelection, branch, worktreePath, pullRequests, issues, lineage{parentThreadId, relationshipToParent fork|subagent, rootThreadId, sideChat, workflowStep}, forkedFrom, linkOrigin, delegatedFrom, handoff, settledOverride/At, snoozedUntil, limitRecovery, guestShare, pinnedAt, order keys, tags, group, toolOverrides, lastVisitedAt, titleRegeneration, rollbackRequestId/Failure, deletedAt.

Run record (`:973-1021`): userMessageId, modelSelection, rootNodeId, activeAttemptId, status, queuePosition, queueHeld, explicitQueue, steerWhenReadyRunId, requestedAt, startedAt, completedAt, checkpointId, contextHandoffId, restart/manual/usageLimitContinuationOfRunId, delegatedTaskId, sourcePlanRef, delegatedCompletion, workspacePreparation, freshContext, outputSchema, output.

Attempt record (`:1034-1060`): nativeThreadId, reason initial|steering_restart|retry|provider_recovery, status pending|running|completed|interrupted|failed|cancelled|superseded, startedModes{runtimeMode, interactionMode}.

Message (`:1793-1830`): id, threadId, runId, nodeId, role user|assistant|system, text, context, attachments[], mediaSizes, streaming, createdBy, creationSource, notification, senderThreadId.

Turn item types (`:2231-2530`): notification, user_message (inputIntent turn_start|queued_turn|steer|promoted_queued_to_steer), assistant_message, reasoning, proposed_plan, todo_list, user_input_request, file_change, command_execution (input, output, exitCode), file_search, web_search, approval_request, checkpoint, run_interrupt_request/result, system_notice, error (failure class, retry), compaction, handoff, fork, thread_created, secret_request, link_request, feedback_request, handoff_request, subagent, plus dynamic/MCP tool items.

Queued messages: no table. A `runs` row with status `queued` plus its `messages` row.

Approvals

| Table | Columns |
|---|---|
| runtime_requests | runtime_request_id PK, thread_id, node_id, provider_turn_id, kind, status, created_at, resolved_at, payload_json (nativeRequestRef, responseCapability, decision, feedback, answers) |

Provider sessions (three ids: app thread, provider thread = native conversation, provider session = process)

| Table | Columns |
|---|---|
| provider_sessions | provider_session_id PK, thread_id, provider, driver, provider_instance_id, status (starting, ready, running, waiting, stopped, error), model, updated_at, payload_json (cwd, capabilities, startupPhase, lastError) |
| provider_session_bindings | provider_session_id + thread_id PK (one Codex process serves many threads) |
| provider_threads | provider_thread_id PK, thread_id, owner_node_id, provider, driver, provider_instance_id, provider_session_id, status (not_loaded, idle, active, archived, closed, error), first_run_ordinal, last_run_ordinal, updated_at, payload_json (nativeThreadRef, nativeConversationHeadRef, handoffIds, forkedFrom, pendingBackgroundTasks, contextUsage, goal) |
| provider_session_runtime (older) | thread_id PK, provider_name, adapter_key, runtime_mode, status, last_seen_at, resume_cursor_json, runtime_payload_json, provider_instance_id |

Checkpoints, worktrees, context

| Table | Columns |
|---|---|
| checkpoint_scopes | scope_id PK, thread_id, run_id, node_id, parent_scope_id, provider_thread_id, kind (root_run, subagent, tool, provider_thread, manual), ordinal_within_parent, advances_app_run_count, created_at, payload_json (cwd, repositoryPath) |
| checkpoints | checkpoint_id PK, thread_id, scope_id, run_id, node_id, parent_checkpoint_id, ordinal_within_scope UNIQUE per scope, app_run_ordinal, status (ready, missing, error, stale), captured_at, payload_json (ref, files[], filesTotal, conversationOnly) |
| context_handoffs | context_handoff_id PK, thread_id, target_run_id, to_provider_thread_id, strategy, status, updated_at, payload_json (summaryText, history, coveredRunOrdinals, delivery) |
| context_transfers | context_transfer_id PK, source_thread_id, target_thread_id, target_run_id, type (fork, provider_handoff, merge_back, subagent_spawn, subagent_result), status, source/target provider + instance, updated_at, payload_json |
| subagents | subagent_id PK, thread_id, run_id, parent_node_id, provider, driver, provider_instance_id, provider_thread_id, child_thread_id, origin (provider_native, app_owned), status, started_at, completed_at, updated_at, completion_delivery_state, payload_json |
| orchestration_v2_thread_launch_workflows | command_id PK, thread_id, project_id, status, title, worktree_path, branch, setup_committed, thread_committed, message_committed, last_error, created_at, updated_at |
| task_folders | root PK, real_root, project_id, project_root, anchor, project_path, project_is_worktree, repositories_json, base_branch, created_at |

There is no worktrees table: a worktree is `thread.branch` + `thread.worktreePath`.

Other: auth_sessions (session_id PK, subject, scopes, method, client_* metadata, issued_at, expires_at, last_connected_at, revoked_at, proof_key_thumbprint), auth_pairing_links (id, credential UNIQUE, method, scopes, subject, label, expires_at, consumed_at, revoked_at, proof_key_thumbprint, connect approval fields), auth_connect_devices, peer_environment_links, scheduled_tasks + 4 webhook tables, 12 workflow_* tables, home_widgets, agent_feedback, pending_settle_scripts, pull_request_files_viewed/review_guides, mcp_app_model_context, provider_auto_update_releases, legacy projection_threads/messages/sessions/pull_requests and orchestration_v2_legacy_imports.

### Protocol

- Transport: Effect RPC over one WebSocket; streams for subscriptions; HTTP for snapshots (compressible), history pages and attachment uploads (uploads survive socket loss, `09_connection-runtime.md`).
- `subscribeShell({eventLogId, afterSequence?, httpSnapshotFallback?, requestCompletionMarker?, omitIdleSubagents?, omitOlderSettled?, compactShell?, acceptShellDeltas?})` -> `snapshot | snapshot-required | cursor | project.updated | project.removed | thread.updated | thread.patched | thread.removed | synchronized` (`contracts/orchestrationV2.ts:3116-3192`). Every delta carries `sequence` and `location: active|archive`.
- `subscribeThread({threadId, eventLogId, afterSequence?, accept*...})` -> `snapshot{snapshotSequence, projection, historyCursor, hasMoreHistory} | event{sequence, event} | text deltas | synchronized` (`:5035-5105`). Unknown event kinds decode to a placeholder so old clients do not break.
- `eventLogId` names the log's incarnation: after a restore from backup the same numbers mean different history, so the server sends a snapshot (`09_connection-runtime.md`).
- Resume limits: thread replay at most 128 events and 1 MiB (`orch/ThreadStream.ts:31-36`); shell at most a 1,000-sequence gap and 8 MiB, else one current row per changed thing or a snapshot (`orch/ShellStream.ts:46-110`). Events older than about a day are pruned; the prune boundary is published first so nobody gets a partial replay.
- Client commits cached state and cursor together; cancelled updates never advance the cursor; cached data stays readable offline and is never shown as live.
- Shell snapshots are partial on purpose (idle subagents, old settled threads), so a missing row never means deleted.
- Mutations are never auto-replayed by the transport; idempotency is per operation (commandId).

### Lifecycle flows

**Send and run.** dispatch -> run `queued` or `preparing`/`starting` -> effect `provider-turn.start` -> ProviderTurnStartService opens or reuses a session -> create or resume native thread -> start turn -> ingestor writes items, messages, requests -> provider turn ends -> run `completed` -> effect `checkpoint.capture` (until it commits, commands still treat the run as `waiting`, so steers, queue and rewind line up behind it).

**Run state machine** (`contracts/orchestrationV2.ts:848-860`):

```
queued ----> starting <---- preparing (worktree/setup; prepared-run.release|fail|retry)
starting -> running <-> waiting (approval, question, or capture pending)
running|waiting -> completed | interrupted | failed | cancelled
completed|... -> rolled_back (after rewind)
queued -> cancelled
```

A restart steer does not create a new run: the attempt becomes `superseded` and a new attempt (reason `steering_restart`) starts inside the same run.

**Per-harness mapping**

| Need | Claude Code (Agent SDK `query()`) | Codex (`codex app-server` JSON-RPC) | ACP |
|---|---|---|---|
| Process | one query per provider thread | one app-server per instance serves all threads (`CodexAdapter.ts:2200`) | one agent process per thread |
| Start | `query({sessionId: uuid chosen by T3})` (`ClaudeAdapter.ts:3093-3095`) | `thread/start`, then `turn/start` (`CodexAdapter.ts:10215, 9641`) | `session/new`, `session/prompt` (`AcpSessionRuntime.ts:1112, 1561`) |
| Resume after restart | `query({resume, resumeSessionAt})`; history read first; `CLAUDE_CODE_RESUME_INTERRUPTED_TURN=1` unless it ended on a failed request (`ClaudeAdapter.ts:1945-1975`) | `thread/resume` (`:4825, 10331`) | `session/resume` or `session/load` if advertised, else fail and hand off (`AcpSessionRuntime.ts:1073-1105`) |
| Steer | push user message with `priority: "next"` into the running query; skill/slash steers are declined and run next (`ClaudeAdapter.ts:17990-18080`) | `turn/steer` (`:10596`) | none by default: interrupt and restart the turn (`capabilities.ts`) |
| Interrupt | SDK `interrupt()` (`:2632`) | `turn/interrupt` (`:4289`) | `session/cancel` (`AcpSessionRuntime.ts:1317`) |
| Rewind conversation | close query, resume at an earlier message uuid; from start = new session id (`:19438-19525`) | `thread/turns/list` then `thread/revert{beforeTurnId}` (`srv/provider/CodexThreadRevert.ts:51-120`) | not possible: fresh session plus replayed history (`providers-acp.md:49`) |
| Fork | SDK `forkSession` in a worker | `thread/fork` (`:11740`) | none: portable context |
| Approvals | `canUseTool` callback in every mode (`:15774`) | server requests `item/commandExecution|fileChange|permissions/requestApproval` (`:7474-7690`) | `session/request_permission`, answered by T3 according to mode |

**Permission mapping**

| Mode | Claude `permissionMode` (`ClaudeAdapter.ts:4386-4430`) | Codex approval / sandbox (`CodexAdapter.ts:859-905`) | ACP (`providers-acp.md:35-41`) |
|---|---|---|---|
| approval-required | default (callback asks) | untrusted / readOnly | ask |
| auto-accept-edits | acceptEdits | on-request / workspaceWrite | auto-approve edits in thread folders |
| auto | auto | on-request + auto_review / workspaceWrite | approve all |
| full-access | bypassPermissions | granular (no sandbox prompts) / dangerFullAccess | approve all |
| plan (interaction) | plan | via collaboration mode | not emitted |

T3 has no sandbox of its own: enforcement is whatever the harness does; the ACP record says `enforcement: "client-boundary"`. When a Codex thread is merely loaded, anything short of full access loads read-only (`CodexAdapter.ts:935-960`), a nice safety detail.

**Approval flow.** Harness asks -> adapter writes request (`pending`, `live`) + approval item; run `waiting` -> client sends `runtime-request.respond` -> decider checks still pending and resumable -> effect `runtime-request.respond` (control lane) -> adapter answers the callback. Process lost: request `expired`, `not_resumable` (`ProviderRuntimeRecoveryService.ts:789-791`). Questions may instead be `message` mode: answering starts a new turn.

**Checkpoint.** Capture: temporary index, `git add -A --ignore-errors` (so: tracked + untracked, NOT ignored files such as `.env` or `node_modules`; unreadable files skipped; LFS redirected to private storage), `write-tree`, `commit-tree -p HEAD [-p turnStart]`, `update-ref` with hooks disabled. The user's index, branch and history are untouched. Diff = tree to tree between two refs. Restore: remove files the target lacks, then `git restore --source <commit> --worktree --staged` (`GitVcsDriver.ts:3255-3490`). Not restored: ignored files, databases, running processes, anything outside the repo; files outside repos in a multi-repo folder are shared.

**Worktree.** launch -> create branch `t3/<hex>` from base -> `git worktree add` -> submodules (`recursive|top-level|none`) and sparse patterns -> setup script (blocking if `async:false`) -> release the prepared run; title/branch name generated later. A missing managed worktree is recreated from its branch before turn start or rewind (`CheckpointRollbackService.ts:350-385`).

**Subagents.** `delegate_task` -> child thread (lineage `subagent`) + `subagent_spawn` transfer -> child runs like any thread -> on finish, `subagent_result` transfer and a completion run queued on the parent (its own queue lane). Stop on parent stops children.

### Failure and recovery

| Failure | T3 behaviour |
|---|---|
| Client drops | Resume by (eventLogId, sequence); server work continues |
| Duplicate command | Receipt replay |
| Server restart | Reconcile every projection: cancel/expire open work, retire process-bound effects, requeue replay-safe ones, optional continuation; unsent prompts resent at most 3 times (`ProviderRuntimeRecoveryService.ts:69-71, 483-560`) |
| Harness process dies | Settle tools, subagents, requests; `provider-runtime.continue` when caused by exit |
| Start effect hangs | Lane isolation; soft slot freed after 10 s, hard cap 64 |
| Stop unanswered | 15 s interrupt timeout, then `thread.stop` / force stop |
| Native history gone | Summary handoff into a fresh session |
| Workspace folder gone | Typed error `t3_workspace_missing`; recreate if managed |
| Usage limit | Classified error with reset time; optional auto-resume |
| Disk/db | Update snapshots the DB, trials the new version, rolls back (`07_server-updates.md`) |

### Security

- The server runs harnesses as the OS user; projects are not sandboxes; `filesystem:read` reads anything that user can, writes stay inside the workspace (`04_environment-auth.md`).
- The default pairing grant includes terminal and management scopes because operate already equals code execution. Honest, and it means a paired phone is a full shell.
- Default runtime mode is full-access.
- Token types: pairing code, browser cookie, bearer, DPoP, WS ticket, MCP OAuth client, peer link, guest HMAC. Guest and MCP-client tokens cannot reach normal routes.
- Secrets are plaintext files protected by permissions only.
- Relay: sees account, environment ids, tunnel allocations, push summaries, and webhook bodies when offline holding is on; never session tokens. The tunnel edge terminates TLS per hop, so the tunnel provider could in principle read traffic (my inference from `06_t3-connect.md`, not stated there).
- Repo-controlled execution is gated: layout commands and push hooks need approval of exact content; agents below full access skip project setup scripts.

### What the hub/node split changes for Bubble

T3 assumes decider, disk and process die and live together. Bubble does not.

| Design | Match / improve / skip | What changes because of the split |
|---|---|---|
| Transactional outbox | IMPROVE | Each effect gets `node_id` and `node_boot_id`. Deliver over `/ws/node`; node persists `effect_id` before acting and answers "already done" on redelivery. Offline node = parked (no attempt counted), visible as "waiting for <computer>" |
| Harness event ingest | IMPROVE (new) | T3 ingests in-process. Bubble needs a node-side journal with per-run `node_seq`, hub acks, resend from last ack, dedupe by (run, node_seq) and native item id. Without it, a hub redeploy loses the middle of a turn |
| Restart recovery | IMPROVE | Two separate cases. Hub restart: nodes keep running, reconnect, report live runs and pending approvals; hub reconciles, cancels nothing. Node restart (new boot id): run T3's recovery for that node's runs only |
| Liveness | new | Heartbeat both ways; "node unreachable" is its own run state, not failed. Stop while unreachable is stored and applied at reconnect |
| Approvals | MATCH + | Record on hub, callback on node. Bind `live` to node boot id; a late answer after node restart becomes a new run with the decision in the prompt. Phone can approve while the laptop's UI is closed |
| Full access | IMPROVE | Keep Bubble's yes-at-the-computer; node enforces ceiling even if hub asks higher (T3 modes only narrow; apply the same to hub->node) |
| Checkpoints | MATCH on node | Refs live beside the repo. Node sends file list, counts and a size-capped patch to the hub, so review works with the node asleep. Restore is a node effect with expected-HEAD preconditions |
| Workspace locking | MATCH on node | Leases by canonical path must be node-side; the hub cannot see symlinks or a human's editor |
| Worktree/session record | IMPROVE | Path is meaningful only with a node: key = (node_id, path). Moving a session needs git push/bundle plus context handoff (T3 `ThreadHandoff` shows the steps) |
| Resume/handoff | MATCH, more central | Hub owns the transcript, node owns harness history. Any node change = handoff, never resume |
| Capabilities | MATCH | Node reports per harness at hello, with harness version |
| Provider auth | MATCH on node | Harness credentials never go to the hub |
| Attachments | IMPROVE | Hub stores; node pulls by signed URL before turn start (T3 writes locally) |
| Agent tool server | IMPROVE | Tools call the hub; mint a per-run token, deliver to node, revoke on run end |
| Client sync | MATCH | Shell + session streams with cursor; one hub means no environment keys |
| Relay/tunnel/peer | SKIP | Outbound node connection already solves reachability to computers; only the hub needs to be reachable |
| Secrets | SKIP theirs | Hub-encrypted; release to a node per run, memory only |

Suggested minimum tables for Bubble Code: projects(id, name, remote_url, default_branch, scripts); project_checkouts(project_id, node_id, path); code_sessions(id, project_id, agent_id, node_id, branch, worktree_path, mode, status, native_ref_json); runs(id, session_id, ordinal, status, queue_position, held); run_attempts; items(session_id, run_id, ordinal, type, status, payload); approvals(id, run_id, node_boot_id, kind, status, decision); checkpoints(session_id, run_id, ref, files_json, patch); node_effects(id, node_id, type, payload, status, attempts, available_at); command_receipts(command_id, result_seq, status); changes(seq, session_id, kind, payload) with a log id.

### How it is built

- Key files: `orch/Orchestrator.ts`, `EventSink.ts`, `EffectOutbox.ts`, `EffectWorker.ts`, `ProjectionStore.ts` (15,199 lines), `ProviderSessionManager.ts`, `ProviderTurnStartService.ts`, `ProviderRuntimeRecoveryService.ts`, `Adapters/ClaudeAdapter.ts` (19,682), `Adapters/CodexAdapter.ts` (11,863), `packages/provider-acp/src/server/adapter.ts` (13k+), `CheckpointService.ts`, `srv/vcs/GitVcsDriver.ts`.
- State ownership: server owns settlement, queue, mode and model; client owns preferences and drafts.
- Worth copying: capability-driven UI; whole-record upsert events; effect classification (process-bound vs replay-safe); keyed per-thread locks; trigger-maintained counts for paging; replay fixtures; "health checks must never open a session"; startup phase from real signals only (`03_providers.md`).

### Weak spots (what Bubble should do differently)

- Size: 130k lines in orchestration alone; three files above 10k lines. Bubble should start with about 8 tables and 15 command types.
- Too many identity layers (thread, provider thread, provider session, run, attempt, provider turn, node, item). Drop nodes; merge provider thread into the session record.
- Legacy residue in the schema (two event tables, two receipt tables, v1 projections).
- Event sourcing whose log is pruned after a day: the cost without replayability.
- Default full-access plus a pairing grant that equals a shell.
- Checkpoints silently exclude ignored files; say so in the rewind confirmation.
- Recovery cancels running work on every server restart; unacceptable for a remote hub.
- Approvals die with the process; a long-unanswered one becomes `expired`. Bubble should keep the card answerable and start a follow-up run.
- A sleeping host means nothing works (`remote-access.md`). Bubble's hub can hold the queue and the transcript.
- Feature sprawl inside the core (workflows, guest, peer, webhooks, PR watch all live in the orchestrator).

### Not determined

- Exact behaviour of `claim_next` ordering SQL and lease duration (rows show lease columns; I did not read the claim query in full; a comment says running leases are not reclaimed in-process, `EffectWorker.ts:791`).
- Full list of capability differences for the other drivers (Cursor, OpenCode, Pi, Copilot, Grok, Kiro, Muse).
- Codex plan-mode wiring and ACP elicitation details.
- How the ingestor batches streaming writes to SQLite (interval not read).
- Relay server code (`infra/relay`) was not read; relay claims come from docs and the server-side publisher.
- Nothing here was verified by running T3.

---

## T3 Code on the phone, and the Electron desktop shell

The phone app (`apps/mobile`, React Native 0.88.1 / Expo 58, `apps/mobile/package.json:84,128`) is a full second client, not a remote viewer: it starts tasks, answers approvals and questions, reads and comments on diffs, merges PRs, browses files, runs terminals and dictates. It works because all non-rendering logic lives in `packages/client-runtime` shared with web (`docs/internals/18_client-parity.md`), and because the hard surfaces (composer editor, diff, terminal, highlighting, image viewer, menus, keyboard commands) are native modules (`apps/mobile/modules/*`). Background delivery (push, Live Activities) does not come from the user's server: it goes through a hosted relay (`infra/relay`), so it needs a T3 Connect account (`docs/user/mobile-notifications.md`). `apps/mobile-nitro` is a trial rewrite on Margelo's Nitro UI (no React Native) that "will supersede `apps/mobile`" (`docs/internals/18_client-parity.md`, "Clients"); it does not replace it today (`apps/mobile-nitro/README.md:1-14`, Android secure storage and Clerk are stubs). The desktop app is the web UI in Electron plus the things a browser cannot do: run and supervise the local server, WSL/SSH backends, window/tray/menu behaviour, updates, window capture.

Paths below: `m/` = `apps/mobile/src/`, `d/` = `apps/desktop/src/`.

### Feature inventory

| ID | Feature | Exact behaviour | Source (path:line) | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| MOB-01 | One root stack is the layout | Selection, pushed page and open sheet live in one navigation stack; rotate/fold/resize re-renders the same stack differently | `m/Stack.tsx:728-1008`, `docs/internals/11_mobile-layout.md` | MATCH | SwiftUI `NavigationSplitView` should do the same: one path, no per-width state |
| MOB-02 | Route presets | Every route is `pageRoute` / `sheetRoute(detent)` / `modalRoute` / `immersiveRoute`; screens never set presentation options | `m/features/layout/route-options.ts:55-173` | MATCH | Cheap way to keep sheets consistent |
| MOB-03 | Select vs drill in | Picking a thread replaces the detail page; opening from inside a page pushes. Lint bans plain `navigate` to Thread/PullRequest | `docs/internals/12_mobile-navigation.md`, `m/features/layout/workspace/workspace-detail-selection.ts` | MATCH | Stops back-stack junk; matches "Back goes home" |
| MOB-04 | Bottom tabs | Threads, Pulls, Issues, Usage plus Settings. Pulls and Issues share one slot (last opened holds it). Max 4 non-settings tabs; order/hidden editable in Settings → Navigation tabs | `m/features/layout/workspace/navigation-tab-order.ts:3,19-34,103-126`, `WorkspaceTabDock.ios.tsx:41` | IMPROVE | Bubble wants one home and few buttons; no tab customisation screen |
| MOB-05 | Remembered page per tab | Each tab reopens the chat/PR/issue/settings page it last showed (columns only) | `m/features/layout/workspace/workspace-tab-navigation.ts:225-314` | SKIP | Back = last chat or home is the owner's rule |
| MOB-06 | Compose button beside the tab bar | Floating compose next to tabs; in split view it sits in the sidebar column only | `WorkspaceTabDock.ios.tsx:57-66` | MATCH | One obvious "new task" button |
| MOB-07 | Thread list sections | Pinned/active rows, then shelves "Working", "Snoozed", "Settled"; Settled shows 10 then 25 more per page | `m/features/threads/thread-list-items.tsx:495-521`, `packages/client-runtime/src/state/threadList.ts:36-37` | IMPROVE | Keep Needs you / Working / Done. Settle + snooze + pin + groups + folders is too much |
| MOB-08 | Status chip per row | Connecting, Reconnecting, Offline, Approval (amber), Input (indigo), Needs you (indigo), Request (fuchsia), Setting up (sky), Working (sky), Waiting, Failed (red), Limited (amber), Done (emerald); 13 pt icon + word | `thread-list-items.tsx:192-285` | MATCH (fewer states) | Text + icon + colour reads at a glance; Bubble needs about 5 |
| MOB-09 | Ticking work timer | Working rows show a live duration in a tabular system font because DM Sans has no tabular figures; only visible rows tick | `thread-list-items.tsx:287-312` | MATCH | SwiftUI `Text(timerInterval:)` + `.monospacedDigit()` |
| MOB-10 | User-arranged row items | Row has top/middle/bottom lines; title, project icon, name, environment, branch, PR, issues, agents, subagents, time can be moved or hidden in Settings → Thread rows | `thread-list-items.tsx:3024-3379`, `m/features/threads/thread-row-layout.ts:14-29` | SKIP | A layout editor for a list row is a knob nobody needs |
| MOB-11 | Inline PR/issue badge is tappable | 12 pt icon + number; `-m-2.5 p-2.5` enlarges the touch target without moving it; long-press is swallowed so the row menu does not also fire | `thread-list-items.tsx:3140-3180` | MATCH | Good hit-area trick |
| MOB-12 | Swipe left: two actions | Default full swipe = Settle, second button = Snooze (opens preset menu). Snoozed rows wake. Configurable to pin/copy/unread | `packages/client-runtime/src/state/threadListLayout.ts:225-243`, `m/features/home/thread-swipe-actions.tsx` | IMPROVE | Fixed two actions (Done, Snooze); no swipe settings |
| MOB-13 | Full-swipe threshold and feel | Threshold = max(actions width + 44, 58% row width); medium impact haptic when armed; primary pill stretches over the other; icon labels 11 pt | `thread-swipe-actions.tsx:228-231,492-498,594-660` | MATCH | SwiftUI `swipeActions(allowsFullSwipe:)` gives most of it free |
| MOB-14 | Scroll gate for swipes | Row swipes are disabled while the list is scrolling (settle 160 ms after drag, 400 ms momentum) and fail after 10 pt vertical | `thread-swipe-actions.tsx:58-66,106-213` | MATCH (if custom) | Native lists handle this; only needed for custom gestures |
| MOB-15 | Long-press row menu | Settle/Un-settle, Snooze ▸ presets + Custom…, Pin, Select, Rename, Regenerate title, Mark unread, Group ▸, Arrange, New thread on branch, Move to project, Copy thread / ID, Share with guest, Continue on another machine, Auto-settle ▸, Archive, Delete; laid out to stay within 3 menu levels | `thread-list-items.tsx:404-452,1838-2112`, `threadListLayout.ts:291-300` | IMPROVE | Cap at about 7 items: Open, Done, Snooze, Pin, Rename, Archive, Delete |
| MOB-16 | Multi-select bar | Select mode shows counts per action: "Settle (n)", "Snooze (n)", "Archive (n)", "Delete (n)"...; Select all / Deselect all; light haptics | `m/features/threads/ThreadListSelectionBar.tsx:361-395,552-674` | LATER | Useful once there are many task rows |
| MOB-17 | Undo toast, not confirm | Settle/snooze/unpin act at once and show "Settled thread · Undo" for 5 s; swipe dismisses; newer action replaces it | `m/features/home/ThreadUndoNotice.tsx:100-170`, `thread-undo-notice.ts:66` | MATCH | Reversible = undo, destructive = confirm |
| MOB-18 | Delete confirm | "Delete thread?" / "“{title}” will be permanently deleted, including its terminal history." red Delete | `m/features/home/useThreadListActions.ts:254-273` | MATCH | Only irreversible actions interrupt |
| MOB-19 | Optimistic leave animation | Row fades actions and slides out 220 ms, collapses 180 ms; restored in place if the server refuses | `thread-swipe-actions.tsx:284-316,398-427` | MATCH | Meaningful motion: shows where the row went |
| MOB-20 | Search | Header search with content matches excerpted in the row, recent-search list, filters for environment/project/sort | `m/features/home/RecentSearchList.tsx`, `ThreadListFilters.tsx`, `useThreadSearchHistory.ts` | MATCH (no filter row) | `.searchable` with recents |
| MOB-21 | Machine-load pill | When a machine is short of memory/CPU, a bottom pill lists heavy agents with "Move" and "Force stop"; dismiss "Until it clears / 1 hour / Tomorrow" | `m/features/home/HostPressurePill.tsx:175-391` | MATCH | Bubble agents run on the user's machines; this is real control from the phone |
| MOB-22 | New task flow | Pick project (or "No project") → draft with "What should we build in {project}?" → chips for project, environment (Connected/Offline), worktree vs current checkout, base branch, repositories | `m/features/threads/NewTaskDraftScreen.tsx:845-1053`, `NewTaskRouteScreen.tsx` | IMPROVE | Bubble: pick agent → type → send; repo/branch as two quiet chips, defaulted |
| MOB-23 | Draft survives everything | Draft text/attachments stored per thread/new task; creation failure shows "Could not start task" + "Your prompt was kept in the project draft." + Edit task | `m/state/use-composer-drafts.ts`, `ThreadCreationFailedCard.tsx:15-24` | MATCH | Never lose typed text on a phone |
| MOB-24 | Composer collapses to one line | Glass capsule radius 27 (31 large): [+] [field] [model] [mic] [send]. Grows to a two-row editor (up to 4 lines) when text exceeds 1.5 lines or the compact slot width; 220 ms | `m/components/ComposerSurface.tsx:33-110,162`, `ThreadComposer.tsx:1093-1400` | MATCH | Matches the "message box capped pill" direction |
| MOB-25 | One action button, changes meaning | Empty + running → red Stop; empty + paused queue → Resume; else Send. Label/icon: Send (arrow.up), Queue when offline/uploading (tray.and.arrow.up), Steer (arrow.turn.left.up), Restart, checkmark when editing a queued message | `composerSendPresentation.ts:28-75`, `ThreadComposer.tsx:1368-1394` | MATCH | One button, always the right verb |
| MOB-26 | Long-press Send to choose | While running and steerable, Send offers the other mode (Queue vs Steer) in a menu with subtitles | `ThreadComposer.tsx:257-300` | LATER | Power feature; default Steer/Queue setting is enough first |
| MOB-27 | Message queue sheet | "N queued" control opens a sheet: Send now, edit, remove; "Queue paused" + "Resume queue"; empty "No messages waiting in this queue." | `ThreadQueueControl.tsx:281-455` | MATCH | Lets the owner stack instructions from the phone |
| MOB-28 | Attachments | + menu: Take Photo, Photo Library, Choose Files, Add Secret. Custom camera: tap photo, hold video. Paste images; long paste becomes a text attachment. Limits 100 per turn, 10 MB image, 50 MB file | `ComposerAttachmentButton.tsx:13-17`, `ComposerCamera.tsx:338-347`, `packages/contracts/src/chatAttachment.ts:15-18` | MATCH (system camera) | Screenshot from phone → agent is core; skip custom camera |
| MOB-29 | `@ / $ #` menus | `/model /wrapped /secret` anywhere; `/side /btw /fork /clear` + provider commands at start; `@` files, threads, models, linked machines; skills; PR mentions | `m/features/threads/use-composer-command-menu.ts:165-255,457-690` | IMPROVE | Bubble: `@` file/agent and a short `/` list; drop novelty commands |
| MOB-30 | Prompt suggestion | Placeholder shows the predicted next prompt; typing one space into an empty box accepts it ("Space to use") | `ThreadComposer.tsx:652-657,1205-1215` | LATER | Nice, needs a model call per turn |
| MOB-31 | Paste-a-key guard | A pasted API key triggers an offer to store it as a secret file so it stays out of chat; `/secret` adds one | `ThreadComposer.tsx:512-531`, `useSecurePastedKeys.ts` | MATCH | Bubble has a Vault; same reflex |
| MOB-32 | Model/options sheet | Detent 0.8 (full on short phones, keeps ≥620 pt); search "Find a model", favourites, reasoning options; unavailable model shows "Set up this provider on web or desktop, or select another model." | `m/Stack.tsx:292-303`, `ThreadSettingsSheet.tsx:555-556,1162-1237` | IMPROVE | Agent owns its model; phone needs a short picker only |
| MOB-33 | Approval card | Docked above composer: "APPROVAL NEEDED" eyebrow, tool/app name, command text in a 160 pt scroll box (long text shows head, "… N characters in the middle are not shown.", tail), reason in amber, stacked full-width buttons Allow once (primary) / Allow session / Decline (red) + "Allow for project" with scope | `PendingApprovalCard.tsx:46-177,183-200` | MATCH | Exactly what the owner needs; head+tail of long commands is a real safety detail |
| MOB-34 | Reply to redirect an approval | Typing a message while an approval is pending declines and steers: "Send a message to decline and redirect the agent" | `ThreadDetailScreen.tsx` (placeholder), `composerSendPresentation.ts` | MATCH | Faster than Decline then type |
| MOB-35 | Question card | Markdown question, radio/checkbox rows (min 56 pt) with previews, free text + attachments, Submit answer(s), Collapse to "N questions" chip, Stop, "Dismiss without answering" | `PendingUserInputCard.tsx:172-414` | MATCH | Collapsing lets you reread the chat before answering |
| MOB-36 | Child-agent approvals surfaced in parent | Parent thread shows its subagents' approvals | `m/features/threads/ChildThreadApprovals.tsx`, `ThreadDetailScreen.tsx:2120` | MATCH | Team tasks must not hide a blocked worker |
| MOB-37 | Other inline cards | Secret request, link-machine request, handoff, usage-limit recovery, fresh session notice, worktree setup (Retry), guest share bar, side chats row | `ThreadDetailScreen.tsx:2075-2215` | LATER | Take secret + usage-limit; rest later |
| MOB-38 | Floating working control | 44 pt glass pills above composer: work status, "Open agents", "N queued", goal, scroll-to-end | `floating-working-control.tsx:29-41,215-392` | IMPROVE | One status pill + scroll-down; Bubble already dislikes extra chrome |
| MOB-39 | Stop confirm, then Force stop | "Stop agent?" / "Stop {title}?"; if unanswered: "Not responding to Stop" → Force stop ("ends the turn and kills the agent's processes...") | `ThreadRouteScreen.tsx:1407-1413`, `floating-working-status.ts` | MATCH | Escalation path matters when away from the machine |
| MOB-40 | Work log in timeline | 28 pt rows, grouped and folded, group max height 256 pt with 12 pt edge fade, shimmer on live row; "Loading output…/No output./Output is no longer available." | `thread-work-log.tsx:142-144,464-467,694-697`, `m/lib/layout.ts` (`THREAD_WORK_ROW_MIN_HEIGHT = 28`) | MATCH | Dense, fixed-height rows keep long runs scannable and fast |
| MOB-41 | Load earlier / skipped activity | History is windowed with explicit "Load earlier activity" and "Load skipped activity" | `ThreadFeed.tsx:5772-5798` | MATCH | Must for long agent runs on cellular |
| MOB-42 | Message actions | Copy message, Fork from this response, Share response; long-press error rows copies | `ThreadFeed.tsx:575-680`, `thread-work-log.tsx:1270-1303` | MATCH (no fork) | Copy/share enough first |
| MOB-43 | Quote / cite into composer | Selecting text in a reply quotes it with source; "Quote is too long", "This text appears more than once..." | `ThreadDetailScreen.tsx` copy, `ThreadFeed.tsx:3388-3414` | LATER | Nice for review, not v1 |
| MOB-44 | Read aloud | Bar with Preparing/Reading/Paused, speed menu, Jump to current, Stop; text follows speech | `m/features/read-aloud/ReadAloudBar.tsx:88-198` | LATER | Bubble has live voice instead |
| MOB-45 | Dictation | Mic in composer; Preparing → Recording (level pill) → Transcribing; Send tapped mid-dictation waits then sends, any failure drops the pending send; long-press mic cancels; on-device or "this environment" transcription | `voiceInputPresentation.ts:11-60`, `ComposerDictationControl.tsx:180-200`, `docs/user/voice-input.md` | MATCH | The "never send a stale draft" rule is the valuable part |
| MOB-46 | Raw audio attach | If the model takes audio, optionally attach the recording instead of transcribing (one-time hint dialog) | `ThreadComposer.tsx:596-630` | SKIP | Niche |
| MOB-47 | Diff (review) screen | Native virtualised view; 22 pt rows, 12 pt mono, 46 pt gutter, 54 pt file header; collapse per file, Viewed marks, word-level diffs, comments inline | `modules/t3-review-diff/ios/T3ReviewDiffView.swift:192-232`, `m/lib/typography.ts:17-25`, `ReviewSheet.tsx:604-678` | MATCH | Do it as one drawn `UICollectionView`/TextKit view, never a SwiftUI VStack |
| MOB-48 | Diff source menu | Changes (branch) / Uncommitted / Latest turn / Turn ▸ / Repository ▸ / Hide test files / Refresh; "Partial diff" warning band | `m/features/review/ReviewSheet.tsx:111-220` | IMPROVE | Bubble: This task / Uncommitted / Last step. "Latest turn" is the gem |
| MOB-49 | Line selection → Quote or Comment | Long-press a line starts a range, second tap ends it; bottom card shows file range + Quote / Comment (44 pt pills); comment opens 0.55 sheet | `useReviewCommentSelectionController.ts`, `T3ReviewDiffView.swift:1601-1662`, `ReviewSheet.tsx:236-340` | MATCH | Best way to steer code from a phone |
| MOB-50 | File tree and viewer | Search files, refresh; source with highlighting, word wrap toggle, Select text, Copy path/contents, preview for markdown, images, video, audio, PDF, CSV, EPUB, ZIP; "Preview limited to the first 1 MB of a truncated file." Read only | `m/features/files/ThreadFilesRouteScreen.tsx:107-361,1005-1115` | MATCH (subset) | Code, markdown, image, PDF (Quick Look). Read-only is right |
| MOB-51 | Terminal screen | libghostty-vt native view; header menu: text size (6-14 pt, step 0.5, default 10.5), session list with status · folder, New terminal | `terminalPreferences.ts:1-4`, `ThreadTerminalRouteScreen.tsx:131-228`, `modules/t3-terminal/ios` | LATER | VM terminals only; SwiftTerm is enough |
| MOB-52 | Terminal accessory keys | Horizontal scroller: ↑ ↓ ← → esc, (cmd,ctrl on mac host / ctrl,alt else), tab, clear, ~ \| / -, then pinned Paste and Dismiss keyboard. Modifiers are sticky for one key. Bar 53 pt (44+4+4+1) | `ThreadTerminalRouteScreen.tsx:243-246,599-627,727-735,1064-1118` | MATCH | Copy the key set and one-shot modifiers exactly |
| MOB-53 | Terminal output → chat | "Attach visible output" opens a sheet; tap first and last line, "Attach selected output" as context | `ThreadTerminalRouteScreen.tsx:1040-1062`, `TerminalContextSheet.tsx:31-118` | MATCH | Turns a failing command into a prompt in 3 taps |
| MOB-54 | Git sheets | Overview (pull, review changes, branches & worktrees), Commit (file checkboxes, empty message auto-generates, "Commit on a new branch"), Confirm on default branch ("Feature branch & continue") | `m/features/threads/git/GitOverviewSheet.tsx:455-570`, `GitCommitSheet.tsx:197-369`, `GitConfirmSheet.tsx:130-148` | MATCH (smaller) | Commit/push/PR from phone, with the default-branch guard |
| MOB-55 | Pull requests | List with saved views and filters; detail: Overview/Changes, checks, reviewers, labels, timeline, inline comments, Submit review (Request changes needs summary), Merge options, auto-merge, merge queue, stacks, "Fix failing checks" | `m/features/pull-requests/*` (`PullRequestMergeControls.tsx`, `PullRequestReviewSheet.tsx`, `PullRequestsScreen.tsx`) | IMPROVE | Bubble: per-task diff + checks + Merge + "fix checks". Not a GitHub client |
| MOB-56 | Issues tab | Tracker issues with labels/assignees/edit | `m/features/issues/*` | SKIP | Not the product |
| MOB-57 | Usage tab | Limits and token/cost per provider, pooled accounts | `m/features/usage/*` | LATER | One limits row in the agent profile |
| MOB-58 | Scheduled tasks editor | Full create/edit on phone | `m/Stack.tsx` SettingsScheduledTask* routes | LATER | Bubble routines already exist |
| MOB-59 | Settings mirrors desktop | Searchable settings: Account, Environments, Sharing & access, General, Appearance, Thread rows, Chat, Navigation tabs, Keyboard, Voice, Providers, Threads, Scheduled tasks, Tools, Projects, Source control, Worktrees, Maintenance, Labs, About, Archive; per-environment/project scope with "Mixed" switches | `m/features/settings/SettingsRouteScreen.tsx:131-300`, `docs/user/remote-access.md` | SKIP | Phone settings should be one short screen |
| MOB-60 | Browser and device streaming | Full-screen stream of host browser tabs and simulators; take control; "Open on this device" tunnels localhost; shake = 2 jolts >1.8 g in 600 ms | `m/features/browser/*`, `m/features/devices/*`, `shakeDetector.ts:9-27` | LATER | Bubble's Skydive covers steering; localhost preview is worth it later |
| MOB-61 | Share sheet intake | Share into T3 → "Choose a project for what you shared" → new task draft with attachments, stored durably until imported | `m/features/sharing/*`, `NewTaskRouteScreen.tsx:194-213` | MATCH | Share extension → pick agent |
| MOB-62 | Home-screen quick actions | "New task" + 3 most recent threads | `m/features/shortcuts/appShortcuts.ts:13-16,130-150` | MATCH | Very cheap in Swift |
| MOB-63 | Deep links | `t3code://threads/{env}/{thread}` and universal links `https://app.t3.codes/threads/...`; ids URI-encoded, strictly validated (no query/fragment, exactly 4 path parts) | `notificationPayload.ts:37-68`, `apps/mobile/app.config.ts:265-268,323-329` | MATCH | Validate every link the same way |
| MOB-64 | Pairing | Welcome: "Sign in to T3 Connect" or "Connect locally instead"; Add environment = camera QR ("Tap to scan") or address + pairing code; error/success haptics; IP literal → http else https, token in URL fragment | `WelcomeRouteScreen.tsx:45-151`, `ConnectionsNewRouteScreen.tsx:165-455`, `pairing.ts:48-66` | MATCH | QR + code fallback; keep token in the fragment |
| MOB-65 | Session expiry and device approval | Paired devices sign out after 30 days unused; optional short code (10 min) approval for new devices | `docs/user/remote-access.md` | MATCH | Bubble hub already owns auth |
| MOB-66 | Several routes per machine | LAN/Tailscale/VPN/tunnel remembered, upgrade to better route without dropping the session; learned automatically | `docs/user/remote-access.md` "Reach one machine several ways", `packages/client-runtime/src/connection/supervisor.ts:1225-1250` | LATER | One hub URL plus Tailscale is enough now |
| MOB-67 | Reconnect engine | Backoff 1 s doubling to 5 min with half-jitter; 1.5 s probe after long resume; replaces socket if silent 150-500 ms after foreground; 15 s connect timeout | `supervisor.ts:54-98,243-246` | MATCH | Resume-probe is why the app feels instantly live; do it with `scenePhase` |
| MOB-68 | Offline outbox | Messages and new tasks written to disk, sent on reconnect; at most one in flight per thread; editing holds it; permanent failures restore to draft | `m/state/use-thread-outbox.ts:24-62`, `threadOutboxDelivery.ts:146-175,1353-1377` | MATCH | Must-have for a phone |
| MOB-69 | Offline triage | Settle/snooze/undo queue while the machine is offline | `useThreadListActions.ts` (`hasThreadOperationPermission` comment), `m/state/thread-triage-outbox-storage.ts` | LATER | Nice after outbox exists |
| MOB-70 | Cached-first open | Shell and threads cached on device; syncing rows drawn at 0.76 opacity; header status replaces title only after 800 ms, 250 ms fade | `m/persistence/mobile-database.ts`, `thread-list-items.tsx` (`SYNC_DIMMED_STYLE`), `WorkspaceConnectionTitle.tsx:27-75` | MATCH | 800 ms grace hides flapping; put status in the title |
| MOB-71 | Push notification content | One: title = thread title, body "{status}: {project}". Several: "N agents need attention" / "N agents finished", body = titles. Sound default, thread-id = env/thread so iOS groups per thread | `infra/relay/src/agentActivity/agentActivityAlerts.ts:117-128`, `ApnsClient.ts:209-250` | IMPROVE | Say the ask in the body ("Run `git push`?"), not just "Approval: repo" |
| MOB-72 | What fires | Only transitions into approval, input, completed, failed; each switchable; completed/failed only if < 2 min old; no alert on replay with no baseline; "Only when a thread needs you" mutes completions | `agentActivityAlerts.ts:17,58-115,160-170`, `SettingsNotificationsRouteScreen.tsx:217-218` | MATCH | This is the "mention once" rule, done right |
| MOB-73 | No notification actions | No iOS categories, no approve/deny from banner or lock screen; tap opens thread (cold start too, once only) | no `setNotificationCategoryAsync` in `m/`; `notificationNavigation.ts:24-55` | IMPROVE | Add Allow once / Deny actions with device auth. Biggest easy win |
| MOB-74 | Foreground muting | Banner suppressed only if that thread is on screen. Doc says all alerts are muted in foreground: code wins | `foregroundNotificationBehavior.ts:18-28` vs `docs/user/mobile-notifications.md` "Notes" | MATCH (code) | Right behaviour |
| MOB-75 | Live Activity | One aggregate card for all agents: logo, "N active agents · M need attention", up to 5 rows (title, project, status) each deep-linked; Dynamic Island compact = logo + spinner glyph, or "Approval"/"Input"/"Failed" text only when it matters | `m/widgets/AgentActivity.tsx:92-425`, `agentActivityPayloads.ts` (`MAX_ACTIVITY_ROWS = 5`) | MATCH | One card for the fleet, attention first; quiet while only working |
| MOB-76 | Live Activity freshness | Pushes throttled to 15 s unless phase/count/attention changed; server heartbeats working threads every 4 min; stale after 10 min → rows "Out of date"; running rows expire 2 h, waiting 24 h; finished shown 15 min then dismissed 5 min after end | `ApnsDeliveries.ts:58,178-215`, `AgentAwarenessRelay.ts:199-201`, `ApnsClient.ts:24-27`, `agentActivityPayloads.ts` TTLs, `agentActivityAggregate.ts` (`TERMINAL_..._TTL_MS`) | MATCH | Never claim work is running when you cannot know |
| MOB-77 | Agent Activity widget | Home/Lock widget, 2 rows small/accessory, 4 medium; refreshes only when app opened; after 10 min shows "Out of date"; empty "No active agents" / "Open T3 Code to load agent activity" | `AgentActivityWidget.tsx:62-215`, `agentActivityWidgetTimeline.ts:8-10,110-135` | IMPROVE | Use WidgetKit push reloads so it is not stale |
| MOB-78 | Usage widget and agent-built widgets | Subscription usage widget; preview: agents author custom widgets with buttons, checklists, counters | `m/widgets/SubscriptionUsage.tsx`, `docs/user/home-screen-widgets.md` | LATER | Agent-built widgets are interesting, not v1 |
| MOB-79 | Background delivery needs vendor relay | Push and Live Activities require T3 Connect sign-in; LAN/Tailscale only gives none | `docs/user/mobile-notifications.md`, `SettingsNotificationsRouteScreen.tsx:190-200` | IMPROVE | Bubble must work with the self-hosted hub (push relay plan) |
| MOB-80 | Haptics vocabulary | Selection: send, disclosure, picks; light impact: list actions, copy; medium: swipe armed, reorder, menu open (Android); success: commit/copy image/sign-in; error: bad QR. Optional streaming tick at most every 320 ms, off by default | `ThreadDetailScreen.tsx:1750`, `useThreadListActions.ts:79-81`, `threadStreamHaptics.ts:15-95`, `ConnectionsNewRouteScreen.tsx:190-214` | MATCH (no stream tick) | Small fixed map; `UIImpactFeedbackGenerator` |
| MOB-81 | iPad / wide layout | Compact <600 pt: push. Medium 600-720: floating sidebar. Expanded ≥720: sidebar 280-380 + content + inspector (needs page ≥320, viewport ≥820 for files); chat max 960 pt; iOS 26 uses UISplitViewController | `m/lib/layout.ts` constants, `docs/internals/11_mobile-layout.md` | LATER (MATCH shape) | `NavigationSplitView` + `.inspector` gets this cheaply |
| MOB-82 | Hardware keyboard | ⌘N new task, ⌘F search, ⌘K palette (iPad), ⌘[ back, ⇧⌘F files, ⇧⌘T terminal, ⇧⌘R review, ⇧⌘C copy ref, ⌘\ sidebar, ⇧⌘H next machine, ⌘1-9 thread with held-modifier hint badges | `modules/t3-native-controls/ios/T3KeyboardCommandsModule.swift:44-90`, `m/features/keyboard/*` | LATER | Free with `.keyboardShortcut` |
| MOB-83 | Render errors contained per screen | Error boundary per route with Go back / Return home / Open settings | `m/Stack.tsx:1012-1048` | MATCH (concept) | One bad screen must not kill the app |
| MOB-84 | Themes, fonts, i18n, Wrapped, MCP apps, HTML renders, app-store review prompt | Extra surfaces | `m/features/settings/appearance`, `m/features/wrapped`, `McpAppWebView.tsx` | SKIP | Not needed for one owner |
| MOB-85 | Desktop: window restore | Default 1100x780, min 400x360; bounds+maximized persisted (500 ms debounce); restored only if the window fits inside a connected display (1 px tolerance) | `d/settings/DesktopAppSettings.ts:62-76`, `d/window/DesktopWindow.ts:84,152-180,322-340` | MATCH | Check Bubble's does the off-screen case |
| MOB-86 | Desktop: title bar | macOS `hiddenInset`, traffic lights x=16 centred in a 52 px bar (re-centred on zoom); Windows 40 px overlay; Linux 52 px | `DesktopWindow.ts:56-91,425-455` | MATCH | One constant shared with CSS |
| MOB-87 | Desktop: no white flash | Window hidden until `ready-to-show`; background `#000`/`#fff` by theme; throttling off until first paint | `DesktopWindow.ts:149-151,570-596,980-1005` | IMPROVE | Use Bubble's neutral dark, not pure black |
| MOB-88 | Desktop: splash while server boots | 360x220 frameless "Connecting to WSL…" / "Finishing update · step n of m" | `DesktopWindow.ts:282-292,1170-1245` | MATCH | Show migration progress honestly |
| MOB-89 | Desktop: thread pop-outs | A thread opens in its own 1080x800 window drawn by the main renderer (`window.open about:blank`, shared state), zoom and fullscreen synced, closed on reload | `DesktopWindow.ts:86,903-1010` | LATER | Great for watching 2 agents; shared-renderer trick avoids double state |
| MOB-90 | Desktop: close to tray | Opt-in "Keep running in tray", Windows/Linux only; menu Open / Quit; Linux checks a StatusNotifier host exists before hiding. macOS closes windows and keeps running | `d/window/DesktopTray.ts:34-110`, `LinuxTrayHost.ts`, `d/app/DesktopLifecycle.ts:321-329` | MATCH | Needed if Electron hosts anything |
| MOB-91 | Desktop: hold ⌘Q | Default mode `hold`: 1.2 s hold or press twice (500 ms); overlay "Hold ⌘Q or press twice to quit" at 22% from top; modes direct/hold/double-click | `d/window/QuitHold.ts:6-13`, `apps/web/src/components/QuitHoldOverlay.tsx:52-75`, `packages/contracts/src/settings.ts:301-303` | IMPROVE | Only confirm when agents are working |
| MOB-92 | Desktop: badge | Unread count on dock / taskbar overlay, cleared when any window focused | `d/ipc/methods/notificationBadge.ts:22-75` | MATCH | Expected of an agent app |
| MOB-93 | Desktop: notifications | Focused app → in-app toast with "Open thread"; unfocused → OS notification "Thread completed / Approval needed / Input needed / Thread failed / Usage limit reached"; popped-out focused thread → nothing; visiting the thread closes it | `apps/web/src/components/ThreadNotificationCoordinator.tsx:150-385` | MATCH | Same three-way rule for Bubble |
| MOB-94 | Desktop: context menu | Spelling (5), Copy Link/Email/Image, Cut/Copy/Paste/Select All | `DesktopWindow.ts:628-740` | MATCH | Check Bubble has spelling + copy image |
| MOB-95 | Desktop: Cmd+W never closes the window | It closes tabs/terminals in the renderer; key auto-repeat blocked | `DesktopWindow.ts` (`before-input-event`), `DesktopApplicationMenu.ts` File menu | MATCH | Avoids losing the window by accident |
| MOB-96 | Desktop: renderer crash recovery | Reload after 500 ms, 3 per 60 s, then back off; never leaves a blank window | `DesktopWindow.ts:87-89,1060-1110` | MATCH | Cheap resilience |
| MOB-97 | Desktop: backend supervision | Restart 500 ms doubling to 10 s; ready probe `/.well-known/t3/environment` every 100 ms up to 3 min; 5 s kill grace; 3 startup retries then a recovery window (update / releases / copy log / quit); orphaned backend from a crashed app is found and killed | `d/backend/DesktopBackendManager.ts:50-69`, `DesktopBackendRecovery.ts:1-200`, `d/app/DesktopStartupRecovery.ts` | MATCH | Bubble's daemon/hub supervision should copy the orphan sweep and recovery screen |
| MOB-98 | Desktop: single instance | Second launch reveals the first; launching another channel offers to switch | `d/app/DesktopClerk.ts:140-230` | MATCH | Standard |
| MOB-99 | Desktop: updates | Check 15 s after start, hourly, on wake, retry 2 min; download then "Restart / Later" ("Any running tasks will be interrupted."); manual-download path; failed download retried after 24 h; remembers install that did not apply | `d/updates/DesktopUpdates.ts:74-82,765,1343`, `DesktopApplicationMenu.ts:90-180` | IMPROVE | Install when no agent is busy instead of warning |
| MOB-100 | Desktop: menus | App (About, Check for Updates, Settings ⌘,), File, Edit (Paste as Text ⇧⌘V), View (Reload, zoom), Window, Help; zoom targets app not embedded pages | `DesktopApplicationMenu.ts:205-500` | MATCH | Keep it this small |
| MOB-101 | Desktop: SnapShot | Global shortcut (default both Shift keys) captures the front window + app name, title, accessibility text, attaches to the draft and raises the app; off by default; 2560x1600 cap, flash 180 ms at 0.08, fly-to-composer 280-680 ms | `docs/user/snap-shot.md`, `d/snapShot/DesktopSnapShot.ts:102-118`, `SnapShotTransition.ts:24-75`, `transition.html:127-253` | LATER | Strong "look at this" feature; macOS Screen Recording only |
| MOB-102 | Desktop: permission flow | Names exactly which permission is missing and says to restart; warns the grant may belong to another install | `DesktopSnapShot.ts:112-118,255-265`, `d/permissions/*` | MATCH | Copy that wording style |
| MOB-103 | Desktop-managed SSH | Add host by SSH alias: app installs runtime on host, starts server, forwards port; password/2FA prompt dialog with 3 min timeout; `ConnectTimeout=10`, `ServerAliveInterval=15` x3, reconnect on wake | `d/ssh/*`, `packages/ssh/src/command.ts:119-121,274-276` | LATER | Bubble's daemon dials out, so SSH is only an installer convenience |
| MOB-104 | WSL backend | Runs the server inside WSL with toolchain probe, runtime install, path translation | `d/wsl/DesktopWslEnvironment.ts:30-50` | SKIP | Daemon can simply run in WSL |
| MOB-105 | Custom frontend, browser import, passkeys, telemetry, server exposure/Tailscale Serve toggles | Extra desktop surfaces | `d/app/DesktopCustomFrontend.ts`, `d/preview/BrowserImport`, `d/backend/DesktopServerExposure.ts` | SKIP | Tailscale toggle is the only one worth a LATER |
| MOB-106 | Surface parity rule | Every user-visible change ships on web and both mobile apps in the same PR; only haptics, widgets, gestures, hover, windows may differ | `docs/internals/18_client-parity.md` | IMPROVE | Bubble: same rule for "approve, steer, review"; allow the rest to be desktop only |
| MOB-107 | Agents sheet | Subagent tree: title, status word (tinted by tone), ticking elapsed, "on {machine}", model/branch meta, up to 3 lines of detail; tap opens the child (read-only if on an unpaired machine); empty "No agents yet"; header "n running" | `ThreadAgentsSheet.tsx:429,495-512,663-720` | MATCH | Maps to Bubble team tasks: who is doing what, tap to look |
| MOB-108 | Background work sheet | Subagents (with "Open approval" / "Open question" jump), background tasks, watched PRs (3 shown, "Show n more"), empty "Nothing running in the background." | `ThreadBackgroundWorkSheet.tsx:134-280` | IMPROVE | Merge with the Agents sheet: one "Working now" list |
| MOB-109 | Worktree setup card | In-timeline card "Setting up worktree…/Worktree ready/Worktree setup failed/Setup script failed" with Details sheet, Cancel setup, "Work locally" escape, script output | `worktree-setup-card.tsx:104-449` | MATCH | Bubble has per-task worktrees; show setup and an escape |
| MOB-110 | Usage-limit recovery card | "Usage limit reached. Resumes {date}." with automatic resume, snooze, manage usage link or "Copy request for admin" | `UsageLimitRecoveryCard.tsx:91-200` | MATCH | Agents hitting limits overnight is normal |
| MOB-111 | Edit a queued message | Banner "Editing queued message" + Cancel; Send becomes checkmark "Update queued message" | `ComposerQueuedEdit.tsx:24-29`, `composerSendPresentation.ts:44-52` | MATCH | Natural edit path |
| MOB-112 | Enter behaviour setting | Hardware keyboard: if "send": Return sends, ⌘Return alternate, ⇧Return newline; else ⌘Return sends, ⇧⌘Return alternate; shortcuts off while IME composing | `modules/t3-composer-editor/ios/T3ComposerEditorView.swift:142-196` | MATCH (no setting) | Return sends, ⇧Return newline |
| MOB-113 | Archive screen | Search "Search archived threads", filter by environment, newest/oldest, Unarchive swipe; "Could not load every archive" | `m/features/archive/ArchivedThreadsScreen.tsx:59-285` | MATCH (simple) | A plain searchable list |
| MOB-114 | Comment composer | Sheet "Add Comment": selected lines preview, image attach/paste, "Leave a comment..."; no selection shows "Select a diff line or range first." | `ReviewCommentComposerSheet.tsx:115-330` | MATCH | Comment + screenshot on a line |
| MOB-115 | Welcome screen | Title 32/39 bold (-1.25 tracking), one sentence, one filled 54 pt button (radius 18), one underlined text link | `WelcomeRouteScreen.tsx:100-165` | MATCH (structure) | Two choices, nothing else |
| MOB-116 | Environment rows | Expandable row: retry diagnosis "Retrying · attempt n", pin, enable switch, rename/URL Save, Reconnect, Remove | `m/features/connection/ConnectionEnvironmentRow.tsx:105-340` | MATCH (computers) | Bubble's computer list from the phone |

**Deliberately missing or reduced on phone vs web** (read from code or docs): thread pop-out windows (no mobile match for "popout"); local port forwarding list (`portForward` appears in web only; phone has "Open on this device"); custom theme editor; keybinding editor (117 web files mention keybindings, mobile only has fixed iPad commands); SnapShot capture (desktop only; phone has camera/share); file editing (phone is read-only apart from saving a proposed plan, `ProposedPlanCard.tsx:29-46`); provider setup for an unavailable model ("Set up this provider on web or desktop"); web-side load balancing across machines (`docs/user/remote-access.md`); drag-a-machine linking on the Environments map (`docs/user/remote-access.md`, desktop/web); workflows tab (built, unlisted, `navigation-tab-order.ts:3-5`).

### Screens and layout

Navigation map (compact phone; `m/Stack.tsx`):
- `Home` (root, hosts the tabs) → `Thread` → { `ThreadReview`, `ThreadFiles` → `ThreadFile`, `ThreadTerminal`, `ThreadBrowserPreview`, `ThreadDevicePreview`, `ThreadAttachment`, `ThreadMcpApp` }.
- `Thread` sheets: `ThreadSettingsSheet`, `ThreadQueue`, `ThreadAgents`, `ThreadBackgroundWork`, `LinkedThread`, `ThreadPullRequests`, `GitOverview` → `GitCommit`/`GitBranches`/`GitConfirm`, `ThreadWorkspace`, `ThreadHandoff`, `ThreadGuestShare`, `ThreadGroupEdit`, `WorkflowStep`, `ThreadReviewComment`.
- New task: `NewTaskProject` → draft on the `Thread` route → `NewTaskEnvironment`/`Branch`/`Repositories`; `AddProject` → repository/destination/local/new.
- `PullRequest` → `PullRequestFile`/`Files`/`Discussion`/`InlineComment`/`Review`/`Edit`/`Labels`/`Reviewers`/`GuideStop`. `Issue` → edit/labels/assignees.
- `Settings*` (56 routes), `Connections`/`ConnectionsNew`, `Welcome`, `ConnectOnboarding`, `Wrapped`.
- 124 `createNativeStackScreen` calls in total.

Home
- Large brand title; when a connection problem lasts over 800 ms the title becomes icon + status text 16-20 pt.
- Search + filter in the header or bottom search bar; recent searches while empty.
- Recycled list (`recycleItems`), estimated row 72 pt, draw distance 1000 (`HomeScreen.tsx:207,213,1168-1175`), keeps the visible row anchored when rows arrive (`thread-list-scroll-anchor.ts`).
- Row, card variant: top/middle/bottom lines; `px-5 py-2.5`, min height 44 (48 Android), group rail and tint for grouped threads, hairline divider inset 20 pt. Slim variant (folders/settled): single title line 16 pt, optional provider line 13 pt, trailing pin 11 pt, load warning, queued icon, time in 14 pt mono; project icon drawn at 40% opacity.
- Syncing row: 0.76 opacity; faded card 0.55; regenerating title 0.55.
- Bottom slot (absolute, z 100): undo toast, else selection bar, else load pill, else store-update toast; side insets 29/23 on iPhone, 20 on iPad; reports its height so the list can scroll clear (`ThreadUndoNotice.tsx:36-110`).
- Floating tab capsule, 128 pt host at bottom with compose beside it.

Thread
- Header: back; title (single line, menu: Pin/Unpin, Snooze until ▸, Settle/Wake); subtitle project or connection state; actions Files; menus Git (branch, quick action, Review changes, More) and Terminal; overflow "More actions" (Agents, Background work) (`ThreadHeader.tsx:58-170`, `ThreadRouteScreen.tsx:1599-1623`).
- Feed: top padding 12, end gap 12; user bubbles collapsible; work groups; turn fold 42 pt; 28 pt work rows; inline images, video, PDF thumbnails, HTML renders.
- Bottom dock order as listed below; cards use 16 pt side padding and 12 pt gaps; approval card in its own height-capped scroll view so buttons never leave the screen.
- Composer: 12 pt sides, 6 pt top, safe area + 6 bottom; gradient `screen/0 → /60 → /90` behind (none on Android); radius 27/31; left [+] 44 pt, right [model pill][mic][action]; model pill icon-only when compact; up to 1 thumbnail (3 when row ≥500 pt) at 30 pt plus "+n".

Review
- Header title + source subtitle; menu "Select diff"; on wide: "Show changed files" column. Native diff surface with sticky file headers (54 pt). Selection card 16 pt from edges, radius 22, two 44 pt pills.

Terminal
- Title "Terminal", subtitle project; body full-bleed terminal theme; accessory bar above keyboard; without keyboard: "Attach visible output" row and 48 pt glass keyboard button at 16/16.

Sheets (initial detent): model picker 0.8+, queue 0.65, background work 0.82, agents 0.5, linked thread 0.9, git overview 0.55, commit 0.8, branches 0.55, confirm 0.55→0.7, review comment 0.55, connections 0.55→0.7, PR files 0.6, PR review 0.75, PR edit/reviewers/labels 0.75, workflow step 0.6, group edit 0.82 (`Stack.tsx:727-1000`). Grabber on all; Android corner 28.

Wide: sidebar (280-380 pt) + content (chat capped at 960) + optional inspector (files tree, changed files, agent thread, terminal; min page 320). Medium: sidebar floats over the page. Inspector becomes a sheet when it does not fit. Orientation: portrait plus both landscapes on iOS (`app.config.ts:272-276`).

Desktop: one main window with custom title bar (traffic lights or overlay), thread pop-outs, a splash, a startup-failure window. Settings are a route in the web app (menu ⌘, sends `open-settings`; a freshly created window loads `#/settings` directly).

Desktop windows:
- Main: default 1100x780, min 400x360; 52 px workspace top bar (40 px on Windows); menu bar hidden on Windows/Linux (`autoHideMenuBar`).
- Pop-out: up to 1080x800 (clamped to the work area), same minimums, same title bar.
- Splash: 360x220, frameless, not resizable, centred; progress re-rendered every second (`DesktopWindow.ts:1170-1245`).
- Startup recovery: "T3 Code could not start" with update / releases / copy / quit links; update download shows a percentage (`DesktopStartupRecovery.ts:24-110`).
- Quit overlay: pill, 24 px bold, near-opaque inverted colours, 22% from the top, not clickable (`QuitHoldOverlay.tsx:62-75`).
- Dialogs: native message boxes for update available / ready / downloading / failed (`DesktopApplicationMenu.ts:90-180`); SSH password prompt is an in-app dialog with a 3 min timeout.

### Interactions

1. **Answer from the phone.** Push → tap → thread opens (cold start handled once) → card sits above the composer → tap Allow once, or type to decline-and-redirect → card exits down 140 ms.
2. **Send while offline.** Send becomes "Queue" with a tray icon → message written to the outbox → bubble shows with Edit → delivered on reconnect; a permanent rejection puts the text back in the draft.
3. **Send during dictation.** Tap Send while recording → waits for transcript → sends only if it committed, same thread, no error (`voiceInputPresentation.ts:50-60`).
4. **Triage.** Swipe left → Settle (full swipe past 58%, haptic at arm) → row leaves → Undo toast 5 s. Long press for the rest. "Arrange threads…" opens a drag sheet (rows ≥56 pt); Move up/down also exist for accessibility.
5. **Review code.** Thread header Git menu → Review changes → pick diff source → long-press line → tap end line → Quote (goes to composer) or Comment (sheet, then attached to next message) → send.
6. **Terminal.** Open → keyboard auto-shows with key bar → tap ctrl (latches) → letter → releases. Dismiss keyboard leaves a floating 48 pt keyboard button and "Attach visible output".
7. **Add a machine.** Add environment → camera frame "Tap to scan" → haptic success, or type address + code.
8. **Thread title menu** on the header: same pin/snooze/settle without going back.
9. **Keyboard avoidance.** The feed inset, floating control and cards track the keyboard frame on the UI thread; dragging the feed 16 pt dismisses the keyboard (`ThreadFeed.tsx:462`).
10. **Accessibility.** Swipe actions are also named accessibility actions (`thread-swipe-actions.tsx:524-552`); reorder exposes increment/decrement; font scaling is respected and fixed-height optimisations are dropped above scale 1.
11. **Desktop close/quit.** Window close: tray hide if enabled, else quit (not macOS). ⌘Q: hold/double press; windows fade to opacity 0 while waiting for key release so repeats do not reach the next app (`DesktopWindow.ts:405-418`).
12. **Desktop context menu, zoom, links.** Every external link leaves the app; `will-navigate` is blocked off-origin; popups allowed only for pre-registered pop-out names.

13. **Start a task.** Compose button → project list (search "Search projects", "No project") → draft page with chips (project, environment Connected/Offline, worktree/current checkout, base branch) → type or dictate → Send. Missing base branch disables send with "Choose a base branch before creating a worktree."; offline queues it ("Could not queue task" only if it cannot be saved).
14. **Share into the app.** iOS share sheet → app opens "Start a task" → "Choose a project for what you shared" → draft pre-filled; shared content stays in an inbox until imported.
15. **Merge from the phone.** Pulls tab → PR → Changes (viewed marks, hide viewed/test files) → checks → Submit review or Merge options; auto-merge enable/disable asks for confirmation.
16. **Snooze.** Swipe second button or menu → preset list with "when" subtitles + "Custom…" (own sheet); an expired preset shows "That snooze time has passed. Choose another time."
17. **Failed action.** Optimistic change is rolled back and an alert says "Could not settle thread" (or archive/delete/unarchive/un-settle) with the server's message.
18. **Lose permission.** Controls stay visible but disabled with one line of explanation under the card.

### Motion

| Element | Trigger | Property | Duration | Easing | Reduced motion | Source |
|---|---|---|---|---|---|---|
| Row dismiss | Settle/delete | translate + action fade, then height | 220 + 180 ms | ease-out cubic | System | `thread-swipe-actions.tsx:401-417` |
| Row swipe | Release | spring damping 26, mass 0.7, stiffness 330, clamped | spring | n/a | gesture | `thread-swipe-actions.tsx:73-78` |
| List reorder/insert | Data change | layout position | 180 ms | default | System | `threadListAnimations.ts` |
| Split panes | Toggle | width | 260 ms | in-out cubic | System | `layout/workspace-pane-animation.ts:4-8` |
| Composer expand | Focus + long text | height/position, toolbar fades in at half | 220 ms | timing | System | `ComposerSurface.tsx:90,133,162` |
| Composer attachment strip | Add/remove | fade | exit 120 ms | | System | `ThreadComposer.tsx` |
| Approval / question card | Arrives/leaves | FadeInDown / FadeOut | 220 / 140 ms | | System | `ThreadDetailScreen.tsx:2215-2218` |
| Error, edit banner | Appear | FadeInDown / FadeOut | 180 / 120 ms | | System | `ThreadDetailScreen.tsx:2080-2200` |
| Floating controls | Show/hide, resize | fade, width | in 180, out 120, move 240; labels in 160 after 80, out 100 | ease-out cubic | System | `floating-working-control.tsx:33-45` |
| Disclosure (work log) | Tap | layout; detail fades | 180 ms; 135 delay + 70 | | | `thread-work-log.tsx:144`, `ThreadFeed.tsx:3612-3613` |
| PR rows | Refresh | layout 180, in 140, out 100 | | | System | `pullRequestAnimations.ts` |
| Toast swipe | Dismiss | translate | 160 ms | | System | `components/ui/Toast.tsx:221` |
| Drag rows | Reorder | offset | 160 ms | | System | `ThreadArrangementSheet.tsx:98` |
| Connection status | After 800 ms offline | opacity | 250 ms | | none | `WorkspaceConnectionTitle.tsx:27-28` |
| Voice level / read-aloud wave | Audio | bar height | 100 ms | out quad | | `ComposerDictationControl.tsx:36`, `ReadAloudBar.tsx:34` |
| Splash | Launch | fade | 250 ms | | | `m/startup.ts:28` |
| Working row shimmer | Live work | 72 pt light sweep | | | | `thread-work-log.tsx:142` |
| SnapShot | Capture | flash 180 ms (60 static if reduced), card flies 280-680 ms by distance | | cubic-bezier(.2,.8,.2,1) | reads system animation settings | `DesktopSnapShot.ts:107-110`, `SnapShotTransition.ts:24-75` |

Deliberately not animated: header status when it was already showing or is "syncing"; composer on thread switch or restored draft ("Animate only while typing", `ThreadComposer.tsx`, `useCompactComposerEditor` call); user-input card tracking the keyboard (no easing, or the feed lags, `PendingUserInputCard.tsx:142-147`); Android Settings root (`animation: "none"`); Welcome screen.

### Visual details

- Type scale (size/line): 11/14 micro, 12/16 caption, 13/17 label, 14/19 footnote, 16/23 body, 18/23 headline, 21/28 title, 26/32 large, 30/36 display (`m/lib/typography.ts:1-11`). UI font DM Sans 400/500/700; code Meslo / system mono; timers system font tabular.
- Default light: screen `#fcfcfc`, card `#ffffff`, text `#27272a`, border `#e4e4e7`, primary `#1b4ed8`. Default dark: screen `#0a0a0a`, card `#111111`, text `#f5f5f5`, border `#191919`, primary `#346bf1` (`apps/mobile/generated-uniwind-themes.css:5-34,168-197`).
- Status tints (widgets, light/dark): approval `#d97706`/`#fcd34d`, input `#4f46e5`/`#a5b4fc`, failed `#dc2626`/`#fca5a5`, done `#059669`/`#6ee7b7`, working `#0284c7`/`#7dd3fc` (`AgentActivity.tsx:111-130`).
- Radii: composer 27/31, approval and question cards 20, review selection card 22, iPad row 12, pills full; Android sheet 28.
- Icons: SF Symbols on iOS, Tabler on Android (drawn ~24/20 larger to match), provider logos for agents, Pierre file-type icons.
- Surfaces: iOS 26 glass headers, composer and floating pills; solid fallback elsewhere.
- Density: high; 28 pt work rows, 22 pt diff rows, 10.5 pt default terminal text. Touch targets kept at 44 pt by padding.

### States

Home empty states (`packages/client-runtime/src/state/workspace.ts:285-370`):
- "Loading environments" / "Checking saved environments on this device."
- "No environments connected" / "Add an environment to load projects and start coding sessions."
- "Environment unavailable" / error or "The saved environment is offline. Check the URL or start the environment, then retry."; "Client not supported".
- "Connecting to environment" or "Loading threads" / "Loading projects and threads from the saved environment."
- "No projects found" / "The connected environment did not report any projects."
- "No threads yet" / "Create a task to start a new coding runtime in one of your connected projects."

Connection: titles "You are offline", "Connecting to {env}...", "Reconnecting to {env}...", "{env} is unavailable", "{env} is disconnected", "Waiting for {env} to approve this device"; details "Cached data remains available. The {review|terminal|preview} will load when your connection returns."; button "Retry now"; trace id shown (`EnvironmentConnectionNotice.tsx:20-150`). Subtitle: "Reconnecting…" / "Retrying connection…" / "Awaiting device approval".

Terminal: "Terminal unavailable" + "This thread does not have a workspace root yet, so there is nowhere to open a shell."; "Checking terminal access"; "Terminal access unavailable" + "This connection does not have permission to view terminals."; "No terminal sessions" + "Existing terminals will appear here when another client opens one."; close confirm "This stops the running process and clears its history."

Permission-denied: "This connection cannot respond to approvals." / "...submit answers." / "...control this task. You can still edit your draft." / "...change source control."; "The provider process for this request is no longer available. Interrupt or restart the run to continue."; camera "Camera access was denied for this app. Open Settings to enable it."; QR "Invalid QR code" / "Scanned QR code was not recognized."

Long content: approval head+tail (MOB-33); files capped at 1 MB; diff "Partial diff"; FCM data fitted under 3800 bytes by trimming (`fcmPayloads.ts`); titles cut at 120 chars, status 40 (`agentActivityPayloads.ts`).

Other: "Route not found" + "Return home"; "No conversation yet"; "Opening thread…"; "Thread not found"; "Environment not added" + "Add it to open this thread."; "Workspace folder missing"; widget "Sign in to T3 Connect to see agents" / "Couldn't reach T3 Connect" / "Loading agents…"; notifications "Install a newer app build to enable notifications", "Notifications require T3 Connect in this app build.". Desktop: "T3 Code could not start"; "Updates unavailable"; "Update check failed"; "Saved frontend unavailable".

Composer and send: "Ask anything"; "Approval feedback"; "Send feedback to decline this request"; "Send a message to decline and redirect the agent"; "This connection cannot control this task. You can still edit your draft."; "Model unavailable. Open model settings."; "Pasted text is too large for this message" / "Remove some text or an attachment, then paste again."; "Too many attachments"; "Wait for shared content to finish importing."; "Starting the thread…"; "Your next message starts a fresh session. The agent won't see earlier messages in this thread."

Review and files: "Review unavailable"; "Only test files changed" / "Test files are hidden from this review." + "Show test files"; "No selection" / "Select a diff line or range first."; "Partial diff"; "Files unavailable" / "This thread does not have an active workspace path."; "No files found" / "Try a different search." / "The workspace is empty."; "More search results available. Refine your search to see them."; "File unavailable" / "This file path is invalid."; "This connection cannot read host files."; "Opening file...", "Checking file access..."; "This line is too long for screen readers. Disable line wrapping to read it."

Git: "No changed files to commit."; "You’re on the default branch. You can create a new branch when committing."; "Leave empty to generate a message automatically."; "This connection cannot change source control."; "This workspace is not a git repository."; "Detached HEAD".

### Keyboard

- Phone/iPad hardware keys: list in MOB-82; ↑/↓/Esc drive the palette and are ignored while an IME is composing. Composer Return behaviour per MOB-112; ⇧⌘V pastes as text.
- Terminal: one-shot ctrl/alt/cmd; ⌘V path goes through the paste session so bracketed paste is preserved.
- Desktop menu: ⌘, settings; ⇧⌘V paste as text; ⌘R / ⇧⌘R reload; ⌥⌘I devtools; ⌘0/=/- zoom (+ numpad variants); ⌘W never closes the window; Alt tap opens the menu on Windows/Linux (`AltMenuTap.ts`); ⌘Q hold.
- Only OS-global shortcut found: SnapShot.

### How it is built

Key files, phone:
- Navigation and layout: `m/Stack.tsx`, `m/features/layout/route-options.ts`, `m/features/layout/AdaptiveWorkspaceLayout.tsx`, `m/lib/layout.ts`, `m/features/layout/workspace/*`.
- Home/list: `m/features/home/HomeScreen.tsx`, `thread-swipe-actions.tsx`, `useThreadListActions.ts`, `m/features/threads/thread-list-items.tsx`.
- Thread: `ThreadRouteScreen.tsx`, `ThreadDetailScreen.tsx` (dock order), `ThreadFeed.tsx`, `ThreadComposer.tsx`, `composerSendPresentation.ts`, `PendingApprovalCard.tsx`, `PendingUserInputCard.tsx`.
- Delivery: `m/state/thread-outbox*.ts`, `threadOutboxDelivery.ts`, `use-composer-drafts.ts`, `m/persistence/mobile-database.ts`, `m/connection/*`.
- Notifications: `m/features/agent-awareness/remoteRegistration.ts`, `notificationNavigation.ts`, `m/widgets/*`, server `apps/server/src/relay/AgentAwarenessRelay.ts`, relay `infra/relay/src/agentActivity/*`.
- Native modules (`apps/mobile/modules/`): composer editor (inline chips, paste interception), review diff, terminal (libghostty-vt), highlights (C++ lexer), native controls (menus, image viewer, tab bar, keyboard commands, layout metrics), voice transcription, agent notifications (Android, handled natively so delivery does not depend on JS), preview tunnel, web socket, widget expiry, source text.

Key files, desktop: `d/main.ts`, `d/app/DesktopApp.ts`, `d/app/DesktopLifecycle.ts` (quit sequencing, stalled-shutdown exit), `d/window/*`, `d/backend/*`, `d/updates/*` (pure state machine in `updateMachine.ts`), `d/preload.ts` + `d/ipc/*`, `d/snapShot/*`, `d/ssh/*`, `d/wsl/*`.

Data flow, phone: saved connections (secure storage) → one supervisor per machine (connect, probe, backoff) → shell subscription (all threads, light) → thread subscription (one thread, heavy) → derived rows in `client-runtime` → recycled views. Writes go as commands; message sends go through the disk outbox first.

- Shared, React-free logic in `packages/client-runtime` (connection supervisor, thread list derivation, send-mode resolution, snooze presets, undo, status text); mobile hooks wrap it. Bubble's Swift app cannot import TS, so the equivalent is to have the hub send derived fields (status, needs-you, section, primary action) instead of re-deriving in Swift.
- State: Effect atoms; shell snapshot (light list) separate from thread detail (heavy), cached in SQLite on device; drafts and outbox are files.
- Performance worth copying: recycled lists with `getItemType` and size estimates; fixed row height for work log at font scale ≤1; swipe actions mounted only once a drag starts (`thread-swipe-actions.tsx` `actionsFor`); list scrolling pauses other work (`setListScrolling`); heavy surfaces native (diff, terminal, highlighting in C++); tab-hidden screens drop subscriptions; only visible second-clocks tick; React Compiler on (`app.config.ts:522-523`).
- Measurement: `vp run mobile:metrics` runs the app on a pooled simulator against a fake provider (`evalbot`) and measures switch times and JS/UI frames, A/A noise floors first (`docs/internals/16_performance-regressions.md`); in-app probe points for touch, menu tap, key, content shown (`m/features/development/perf-probe-hooks.ts`). Worth copying as a Bubble XCUITest timing script with a scripted fake agent.
- Notifications: server projects each thread to a phase (`packages/shared/src/agentAwareness.ts`), publishes to the relay, relay aggregates per user, diffs against the last delivered aggregate, then picks Live Activity update or plain push. A suppressed Live Activity update never falls back to a push (`ApnsDeliveries.ts` `chooseDelivery`). Copy this "diff against what the phone already shows" design into the hub.
- Desktop: Electron main written as Effect services; renderer is sandboxed (`sandbox`, `contextIsolation`, no node); IPC payloads schema-checked; a large channel list (`d/ipc/channels.ts`).

### Weak spots

- Far too much surface for a phone: 124 routes, 56 of them settings, a row-layout editor, swipe editor, tab editor. Bubble should ship Home, Chat, Diff, Files, Settings.
- Header carries up to four controls plus a title menu and floating pills plus up to a dozen stacked cards above the composer. Stack order is hard to predict; Bubble should show one blocking card at a time with a count.
- Cannot approve from the notification or Live Activity (MOB-73). This is the obvious gap to beat.
- Notification body is only "Approval: {project}"; you must open the app to know what is asked.
- Push, Live Activities and widgets fail entirely without the vendor account.
- Home widget goes stale until the app is opened.
- Settle / snooze / archive / pin / group / folder / unread: too many overlapping ways to say "done with this".
- "Latest turn / Turn / Changes / Uncommitted / Repository" diff picker is a hidden menu; the current source is easy to miss.
- A React Native app that vendors forks of `react-native-screens` and enriched-markdown (`apps/mobile/deps/README.md`), carries many pnpm patches (`patches/`), and is being rewritten again in `apps/mobile-nitro`: native feel is expensive this way. Bubble's SwiftUI choice avoids it.
- Terminal font default 10.5 pt is small; the key bar has `-` but no `_`, and spends a slot on `clear`.
- Desktop update interrupts running tasks; quit confirmation fires even when nothing is running.
- Docs drift: foreground muting (MOB-74).

Suggested Bubble iPhone first version, from the verdicts above: home list (Needs you / Working / Done) with two swipes and undo; chat with one-line composer, dictation, one action button; one blocking card at a time (approval, question) also answerable from the notification; task diff with Quote/Comment and Merge; read-only files; outbox; one Live Activity; share extension and two quick actions. Terminal, widgets, iPad columns, PR list and usage come later.

### Not determined

- Exact measured tab bar, header and large-title heights (drawn by UIKit / native modules; not read as numbers).
- What the custom `SidebarTabBar` and segmented native controls look like pixel by pixel.
- Whether iPad multiwindow (multiple scenes) is supported; only split view was confirmed.
- macOS dock menu, login-item/auto-start and keep-awake behaviour: no `setLoginItemSettings`, dock menu or `powerSaveBlocker` found under `d/`; may live in the server.
- Notification permission prompt timing on first run (onboarding sheet `ConnectOnboarding` not read in full).
- `apps/mobile-nitro` screens beyond its README; Android-only paths were skimmed.
- Performance numbers (no run performed).

---

## Runtime observation: T3 Code 0.1.18 run for real, in isolation

T3 Code 0.1.18 was run from the official release on a throwaway home, with a fake ACP agent standing in for the model, and driven by headless Chromium. It is a dense, fast, mostly still web app: a thread list on the left, one 736 px chat column, a right panel for diff/files, a terminal drawer, a command palette and a large settings modal. It works well because menus, panels and thread switches are instant or nearly so, agent work folds into one-line summaries, and approvals, queueing and errors are handled inside the thread. It feels heavy where the same control appears twice, where there are icon-only controls, and in the size of settings.

Line references are to `` (tag v0.1.18). `S/` below means `shots/`.

### How it was run

| Item | What was done |
|---|---|
| Package | `npm install t3@0.1.18` into `<throwaway folder>/app`. The npm package is only a launcher: it downloads the self-contained release from GitHub, checks SHA256, and unpacks into `$T3CODE_HOME/runtime/versions/0.1.18` |
| Environment | `env -i`; HOME, T3CODE_HOME, TMPDIR inside the run folder; PATH with a copied node, git and system tools |
| Walls | Server ran under `sandbox-exec`: no reads of `/Users`, `/usr/local`, `/opt`, `/Applications` (except Xcode for git); writes only in the run folder; no keychain, clipboard or launch services; no `launchctl`, `security`, `open`, `osascript`, `lsof`; network only loopback port 48731. Blocking was tested before first start (connect to the real app's port 3773 gave EPERM) |
| Browser | Playwright 1.57 with chromium headless shell 1208, also sandboxed to loopback 48731 |
| Command | `t3 serve --host 127.0.0.1 --port 48731 <throwaway repo>` |
| Telemetry | `DO_NOT_TRACK=1`, `T3CODE_TELEMETRY_TIER=off`. The UI confirmed: "Telemetry is off on this computer. Locked by DO_NOT_TRACK." |
| Providers | Every built-in driver set `enabled:false` in `settings.json`; one `acpRegistry` instance, `source:"local"`, running a 170-line fake agent at `<throwaway folder>/fake/agent.mjs` (streamed text, thoughts, plan, read/search/edit/execute tool calls with real file writes, a permission request, a long turn, an error). No sign-in, no credential, nothing sent to any model |
| Cleanup | Only processes under `<throwaway folder>` were killed. The installed app (PIDs 55856, 55892) was still running and listening on 3773 afterwards. No LaunchAgent with "t3" in its name exists |

Worth knowing: at startup the server runs the user's login shell to learn PATH (`apps/server/src/os-jank.ts:96`), so on a normal Mac it will find every installed agent CLI even from a clean environment.

Harness artifacts in the screenshots, not T3 behaviour: the `xcrun_db ... Operation not permitted` line in the terminal (my sandbox); "GitHub repository - Setup Required" and "Not available on this server" source-control rows (no `gh` reachable); thread titles equal to the first message (no title model); one older thread whose reply is raw JSON (a fake-agent bug, fixed after); the thread titled "approve: clean the dist folder..." ran the default script on its first turn.

### Feature inventory (observed behaviour)

| ID | Feature | Exact behaviour | Source | Verdict | Why for Bubble |
|---|---|---|---|---|---|
| RUN-01 | First-run screen | One screen: "You're set. 1 agent ready.", one row per agent with Set up or Ready, one Start button; telemetry line at the bottom | S/01-first-run-1440-light.png | IMPROVE | Good one-screen shape; drop "Set up all" and the logo strip |
| RUN-02 | Empty home | "What should we work on?" with Add project (primary) and Start without a project | S/03-empty-home-1440-light.png | IMPROVE | Bubble has agents, not an empty page; one action is enough |
| RUN-03 | Add project inside the palette | Sources list (New project, Local folder, Git URL, GitHub repository), then a path field with live directory completion and Add on Enter | S/04, 05, 05b | MATCH | One surface, keyboard only, no file dialog |
| RUN-04 | New thread hero | "What should we build in <project>?", composer centred; composer moves to the bottom after first send | S/06-new-thread-1440-light.png | IMPROVE | Keep the centred composer; no headline or "or start without a project" |
| RUN-05 | Composer placeholder as legend | "Ask anything. @ files, $ skills, / commands" | S/07 | IMPROVE | Bubble avoids explanation text; "Message {name}" |
| RUN-06 | Composer footer strip | Below the box: workspace (Current checkout / New worktree) left, branch and permissions right | S/06 | IMPROVE | Keep these three, but only here, not also in the details card |
| RUN-07 | Floating thread details card | Top right: machine, checkout, Open in editor, Add project script, branch, Changes +n -n. Hidden at 1024 and 390 | S/06, S/07-*-1024 | SKIP | Duplicates the footer strip and the diff button; at 1440 it repeats "main" and "Current checkout" |
| RUN-08 | Model + effort button | One button "Sim Large Medium"; popover has provider rail, search, models with star, reasoning list, Mode submenu, permission chip at the bottom | S/08-model-menu-1440-light.png | IMPROVE | One button is right; the three-column popover is too much |
| RUN-09 | Permission picker | Popover of 4 icon-only segments (Supervised, Auto-accept edits, Auto, Full access) with the selected one's name and one sentence below | S/09-permission-menu-1440-light.png | IMPROVE | Use 4 plain labelled rows; icons alone cannot be told apart |
| RUN-10 | Branch picker | "Search refs..." popover, current branch marked "current" | S/10 | MATCH | Small and fast |
| RUN-11 | Workspace picker | Two rows: Current checkout, New worktree | S/11 | MATCH | Exactly the choice Bubble needs |
| RUN-12 | Slash menu | Panel attached above the composer, translucent; `/model`, `/secret`, plus the agent's own commands; appears in about 60 ms, no animation | S/12 | MATCH | Instant, attached, one line per command |
| RUN-13 | @ mention | Same panel: files and folders with type icons; typing filters fuzzily | S/13, 13b | MATCH | Needed daily |
| RUN-14 | $ skills empty | "No skills found. Try / to browse provider commands." | S/14 | IMPROVE | Do not open an empty panel |
| RUN-15 | Composer growth | Editor 54 px to 208 px, then scrolls inside | S/94-composer-max-1440-light.png | MATCH | Predictable cap |
| RUN-16 | Sent message | Right-aligned soft bubble, max 80% of column; agent text is plain on the page, no avatar or name | S/21-finished-1440-light.png | IMPROVE | Bubble shows who is speaking; agents have identities |
| RUN-17 | Working timer | "Working for 5s" header over the turn; becomes "Worked for 7s" with a chevron that folds the whole log | S/20-running-2, S/21 | MATCH | Best single idea: one line hides the noise |
| RUN-18 | Live activity line | Current tool ("Read file", "Editing x", "Running npm", "Thinking") with a slow light sweep | S/20-running-3; apps/web/src/index.css:750-782 | MATCH | Motion that carries meaning |
| RUN-19 | Grouped tool rows | "Read 1 file and searched code 1 time", "Changed 3 files and ran 1 command"; click lists each call | S/22b | MATCH | Dense and readable |
| RUN-20 | Plan row | "Tasks 1/3 - Add the --shout flag", one line | S/20-running-2 | MATCH | Progress without a panel |
| RUN-21 | Message actions | Copy, fork, reply and time under the final answer; tool rows show time on hover | S/23-running-1024-dark.png | IMPROVE | Keep copy; put the rest in a menu |
| RUN-22 | Code block | Language badge, wrap toggle, copy; syntax colours; 13 px mono | S/21 | MATCH | Standard and clean |
| RUN-23 | Scroll to end pill | Appears above composer when scrolled up | S/22b | MATCH | |
| RUN-24 | Turn minimap | Tiny dashes at the left edge of the column, one per turn | S/51-approval-1440-light.png | LATER | Useful only on long threads |
| RUN-25 | Approval card | Card above the composer: "Command approval", command in mono, Decline, Approve, and a ... menu (Cancel, Always allow this session) | S/51-approval-1440-light.png, S/51b | MATCH | Clear, keyboard-sized, in place |
| RUN-26 | Type to redirect | While approval is pending the placeholder reads "Send a message to decline and redirect the agent" | apps/web/src/components/chat/ChatComposer.tsx:5417 | MATCH | Saves a click |
| RUN-27 | Sidebar approval flag | Row shows amber shield "Approval" in place of the age | S/51-approval-1024-light.png | MATCH | Visible from any thread |
| RUN-28 | Enter while running = steer | Default `followUpBehavior` is "steer": Enter cuts the turn; log shows "Superseded attempt - Cut off by a steer" and the message tagged "Steer" | seen live (that frame was later overwritten); steer button in S/54; packages/contracts/src/settings.ts:599-601 | IMPROVE | Default to queue; steering should be the deliberate key |
| RUN-29 | Queue with Cmd+Enter | Queued messages sit at the end of the thread as dashed bubbles with "Send now" (first shows Ctrl+Enter), edit, remove | S/55-queued-1440-light.png | MATCH | Best queue UI seen: visible, editable, in order |
| RUN-30 | Stop | Red round button; thread logs "Run interrupted - Stopped by user"; queue pauses; send button becomes a play (resume) icon | S/56 | IMPROVE | Say "Queue paused"; the play icon alone is unclear |
| RUN-31 | Provider error | Red toast at top of the column AND inline "Provider error" row with the raw message | S/60-error-1440-light.png | IMPROVE | Show once, inline, with Retry |
| RUN-32 | Reconnecting | Amber strip docked on the composer: "Study Mac is reconnecting" + reason + Retry now; send disabled; typed text kept | S/96-offline-1440-light.png | MATCH | Matches Bubble's hub/daemon split exactly |
| RUN-33 | Unsent draft mark | Sidebar row gets amber tint, pencil icon and discard x | S/07-new-thread-1440-light.png | MATCH | Cheap and prevents lost prompts |
| RUN-34 | Sidebar thread card | 3 lines (project, title, machine + provider), 78 px tall; hover shows Snooze and Settle and a detail card | S/71 | IMPROVE | One or two lines; 9 threads per screen is too few |
| RUN-35 | Working and Settled sections | Running threads move to a "Working n" group at the bottom with a live "Working 5s"; "Settled n" below | S/20-running-1 | IMPROVE | Keep the grouping; a running thread jumping to the bottom is disorienting |
| RUN-36 | Thread context menu | Pin, Snooze, Settle, Mark unread, Rename, Regenerate title, Move to project, Continue on another machine, Copy link, Copy other, Archive, Delete | S/72 | IMPROVE | Keep Pin, Rename, Archive, Delete |
| RUN-37 | Thread switch | 29-49 ms to content (124 ms the first time), no transition, no spinner | measured | MATCH | This is the bar to hit |
| RUN-38 | Command palette | Cmd+K: actions with shortcuts, then threads, and an "In messages" section with full-text hits; footer shows keys | S/70, S/70b | MATCH | Bubble's palette should search message text |
| RUN-39 | Right panel surfaces | "+" or empty state "Open a surface": Browser B, Terminal T, Files F, Diff D, Pull request P, Linked items L, Device M, Subagents A, Side chat S; unavailable ones greyed with a tooltip reason | S/40, S/74 | IMPROVE | Bubble needs Diff, Files, Terminal only; single-letter picks are good |
| RUN-40 | Diff panel | Scope dropdown ("Changes") vs base ("Automatic"), +/- total, refresh, expand all, stacked/split, wrap, whitespace, hide tests, file tree; files start collapsed | S/30, S/31, S/32 | IMPROVE | Keep scope, split toggle, per-file rows; fold the other 5 toggles into one menu |
| RUN-41 | Diff rendering | 13/20 px mono, red/green row tint plus word-level tint, "More unchanged context may be available" rows | S/31 | MATCH | Very readable |
| RUN-42 | Maximize panel | Panel takes the whole main area; chat hidden; button restores | S/33 | MATCH | Cheap review mode |
| RUN-43 | Files surface | Search files, tree; clicking opens a viewer tab with the tree to its right | S/41, S/42 | IMPROVE | Tree on the left of the viewer is the expected place |
| RUN-44 | Terminal drawer | Bottom drawer under chat, canvas rendered, floating 5-button toolbar (split, split, new, delete, close); opens in about 45 ms, no animation | S/44-terminal-1440-light.png | IMPROVE | Toolbar covers the first line of output; give it its own row |
| RUN-45 | Settings modal | 1280x820 modal, searchable left nav in groups, "/" focuses search; per-page "Applying settings for <project> on <environment>" | S/80, S/81-* | IMPROVE | Keep modal and search; Bubble needs about 6 pages, not 18+ |
| RUN-46 | Pull requests page | Search, Sort, Filters, Views, environment, refresh; empty art, "No pull requests", Check again; sidebar footer turns into "Back" | S/90 | LATER | Only once Bubble has projects with remotes |
| RUN-47 | Issues, Usage pages | Issues: "No trackers to read". Usage: modal with Cost/Tokens/Limits | S/91, S/92 | SKIP | Not part of a first coding workspace |
| RUN-48 | GitHub star prompt | Unprompted "Enjoying T3 Code?" card over the UI during normal use | S/80; apps/web/src/components/GitHubStarPrompt.tsx:192 | SKIP | Never |
| RUN-49 | Instant panels by default | `panelAnimationDurationMs` defaults to 0 (range 0-400), "Zero avoids per-frame layout work" | packages/contracts/src/settings.ts:178-187, 486-492 | MATCH | Same as the owner's rule; do not even add the setting |

### Screens and layout

1440x900: sidebar 256 | main 1184. Header 52 px over both. Chat column 736 px (`--chat-content-max-width: 46rem`, `apps/web/src/index.css:168`), centred in the space left of the details card. Right panel opens at 540 px; chat narrows. Terminal drawer 279 px under the main column.

1024x768: sidebar stays 256; details card disappears; column shrinks with side padding; diff panel and chat share the remaining 768 px (chat about 360, panel about 400). At that width the composer placeholder wraps to two lines and the model label truncates to "Sim...".

390x844: sidebar becomes a sheet (378 px wide, `calc(100vw - 12px)`, `apps/web/src/components/ui/sidebar.tsx:35`). Right panel becomes a 342 px sheet over the chat. Settings nav becomes a 56 px icon-only rail with no labels. Headline splits into "What should we build?" plus the project name. Composer keeps all controls; permissions collapses to a lock icon. Palette nearly full width.

Screen by screen:
- First run: calm, generous, one decision. Reads well.
- New thread: very clean in the middle, but the top-right card restates what is under the composer.
- Running turn: text streams in blocks that fade in; the tool line sweeps; timer counts. Easy to follow. The turn starts right under the user message and grows downward, leaving a large empty area below early on.
- Finished turn: the log collapses to "Worked for 7s", so what you read is the answer. Excellent.
- Approval: the card is the most prominent thing on screen; no way to miss it.
- Diff: dense and good; the toolbar has nine controls in a 540 px panel.
- Settings: consistent rows (title, one sentence, control on the right) in rounded cards. Every row has explanation text.
- PR, issues, usage: sparse empty states; usage is a modal although its neighbours are pages.

### Interactions (as driven)

1. Pair: open `/pair#token=...`, land on `/welcome`, press Start.
2. Add project: button, "Local folder", type path, Enter. A draft thread opens at `/draft/<id>`.
3. Send: Enter. Sidebar gets a card at once; the send button turns into a red stop.
4. Approval: choose Supervised before sending; Approve resumes the same turn.
5. While running: Enter steers; Cmd+Enter queues. Button icon changes to a curved arrow as you type.
6. Stop: queue stays, paused, with Send now on each.
7. Diff: click "Changes" in the card or the right-panel toggle; Expand all; Split; Maximize.
8. Panel pick: press "+", then one letter (F for files).
9. Resize: drag the sidebar edge (208 to 800 px at 1440; `apps/web/src/components/threadSidebarWidth.ts:2-5`, main area never under 640) or the panel edge (panel and chat each keep at least 360 px; `apps/web/src/hooks/usePreviewPanelInlineSize.ts:14-17`).

### Measurements

Layout and size:

| Measurement | Value | Element |
|---|---|---|
| Sidebar width | 256 default, 208 min, 800 max at 1440 | thread sidebar |
| Titlebar / header height | 52 px, padding 0 20 px | main header and sidebar header |
| Header icon button | 28x28, radius 8, icon 16 | panel toggles |
| Breadcrumb | 14 px / 500, line 20 | project / thread title |
| Thread row | 239x78 card, padding 8x10, radius 6; list item 82 | sidebar |
| Sidebar footer | 44 px; buttons 32x32, icons 16 | Settings, PRs, Issues, Usage, Wrapped |
| Project chip | 8.25 px / 700 mono | "GR" |
| Chat column | 736 max | messages and composer |
| Composer | 736x112 at rest, radius 16, inner padding 16 16 8 | composer |
| Composer editor | min 54, max 208, 14 px / 22.75 | text area |
| Send button | 32x32 circle | composer |
| Other composer buttons | 28x28, radius 8 | attach, mic, model |
| Footer strip | 24 px high, 12 px / 400 | workspace, branch, permissions |
| Details card | 280 wide, radius 16, rows 32 px, 13 px / 500 | top right |
| User bubble | max-width 80%, padding 12, radius 16 | sent message |
| Fold row | about 42 px | "Worked for 7s" |
| Tool row | 28 px | work rows |
| List item gap | 4 px | markdown |
| Code block | radius 8, margin 10 0, code 13 px / 17.9 mono, padding 13x14 | markdown |
| Table cell | padding 7x12, 14 px | markdown |
| Approval buttons | 28 px high, radius 8, 14 px / 500 | Decline, Approve |
| Diff line | 13 px / 20 mono; number column 33 px | diff |
| Right panel | 540 default at 1440; 360 min | diff/files |
| Terminal drawer | 279 px at 900 tall | terminal |
| Command palette | 576 max wide, 420 max high, radius 16; rows 558x32, radius 8, 14 px | Cmd+K |
| Settings modal | 1280x820 at 80,40; radius 16; nav 240 wide, rows 36 | settings |
| Model popover | 554x393, radius 8 | model menu |
| Permission popover | 298x132, radius 8 | permissions |
| Toast | 360x96, radius 8 | star prompt |

Type (font stack: `-apple-system, system-ui, "Inter Variable", "Segoe UI", sans-serif`):

| Role | Size / weight / line | Colour (light) |
|---|---|---|
| First-run headline | 24 / 600 / 32, tracking -0.6 px | foreground, second half muted |
| Empty home headline | 30 / 600 / 36 | #262626 |
| Settings section title | 16 / 600 / 24 | foreground |
| Settings row title | 14 / 500 / 20 | foreground |
| Settings row description | 12 / 400 / 18 | muted |
| Settings nav item / group | 14 / 500 / 20 and 12 / 500 / 16 | muted 80% |
| Markdown body | 14 / 400 / 22.75 | foreground 90% |
| Markdown h2 | 18 / 600 / 23.4 | foreground |
| Inline code | 11.9 mono, radius 4, 10% ink fill | foreground |
| Sidebar title | 14 / 400 / 20 (500 when selected) | foreground 75% |
| Sidebar meta | 12 / 400 / 16 | muted |
| Diff stat | 13 / 500 mono | success / destructive |
| Button (large / small) | 14 / 500 / 20 and 12 / 500 / 16 | |

Colours (tokens read from `:root`):

| Token | Light | Dark |
|---|---|---|
| background, terminal | #fcfcfc | #000000 |
| foreground | #18181b | #f5f5f5 |
| card, popover | #ffffff | #111111 |
| sidebar (computed fill) | oklch(98.5% 0 0) | rgb(0,0,0) (token says #111111) |
| primary, ring | #1b4ed8 | #346bf1 |
| muted-foreground | #71717b | #a1a1a1 |
| accent (hover) | #f4f4f5 | white 4% |
| border | #e4e4e7 | white 8% |
| input border | #d4d4d8 | white 11% |
| destructive | #fb2c36 | #fb414a |
| success / warning / info | #00bc7d / #fe9a00 / #2b7fff | same |
| radius base | 0.5rem | same |
| composer fill | white 80% + blur 12 px saturate 1.14 | oklab 0.18 80% + blur 16 px saturate 1.08 |

Click to visible (headless, localhost, software rendering; "first" = element has size, "settled" = opaque with no animation running):

| Action | First | Settled | Animation |
|---|---|---|---|
| Command palette (Cmd+K), 3 runs | 18-35 ms | 286-346 ms | yes, 200 ms |
| Model menu, 5 runs | 22-30 ms | 181-231 ms | yes, 150 ms |
| Permission popover | 26 ms | 58 ms | none |
| Slash menu | 46 ms | 62 ms | none |
| Thread switch, long thread, 5 runs | 44-49 ms | - | none (124 ms first time) |
| Thread switch, short thread, 5 runs | 31-35 ms | - | none |
| Diff panel open | 28 ms | 57 ms | panel instant; inner content fades 200 ms |
| Terminal drawer open | 29 ms | 45 ms | none |
| Tooltip on hover | about 0.6-0.7 s (includes driver overhead) | | 150 ms |

### Motion observed

| Element | Trigger | Property | Duration | Easing | Reduced motion | Source |
|---|---|---|---|---|---|---|
| Buttons | hover/press | box-shadow, scale | 150 ms | cubic-bezier(.4,0,.2,1) | not checked | computed style |
| Model popover | open | opacity, scale (also width, height) | 150 ms | cubic-bezier(.4,0,.2,1) | not checked | computed style; components/ui/popover.tsx:108 |
| Command palette + backdrop | open | opacity, scale; blurred backdrop | 200 ms | cubic-bezier(.4,0,.2,1) | STILL ANIMATES (measured) | components/ui/dialog-styles.ts:2,12 |
| Settings modal | open | opacity, scale | 150 ms | cubic-bezier(0,0,.2,1) | not checked | computed style |
| Permission, workspace, slash, mention menus, context menu | open | none | 0 | - | - | computed style |
| Sidebar collapse/open | toggle | none (deliberate) | 0 (setting, 0-400) | ease-out if set | - | components/ui/sidebar.tsx:413; contracts settings.ts:187 |
| Right panel, terminal drawer | open | none | 0 | - | - | measured |
| Diff panel content | open | opacity | 200 ms | - | not checked | getAnimations |
| Thread switch | click | none | 0 | - | - | measured |
| Streaming markdown blocks | new block | opacity from 0 | 600 ms | ease-out | off | apps/web/src/index.css:2562-2572 |
| Live activity sweep | tool running | masked highlight moving | 2.2 s, infinite | steps(30) | off | apps/web/src/index.css:750-800 |
| Sidebar "Working" ring | running | spinner dashes | not measured | | not checked | S/20 |
| Toast | appear | transform, opacity (height 150 ms) | 500 ms | cubic-bezier(.22,1,.36,1) | not checked | computed style |

### Visual details

- Neutral greys only; the one accent is a saturated blue for primary buttons, switches and focus rings. Amber = needs you, red = stop/error, green = added/ready.
- Dark mode is pure black with 8% white hairlines. Cards and composer lift to about #111. Sidebar and main are the same black.
- Line icons throughout (Lucide), 16 px. Provider logos are the only colour marks. Project "icon" is a two-letter tile.
- Popovers, palette, composer and details card are translucent with blur; behind the palette the whole page blurs.
- Density: desktop-tool dense (14 px body, 28 px rows), roomy in first run and settings.

### States (exact copy seen)

| State | Copy |
|---|---|
| First run | "You're set." "1 agent ready." / "Set up all" / "Not set up" / "Set up" / "Ready" / "Add more agents" / "Start" / "Telemetry is off on this computer. Locked by DO_NOT_TRACK. See the privacy policy." |
| No projects | "No projects yet" / "What should we work on?" / "Add a project, or start without one." / "Add project" / "Start without a project" |
| No threads | "No threads yet" |
| New thread | "What should we build in greeter?" (phone: "What should we build?") / "or start without a project" / "Ask anything. @ files, $ skills, / commands" |
| Add project | "New project - Start a new Git repository from a name"; "Local folder - Browse a folder on disk"; "Git URL - Clone from a remote URL"; "GitHub repository - Clone GitHub owner/repo" + "Setup Required"; footer "Navigate / Select / Back" |
| Permissions | "Supervised" "Ask before commands and file changes." ... "Full access" "Allow commands and edits without prompts." |
| Skills empty | "No skills found. Try / to browse provider commands." |
| Running | "Working for 3s" / "Thinking" / "Tasks 1/3 - Add the --shout flag" / "Running npm" / "Running - Clean the build folder and rebuild" |
| Finished | "Worked for 7s" / "Read 1 file and searched code 1 time" / "Changed 3 files and ran 1 command" |
| Approval | "Command approval" / "Decline" / "Approve" / "Cancel" / "Always allow this session" / "Send a message to decline and redirect the agent" / sidebar "Approval" |
| Steer and queue | "Superseded attempt" / "Cut off by a steer" / "Steer" / "2 queued" / "Send now" |
| Stopped | "Run interrupted  Stopped by user" |
| Error | toast: the provider's raw message; inline: "Provider error" + same message |
| Offline | "Study Mac is reconnecting" / "T3 Code on Study Mac did not answer" / "Retry now" (phone shows an info icon instead of the reason) |
| PR empty | "No pull requests" / "Pull requests from every project in this workspace appear here." / "Check again" |
| Issues empty | "No trackers to read" / "Add a project whose remote is on a supported tracker." |
| Usage empty | "No provider on the selected environments reports subscription limits." |
| Right panel empty | "Open a surface" |
| Disabled | "This thread's branch has no pull request yet." / "Only available in the desktop app." (components/RightPanelTabs.tsx:221,245) |
| Settings empty | "No MCP servers" "Add one here, or from the servers your agents use below." / "No scheduled tasks yet" "A task runs a prompt on a schedule, in a project checkout or a new worktree, and shows up in the sidebar as a thread when it runs." |
| Nag | "Enjoying T3 Code?" "Give us a star on GitHub to let us know!" "Dismiss" "Star on GitHub" |

### Keyboard (used or shown in the UI)

| Keys | Action |
|---|---|
| Enter / Shift+Enter | send (steers if running) / newline |
| Cmd+Enter while running | queue |
| Ctrl+Enter | send first queued now |
| Cmd+K | command palette |
| Cmd+Shift+N / Opt+Cmd+N | new thread in project / without project |
| Cmd+F / Shift+Cmd+C | find in thread / copy thread |
| Cmd+T | add panel surface (tooltip) |
| B T F D P L M A S | pick a surface while the "+" menu is open |
| / in settings | focus settings search |
| Shown in Settings > Keybindings | Cmd+O open in editor, Cmd+P file picker, Cmd+[ and Cmd+] back/forward, Shift+Cmd+F project search, Cmd+W close right panel |

### Rough edges (what Bubble can beat)

1. Enter during a turn steers by default and throws away the attempt. People type a follow-up and lose work. Queue by default.
2. The permission control is four unlabeled icons (RUN-09). On a phone it is a lone lock.
3. Branch, workspace and changes are shown twice (footer strip and details card).
4. Errors appear twice; the toast covers the user's own message; there is no Retry on the error.
5. After Stop with a queue, the thread still sits under "Working" and the resume control is a bare play icon.
6. Terminal toolbar overlaps output, worst on a phone where it covers half of line one.
7. Phone diff: the scope selector is crushed to a tick and "+23 -3". Phone settings: 18+ unlabeled icons.
8. Sidebar rows are 78 px with the machine name repeated on every row; about 9 fit on a 900 px screen.
9. Running threads jump to a bottom group, away from where you just clicked.
10. Settings: 18+ pages, explanation under every row, scope pickers ("Applying settings for ... across ...") on many pages.
11. The thread context menu has 12 items; the right panel offers 9 surfaces; the diff toolbar has 9 controls.
12. A "star us on GitHub" card interrupts real work.
13. Palette search shows raw markdown ("## What changed") in message hits, and the palette ignores reduced motion.
14. Pure black dark mode gives no separation between sidebar, main and panel except hairlines.
15. Headline and "or start without a project" text on every new thread.

What it does well and Bubble should keep: instant menus and panels, sub-50 ms thread switch, one-line folded work logs, the approval card, the editable queue, the reconnect strip with draft kept, and full-text search in the palette.

### Not determined

- Anything with a real provider (Claude, Codex): their tool rows, context meter (the fake agent sent token usage but no meter was seen), cost, model lists, title generation, plan approval, questions from the agent.
- Desktop-app only behaviour: title bar and window controls, native menus, browser preview, SnapShots, notifications.
- Rename and delete dialogs, undo/toasts for archive and settle, drag and drop, file and image attachments, voice.
- Worktree creation, branch switching, checkpoint revert ("Edit from here" exists but was not clicked), commit/push/PR creation (no remote).
- Terminal font size (canvas rendered), terminal drawer resize limits, split terminals.
- Files panel, menus other than the model menu, and most settings pages at 1024, 390 and in dark (captured at 1440 light only).
- Scroll performance on long threads, memory use, multi-environment behaviour.

### Screenshot index

All under `shots/`.

- `shots/01-first-run-1024-dark.png` - first-run setup screen with agent rows and Start (1024, dark)
- `shots/01-first-run-1024-light.png` - first-run setup screen with agent rows and Start (1024, light)
- `shots/01-first-run-1440-dark.png` - first-run setup screen with agent rows and Start (1440, dark)
- `shots/01-first-run-1440-light.png` - first-run setup screen with agent rows and Start (1440, light)
- `shots/01-first-run-390-dark.png` - first-run setup screen with agent rows and Start (390, dark)
- `shots/01-first-run-390-light.png` - first-run setup screen with agent rows and Start (390, light)
- `shots/02-after-start-1440-light.png` - empty home right after Start (1440, light)
- `shots/03-empty-home-1024-dark.png` - empty home, no projects (1024, dark)
- `shots/03-empty-home-1024-light.png` - empty home, no projects (1024, light)
- `shots/03-empty-home-1440-dark.png` - empty home, no projects (1440, dark)
- `shots/03-empty-home-1440-light.png` - empty home, no projects (1440, light)
- `shots/03-empty-home-390-dark.png` - empty home, no projects (390, dark)
- `shots/03-empty-home-390-light.png` - empty home, no projects (390, light)
- `shots/04-add-project-1440-light.png` - Add project sources inside the palette (1440, light)
- `shots/05-add-folder-1440-light.png` - local folder browser (1440, light)
- `shots/05b-add-folder-typed-1440-light.png` - path typed, directory completion (1440, light)
- `shots/06-new-thread-1440-light.png` - new thread with details card and footer strip (1440, light)
- `shots/07-new-thread-1024-dark.png` - new thread at each size (row with amber tint is an unsent draft) (1024, dark)
- `shots/07-new-thread-1024-light.png` - new thread at each size (row with amber tint is an unsent draft) (1024, light)
- `shots/07-new-thread-1440-dark.png` - new thread at each size (row with amber tint is an unsent draft) (1440, dark)
- `shots/07-new-thread-1440-light.png` - new thread at each size (row with amber tint is an unsent draft) (1440, light)
- `shots/07-new-thread-390-dark.png` - new thread at each size (row with amber tint is an unsent draft) (390, dark)
- `shots/07-new-thread-390-light.png` - new thread at each size (row with amber tint is an unsent draft) (390, light)
- `shots/08-model-menu-1024-dark.png` - model, reasoning and mode popover (1024, dark)
- `shots/08-model-menu-1024-light.png` - model, reasoning and mode popover (1024, light)
- `shots/08-model-menu-1440-dark.png` - model, reasoning and mode popover (1440, dark)
- `shots/08-model-menu-1440-light.png` - model, reasoning and mode popover (1440, light)
- `shots/08-model-menu-390-light.png` - model, reasoning and mode popover (390, light)
- `shots/09-permission-menu-1440-light.png` - 4-icon permission picker (1440, light)
- `shots/10-branch-menu-1440-light.png` - branch search popover (1440, light)
- `shots/11-workspace-menu-1440-light.png` - current checkout / new worktree (1440, light)
- `shots/12-slash-menu-1440-light.png` - slash command panel (1440, light)
- `shots/13-mention-menu-1440-light.png` - @ file panel (1440, light)
- `shots/13b-mention-search-1440-light.png` - @ search filtered (1440, light)
- `shots/14-skill-menu-1440-light.png` - $ with no skills (1440, light)
- `shots/20-running-0-1440-light.png` - turn just started, Thinking (1440, light)
- `shots/20-running-1-1440-light.png` - reading a file, plan row (1440, light)
- `shots/20-running-2-1440-light.png` - editing a file (1440, light)
- `shots/20-running-3-1440-light.png` - running npm (1440, light)
- `shots/20-running-4-1440-light.png` - answer streaming (1440, light)
- `shots/21-finished-1024-dark.png` - finished turn with markdown, code, table (1024, dark)
- `shots/21-finished-1024-light.png` - finished turn with markdown, code, table (1024, light)
- `shots/21-finished-1440-dark.png` - finished turn with markdown, code, table (1440, dark)
- `shots/21-finished-1440-light.png` - finished turn with markdown, code, table (1440, light)
- `shots/21-finished-390-dark.png` - finished turn with markdown, code, table (390, dark)
- `shots/21-finished-390-light.png` - finished turn with markdown, code, table (390, light)
- `shots/22-worked-expanded-1440-light.png` - work log opened (1440, light)
- `shots/22b-tools-expanded-1440-light.png` - tool group opened, Scroll to end pill (1440, light)
- `shots/23-running-1024-dark.png` - long running turn, Working group in sidebar (1024, dark)
- `shots/23-running-1024-light.png` - long running turn, Working group in sidebar (1024, light)
- `shots/23-running-1440-dark.png` - long running turn, Working group in sidebar (1440, dark)
- `shots/23-running-1440-light.png` - long running turn, Working group in sidebar (1440, light)
- `shots/23-running-390-dark.png` - long running turn, Working group in sidebar (390, dark)
- `shots/23-running-390-light.png` - long running turn, Working group in sidebar (390, light)
- `shots/30-diff-panel-1440-light.png` - diff panel, files collapsed (1440, light)
- `shots/31-diff-unified-1440-light.png` - stacked diff expanded (1440, light)
- `shots/32-diff-split-1440-light.png` - split diff (1440, light)
- `shots/33-diff-split-max-1440-dark.png` - maximized split diff (1440, dark)
- `shots/33-diff-split-max-1440-light.png` - maximized split diff (1440, light)
- `shots/34-diff-1024-dark.png` - diff panel at smaller sizes (1024, dark)
- `shots/34-diff-1024-light.png` - diff panel at smaller sizes (1024, light)
- `shots/34-diff-390-dark.png` - diff panel at smaller sizes (390, dark)
- `shots/34-diff-390-light.png` - diff panel at smaller sizes (390, light)
- `shots/40-add-surface-menu-1440-light.png` - right panel surface menu (1440, light)
- `shots/41-files-panel-1440-light.png` - file tree (1440, light)
- `shots/42-file-view-1440-light.png` - file viewer with tree (1440, light)
- `shots/43-pr-panel-1440-light.png` - disabled Pull request item with tooltip (1440, light)
- `shots/44-terminal-1024-dark.png` - terminal drawer with output (1024, dark)
- `shots/44-terminal-1024-light.png` - terminal drawer with output (1024, light)
- `shots/44-terminal-1440-dark.png` - terminal drawer with output (1440, dark)
- `shots/44-terminal-1440-light.png` - terminal drawer with output (1440, light)
- `shots/44-terminal-390-dark.png` - terminal drawer with output (390, dark)
- `shots/44-terminal-390-light.png` - terminal drawer with output (390, light)
- `shots/50-supervised-selected-1440-light.png` - new thread set to Supervised (1440, light)
- `shots/51-approval-1024-dark.png` - command approval card (1024, dark)
- `shots/51-approval-1024-light.png` - command approval card (1024, light)
- `shots/51-approval-1440-dark.png` - command approval card (1440, dark)
- `shots/51-approval-1440-light.png` - command approval card (1440, light)
- `shots/51-approval-390-dark.png` - command approval card (390, dark)
- `shots/51-approval-390-light.png` - command approval card (390, light)
- `shots/51b-approval-more-1440-light.png` - approval overflow menu (1440, light)
- `shots/52-after-1440-light.png` - turn finished in Supervised thread (1440, light)
- `shots/53-approved-done-1440-light.png` - after Approve (1440, light)
- `shots/54-typing-while-running-1440-light.png` - typing during a run, steer button (1440, light)
- `shots/55-queued-1440-light.png` - two queued messages (1440, light)
- `shots/56-stopped-queue-paused-1440-light.png` - stopped turn, paused queue (1440, light)
- `shots/56-stopped-queue-paused-390-light.png` - stopped turn, paused queue (390, light)
- `shots/60-error-1440-dark.png` - provider error, toast plus inline (1440, dark)
- `shots/60-error-1440-light.png` - provider error, toast plus inline (1440, light)
- `shots/60-error-390-dark.png` - provider error, toast plus inline (390, dark)
- `shots/60-error-390-light.png` - provider error, toast plus inline (390, light)
- `shots/70-palette-1024-dark.png` - command palette (1024, dark)
- `shots/70-palette-1024-light.png` - command palette (1024, light)
- `shots/70-palette-1440-dark.png` - command palette (1440, dark)
- `shots/70-palette-1440-light.png` - command palette (1440, light)
- `shots/70-palette-390-dark.png` - command palette (390, dark)
- `shots/70-palette-390-light.png` - command palette (390, light)
- `shots/70b-palette-search-1440-light.png` - palette thread and message search (1440, light)
- `shots/71-sidebar-row-hover-1440-light.png` - thread row hover card and actions (1440, light)
- `shots/72-thread-context-menu-1440-light.png` - thread context menu (1440, light)
- `shots/73-sidebar-collapsed-1440-light.png` - sidebar collapsed (1440, light)
- `shots/74-panel-wide-1440-light.png` - right panel widened, Open a surface (1440, light)
- `shots/80-settings-general-1440-light.png` - settings modal with star prompt (1440, light)
- `shots/81-settings-appearance-1440-light.png` - settings page: appearance (1440, light)
- `shots/81-settings-browser-1440-light.png` - settings page: browser (1440, light)
- `shots/81-settings-chat-1440-light.png` - settings page: chat (1440, light)
- `shots/81-settings-devices-1440-light.png` - settings page: devices (1440, light)
- `shots/81-settings-diffs-1440-light.png` - settings page: diffs (1440, light)
- `shots/81-settings-environments-1440-light.png` - settings page: environments (1440, light)
- `shots/81-settings-keybindings-1440-light.png` - settings page: keybindings (1440, light)
- `shots/81-settings-projects-1440-light.png` - settings page: projects (1440, light)
- `shots/81-settings-providers-1440-light.png` - settings page: providers (1440, light)
- `shots/81-settings-scheduled-1440-light.png` - settings page: scheduled (1440, light)
- `shots/81-settings-sharing-1440-light.png` - settings page: sharing (1440, light)
- `shots/81-settings-snapshots-1440-light.png` - settings page: snapshots (1440, light)
- `shots/81-settings-source-1440-light.png` - settings page: source (1440, light)
- `shots/81-settings-threads-1440-light.png` - settings page: threads (1440, light)
- `shots/81-settings-tools-1440-light.png` - settings page: tools (1440, light)
- `shots/81-settings-voice-1440-light.png` - settings page: voice (1440, light)
- `shots/81-settings-worktrees-1440-light.png` - settings page: worktrees (1440, light)
- `shots/82-settings-general-1024-dark.png` - settings General at each size (1024, dark)
- `shots/82-settings-general-1024-light.png` - settings General at each size (1024, light)
- `shots/82-settings-general-1440-dark.png` - settings General at each size (1440, dark)
- `shots/82-settings-general-1440-light.png` - settings General at each size (1440, light)
- `shots/82-settings-general-390-dark.png` - settings General at each size (390, dark)
- `shots/82-settings-general-390-light.png` - settings General at each size (390, light)
- `shots/90-pr-page-1440-dark.png` - pull requests empty page (1440, dark)
- `shots/90-pr-page-1440-light.png` - pull requests empty page (1440, light)
- `shots/90-pr-page-390-dark.png` - pull requests empty page (390, dark)
- `shots/90-pr-page-390-light.png` - pull requests empty page (390, light)
- `shots/91-issues-page-1440-light.png` - issues empty page (1440, light)
- `shots/92-usage-page-1440-light.png` - usage modal, limits empty (1440, light)
- `shots/94-composer-max-1440-light.png` - composer at max height (1440, light)
- `shots/95-mobile-sidebar-390-light.png` - phone sidebar sheet (390, light)
- `shots/96-offline-1440-light.png` - reconnecting strip (1440, light)
- `shots/96-offline-early-1440-light.png` - reconnecting strip, first seconds (1440, light)
- `shots/96-offline-w-390-dark.png` - reconnecting strip on phone (390, dark)
- `shots/96-offline-w-390-light.png` - reconnecting strip on phone (390, light)
- `shots/96b-offline-typing-1440-light.png` - typing while offline (1440, light)
