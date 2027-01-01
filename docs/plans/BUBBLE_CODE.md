# Bubble Code: the plan

Status: plan only, no product code. **Reviewed in two rounds by Codex (gpt-6.3-astra) and by independent Claude reviewers after that. The last Codex round was dropped at the owner's word, after the account's usage limit ran out. At the end of the last Claude round no P0 or P1 was open.** Written 2027-01-01 against `main` at `fe9b6988` (0.1.25). T3 Code facts come from its v0.1.18 source; the full study is in [T3_CODE_TEARDOWN.md](T3_CODE_TEARDOWN.md), and IDs such as `DIFF-34` point to rows in it.

## Summary

Bubble Code is the third part of Bubble, beside Chat and Market. It gives you **projects**, **coding sessions** inside them, and everything between "do this" and a merged pull request, on desktop, in the browser and on iPhone. Its first user is the owner, who will build Bubble with it every day.

It is modeled on T3 Code and aims to beat it in four ways. These are goals until the milestones prove them:

1. **Your laptop can sleep.** The hub keeps the queue, the conversation, the changes and the approval cards readable and answerable. In T3 Code the computer doing the work is also the server. (This holds when your hub runs somewhere that stays awake.)
2. **You always know who needs you.** With several agents running, noticing which one stopped is the slow part.
3. **You see what changed without hunting.** Every finished turn says "4 files +120 −31", and one click shows it.
4. **Safe by default.** Full access is never the default and is never hidden. An agent works in its own copy and reads only what the project needs.

What gets built, in order:

| Milestone | You can | Size |
|---|---|---|
| CODE-0 | Trust today's review and merge | M |
| CODE-1 | Run one real session in its own copy of the code, from any screen | XL |
| CODE-2 | Approve, steer, review and rewind. **The owner starts building Bubble in it** | XL |
| CODE-3 | Commit, open the pull request, merge, run project commands | L |
| CODE-4 | Do all of it from the iPhone | L |
| CODE-5 | Start from Chat, use Bubble Computers, watch PRs, build Bubble apps | L |
| CODE-6 | Teams in Code. Needs its own design first | open |

Where the owner's brief is answered: projects and sessions (D2 to D5), environments (a project's **place**: which computer, its setup, and what an agent may read there), coding features leaving Chat (D23), T3 Code's ideas flowing back into Chat (D24), building on today's Code view (What exists today), and a verdict for every T3 Code item (the appendix).

Terms used here:

| Word | Means |
|---|---|
| Project | One Git repo Bubble knows about |
| Place | That project on one computer: a folder you linked, or a clone Bubble made |
| Session | One piece of work by one agent, in its own copy and branch |
| Copy | The session's own isolated repository. It can't touch your repo or another session |
| Base and store | Bubble's own two repositories for the project. Copies borrow from the base. The store holds snapshots and commits waiting to be pushed, and agents can't read it |
| Fence | The sandbox around everything an agent or a project command runs |
| Run (or turn) | One message and the work that answers it |
| Ask | Something the agent needs from you: an approval, an answer, or a yes to a plan |
| Checkpoint | A hidden snapshot of the files after each turn |
| Harness | The AI app doing the work, such as Claude Code or Codex |

## What exists today

Bubble has a thin coding layer: a team task can get its own branch and worktree, a review panel shows changes, files and checks, and `#/code` is a terminal workspace. There is no project or coding-session object. Web paths below are under `apps/web/src/`.

| Piece | Where | Keep, change or replace | Why |
|---|---|---|---|
| Code view | `views/CodeView.tsx:68`, route `router.ts:183` | Keep as "Terminals"; new Code views beside it | D1. It stays as it is while `codeSessions` is off |
| Code keys | `views/CodeView.tsx:183-247` | Keep inside Terminals only | Several chords clash with browser or app keys; new Code uses the table under Keyboard |
| Task and tool-line model | `code/data.ts:30`, `:155`, `:217` | Keep; CODE-6 decides | Team task views use it; new Code reuses the plain-words tool lines |
| Agent pane and talk bar | `code/AgentPane.tsx:50`, `:121`, `:161` | Keep; CODE-6 decides | New Code uses the session column and shared composer |
| Review panel | `code/ReviewPanel.tsx:57`, `:42` | Keep; CODE-6 decides | Team review uses it. New Code builds Changes / Files / Run (D15), keeping J/K |
| New task sheet | `code/NewTaskSheet.tsx:39` | Keep; CODE-6 decides | Team tasks stay on the path hardened in CODE-0 |
| Shell workspace, split tree | `code/ShellWorkspace.tsx:55`, `code/layout.ts` | Keep | Terminals for agent computers stay (D19) |
| Terminal renderer | `components/TerminalPane.tsx:50` | Keep | Terminals and sign-in screens use it |
| Code's own palette | `code/Palette.tsx` | Keep in Terminals only | New Code adds rows to the one palette |
| App palette | `components/CommandPalette.tsx:137` | Change | Add sessions, projects, Code actions |
| Sidebar and place keys | `components/Rail.tsx:171`, `:246`; `sidebarWidth.ts:6` | Keep; Code supplies its own list | Mod+1..5 and Mod+\ are taken app-wide |
| Terminals tab under Computers | `components/Places.tsx:40` | Change target | Must open Terminals, not Code, when the flag is on |
| Composer | `views/ChannelView.tsx:2239` | Change: lift parts into `apps/web/src/work/` | Mentions, `/` commands, drafts, attachments, dictation, model chip |
| Scroll helpers | `chatScroll.ts` | Keep | Follow-latest rules are already pure functions |
| Approval card look | `components/AgentCards.tsx:66` | Change | Same look; adds Allow for session and words with Deny |
| Live run store | `store.ts:545`, `:663` | Replace for Code | Code reads typed session items with full history (D9) |
| Working list | `views/WorkingView.tsx`, `working.ts` | Change | Lists sessions beside chat runs (D3) |
| Team repo and base branch fields | `components/TeamInfo.tsx:425` | Keep; CODE-6 decides | Team tasks need them |
| Tasks page review | `views/TasksView.tsx:342` | Keep; CODE-6 decides | Must keep working after CODE-0 |
| Feature switch | `packages/core/src/features.ts:6` | Keep `code` for Terminals; `codeSessions` is a rollout switch shared with the Chat and Market plans, off by default | D1: presets and older workspaces turn feature keys on |
| Hub run path | `apps/hub/src/hub.ts:1745`, `:2019`, `:2408`, `:3221` | Keep for Chat; Code gets `apps/hub/src/code/` | D3 |
| Which repo a run gets | `apps/hub/src/hub.ts:2856` | Change | A session names its project and place |
| Session status service | `apps/hub/src/sessions.ts:100`, `api-sessions.ts:231` | Keep for Chat; feed Code sessions in | Status words, stop, resume, steer |
| Task merge and review routes | `apps/hub/src/api.ts:2638`, `:2668` | Change in CODE-0; CODE-6 decides | Brought up to the new standard in CODE-0; CODE-6 decides what comes after |
| Worktree and merge | `apps/node/src/git.ts:249`, `:294` | Change | Brought up to the new standard in CODE-0. Sessions use their own code |
| Diff, files, checks | `apps/node/src/review.ts:46`, `:77`, `:110` | Change | Brought up to the new standard in CODE-0. Sessions use their own code |
| Run execution and lanes | `apps/node/src/daemon.ts:1258`, `lanes.ts:7` | Change | Lanes key on the session (D12) |
| No shell on own computer | `apps/node/src/daemon.ts:547`, `apps/hub/src/terminals.ts:71` | Keep | D19 |
| Full access grant | `apps/node/src/full-access.ts` | Keep | D7: granted at the computer |
| Protocol | `packages/core/src/protocol.ts:18`, `:120`, `:183`, `:281`, `:363` | Change | Add tool call ids, `ask`, `answer`, session runs (D8, D9) |
| Adapters: permissions | `packages/adapters/src/claude-live.ts:272`, `codex.ts:576`, `acp.ts:237` | Change | Requests must reach the person and wait (D8) |
| Adapters: steer | `packages/adapters/src/codex-live.ts:317` | Keep; others report what they can | D13 |
| iPhone tabs | `apps/ios/Wisp/WispApp.swift:228` | Change | Add Code screens (D21) |
| iPhone tasks, sessions, approval card | `apps/ios/Wisp/TasksView.swift:11`, `AgentSessions.swift`, `MessageRow.swift:1223` | Keep; reuse the card look | Code screens are new |
| iPhone notification actions | `apps/ios/Wisp/Push.swift:51` | Change | Add Allow once and Deny |
| Desktop bridge | `apps/desktop/src/preload.cjs:12` | Change | Add folder picker, Open in editor, Open in Terminal |
| Desktop Go menu | `apps/desktop/src/main.cjs:1818` | Keep | Code stays Mod+5 |

## Target experience

For one person who builds software with agents every day (first: the owner, on Bubble), on their own computers, from desk or phone.

1. Your laptop can sleep. Queue, transcript, diffs and cards stay readable and answerable.
2. You always know who needs you.
3. You see what changed without hunting.
4. Safe by default.

"Send key" below means Enter, or Mod+Enter if the person chose that in Settings. Mod is Cmd on Mac, Ctrl elsewhere.

### First time

1. Code opens on an empty page: one button, **Add project**.
2. In the desktop app on the same computer: **Choose folder** opens the native picker. Choosing is the approval. Elsewhere: the dialog shows `bubble-ai code add <folder>` with **Copy** and says "Waiting for <computer>…". Or **Clone URL**: computer, URL, **Clone**.
3. The new-session composer opens with the project chosen. The agent chip offers an agent you created, or **New agent** (one click, D4).
4. Under the composer, one line: "Setup: npm ci". First time it reads "Check setup": the setup command, files to copy (found, none ticked), "The agent can read copied files and has network", **Save**.
5. The computer asks: "`npm ci` may run in this project, sandboxed." **Allow**. From elsewhere the line reads "Approve setup on <computer>" with **Skip setup**.
6. Type the job. Send key.

Aim against T3 Code: env files, ports and dependencies are offered before the first run (GIT-46, TERM-40); full access is never the silent default (COMP-106).

### Start a session

1. Mod+N (desktop app) or **New session**. Focus lands in the composer.
2. Chips: project, agent, model, access, base branch. A computer chip appears only when the project is on more than one.
3. Send key creates the session, its own copy of the code and the first run in one step. The message appears at once.
4. A setup card shows: Own copy, Local files, Install, Start agent. The message waits as queued. **Cancel** removes the new session and returns the draft.
5. Alt+Enter instead: starts it in the background and leaves a fresh composer with the same choices.

Aim against T3 Code: one default (its own copy), no workspace-mode choice (COMP-110); the hub holds the session even if the computer is briefly away (ARCH-27).

### Watch it work

1. Rows arrive: commands, reads, edits. Neighbouring calls group into one line.
2. The status line above the composer reads "Nova · Running npm test · 0:42 · Stop". It never scrolls away.
3. Click a row to open its output or diff. Output loads on open.
4. When the turn ends, work folds to "Worked for 4m 12s" above the answer, followed by "4 files +120 −31". Click it: Changes opens on Last turn.

Aim against T3 Code: one status line instead of three places (TIME-22, COMP-30); every finished turn says what changed (TIME-105).

### Steer or queue

1. While it works, type. The button reads **Steer** if the agent's app can take a message mid-turn, else **Queue**.
2. Send key does what the button says. Alt+Enter does the other. Bubble never stops a run to steer.
3. Queued messages are rows above the status line: edit, move, delete (Undo 5 s), **Send now**.
4. Alt+↑ at the start of the box edits the last queued one.
5. **Stop** holds the queue. The rows say "Paused" with **Resume**.

Aim against T3 Code: Enter never cuts a turn off (RUN-28); the queue is on the hub, so the phone can edit it (COMP-25, COMP-41).

### Answer an approval, a question, a plan

1. A card appears in the timeline and pinned above the composer. The row turns "Needs you".
2. Approval: **A** allow once, **S** allow this exact request for the session, **D** deny, with optional "Why not". No key works until 1.5 s after your last keystroke.
3. Typing does not deny. With a card open, the send button reads **Deny and send**.
4. Question: 1-9, or type and Send. Plan: **Implement** or **Keep planning**.
5. If the process has gone, the card stays: "The run ended. Your answer starts a new one."

Aim against T3 Code: cards outlive the process and the laptop (ARCH-19, TIME-34); nothing is denied by accident (COMP-115).

### Review changes and comment

1. Mod+D opens Changes. J/K moves between files, N/P between changes, V marks viewed and moves on.
2. Select lines, **C**, type, Mod+Enter.
3. Comments stack as chips in the composer and send together.

Aim against T3 Code: files open, whitespace shown, viewed ticks and next-change keys (DIFF-44, 45, 50, 51).

### Rewind

1. **Rewind** on one of your messages. A dialog lists what will change: **Chat and files**, **Chat only**, **Cancel**.
2. The message returns to the composer. The removed turns fold into "Rewound 3 turns · Show · Restore files" (7 days).

Aim against T3 Code: the dialog shows what will change and says what is not restored (TIME-86, DIFF-72).

### Commit, push, PR, merge

1. The header's Git button names the next step.
2. It opens a sheet fixed at that moment. **Commit, push & PR**; progress shows in the button.
3. "Created PR #12" opens it. Then "Checks running 2/7", "Fix checks", "Merge" (arms to "Confirm merge" for 3 s), **Done**.

Aim against T3 Code: shown whenever there is work to ship, pushes only what the sheet showed, and always links the PR (GIT-02, GIT-04, GIT-16).

### Several sessions at once

1. The **Needs you** strip tops the sidebar. The badge counts sessions waiting on you.
2. Mod+J jumps to the next one. Rows never move on activity.
3. Four run per computer by default. A fifth reads "Waiting for a slot". Notifications come once, never for the session you are looking at.

Aim against T3 Code: the badge counts open requests, not unread alerts (SHELL-151); a running session never jumps away from where you clicked (RUN-35).

### Laptop asleep, computer unreachable

1. Everything already sent to the hub opens as normal: transcript, diff summaries and capped patches, cards.
2. The status line reads "Can't reach <computer>". The row says "Offline", not "Failed".
3. Messages and answers queue: "Will send when <computer> is back". Stop is stored and applied then.
4. Live output, Files and uncaptured diffs say "Needs <computer>".
5. If the computer's Bubble service restarted, runs that had not finished read "Interrupted" with **Continue**.

Aim against T3 Code: there the server is the computer running the work (COMP-41, MOB-68). Bubble's hub can be somewhere else. A hub running on the sleeping laptop gives none of this; say so in setup docs.

### From the phone

1. Notification: "Nova needs you".
2. Tap, unlock: the card opens. **Allow once**, **Allow for session** or **Deny**.
3. Session: same timeline, queue, status line, composer. Changes: read, comment. Header: the Git step.
4. New session: project, agent, access, words, Send.

Aim against T3 Code: answer from a notification, with buttons on the lock screen if you turn them on (MOB-73); no vendor account for the app itself, though self-hosters need the push relay (D21, MOB-79).

### Finish and clean up

1. **Done** on the row or after merge. The next session that needs attention opens. "Done · Undo" shows 5 s.
2. **Snooze**: 1 hour, Tomorrow 9:00, Next week. It wakes early on needs you or failed.
3. **Delete**: **Undo** for 5 s, then 7 days in Recently deleted. It asks first about uncommitted work, "3 commits are only here" or "2 ignored files are only here".
4. After Done, a clean copy whose commits exist elsewhere goes to Recently deleted. Anything else is kept.

Aim against T3 Code: one put-away verb plus Delete, no Archive (SHELL-92); cleanup is on by default (GIT-51).

### Persona tasks (shared test, no coaching)

| Who | Task | Passes when |
|---|---|---|
| Has never used Git | Add a folder, ask for a text change, say what changed, finish | No terminal, no Git words needed, the change is named correctly |
| Builds now and then | Start a bug fix, close the laptop, answer the approval on the phone, open the PR later | The answer applies on wake; nothing is pushed that the sheet didn't show |
| Developer | Run three sessions, queue a follow-up, comment on a diff, merge one | Finds who needs them in under 5 s; no queued message is lost |
| Developer, something went wrong | Stop a run, rewind it, restore the files | Gets back what they had, without help |

## Screens

Common rules for every screen: a loading label appears after 400 ms and stays 400 ms; cached content stays visible while reconnecting ("Reconnecting…"); a session that is not yours reads "Not found"; guests do not see Code. A session opens from cache in under 50 ms (RUN-37). A step Bubble can't confirm reads "Not sure this finished" with **Check**, and is never repeated by itself. Anything sent more than 7 days late asks "This is from 3 Dec. Send it now?". Web and desktop keep only drafts and layout on disk, cleared on sign-out. After a restored backup nothing queued runs until **Start again**.

### Main desktop layout

```
+-------------------+---------------------------------+--------------------------+
| Chat  Code  Market| Login redirect  bubble/3f9a  42%| Changes  Files  Run    x |
| + New session     |                  [Commit & PR]  |--------------------------|
|                   |---------------------------------| All changes v   +120 -31 |
| Needs you      1  |          Fix the login redirect |--------------------------|
|  ? API limits     |  > Worked for 4m 12s            | v src/auth.ts    +40 -3  |
| bubble          + |  The redirect now keeps the     |    12   const to = ...   |
|  o Login redirect |  page you came from.            |    13 + if (!safe(to))   |
|  . Dark mode   2h |  4 files  +120 -31              | > test/auth.ts  +80 -28  |
|  > Done (12)      |---------------------------------|                          |
| site            + | 1 queued: Add a test    [Send]  |                          |
|  ! Deploy     Fail| Nova · Running npm test 0:42 Stop                          |
|                   | [ Message Nova              ]   |                          |
| Add project       | + Opus high  Edit files  Plan   [Steer]                    |
+-------------------+---------------------------------+--------------------------+
  Chat's width         text max 46rem                   540 (360 to 65%)
```

Below 980 px the right panel is full screen with **Back**. Below 768 px the sidebar is a sheet.

### Sidebar

- Top: the switch (only places that are on; absent when only Chat is), **New session**. Then the Needs you strip (hidden when empty), projects, **Add project**.
- Row, 32 px: status icon, title (one line, full text on hover), right slot with one word or time. Draft text shows a pen icon.
- Right slot: one word or time from the status table below, worst first.
- Read idle rows are dimmed. Needs you, Failed and Interrupted never dim.
- Hover or keyboard focus: **Done**. Session menu (right-click): Rename, Done, Snooze, Copy branch, Forget allowed commands, Share with team (CODE-5), Delete.
- Project header: name, **+**, menu with Project settings. Collapses. Done is collapsed at its foot, 10 rows then "Show more".
- States: "No projects" + Add project; project with "No sessions"; "Couldn't load sessions" + Retry.
- Sessions order: newest created first. Activity never reorders. A row moved by the app ignores clicks for 500 ms.
- Saved: width and collapsed or open sections per device; read state, snooze, done on the hub.

### Status words (used everywhere; first match wins)

| Status | Word | Icon | Notifies |
|---|---|---|---|
| `needs_you` | "Needs you"; "Paused" when you stopped it with messages waiting | `CircleHelp`; `CirclePause` | Yes; Paused does not |
| `failed` | "Failed" | `CircleX` | Yes |
| `interrupted` | "Interrupted" | `CircleAlert` | As failed |
| `review` | "Ready" | `CircleCheck` | Finished |
| `working` | time, "4m" | `CircleDashed`, still | |
| `offline` (unreachable with work running or queued) | "Offline" | `Unplug` | |
| `queued` | "Waiting" | `Clock` | |
| `idle` | age, "2h" | none | |

### New session

```
+----------------------------------------------------------+
|                                                          |
|      [ Describe the change                            ]  |
|      [                                                ]  |
|      bubble v  Nova v  Opus high v  Edit files v  Plan   |
|      from main v                                  [Send] |
|      Setup: npm ci                               Change  |
|                                                          |
+----------------------------------------------------------+
```

- Centred, 46rem. No headline.
- States: no project "Add a project first"; no agent **New agent**; no sign-in on that computer "Sign in to Claude Code on <computer>" + **Set up** (a key saved in Bubble is not used); computer off "<computer> is offline. It will start when it's back."; branch missing "Branch not found".
- Agents listed: ones you created. None: **New agent**. A read-only one is disabled in CODE-1 ("Nova can only read"). Connected apps are not available in a session.
- More states: "Less than 5 GB free on <computer>"; "Disk full on <computer>"; "Code storage 4.1 of 5 GB" from 80%; "Code storage is full" + **Show largest**; "Nova can't run at Edit files here: no sandbox for this app".
- Send disabled only for: no project, no agent, empty text, not your computer, a state above that blocks a run.
- Saved: draft per project on the device first, then on the hub; last agent, model, access, base branch per project on the hub. Full access is not carried to a new session.

### Session column

Header, 40 px: title (double-click renames), branch (click copies), context meter "42%" (amber from 80%; hover: tokens used of window; "—" when the app does not report it), Git button. Below: timeline, queue, status line, composer. In a Bubble app project (CODE-5) the header adds **Use as an app** (needs Market M1) and **Publish** (M4): your own clicks, never an agent's.

States: never run "Nothing yet"; loading older "Loading…" then "Load earlier" if it stalls; error "Couldn't load this session" + Retry; agent deleted "Nova was deleted" + **Pick another agent** (same app only); 200+ turns are virtualised; scrolled up shows a down-arrow button with a count.

### Timeline rows

| Row | Shows | States and copy |
|---|---|---|
| Your message | Right-aligned block, max 80%. Over 11 lines folds | "Show all"; "Sending…"; "Not sent" + Retry; mid-turn "Steered" or "Not read yet"; "May not have arrived" + **Send again**; "This is from 3 Dec. Send it now?" |
| Agent text | Full-width Markdown, no avatar | Streams; code blocks Copy and Wrap |
| Command | `$` command, `exit 1` only when not 0 | "Running npm test" / "Ran" / "Failed" / "Declined" / "Stopped"; body: "Loading output…", "No output", "Output kept on <computer>", "Output removed after 30 days", "Needs <computer>" |
| Read / search | Path or pattern | Grouped: "Read 3 files, ran 2 commands" |
| File edit | Path, +N −N, first 20 changed lines | "Open in Changes"; "Large file, not shown" |
| Web / tool | Tool and one-line subject | Detail on open |
| Image | Thumbnail, max 160 px | Stays visible when grouped |
| Sub-agent | Name, current step, time | Up to 3, then "Show N more" |
| Setup | Four stages with times | "Setup failed" + Show log, **Retry**, **Skip setup**, **Cancel** |
| Approval | Exact command or request | "Allowed once", "Allowed for session", "Denied", "Expired" |
| Question | Question and chosen answer | "No answer yet" |
| Plan | Card, folds after 20 lines | "Implement", "Keep planning", "Copy" |
| Turn fold | "Worked for 4m 12s" | Stopped turn stays open: "You stopped after 1m"; load error "Couldn't load. Retry" |
| Changes line | "4 files +120 −31" | "No snapshot" when capture failed |
| Error | Shown once, here, with Retry (RUN-31) | "Usage limit. Resets 3:00."; "Too much output. Stopped."; "Disk full on <computer>" |
| Interrupted | "Interrupted: <computer> restarted" | **Continue** |
| Git event | "Pushed abc1234", "PR #12 opened", "Merged" | Links open; "Not sure this finished" + **Check** |
| Divider | "Context compacted", "Rewound 3 turns", "Nova updated" | "Rewind finished after a restart" or "Rewind undone after a restart"; after 180 days Done: "Shortened to prompts, replies and summaries" |
| Notice | "Secret hidden", "Output cut", "Can't read <folder>" | The last links to Also readable |

Never grouped or folded away: errors, approvals, questions, plans, interrupted.

### Status line, composer, queue

- Status line, 32 px: agent name, current step (truncated), elapsed, **Stop**. States: "Setting up", "Thinking", "Waiting on 2 helpers", "Compacting", "Waiting for a slot", "Can't reach <computer>", "Stopping…" (button re-enables after 10 s; ignores clicks for 500 ms after swapping). Hidden when idle.
- Todo progress from the agent shows here as "2/5".
- Composer: 2 lines, grows to 40% of window height. Placeholder "Message Nova". Row: attach (+), model and effort, access, Plan, send.
- Access reads "Ask first", "Edit files" (default) or "Full access" (warning icon, always shown): the lowest of what the agent, session, Plan, computer and sandbox allow. Ask first is in the menu only where it is proven for that app and version on that computer. From CODE-2 a read-only agent is locked to Plan ("Plan only"). Other levels that can't be enforced are disabled with a short reason.
- Full is allowed at the computer, for this agent, in this project: "Allow Nova full access in bubble? It can read and change anything you can, including Bubble's data." Elsewhere: "Allow Full access on <computer>".
- Model and effort per session from CODE-1. Ask first, Plan and Steer from CODE-2.
- Send label: "Send", "Steer", "Queue", "Deny and send".
- Keeps words on any failure. Large paste (8 KB or more) becomes a file chip. Typing anywhere else focuses the box.
- Queue rows: one line each, more than 3 folds to "Show 5 queued". Row actions: Send now, edit, up, down, delete. Editing keeps your current draft. States: "Saving", "Paused" + Resume, "Will send when <computer> is back", "Queue is full (200)".
- Saved: draft on the device first, then on the hub; queue, model, effort, access, Plan on the hub.

### Approval, question and plan cards

- One card pinned above the composer at a time, "1 of 2" for more. Max height 40% of the window; the buttons never scroll away.
- Approval: title "Run command?", "Edit files?", "Use network?", "Use <tool>?"; exact text in mono (long commands show head and tail with "N characters hidden · Show"); folder; the agent's reason. Buttons **Allow once**, **Allow for session**, **Deny**.
- "Allow for session" states what it covers: "`npm test`, exactly as written, in this session".
- States: sending "Sending…"; answered elsewhere "Answered on iPhone"; offline "Will send when <computer> is back"; expired "The run ended. Your answer starts a new one."
- Question: header, up to 9 options, "Other" through the composer, **Answer**.
- Agent's role, instructions, app or skills changed without your approval: "Nova has changed. Use the new version?" **Use new**, **Keep old**. The run waits. Your own edits to the approved version just apply.
- Work nobody asked for, or set off by outside text: a card with **Start**. Nothing starts or wakes by itself.
- Watched PR failed: "Checks failed · **Fix**".

### Changes

```
+------------------------------------------------------+
| All changes v   vs main   +120 -31   [unified|split] |
| 4 files · 1 viewed                        Wrap  Tree |
|------------------------------------------------------|
| v src/auth.ts (new)                +40 -3  [ ] Viewed|
|    ... 8 unchanged lines                             |
|   12    12    const to = query.next;                 |
|         13 +  if (!safe(to)) return "/";             |
|        +----------------------------------------+    |
|        | Handle relative paths too              |    |
|        | Add comment  Mod+Enter          Cancel |    |
|        +----------------------------------------+    |
| > package-lock.json  generated     +900 -2  [ ]      |
+------------------------------------------------------+
```

- Sources: **All changes** (merge base to working tree, new files included), **Last turn**, **Uncommitted**. The picker is always labelled.
- Files open; generated, lock and very large files start closed with one word why. Tree shows when over 3 files and the panel is 640 px or wider.
- File menu: Copy path, Open in editor (same computer only).
- States: "No changes"; "No finished turns yet"; "No snapshot for this turn"; "Too large to show in full. Counts include everything." ; "Binary file"; images show before and after; "Couldn't load diff" + Retry; asleep: "Saved at 14:02 · <computer> is offline".
- Comments follow moved lines; if the quoted lines are gone the chip stays and says "Code changed".
- Saved: viewed marks on the hub per session; layout, wrap, whitespace, tree per device; unsent comments with the draft.

### Files

Tree with changed files marked A, M, D, R; search field; read-only viewer with line numbers; Markdown rendered by default. States: "Needs <computer>", "No matching files", "Binary file", "Showing the first 1 MB", "Outside the project". Mod+P searches by name. Editing is later.

### Run

- List of named commands: name, command in mono, **Run** or **Stop**, last exit. **Add command**.
- Output below, follows the end, keeps the log after exit with "Exited 1" + **Run again**.
- Approval is per exact command: "`npm test` may run in this project, sandboxed." Changed text asks again. Not yet: "Approve on <computer>".
- Sandboxed, like setup, checks and every level below Full: reads the session's copy, its temp and cache, the app's own sign-in, the programs it needs and Also readable; writes only in the session's own; has network. **Run without sandbox** asks at the computer every time: "Run `npm run deploy` without the sandbox? It can read and change anything you can." with "4 files changed since main" and the list. Never remembered. It runs in a clean checkout of that snapshot, not in the agent's copy. Such rows are marked "No sandbox". Docker and Compose need it.
- The session's port shows as "Port 4310". In the desktop app on that computer, **Open** opens `localhost` in the browser.
- **Open in editor**, **Open in Terminal**: desktop app, same computer only; otherwise absent. Both open a clean checkout: "Snapshot from 14:02" with **Refresh**. First time: "An agent wrote this code." "2 editor files left as they were" · **Include**. Refresh over your edits: "You changed 2 files here", **Keep** or **Open a new one**.
- Commands keep running while you are disconnected; **Stop** or ending the session ends them. States: "No commands", "Only the computer's owner can run commands", "6 commands already running on <computer>", "Needs <computer>". Windows computers are view only.

### Git button: every state

**Bring into my folder** (CODE-1) is offered whenever the session has commits your folder lacks, remote or not. In CODE-1 and 2 it is the header button, and the only one. From CODE-3 the table applies and it sits in the menu, or is the button when nothing else is left. "Added bubble/3f9a", later "Updated bubble/3f9a", or "Added bubble/3f9a-2" if yours moved or is checked out. Your files are not touched; uncommitted changes stay behind. Below, the first matching row wins; the chevron menu holds only actions that work now, plus "Copy branch". With uncommitted changes it says "3 files not committed" and offers **Ask agent to commit** or **Bring commits only**.

| State | Label | Enabled | Click |
|---|---|---|---|
| Nothing to commit, bring, push, open or merge | hidden | | |
| Action running | phase: "Committing…", "Pushing…", "Opening PR…" + time | Cancel | |
| Computer unreachable | last label | no, "Can't reach <computer>" | |
| Last step unconfirmed | "Check" | yes | "Not sure this finished"; looks at the branch and GitHub |
| Not the computer's owner | "View PR" or hidden | view only | Opens PR |
| Agent working | "View PR" if open, else "Commit" | view only; "Agent is working" | Opens PR. No commit, push, pull, merge or rewind |
| Copy on another branch | "Check branch" | yes | Names the branch; **Switch back** |
| Unresolved conflicts | "Resolve conflicts" | yes | Sends the task to the agent |
| PR merged | "Done" | yes | Puts the session away |
| PR closed | "View PR" | yes | Opens PR |
| Branch diverged from its remote | "Ask agent to rebase" | yes | Sends the task |
| Behind its remote, clean | "Pull" | yes | Fast-forward only |
| Changes, no remote | "Commit" | yes | Sheet |
| Commits, no remote | "Bring into my folder" | yes | As above |
| Changes, remote is not GitHub | "Commit & push" | yes | Sheet |
| Changes, no PR, `gh` ready | "Commit, push & PR" | yes | Sheet |
| Changes, no PR, no `gh` | "Commit & push" | yes | Sheet, then compare page |
| Changes, PR open | "Commit & push" | yes | Sheet |
| Commits not pushed, no PR, `gh` ready | "Push & open PR" | yes | Sheet |
| Commits not pushed, otherwise | "Push" | yes | Sheet |
| Pushed, no PR, `gh` ready | "Create PR" | yes | Sheet |
| Pushed, no PR, no `gh` | "Open compare page" | yes | Browser |
| PR open, conflicts with base | "Resolve conflicts" | yes | Sends the task |
| PR open, draft | "Mark ready" | yes | |
| PR open, check failed | "Fix checks" | yes | Sends failing checks to the agent, marked untrusted |
| PR open, checks running | "Checks running 3/7" | yes | Shows checks |
| PR open, review required or changes asked | "View PR" | yes | Opens PR |
| PR open, mergeable | "Merge" then "Confirm merge" | yes | Merges only if the head is still the one you saw |

Sheet: "7 files · +210 −14", ticks, "new" and "uncommitted" marks, "Changed by setup" (unticked); "3 commits will be pushed" with every commit listed, the agent's too; "to owner/repo · bubble/3f9a"; message, PR title and body. It commits and pushes exactly what it shows, never forced. Edits made meanwhile: "2 files changed since you opened this. They stay uncommitted." Text is drafted by the session's app with its smallest model; if that fails, the session title. Blocked: "Looks like a key in config.ts:12. Remove it to continue." (all outgoing commits are scanned). Failed: the reason in place, typed text kept, **Ask agent to fix**. Branch moved: "Branch changed. Nothing was done." After 15 minutes "This sheet expired", and on a moved remote "The remote moved", each with **Review again**. While running: **Cancel**.

### Add project

Dialog, 480 px. Tabs **Folder** and **Clone URL**, computer picker on top. Errors: "Not a Git repository", "Already added", "Not yours to link", "Use an https or ssh address without a password", "This repository's Git settings can't be used", "Couldn't sign in to github.com on <computer>", "<computer> is offline". A new host: "Approve github.com on <computer>". Over 5 GB: "5.2 GB. **Continue**?". Clone shows percent and **Cancel**, and continues if the dialog closes. The browser never takes a typed path. The same remote as a project of yours: "Add to bubble?" **Add**, **New project**.

### Project settings

Name; computers (folder shown, **Add computer**, **Remove**); base branch; setup command with "Approved" or "Approve on <computer>"; files to copy (none ticked at first; names only, contents never reach the hub); "10 ports per session, BUBBLE_PORT"; Run commands.

- **Also readable** (CODE-1): extra folders the sandbox may read, per computer. **Add folder** is allowed at that computer; **Remove**.

- **Storage**: copies and caches with sizes. **Recently deleted** (CODE-1): sessions and copies, size, "6 days left", **Restore**.
- **Advanced**: Add co-author line, Network in sandbox, Shell environment. The last two are enforced on the computer.
- **Remove project**: "Files on disk stay. Sessions are deleted and can be restored for 7 days." A computer that can't be reached: "Left on <computer>: <folder>".

**Leaving a workspace**: access stops at once. The dialog offers **Export** (transcripts and patches), then **Delete my Code data**; an owner can confirm it instead. Files on your computers stay. Rejoining restores nothing.

### Rewind dialog

Title "Rewind to before this message?". File list with counts. Lines: "Ignored files are not restored.", "Staged state is not kept.", "Commits stay.", and back to the start, "What setup did stays." Buttons **Chat and files**, **Chat only**, **Cancel**. States: running "Stop the agent first"; files button disabled "No snapshot", "Unresolved merge" or "Nested repository"; offline "Needs <computer>"; "Changed since you opened this" + **Review again**. If the app cannot rewind its own memory: "Nova restarts from here with a summary."

### Palette

The app palette, 560 px, opens instantly. In Code it lists: Needs you, recent sessions, projects, then New session, Add project, Open Changes, Open Files, Open Run, Commit or Open PR or Merge (whatever is next), Rewind, Rename, Done, Share with team (CODE-5: copies a fixed review snapshot onto a task; nothing else in the session is shared), Forget allowed commands, Open Terminals. Empty: "No matches". Terminals is today's view, unchanged, at `#/code/terminals` while the setting is on, also reached from Computers.

### iPhone

```
+------------------------------+
| <  Login redirect    [Merge] |
| bubble · bubble/3f9a    42%  |
|------------------------------|
|        Fix the login redirect|
| > Worked for 4m 12s          |
| The redirect now keeps ...   |
| 4 files  +120 -31            |
|------------------------------|
| Run command?                 |
|  npm run db:migrate          |
| [ Allow once               ] |
| [ Allow for session        ] |
| [ Deny                     ] |
|------------------------------|
| Nova · waiting for you  Stop |
| + Message Nova        [Queue]|
+------------------------------+
```

| Screen | Contents | States and actions |
|---|---|---|
| Sessions | Needs you, then projects; two-line rows (title; project · status) | Swipe: Done, Snooze. Pull to refresh. "No sessions" + New session. Offline: cached list, "Reconnecting…" |
| Session | Header with Git step; timeline; one docked card; status line; composer | Keyboard never covers card buttons. Cached first, "Load earlier". Unsent words queue on the phone when the hub is unreachable. "May not have arrived" + Send again |
| Changes | Source picker, file list, then one file; 13 px mono, native scrolling view | Long-press a line, tap the last, **Comment**. Viewed ticks. "Saved at 14:02" when offline. No editing |
| New session | Project, agent, access, base branch, words | Same states as web. No folder linking; Clone URL allowed to the computer's owner |
| Approval card | Full request, Allow once, Allow for session, Deny | Opens from a notification after unlock. "Already answered"; "Couldn't load the request" with no buttons. Cache and outbox are unreadable while locked and erased on sign-out |

The Code entry sits in the app's switch; where it goes in the tab bar is agreed with the Chat and Market plans.

### Notifications

| Event | Title | Actions |
|---|---|---|
| Needs you | "Nova needs you" | Tap: unlock, card opens |
| Failed | "Nova failed" | Tap opens |
| Interrupted | "Nova was interrupted" | Tap opens |
| Finished | "Nova finished" | Tap opens |

The relay carries ids and "An agent needs you" or "An agent stopped"; the phone fetches the name. Nothing about code or commands shows by default. Setting **Show requests on the lock screen**, off by default, adds the request with **Allow once** and **Deny**; acting still needs unlock. It sits with Chat's "Hide text on the lock screen", and hiding wins. One per event. Answering anywhere clears it everywhere. Chat's quiet hours apply. Web and desktop (CODE-2) notify only when you are not looking at that session; iPhone is CODE-4.

## Keyboard

| Keys | Does | When | Notes |
|---|---|---|---|
| Mod+K | Palette | Always | Existing app binding (`CommandPalette.tsx:143`). Code adds no second palette |
| Mod+N | New session | Code | Browsers keep Mod+N for a new window. Fallback: **N** when no field has focus. `CodeView.tsx:205` uses Mod+N only in Terminals |
| Send key | Send, steer or queue, as the button says | Composer | Follows the existing Enter or Mod+Enter preference; Shift+Enter is a new line |
| Alt+Enter | The other of steer and queue; new session: start in background | Composer | |
| Alt+↑ | Edit last queued message | Caret at start | |
| Esc | Close the top popup; with nothing open, twice within 600 ms stops | Session | Matches today's Code habit (`CodeView.tsx:239`). Composer keeps its own Esc for menus and reply |
| Mod+J | Next session that needs you | Code | Browser downloads on some systems; page can take it. Verify in Safari and Firefox |
| Mod+Alt+↑ / ↓ | Previous or next session | Code | Mod+Shift+[ ] is the browser's tab switch. Mod+1..9 is left to places |
| Mod+\ | Hide or show sidebar | Always | Existing (`Rail.tsx:246`) |
| Mod+D | Open or close Changes | Session | Browser bookmark, page can take it. `ShellWorkspace.tsx:238` keeps it for split in Terminals |
| Mod+P | Find file | Session | Overrides browser print in Code only |
| Mod+F | Find in session or diff, by focus | Session | Chat binds the same meaning (`ChannelView.tsx:375`) |
| Mod+Shift+G | Run the Git button | Session | Opens the sheet or arms Merge; never pushes unseen |
| J / K, N / P | Next or previous file, change | Changes, no field focused | J/K as today (`ReviewPanel.tsx:88`) |
| V, C | Mark viewed; comment on selected lines | Changes | Mod+Enter adds the comment |
| A / S / D | Allow once, for session, deny | Approval card focused | Card takes focus only when the composer is empty, after 1.5 s |
| 1-9 | Choose an answer | Question card, composer empty | |

Already taken, so avoided: Mod+U and Mod+Shift+T, S, C, L in the composer menu (`components/composer/plusMenu.ts`), Mod+[ ] (desktop Back and Forward, `main.cjs:1824`), Mod+Alt+. (desktop stop, `shortcuts.cjs:152`). No rebinding screen in v1.

## Motion and visual rules

### What moves

| What | How | Time, easing | Reduced motion |
|---|---|---|---|
| Session row status change | Icon and word cross-fade | 150 ms, `--ease-out` | Swaps |
| Turn fold when a turn ends | Work collapses, answer holds its place | 150 ms, `--ease-out` | Swaps |

### What is instant

Page and session switches, Chat/Code/Market switch, menus, context menus, popovers, tooltips (after their delay), dialogs, sheets, palette, panel open and close, panel tabs, diff source, sidebar collapse, project collapse, fold and row open by click, group expand, streaming text (no fade, no typewriter), new timeline rows, queue add, remove and reorder, card arrive and leave, status line text, elapsed timers, context meter, Git button label, progress phases, setup stages, follow-to-end while streaming, jump to file or change, viewed tick, comment box, drag drop, theme switch, notifications badge.

No spinners that spin forever on idle screens, no shimmer, no pulsing dots, no row slide, no scale on press in Code. Waiting is said in words. Shared buttons already fade hover colour over 120 ms (`tokens.css`, `.btn`, `.ibtn`). That is app-wide and left alone unless the Chat plan changes it. Code adds none of its own. Status words appear after 400 ms and stay at least 400 ms.

### Size and type

| Thing | Value |
|---|---|
| Body, rows, chat text | `--t-body`, `--t-row` (14 px; 15 px phones) |
| Labels and meta | `--t-label`, `--t-cap` (12 px). Nothing under 11 px |
| Code, diff, commands | 13 px, `--font-mono` (`index.css:301`) |
| UI font | `--font-sans` (`index.css:299`) |
| Controls | 28 px (`.btn-sm`); 44 px hit area on touch |
| Rows | 32 px; diff line 20 px |
| Corners | `--r-chip` (6 px) for rows, chips, buttons; `--r-button` (8 px) for cards; `--r-dialog` for dialogs. No pills, no `--r-bubble` in Code |
| Spacing | `--space-1` to `--space-8`; `--gutter` at edges |
| Shadows | `--shadow-float` for menus and dialogs; none on cards |
| Weights | 400, 500, 600 |

### Colour by role

Spacing, corners and type names are in `apps/web/src/tokens.css`. Colour names are in `apps/web/src/index.css:22-48` (light) and `:118` onward (dark). Code adds no hex values. Dark greys stay neutral; code views follow light and dark, including terminal-like blocks.

| Role | Token |
|---|---|
| Page, panel | `--app`, `--panel` |
| Cards, inputs, your message | `--raised` |
| Selected row, hover | `--selected`, `--hover` |
| Text, secondary, faint | `--ink`, `--muted`, `--faint` |
| Lines | `--line` |
| Primary button, focus | `--accent`, `--accent-ink`, `--ring` |
| Ready and added; failed and removed; needs you; working | `--ok`; `--bad`; `--warn`; `--info` |

### Diff colours

| Part | Light | Dark |
|---|---|---|
| Changed line | `color-mix(in srgb, var(--ok or --bad) 10%, var(--panel))` | same at 14% |
| Changed words | 24% | 30% |

Calculated from the current token values (not yet checked on screen): `--ink` on changed lines is at least 13:1 and on word highlights at least 8.9:1. `+N` / `−N` on `--panel` are 5.0 and 5.5:1 light, 9.3 and 5.5:1 dark. Rules that follow:

- Line numbers on changed rows use `--muted` (`--faint` falls just under 4.5:1); counts sit on `--panel`, not `--raised`.
- `--warn` is 3.6:1 on light: use it for icons, never for small text.
- Colour is never the only sign: `+` and `−` in the gutter, and screen readers hear "added" and "removed".
- Syntax colours must reach 4.5:1 on tinted rows (spike, with the diff library). A blue and orange option is later.

### Icons

Lucide line icons (already a dependency), 14 or 16 px, stroke 1.75. Status icons are in Status words. No letter tiles, filled status blobs, emoji or brand art. T3's trade dress is not copied; copied code keeps its notice in THIRD_PARTY.

### Accessibility

- Every action reachable by keyboard; visible 2 px focus ring (`--ring`); focus returns to what opened a dialog.
- Rows announce title, status and project; `aria-current` on the open one.
- A live region announces status changes and finished replies, never streaming text.
- Approval cards are a labelled group; the command is read before the buttons.
- Text size setting scales Code (rem sizes). All states have words, not colour alone.

## Architecture

Code is a new module on the hub and on the node. It reuses the harness drivers, lanes and live processes. It does not go through channels, messages or tasks.

```mermaid
flowchart LR
  subgraph Clients
    W["Web, desktop, iPhone"]
    D["Desktop native: folder picker, grants, approvals"]
  end
  subgraph Hub
    R["code/api.ts: REST and watch"]
    P[run-pass.ts]
    S["code/sessions.ts, lifecycle.ts"]
    G["code/ingest.ts, blobs.ts"]
    J["code/jobs.ts"]
    DB[(SQLite)]
  end
  subgraph Node["Node (the computer)"]
    H[code/host.ts]
    AC["code/access.ts"]
    F[["Session fence"]]
    ST[("Project store")]
    CP[("Session copy")]
  end
  A["Claude Code, Codex, ACP"]
  GH[("Person's folder, remote, gh")]
  W --> R --> S --> DB
  D --> H
  R --> P --> DB
  S --> J -- code_job --> H
  H -- events, blobs --> G --> DB
  G --> R
  H --> AC --> F --> A
  F --> CP
  H --> ST
  ST -. "objects, read only" .-> CP
  GH --> ST
  ST --> GH
```

### New modules

| File | Contents |
|---|---|
| `packages/core/src/code.ts` | Zod types: events, jobs, RPC ops, client events, REST bodies |
| `apps/hub/src/run-pass.ts` | Run passes, shared with Chat (BUBBLE_CHAT 4.0) |
| `apps/hub/src/code/api.ts`, `store.ts` | `/api/code/*`, `code_watch`, code SQL |
| `apps/hub/src/code/sessions.ts` | Session, run, ask, trust and agent-version transitions; attention |
| `apps/hub/src/code/ingest.ts`, `jobs.ts`, `blobs.ts`, `lifecycle.ts` | Events to items; durable jobs; chunked blobs and limits; deletion |
| `apps/node/src/code/access.ts`, `fence.ts` | `codeAccess()`; the read-allowlist fence |
| `apps/node/src/code/host.ts`, `journal.ts`, `redact.ts` | Jobs, RPC, lanes; journal and job phases; streaming scrub |
| `apps/node/src/code/projects.ts`, `clone.ts` | Linked folders, grants, approvals; cloning |
| `apps/node/src/code/git-env.ts`, `repo-store.ts`, `copy.ts` | Controlled Git; the project store; session copies |
| `apps/node/src/code/checkpoint.ts`, `rewind.ts`, `changes.ts`, `ship.ts`, `commands.ts` | Snapshots; rewind; diffs; candidates, push, PR; Run commands |
| `apps/node/src/harness-run.ts`, `capacity.ts` | The harness part of `execute`, shared; one machine budget for Chat and Code |
| `apps/node/src/builder-checkout.ts` | Dirty state and bundles wherever a builder works (CODE-0) |
| `apps/web/src/work/` | Work-log rows, queue rows and fold shared with Chat (D24) |

Tables go in the schema string in `apps/hub/src/db.ts:5-478`.

### Reused and left alone

| Existing | What happens |
|---|---|
| `execute` (`apps/node/src/daemon.ts:1258`) | Split after `codeAccess()` and its tests exist. Tools, live-or-once and the run loop move to `harness-run.ts`. Chat keeps its own access rules and folders. |
| `packages/adapters/src/write-lock.ts:106`, `:139`, `:203` | Its profile builders and launcher are the starting point. The Code fence is its own profile: deny by default, then list what may be read. |
| `Lanes` (`apps/node/src/lanes.ts:15`), `LiveSessions` (`live-sessions.ts:17`), `SilenceWatch` (`silence.ts:48`) | Second instances for code; an open ask counts as work going on |
| `GIT_SAFE` (`apps/node/src/git.ts:20`) | Base of `git-env.ts` |
| `prepareCheckout`, `mergeBranch`, `review.ts` (`git.ts:249`, `:294`, `review.ts:46`, `:110`) | Team tasks keep them, hardened in CODE-0 |
| `Redactor` (`apps/hub/src/redact.ts:33`) | Wrapped for streams |
| `collect` (`apps/hub/src/hub.ts:3490`) | Matches results by call id (CODE-0) |
| `buildRunParts`, chat `Sessions` | Not used; the Working list reads both kinds |
| Push (`apps/hub/src/apns.ts:148`, `push.ts:67`) | One case for `code_attention`, owner only, once per ask or run: web and desktop in CODE-2, phone in CODE-4 |

**Who decides what.** The hub decides who may see and act, run order and delivery, status, trust and agent version, what is stored and for how long, and which agent, model, effort and access are asked for. The node decides which folders are projects, the access a run really gets, whether a command's text is approved, which paths, refs and branches may be touched, and whether a destructive step's preconditions hold.

### Identity: sign-in, agent, pass

| Where the session runs | Harness sign-in |
|---|---|
| A person's own computer | The one already on that computer. Nothing from the hub: no model credential, connectors or renewal. Missing: "Sign in to Claude Code on <computer>". |
| A Bubble Computer (CODE-5) | Chat's model connection for that computer, for the run only. The computer is Bubble's own and walled off. |

**Each session has its own harness state folder** (settings, history, caches), made by the node (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`; `harness-config.ts:42`, `:53`). The person's own settings, hooks, tool servers, skills and programs for that app are readable only where needed and never writable. The node reads the sign-in outside the fence and hands the session a usable one, for one account, in a private file in that folder. Renewal happens outside the fence, one at a time per account, never by two copies. For Claude Code the renewal is done by the person's own `claude`, so Bubble never calls the provider with a plan credential. An app that cannot work this way is not offered below Full on that computer.

**Secrets travel privately.** Chat's C0 owns the rule, for every run Bubble starts, Code's included, and it ships before CODE-1. Code adds two things. Secret files belong to one process: the fence hides the folder that holds them, apart from that process's own. An app that takes a key only from its environment is given a key good for that process on that computer, and the node adds the real one on the way to the provider; an app that can do neither is not started on a computer that also runs Code.

**Which agents.** Only agents the session's owner created (`hub.ts:969`). Being able to change an agent's settings is not enough. The harness must be installed and signed in on the project's computer. Agents that usually run inside their own computer (`hub.ts:686`) are offered too (D29). A read-only agent cannot be picked in CODE-1 ("Nova can only read"); from CODE-2 it is locked to Plan.

**Agent version.** A session keeps a snapshot of what the agent contributes (name, look, role, instructions, skills, AI app). Its hash covers role, instructions, AI app and the **contents** of its skills; a new name or look never makes a run wait. `agents.approved_hash` (new) is the last hash the owner approved: set when the owner creates the agent, and advanced when the owner changes a hashed field starting from that hash, or presses Use new. When the current hash is neither the session's nor the approved one, the next run waits: "Nova has changed. Use the new version?" (Use new, Keep old, remembered for that hash). An approved change applies at the next run and is noted in the timeline. The node refuses a run whose profile does not match the hash it was given. Another agent can be picked only when the session's agent was deleted, and only with the same AI app. An agent from before this has none: the first time it is picked, Code shows its role, instructions and skills and asks "Use this version?".

**Run passes.** Code uses Chat's passes as BUBBLE_CHAT 4.0 and 5.1 define them: they live only in `run_passes`, with their own issue and check in `run-pass.ts`, so no other credential check accepts one. Code defines no table. It adds:

- Its route list: own identity, memory search and read, skill read, own session's attachments. Anything unlisted is refused. `BUBBLE_TOOLS=code` registers only those tools (`packages/mcp/src/server.ts:33`).
- The per-turn file holds the pass and the run id. The MCP server and SDK read **both** on every call (today the credential is read once at start, `packages/mcp/src/main.ts:23`). The process's environment and tool-server settings carry only that file's path. The file is already outside the live-process fingerprint (`claude-live.ts:30`, `:41`).
- A route reached with a code pass takes the run from the pass, never from the agent.
- `stage` is empty for code runs; `trigger` says who asked. One function makes code runs and requires person, payer, trigger and trust, plus the session's job when a Chat card led to it.
- Tests: every route with a code pass; no long-lived agent credential on a code run.

Memory and skills read are what **both** the agent and the owner may read.

### Access: `codeAccess()` and the fence

`codeAccess()` is new, fails closed, and is written and tested before `harness-run.ts` is split out. The result is the **lowest** of: the agent's own access setting, the session's access, Plan (no writes), this computer's Code grant, and what the fence and harness can enforce. Nothing raises it. If the level cannot be enforced, the run does not start and says why.

| Level | May write | Harness asks |
|---|---|---|
| `plan` | run temp and harness state | as its plan mode does |
| `ask` | session copy, cache, temp, harness state | before edits and commands |
| `edit` | same | no |
| `full` | no fence; Code's own grant for this agent, project and computer | no |

**The fence is an allowlist for reading.** It covers `plan`, `ask`, `edit`, setup, checks and Run commands.

| Readable | Everything else |
|---|---|
| The session's copy, temp and cache; the project's borrowed objects | The rest of the home folder, other people's data, other sessions |
| The session's own harness state folder, its sign-in included; the process's own secrets folder (Chat C0: one per process, pass replaced each turn, gone when it ends) | Bubble's data folder, project stores, other processes' secrets folders |
| Program folders a run needs: system, package managers, language versions | Keychain services; Apple events; opening other apps; starting services (launchd, systemd); every socket of another program, the SSH agent's and Docker's included |
| Folders the person added for this project at the computer ("Also readable") | |

- System folders stay readable. Network is open. No keychain services, for any app.
- Docker and Compose do not work inside the fence, because their socket controls the whole computer. They need **Run without sandbox**, asked every time; `COMPOSE_PROJECT_NAME` is set only for that case.
- Widening the list is a local yes per project.
- The harness's own sandbox is off inside the fence (on a Mac the two do not nest; spike). Claude Code runs with it off; Codex gets `sandboxPolicy: externalSandbox`. For the same reason a project whose own tests start a sandbox can't run those tests inside the fence on a Mac: they need **Run without sandbox**.
- The node gives each run its own Git config inside the run's temp folder, since the person's is not readable.
- Code runs on macOS, and on Linux with bubblewrap. Elsewhere it is not offered (D33); that device views sessions running elsewhere.
- **Ask first** appears in the menu only for a harness version that passed the probe on that computer: commands, edits, sub-processes and tools each asked. Otherwise there is Plan and Edit. Nothing weaker is called Ask first.
- A Full run can reach Bubble's data, approvals included, and the dialog says so.
- The test for `codeAccess()` probes what the live process can really read and write.

"Allow for session" is a grant on the node bound to session, agent hash, harness, account, access level, place and policy version. It ends when any of them changes, on rewind, and with **Forget allowed commands**.

### Git: store and copies

No linked worktrees. Each project on a computer has three places for Git data.

| Place | Holds | Who writes |
|---|---|---|
| The person's folder or the remote | Their work | Bubble only reads (fetch). The one exception is **Bring into my folder** |
| Project store: `repos/<project>/base.git` | Fetched base branches. Sessions borrow its objects | Node only. Readable inside the fence, never writable. Not pruned while sessions exist |
| Project store: `repos/<project>/store.git` | Snapshots, candidates, imported session heads. Borrows `base.git` | Node only. Not readable by any run |
| Session copy | Its own refs, index and config; objects borrowed from `base.git` (alternates) | The agent |

The store is two repositories because of a test: a copy that borrows from one shared store can list and read every other session's snapshot objects, though it sees none of their refs. With `base.git` apart, it can read neither.

Rules:

1. Snapshots and candidates are built by the node with `GIT_DIR` = `store.git` and the work tree = the copy, so nothing in the copy's config runs. That process is itself fenced to read only the copy and the store.
2. Anything that uses the copy's own `.git` runs inside that session's fence, including `upload-pack` when the node imports the agent's commits (`fetch.fsckObjects` on).
3. Every write into an existing copy is made by a fenced process. A Bubble commit or pull reaches it as a pack on a pipe.
4. Pushes go from `store.git` to the remote, as a fast-forward-only compare-and-swap.
5. **Bring into my folder** is offered whenever the session has commits the folder lacks, remote or not. The first time it makes one new branch. Later it fast-forwards that branch, only if Bubble made it, it has not moved and it is not checked out; otherwise a new numbered branch. Compare-and-swap; checked-out files are never touched. It is the main button before CODE-3, then sits in the menu. Uncommitted changes stay behind, and the app says so. A cloned project has no folder yet: the first press asks for one at the computer (an existing folder of the same repo, or a new one) and links it.
6. Before a copy is cleaned up or a session deleted, every commit on a branch, a stash, a detached HEAD or a rebase under way is checked against the base, the remote and the person's folder. Older commits that only the reflog knows (amended or dropped ones) are imported into `store.git` without asking. Ignored files that changed since setup, outside known dependency and build folders, count too. Delete then says "3 commits are only here" or "2 ignored files are only here" and asks. Those commits are imported into `store.git`, so Restore has them. A copy that is moved or kept is first made whole (`repack -a -d`, then the link to `base.git` removed and `fsck`), so it still opens when the base is gone. `base.git` and `store.git` are deleted last.

Measured on January 1, 2027 (Apple M-series laptop, warm cache, one run each, without a fence; LFS and submodules not tested):

| Step | Bubble repo (2,674 files) | Synthetic (50,000 files) |
|---|---|---|
| First fetch into `base.git` | 1.6 s | 15 s |
| New session copy with checkout | 0.6 s | 17.5 s |
| Copy's `.git` size | 0.4 MB | 4.3 MB |
| Snapshot: first, unchanged, 50 files edited | 0.5, 0.11, 0.20 s | 4.7, 0.27, 0.44 s |
| Import an agent commit with fsck | 0.14 s | 0.23 s |

A fenced Git command cost about 27 ms. Hostile config, hooks, filters and attributes in a copy ran nothing during snapshot, candidate, diff or import; a plain `git add` there did run them. Large repositories need a faster checkout (a clone of a warm one; spike).

### Commands, trust, capacity

- Setup, checks and Run commands run inside the fence, writing only copy, temp and cache. The approval at the computer is consent ("npm test may run in this project, fenced"), bound to place, exact text and policy version. It never vouches for the script. **Run without sandbox is never remembered.** Every such run, setup included, asks at the computer, with the exact text and the files changed since the base, scripts first. The yes is for that one start, lapses after 2 minutes and names one snapshot. The hub can ask for it and can never answer it. **It never runs in the session's copy.** It runs in a clean checkout of exactly that snapshot, made for that one start and removed when it ends, so neither a later edit, a planted ignored file nor your own edits can be in it.
- **Clean checkout.** A folder the node makes from `store.git`; no agent or its run can ever read or write it. Everything that leaves the fence uses one; the agent's copy is never opened there, because its Git settings, hooks and ignored files are the agent's. Made in this order:
  1. Files of the snapshot, with no `.git`. Files that make an editor or a shell run things (`.vscode`, `.idea`, `.zed`, `.envrc`, `.mise.toml`, dev-container files; a list kept in code) are taken from the base when the agent changed them, and the app says "2 editor files left as they were · Include".
  2. Dependencies, if needed: a fenced install that may write this folder only. If it can't work fenced, the same yes may cover an unfenced install; the card says so.
  3. Every process of the install is ended. The node checks that the snapshot's files are unchanged, applies step 1's list again to anything the install created, sets aside anything named `.git`, and only then makes the real one by itself.
  4. Ticked private files.
- **Two kinds.** `code/outside/<commandId>/`: one unsandboxed run, then gone. `code/checkouts/<session>/`: what **Open in Terminal** and **Open in editor** show, one per session, with its snapshot's time. **Refresh** is refused while it holds edits of yours: "You changed 2 files here", **Keep** or **Open a new one**. Rule 6 covers it too, your uncommitted edits included. **Open a new one** moves the old one to Recently deleted after that check. Sending your edits to the session is LATER.
- **Setup without the sandbox** works the same way: it runs in an `outside` folder, and the node then copies only the dependency and build folders named in the project's setup into the session's copy. Setup that must change other files has to work inside the fence.
- Dependencies are copy-on-write clones or a store the session cannot write. The cache is per session, cloned from a project seed that only `prepare` updates.
- **Command record.** Each command has a row: session, name, text digest, state, exit, output and times; the node keeps its process id and start time. Output streams like tool output, through its own journal and ack, and survives a reconnect. It ends by Stop or with the session; orphans are ended by process id and start time.
- **Nothing starts itself.** Work nobody asked for, or set off by outside text, never starts or wakes a session: it leaves a card, and Start or Fix is the person's click (Chat's rule). PR watching only marks the session "Needs you" with "Checks failed · Fix". Chat's **Pause all agents** stops agent-started sessions and PR watching, never a person's own session.
- **Trust.** Check output, PR comments, web tool results and marked notes make a run `outside`, and it sticks to the session. It is a label, not a wall: a page fetched by a shell command is not seen. It blocks agent-started sessions and memory writes.
- **Budget.** A person's own sends are never held. Agent-started sessions, auto titles and commit text use Chat's ledger (BUBBLE_CHAT 5.1, `work_kind` `code`): reserve, then `sent` when the job leaves the hub, then settle or correct. Without `sent`, a hub restart would let go of a reserve whose run is still going. Code pushes through Chat's one sender, so its quiet hours and mute apply.
- **Capacity** per computer, to be measured: 4 runs working, 6 kept-open harness processes, 6 commands and dev servers, across Chat and Code. A person's chat reply always gets a slot. After 15 minutes waiting on a person, when a slot is needed, the process is ended so its memory goes too; answering starts a follow-up run that queues.
- **Apps** (CODE-5). In a Bubble app project, **Use as an app** is the person's click on Market's route with their own sign-in. **Publish** saves the app as a file and opens the Market website, where the person signs in and sends it for review; nothing in Bubble publishes by itself. A code pass can do neither. A preview uses Market's `POST /api/apps/previews` (BUBBLE_MARKET 6.9): the owner's page asks and the hub fetches the app folder from the computer for that one request (`code_rpc` `app`), so it works after the run has ended. Preview and Use as an app need Market M1; Publish needs M4.
- **Rollout.** `codeSessions` is a rollout switch, off by default, in the module the Chat plan adds (`packages/core/src/rollout.ts`), not a `FeatureKey` (`packages/core/src/features.ts:69-75`). Each place in the Chat / Code / Market switch shows only if it is on; Code off changes nothing for Market.

**By milestone.** CODE-1: store and copies, fence, Also readable, `edit` and `full`, model and effort per session, base and turn snapshots recorded with no UI, Recently deleted with Restore. CODE-2: `ask`, Plan, steer, web and desktop notifications for Needs you, Failed, Interrupted and Finished.

## Data model

Additive, in the style of `apps/hub/src/db.ts`. Rollback relies on the general copy before an update that Chat's C0 adds. No table references `users`: `removeMember` deletes the user row (`store.ts:306`), and deletion here is explicit. Lists that will grow have no `CHECK`, because the upgrade step only adds columns; `core/code.ts` validates them. `agents` gains `approved_hash`. Passes, jobs and the ledger are Chat's tables.

```sql
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL, name TEXT NOT NULL, remote_url TEXT, default_base TEXT NOT NULL DEFAULT 'main',
  settings_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, archived_at TEXT
);
CREATE TABLE IF NOT EXISTS project_places (
  id TEXT PRIMARY KEY,                             -- made by the node
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  label TEXT NOT NULL, origin TEXT NOT NULL,      -- linked, cloned
  state TEXT NOT NULL,                             -- pending, ready, missing
  info_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, UNIQUE (project_id, node_id)
);
CREATE TABLE IF NOT EXISTS code_sessions (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  place_id TEXT REFERENCES project_places(id) ON DELETE SET NULL,
  agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL, job_id TEXT,
  agent_json TEXT NOT NULL, agent_hash TEXT NOT NULL, agent_declined_hash TEXT,
  harness TEXT NOT NULL, title TEXT NOT NULL, titled_by TEXT NOT NULL DEFAULT 'auto', model TEXT, effort TEXT,
  access TEXT NOT NULL, plan INTEGER NOT NULL DEFAULT 0,   -- ask, edit, full
  trust TEXT NOT NULL DEFAULT 'inside',            -- inside, outside
  started_by_agent TEXT, agent_may_send INTEGER NOT NULL DEFAULT 0,
  base_branch TEXT NOT NULL, base_sha TEXT, branch TEXT, head_sha TEXT, port_base INTEGER,
  brought_branch TEXT, brought_sha TEXT,
  state TEXT NOT NULL,                             -- preparing, ready, setup_failed, copy_gone, removing
  setup_step TEXT, setup_error TEXT, queue_held INTEGER NOT NULL DEFAULT 0,
  attention TEXT NOT NULL DEFAULT 'idle',          -- see Status words
  summary_json TEXT NOT NULL DEFAULT '{}', viewed_json TEXT NOT NULL DEFAULT '{}', next_ord INTEGER NOT NULL DEFAULT 1,
  compacted_at TEXT, seen_at TEXT, snoozed_until TEXT, done_at TEXT, deleted_at TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS code_sessions_owner ON code_sessions(owner_id, deleted_at, done_at);
CREATE INDEX IF NOT EXISTS code_sessions_project ON code_sessions(project_id, created_at);
CREATE TABLE IF NOT EXISTS code_runs (             -- a queued prompt is a run that hasn't started
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES code_sessions(id) ON DELETE CASCADE,
  position REAL NOT NULL, kind TEXT NOT NULL, by_agent TEXT,   -- prompt, followup
  trigger TEXT NOT NULL DEFAULT 'person', trust TEXT NOT NULL DEFAULT 'inside',   -- Chat's words
  status TEXT NOT NULL,                            -- see Run
  prompt_json TEXT NOT NULL, options_json TEXT NOT NULL DEFAULT '{}', node_seq INTEGER NOT NULL DEFAULT 0,
  boot_id TEXT, stop_requested_at TEXT, error TEXT, reason TEXT, usage_json TEXT,
  created_at TEXT NOT NULL, started_at TEXT, finished_at TEXT, notified_at TEXT
);
CREATE INDEX IF NOT EXISTS code_runs_session ON code_runs(session_id, status, position);
CREATE UNIQUE INDEX IF NOT EXISTS code_runs_one_active ON code_runs(session_id)
  WHERE status IN ('starting','running','finishing');
CREATE TABLE IF NOT EXISTS code_items (
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES code_sessions(id) ON DELETE CASCADE,
  run_id TEXT REFERENCES code_runs(id) ON DELETE CASCADE, ord INTEGER NOT NULL,   -- empty for setup, git, divider
  kind TEXT NOT NULL,  -- user, text, thinking, tool, file_change, plan, ask, notice, checkpoint, error, setup, git, divider
  status TEXT NOT NULL DEFAULT 'done', data_json TEXT NOT NULL, blob_id TEXT,
  started_at TEXT NOT NULL, ended_at TEXT, updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS code_items_order ON code_items(session_id, ord);
CREATE TABLE IF NOT EXISTS code_blobs (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL, session_id TEXT REFERENCES code_sessions(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,   -- output, turn_patch, total_patch, candidate_diff, attachment
  sha256 TEXT NOT NULL, name TEXT, mime TEXT, bytes INTEGER NOT NULL, received INTEGER NOT NULL DEFAULT 0,
  data BLOB NOT NULL, created_at TEXT NOT NULL, UNIQUE (owner_id, session_id, kind, sha256)
);
CREATE INDEX IF NOT EXISTS code_blobs_age ON code_blobs(owner_id, created_at);
CREATE TABLE IF NOT EXISTS code_asks (
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES code_sessions(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL REFERENCES code_runs(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,   -- command, edit, tool, question, plan, setup
  request_json TEXT NOT NULL,
  status TEXT NOT NULL,                            -- see Ask
  decision TEXT, words TEXT, answers_json TEXT,
  decided_by TEXT, decided_at TEXT, created_at TEXT NOT NULL, notified_at TEXT
);
CREATE INDEX IF NOT EXISTS code_asks_open ON code_asks(session_id, status);
CREATE TABLE IF NOT EXISTS code_checkpoints (      -- n counts up; kind: base, setup, turn, before_rewind
  session_id TEXT NOT NULL REFERENCES code_sessions(id) ON DELETE CASCADE, n INTEGER NOT NULL, kind TEXT NOT NULL, run_id TEXT,
  state TEXT NOT NULL, why TEXT, commit_sha TEXT, tree_sha TEXT,   -- state: ok, none
  files_json TEXT NOT NULL DEFAULT '[]', turn_patch_blob TEXT, total_patch_blob TEXT,
  truncated INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, PRIMARY KEY (session_id, n)
);
CREATE TABLE IF NOT EXISTS code_candidates (       -- what a person confirms; lives 15 minutes
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES code_sessions(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, parent_sha TEXT NOT NULL, tree_sha TEXT NOT NULL,
  head_sha TEXT, branch TEXT NOT NULL, remote_url TEXT, remote_head TEXT, outgoing_json TEXT NOT NULL,
  files_json TEXT NOT NULL, diff_blob TEXT, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, used_at TEXT
);
CREATE TABLE IF NOT EXISTS code_commands (
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES code_sessions(id) ON DELETE CASCADE,
  node_id TEXT NOT NULL, name TEXT NOT NULL, digest TEXT NOT NULL,
  state TEXT NOT NULL,   -- starting, running, exited, stopped, failed, uncertain
  exit_code INTEGER, output_blob TEXT, node_seq INTEGER NOT NULL DEFAULT 0, started_at TEXT NOT NULL, ended_at TEXT
);
CREATE TABLE IF NOT EXISTS code_jobs (             -- no session key: a job can outlive its session
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE, session_id TEXT, run_id TEXT,
  kind TEXT NOT NULL, lane TEXT NOT NULL, payload_json TEXT NOT NULL,   -- lane: control, session, work
  status TEXT NOT NULL,  -- waiting, sent, accepted, started, done, failed, uncertain, cancelled
  attempts INTEGER NOT NULL DEFAULT 0, result_json TEXT, error TEXT,
  expires_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS code_jobs_due ON code_jobs(node_id, status, created_at);
CREATE TABLE IF NOT EXISTS code_cleanups (         -- no foreign keys: must survive what it cleans up
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, what TEXT NOT NULL,   -- session, person, computer
  node_id TEXT, token_hash TEXT, user_id TEXT, session_id TEXT,
  confirmed_at TEXT, created_at TEXT NOT NULL, done_at TEXT
);
CREATE TABLE IF NOT EXISTS task_reviews (          -- CODE-0: what a merge is checked against
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, repo TEXT NOT NULL, node_id TEXT NOT NULL,
  branch TEXT NOT NULL, head_sha TEXT NOT NULL, base_branch TEXT NOT NULL, base_sha TEXT NOT NULL,
  reviewer_kind TEXT NOT NULL, reviewer_id TEXT NOT NULL,
  verdict TEXT NOT NULL, voided_at TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS code_changes (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id TEXT NOT NULL, owner_id TEXT NOT NULL,
  session_id TEXT, kind TEXT NOT NULL, entity_id TEXT NOT NULL, at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS code_changes_owner ON code_changes(owner_id, seq);
CREATE TABLE IF NOT EXISTS code_drafts (
  workspace_id TEXT NOT NULL, user_id TEXT NOT NULL, key TEXT NOT NULL,   -- session id, or new:<projectId>
  text TEXT NOT NULL DEFAULT '', comments_json TEXT NOT NULL DEFAULT '[]', updated_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, user_id, key)
);
CREATE TABLE IF NOT EXISTS code_pull_requests (
  session_id TEXT NOT NULL REFERENCES code_sessions(id) ON DELETE CASCADE, number INTEGER NOT NULL,
  url TEXT NOT NULL, state TEXT NOT NULL, head_sha TEXT,   -- open, merged, closed
  checks_json TEXT NOT NULL DEFAULT '[]', mergeable TEXT, updated_at TEXT NOT NULL, PRIMARY KEY (session_id, number)
);
CREATE TABLE IF NOT EXISTS code_receipts (
  workspace_id TEXT NOT NULL, user_id TEXT NOT NULL, command_id TEXT NOT NULL, route TEXT NOT NULL,
  body_hash TEXT NOT NULL, status INTEGER NOT NULL, response_json TEXT NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, command_id)
);
```

A queued prompt is a run with status `queued`: one id through edit, reorder, send and retry.

### Retention, limits, deletion

Full outputs and patches are kept 30 days (the newest patch of an unfinished session stays); change log, receipts and finished jobs 7 days; unsent drafts 30 days. Done sessions older than 180 days are compacted to prompts, replies and summaries.

Each person has 5 GB on the hub by default, with a warning at 80%. Under pressure, in order: old output, patches of Done sessions, attachments of Done sessions, compaction of Done sessions. With nothing left, new runs stop with "Code storage is full" and a list of the largest sessions. A session queues at most 200 messages. On a computer, new sessions are refused under 5 GB free; settings shows copies, stores and caches with sizes. A full disk stops new runs; writes are transactions or temp-and-rename.

**Recently deleted** is the one list for deleted sessions and their copies. Delete shows Undo for 5 s; the session then stays there 7 days. Nothing else deletes outright.

| Event | Access | Hub data | On the computer |
|---|---|---|---|
| Delete a session | At once | Removed after 7 days | Copy moves to the deleted folder for 7 days, known dependency folders dropped; its refs go with it |
| Leave or be removed from a workspace | Stops at once; runs stopped, passes ended | Kept, unreadable, until the person or an owner confirms; then deleted. Leaving offers an export of transcripts and patches first | Their files stay theirs; Bubble removes its own records. Rejoining restores nothing |
| Remove a computer | At once | Places removed; sessions stay readable | Told it was removed (`api.ts:2274`, `daemon.ts:891`), now or on return: Code data moves to the deleted folder. The 7 days start only after the check for work found nowhere else; if there is any, the copy stays until someone at that computer deletes it. If it never returns, the UI names the folder |
| Delete a user | At once | As leaving, without the wait | Same |

Cleanup orders are `code_cleanups` rows. Code data is not part of chat search, memory or chat export.

### Only on the node

```text
<data folder>/code/     (never readable by a run)
  places.json           {places:[{id, projectId, path, label, remote, linkedVia}]}
  approvals.json        {<placeId>:{setup, commands, copyFiles, readable, toolServers, full, askPassed}}
  sessions/<id>/        session.json {placeId, branch, portBase, harness, nativeSessionId, agentHash, grants},
                        journal/<runId>.ndjson, rewinds/<previewId>/ {manifest, files}
  jobs.ndjson           {jobId, phase, before, after}; commands {id, pid, startTime}
<Code folder>/          (beside the data folder)
  repos/<projectId>/{base.git, store.git}
  sessions/<id>/{copy, cache, tmp, state}
  run-secrets/<processId>/  checkouts/<sessionId>/  outside/<commandId>/  deleted/<id>/
```

**Devices** keep little: web and desktop only drafts and layout, cleared on sign-out; iPhone its cache and outbox, with complete file protection, one folder per workspace and person, erased on sign-out or removal.

**Linking a folder** starts at the computer (`bubble-ai code add` or the desktop picker). The node makes the place with a proposed project, and `code_sync` carries it. The hub creates the project for that computer's owner or, where one has the same remote, offers to join; the answer goes back by `code_rpc`.

## Protocol between hub and node

### Events

`AgentEvent` (`protocol.ts:18`) grows by optional fields and new variants. Chat's `run_event` path sends only today's variants.

```ts
{ type: "tool_call",   name, input, id?, kind?: "command"|"edit"|"read"|"search"|"web"|"mcp"|"agent"|"other", parentId? }
{ type: "tool_result", name, output, id?, status?: "ok"|"failed"|"declined"|"stopped", exitCode?, full?: { sha256, bytes } }
{ type: "thinking",    id, text }
{ type: "file_change", id?, files: [{ path, change: "add"|"modify"|"delete"|"rename", from?, add?, del? }] }
{ type: "plan",        items: [{ text, state: "pending"|"active"|"done" }], document? }
{ type: "ask",         askId, kind: "command"|"edit"|"tool"|"question"|"plan"|"setup", title, toolId?,
                       command?, cwd?, files?, diff?, questions?, choices: ("once"|"session"|"deny")[] }
```

Code-only journal events: `user {steerId?}`, `setup {step, state, tail?}`, `turn_end {outcome, error?, reason?}`, `checkpoint {n, state, why?, sha?, tree?, files?, turnPatch?, totalPatch?}`, `ask_closed {askId, why}`, `history_lost {why}`, `output {text}` (commands). The node stamps `at` on each line; text is coalesced to one event per 100 ms.

### Messages

| Direction | Message | Fields |
|---|---|---|
| hub to node | `code_job` | `job {id, kind, lane, sessionId, runId?, payload}`, `pass?` (runs; never stored in the row) |
| hub to node | `code_ack` | `runId` or `commandId`, `seq` |
| hub to node | `code_rpc` | `requestId, op: "branches"|"tree"|"file"|"diff"|"status"|"pr"|"sizes"|"candidate"|"preview"|"job"|"project"|"app", args` |
| node to hub | `code_sync` | `bootId, places[], runs:[{runId, state, lastSeq}], commands[], jobs:[{jobId, phase}]`; after `hello` and when links change |
| node to hub | `code_events` | `runId` or `commandId`, `events:[{s, at, e}]` |
| node to hub | `code_job_state` | `jobId, phase: "accepted"|"started"|"done"|"failed"|"uncertain", result?, error?` |
| node to hub | `result` (exists) | answers `code_rpc` |

Blobs travel apart, over HTTP with the computer's own code: `POST /api/node/code/blobs/:sha256?offset=`, 256 KB chunks, resumable, hash checked, own sessions only, complete before an event names them.

`DeviceCapabilities` (`packages/core/src/computers.ts:76`) gains `code: {protocol: 1, fence: "mac"|"bwrap"|null, harnesses: {<id>: {ask, steer, questions, plan, resume}}}`, where `ask` is the probe's result for the installed version. A node without `code` gets no code messages: "Update Bubble AI on <computer>".

Limits: event 64 KB (tool output inline 32 KB), batch 1 MB, patch or output blob 1 MB (larger stays on the computer and says so), prompt 100 KB, 20 attachments of 10 MB. A journal drops outputs after 50 MB; at 100 MB the run is stopped with "Too much output". At most 500 events are unacked.

### Redaction

Known values are the copied env values (node) and Vault values (hub; the node does not hold them). No timer: text is held only while its tail could still become a known value. For key shapes the unfinished word is held; a word over 4 KB is masked. Everything is flushed when the item ends.

| Path | Known values | Key shapes |
|---|---|---|
| Journal, live text, events, items, errors | Masked before writing or sending, and again at the hub | Best effort |
| Output and patch blobs shown to people | Masked in the shown copy; commit uses the real content | Best effort; the commit secret scan blocks obvious keys |
| Job payloads, summaries, titles, PR text | Masked at the hub | Best effort |
| Drafts | Vault values masked at the hub | Not changed: the person's own typing |
| Push | Nothing from content is sent | |

Bubble never sends a private file itself (an app preview excludes them too). Private files are those ticked for copying (nothing is ticked by default) and untracked or ignored `.env*` files, except `*.example`: diffs show the name only, the file view shows key names, snapshots leave them out, copied ones are never committed and others are unticked and scanned. **The agent can read what was copied, and it has network. If it copies the contents elsewhere, hiding is best effort.**

Journals are owner-only files, deleted once acked; with the hub gone they last the run plus at most 24 hours. They are not encrypted: the harness keeps its own plain history of the same session there.

### Jobs and recovery

Rows are written with the state change that needs them; offline they stay `waiting`. The node records a job's phase before and after each side effect. `control` jobs (`stop`, `answer`, `steer`, `command_stop`) run at once. `session` jobs (`prepare`, `run`, every Git step, `remove`, `restore`) go one at a time per session. `work` jobs (`clone`, `command`, `cleanup`) run beside them. Git steps are refused while a run is active, and expire undelivered after 10 minutes. Only delivery is retried; a started side effect is never repeated by itself.

**One order of truth: a final record in the node's journal, then the live process, then the hub.**

| What | Test, in that order | Result |
|---|---|---|
| Run | journal has `turn_end` | that outcome, whatever the boot id; no checkpoint in the journal means "No snapshot" |
| | process alive | `running` |
| | neither, or the journal is gone | `interrupted`, never re-run |
| `prepare` | setup-finished mark; setup begun and unfinished | done; `uncertain` |
| `answer`, `steer` | node wrote the id before handing it over; harness confirmed | done; else `uncertain` |
| `commit`, `pull`, `switch_branch`, `bring` | the ref is at the target, or still where it was | done, `failed`; else `uncertain` |
| `push` | `git ls-remote` shows the sha, or the old one | done, `failed`; else `uncertain` |
| `pr`, `pr_ready`, `merge` | `gh pr view` | done; else `uncertain` |
| `rewind` | the manifest | finished or rolled back, and says which |
| `clone`, `remove`, `restore`, `cleanup` | folders on disk; a half clone goes to the deleted folder | done or `failed` |
| `command` | exit record, then process | `exited`, `running`; else `uncertain` |

`uncertain` shows "Not sure this finished. Check". A steer that failed to arrive becomes a queued run; an uncertain one shows once as "May not have arrived" with Send again, and is never queued by itself.

### Per harness

Every harness below Full runs inside the fence. `RunInput` (`packages/adapters/src/types.ts:36`) gains `ask()` and `fenced`, both inactive for chat.

| Need | Claude Code | Codex (app-server only) | ACP |
|---|---|---|---|
| Inside the fence | Own sandbox off; allows all at `edit`, `manual` at `ask` | `externalSandbox`; approval `never` at `edit` | Same profile |
| Start, resume | `ClaudeLiveSession.start` (`claude-live.ts:156`), `--resume` | `thread/start`, `thread/resume` (`codex-live.ts:173`) | `session/new`; `session/load` if advertised (`acp.ts:452`) |
| Steer (CODE-2) | Spike: second user line mid-turn | `turn/steer` (`codex-live.ts:317`) | None: queue |
| Interrupt | control `interrupt` (`claude-live.ts:216`) | `turn/interrupt` (`codex-live.ts:291`) | `session/cancel` (`acp.ts:563`) |
| Ask | `can_use_tool` (`claude-live.ts:272`). Spike: flags | `item/*/requestApproval`; `accept` or `decline`, never `acceptForSession` (today `never`, `codex-live.ts:170`) | `session/request_permission` (`acp.ts:556`); once answers only |
| Questions, plan | `AskUserQuestion`; `--permission-mode plan`. Spikes | `requestUserInput`; fence is read-only plus a plan instruction. Spikes | Own plan mode if listed |
| Usage | `claudeUsage` (`claude-code.ts:376`) | `thread/tokenUsage/updated` (`codex.ts:662`) | `acpUsage` |

The tool servers (MCP) in the person's app settings are off in a session; from CODE-3 a project can turn each on with a yes at that computer naming it, and one added later stays off. Below Full, a project's own harness settings that run things are still skipped (`project-settings.ts:51`), and at `ask` its allow rules too. "Allow for session" is answered by the node one time each. Each session's state folder and sign-in file are as above. Code runs need a live process: no one-shot fallback.

## APIs

All under `/api/code`. **P** = owner of the session or project, signed in, not a guest, who owns the computer touched. Everyone else gets 404, workspace owners included. Agent credentials get 403 until CODE-5. **Every mutation carries `commandId` and `at`** (when it was made): a repeat returns the stored answer; the same id with another body is 409; one older than 7 days is refused with "This is from <date>. Send it now?". Errors: 400, 401, 404, 409 (body says what is true now), 422 (which rule), 503 (computer unreachable).

| Method and path | Body | Result, notable errors |
|---|---|---|
| GET `/projects`, `/places/:id/branches` | | lists |
| POST `/projects`, `/projects/:id/places` | `name?, nodeId, cloneUrl?` | `clone` job; 422 URL not allowed |
| PATCH, DELETE `/projects/:id` | settings | changed commands read "Approve on <computer>"; 409 unpushed work |
| POST `/places/:id/join`; DELETE `/places/:id` | `projectId` | join by remote; remove a computer from a project. 409 commits only here |
| GET `/sessions`, `/sessions/:id`, `.../items?before=`, `.../items/:item/output` | | snapshot has `{generation, seq}`; 410 output gone |
| POST `/sessions` | `projectId, placeId, agentId, prompt, model?, effort?, access, plan, base, files?, jobId?` | session and queued run; 422 agent not allowed or not signed in |
| PATCH `/sessions/:id` | `title?, model?, effort?, access?, plan?, agentId?, done?, snoozedUntil?, viewed?` | `agentId` only when the agent was deleted; 422 no Full grant |
| POST `.../agent` | `use: "new"|"old", hash` | 409 changed again |
| DELETE `/sessions/:id` | `confirmUncommitted?, confirmOnlyHere?` | 409 uncommitted work, or commits only here. Computer unreachable: hidden at once, "Will be checked when <computer> is back", and the 7 days start after that check |
| GET `/deleted`; POST `/deleted/:id/restore` | | Recently deleted |
| GET `/sessions/:id/find?q=` | | matches in the whole session |
| POST `/export`, `/my-data/delete`; POST `/departures/:userId/confirm` | `confirm?` | my transcripts and patches; delete my Code data; a workspace owner confirms a departure |
| POST `.../setup/retry`, `/setup/skip`, `/setup/cancel` | | cancel removes a session that never ran and returns the draft; an older one goes back to `copy_gone` |
| POST `.../runs` | `prompt, files?, intent: "queue"|"steer"` | run or steer job; 409 queue full |
| PATCH, DELETE `/runs/:id`; POST `/runs/:id/send-now` | `prompt?, position?` | 409 no longer queued |
| POST `.../stop`, `.../queue/resume`, `.../grants/forget` | | stop holds the queue and says if it applies later |
| POST `/jobs/:id/cancel`, `/jobs/:id/check` | | cancel or re-check |
| POST `/asks/:id/answer` | `decision, words?, answers?` | 409 already answered; 422 answered only at the computer |
| GET `.../changes?view=all|turn:N|uncommitted`, `/tree`, `/file?path=` | | `asOf`, `live`; 503 |
| POST `.../rewind/preview`, `.../rewind` | `checkpoint`; `previewId, files, chat` | 409 something changed since the preview |
| GET `.../ship` | | next step, branch, `gh` state |
| POST `.../candidates` | `kind: "commit"|"push", paths?` | tree, parent, branch, remote, outgoing commits, full diff; 422 secret found |
| POST `.../commit`, `.../push` | `candidateId, message?, push?, pr?` | job; 409 expired or moved |
| POST `.../pr`, `.../pr/ready`, `.../merge` | `title?, body?, headSha?, method?` | job; without `gh`, the compare URL; 409 head moved |
| POST `.../pull`, `.../switch-back`, `.../bring` | `expectedHead, branch?` | job; 409 diverged, dirty or name taken |
| POST `.../commands/:name/run`, `/commands/:id/stop` | | job; 422 not approved |
| POST `.../share` | `taskId` | a fixed review snapshot copied onto the task |
| POST `/attachments`; GET `/storage`; POST `.../seen`; GET, PUT `/drafts/:key` | | private to P |

No route links a local folder, approves a command, widens the fence or grants Full: those happen at the computer. With the computer asleep, transcript, queue, asks and patches as of the last checkpoint come from the hub with `live: false`. A task never reads from a session: showing work to a team is the explicit share.

### Client socket

Same `/ws` (`api.ts:3711`). `ClientSays` (`protocol.ts:502`) gains `code_watch {scope: "list"|"session", sessionId?, generation?, seq?}` and `code_unwatch`. Only to connections that asked, and only the owner: `code_snapshot` (at most 200 items or 512 KB), `code_delta {generation, seq, changes:[{kind, id, record|null}]}`, `code_text {sessionId, itemId, at, append}` (not logged; applied only when `at` matches), `code_attention`. The server names its change log's generation and the earliest number it still has; another generation, or an older cursor, gets a snapshot. A restore from a copy makes a new generation (found by a high-water number kept beside the database), and then no queued run starts, no waiting job is sent and nothing wakes until the owner presses Chat's **Start again**. A streaming item is logged at start, once a second at most, and at end.

### Agents in sessions (CODE-5)

`code_session_list`, `_status`, `_start`, `_send`, on a person's current request, for that person. An agent starts sessions at `ask` or `edit`, and may send **only to sessions it started**, only while their access is `edit` or lower and until the person raises access or takes over. A run that is unattended, or whose trust is `outside`, can do neither (either is enough): it leaves a card. The hub checks, and the node checks again. Agents never answer asks, push, merge or delete.

Team coding tasks do not move to sessions in CODE-5: they stay on the path hardened in CODE-0, and Chat keeps that engine. "Teams in Code" is CODE-6, with its own design.

### CODE-0: today's review and merge

Team tasks keep their own path. CODE-0 brings it up to the standard of Code's own file access, Git and command handling, and adds a stored review (`task_reviews`) that a merge is checked against. Callers to update together: `apps/web/src/code/ReviewPanel.tsx`, `apps/web/src/views/TasksView.tsx`, `apps/ios/Wisp/Store+Tasks.swift`, `packages/sdk`, `packages/mcp`, the merge message in `packages/core/src/protocol.ts`, and the node. The detailed scope is kept outside this public file until it ships.

## Lifecycle

### Session

| State | Enter | Leave |
|---|---|---|
| `preparing` | Created | `prepare` done → `ready`; a step failed → `setup_failed`; cancel → a new session is removed and its draft returned; one that came from `copy_gone` goes back there and keeps everything |
| `setup_failed` | | retry → `preparing`; skip → `ready` (copy exists) |
| `ready` | | |
| `copy_gone` | the copy was cleaned up after Done and its 7 days are over | a new message → `preparing`, from the session's recorded head, which rule 6 put in `store.git`, never from the remote branch |
| `removing` | 7 days after delete, from any state | cleanup done → row deleted |

Delete only sets `deleted_at`; the state does not change, and Restore clears it.

### Status words

One list, used everywhere. First match wins.

| `attention` | Row shows | When |
|---|---|---|
| `needs_you` | Needs you | open or orphaned ask, setup waiting, agent changed, checks failed, or messages held after a failure. Held after your own Stop: no notification, and the word is "Paused" |
| `failed` | Failed | a run or setup failed, not seen |
| `interrupted` | Interrupted | a run was interrupted, not seen; same rank and notification as failed |
| `review` | Ready | finished with changes, not seen |
| `working` | elapsed time | a run starting, running or finishing on a reachable computer |
| `offline` | Offline | computer unreachable, with something running or queued |
| `queued` | Waiting | queued, or no free slot |
| `idle` | age | none of these |

### Run

| From | Event | To |
|---|---|---|
| `queued` | Session `ready`, nothing active, queue not held | `starting` |
| `queued` | Deleted or steered | row removed |
| `starting` | First event | `running` |
| `running` | `turn_end`, any outcome | `finishing` |
| `finishing` | `checkpoint`, ok or none | `done`, `failed` or `stopped`, as `turn_end` said; the last two hold the queue |
| active | Recovery finds no final record and no process | `interrupted`, queue held |

A run is *waiting* while any of its asks is open: derived, never stored. "Can't reach <computer>" is not a run state.

### Ask

| From | Event | To |
|---|---|---|
| `open` | Answered while the run lives | `answered` |
| `answered` | Harness took it | `delivered` |
| `open`, `answered` | Process gone | `orphaned` |
| `orphaned` | Answered | `delivered` into a new `followup` run that states request and decision |
| `open`, `orphaned` | Stop, or "Deny and send" | `cancelled` |

Several asks can be open at once; each resolves alone. A `setup` ask is closed only by a yes at the computer. A follow-up grants nothing by itself.

### Prepare, then run

`POST /sessions` writes session, queued run, `prepare` job and receipt in one transaction. The node: updates `base.git`; creates the copy on branch `bubble/<short id>`; copies ticked local files; takes the `base` snapshot; runs setup with its ports in the fence (or outside it, after a yes at the computer, as described above); takes the `setup` snapshot. Each step repeats without harm except setup, which becomes `uncertain` if cut off. Files setup changed read "Changed by setup" and are unticked in the commit sheet. Then the session is `ready` and the queued run starts.

**Turn end.** `turn_end` shows the reply at once. The node then imports the head, snapshots (`add -A` without private files into the session's kept index, `write-tree`, `commit-tree`, `update-ref refs/bubble/code/<session>/<n>` in `store.git`), builds the patches and journals `checkpoint`; 20 s cap. Failed and stopped runs are captured too. The next turn never starts during a capture.

**While running.** Send steers if the harness can, else queues, and the button says which; it never interrupts to steer. **Stop** while unreachable is stored, holds the queue and is sent first on reconnect; the row says so and claims nothing until then.

**Restarts.** A hub restart cancels nothing: the node keeps journaling and resends after `code_sync`, and asks stay answerable. A node restart resends, reconciles by the table above and ends its recorded child processes by id and start time; nothing is re-run. If a harness's history cannot be resumed and no work had begun, a fresh one gets a summary from items (about 16k tokens) and says so; after work began it fails (`daemon.ts:1616`).

### Rewind

Files, chat, or both. Chat rewind starts a fresh harness session with a summary up to that turn; later items stay, marked. File rewind is a small transaction:

1. **Preview.** Its id is made from the current tree plus any new file it will remove. It lists every change.
2. **Confirm.** Nothing else may be running. If the id no longer matches, refuse.
3. **Manifest first,** then a backup of every file to be overwritten or removed, verified. Backups stay on the node, owner-only, 7 days.
4. **Restore** through a fenced helper that checks each file before replacing it.
5. **After a crash** the node finishes or rolls back from the manifest, and says which.

The branch is not moved and the remote is not touched. Restored: tracked and untracked files, executable bits, links (as links). Removed after backup: files new since then. Left alone: ignored and private files. Not kept: staged state, and the dialog says so. A nested repository or unmerged index means "No snapshot" for that turn. If a file keeps changing during capture (two captures compared), "No snapshot". Rewind to before a message goes to the newest snapshot taken before that message; for the first one, that is the first `setup` snapshot. Preparing a copy again adds new `base` and `setup` snapshots with the next numbers; old ones stay.

### Commit, push, PR, merge

One Git lane per session; all refused while a run is active.

1. **Candidate** (an RPC in that lane). The node builds a tree in `store.git` from HEAD plus the ticked paths, keeps it by a ref, and records the remote branch's last seen commit. It returns tree, parent, branch, remote URL, **every** outgoing commit (the agent's included) and the full diff; the secret scan covers the whole outgoing range. It expires after 15 minutes.
2. **Commit** takes the candidate id, re-checks parent and branch, commits that exact tree, and sends it into the copy. Anything changed since the sheet opened stays uncommitted, and the sheet says so.
3. **Push** sends that sha to that URL and branch, only as a fast-forward from the last seen commit; if the remote moved, refuse and refetch. Never the base or default branch.
4. **Merge** is `gh pr merge --match-head-commit <sha>`, no auto-merge. **Pull** is fast-forward only.

Identity and sign-in are the person's. Bubble's Git runs no hooks and does not sign commits; a repository with commit or push hooks says they did not run (LATER, approved by digest).

### Bubble's own Git

Every Git command Bubble runs uses `git-env.ts`: a fixed environment, no system config, a generated global config with only identity and credential helper, and, for a person's linked folder, repository settings that name a program, include, filter, helper, `sshCommand`, URL rewrite or transport overridden or refused. LFS is the one filter allowed, by absolute path; anything else filtered gets "No snapshot" or a refusal.

**Clone** (`clone.ts`): https and ssh only. No password or token in the URL, and no user name on https. No `file`, `ext`, `git` or local paths. Redirects off. Submodules not fetched. At 5 GB it stops and asks. The first clone from a new host needs a yes at the computer.

A copy leaves for Recently deleted by itself after Done only if nothing runs, nothing is uncommitted and the check in rule 6 finds nothing that is only there; otherwise it stays and says why. Nothing on the remote is deleted.

## Security and privacy

| Who or what | Could do | Rule | Test |
|---|---|---|---|
| Member, or workspace owner | See or act on another's session | Owner check on every route, delta and push; no workspace-owner exception | role x route x owner |
| Stolen hub sign-in | Start runs, answer asks, push, merge | Cannot link a folder, approve a command, widen the fence or grant Full; each Git step notifies | forged requests |
| Hostile hub | Send any job | Node takes ids, not paths; command text needs a local approval; `codeAccess()` caps the run | fuzzed jobs on a real node |
| Someone who can edit the agent | Steer a private session | Agent version: the owner is asked first | edit by another member |
| One session | Touch another, or the person's branches | Own copy; the store is not writable or, for snapshots, readable; Bubble writes into copies only from inside their fence | two-session tests |
| Hostile repository | Run code through Bubble's Git; read outside | Rules under Git; reads resolved inside the copy | torture repo |
| Injected text (repo, web, PR, checks) | Make the agent act or leak | Fence; asks; no hub-held secrets; read-only Bubble tools; checks and comments sent only by a person's click; comments from people without write access only fill the composer (D30) | replay hostile content |
| Secrets in output | Reach disk, hub, phone | Redaction table | split and delayed chunks |
| The agent's copy, opened by the person | Run code through planted Git, hook, editor or shell settings | Terminal, editor and unsandboxed runs use a clean checkout only; its `.git` is made last; changed editor and shell files are left out | planted `fsmonitor`, hook, filter, editor task, `.envrc`; an install script that plants Git settings |
| Another run or process | Read a secret Bubble handed out | Chat C0's private files or pipes, one folder per process; nothing in environments or arguments | probe from inside the fence |
| Planted app settings, hooks, tool servers | Reach the person's app or another session | Per-session state folder; the person's own is never writable | plant and look |
| Desktop page from a remote hub | Drive native dialogs | Page passes ids only; dialogs show the node's own record (`apps/desktop/src/main.cjs:2213`); only the hub's main frame may ask (`main.cjs:1862`) | wrong origin and frame |
| App previews | Act as the hub | Market's frame rules (BUBBLE_MARKET 6.2): never with the hub's effective origin | Market's frame tests |

### Phone and lock screen

The relay carries ids and one of two fixed phrases: "An agent needs you" or "An agent stopped" (finished, failed or interrupted). The phone fetches names and details from the hub. Lock-screen text stays generic; tapping unlocks and opens the card; the notification has no Approve button by default. "Show requests on the lock screen", off by default, adds the text and buttons; acting still needs unlock, and Chat's "Hide text on the lock screen" keeps it generic.

### What is not protected

Say this in the product.

- **What the agent can read, it can send:** the copy, copied files, "Also readable" folders, and the network is open.
- System folders stay readable, and a session can read its own sign-in and history.
- Other programs you run may keep secrets where another program running as you can see them.
- A compromised hub or stolen sign-in can prompt your agent and answer its asks. Ask first guards against the agent, not your server.
- Whoever runs the hub server can read its database, private sessions included.
- Redaction is a net: a transformed secret passes.
- **Code in a clean checkout was still written by an agent.** Running it yourself, in a terminal or an editor, is outside the fence.
- **Full is everything the account can do, Bubble's data and approvals included.**

### Release gates

- CODE-1: `codeAccess()` proved on live processes; **Bubble's data folder and everything outside the list unreadable below Full** on macOS and Linux. Chat's sealed sign-ins depend on this.
- CODE-1: a probe inside the fence tries to read other processes' environments and arguments, and whatever it can read holds no secret Bubble put on that computer; a fake keychain item cannot be read; a planted setting, hook or tool server never reaches the person's own app or another session; no session can read or change another's history.
- CODE-2: a harness version gets Ask first only after its probe.
- CODE-5: the agent-send and unattended rules proved on hub and node.

## Performance budgets and tests

Targets: switch to a recent session under 50 ms; open from the hub under 300 ms (p95) and 512 KB; send to row under 100 ms; harness event to screen under 500 ms (p95); 300 events a second with no chat slowdown; checkpoint under 1 s typical, 20 s cap, never delaying the reply; a 50-file, 2,000-line diff under 500 ms on desktop and 1.5 s on iPhone; 1,000 missed changes in under 1 s; no Code or diff code in the Chat bundle.

- **Replay** recorded Claude Code, Codex and ACP exchanges through the fakes in `packages/adapters/test/`. No sleeps.
- **Faults:** drop, repeat, delay and cut the socket; kill each side before and after every job phase, blob chunk and rewind step. No lost or doubled item, run, steer, commit or push.
- **Fence probe:** every level x harness x (read outside the list, keychain, other session, store, clean checkout, write outside, SSH agent and Docker sockets, Apple events, opening an app, starting a service, command, network), real binaries before release.
- **Git torture repo:** odd names, links, hooks, filters, textconv, includes, URL rewrites, submodule, LFS, nested repo, unmerged index, edit during capture, remote moved between candidate and push, two sessions at once.
- **Matrix:** roles and passes against every route, socket and push; the four deletion events; a computer returning after removal; old and new node against old and new hub.

Extend: `apps/hub/test/git.test.ts` and `apps/node/test/review.test.ts`, `vm-git.test.ts` (CODE-0); `git-safe.test.ts`; `packages/adapters/test/write-lock.test.ts`, `project-settings.test.ts`, `codex-live.test.ts`, `acp.test.ts`; `apps/node/test/lanes.test.ts`, `live-sessions.test.ts`; `apps/hub/test/sessions-node.test.ts`, `stop-mid-run.test.ts`, `redact.test.ts`, `apns.test.ts`, `before-update.test.ts`.

| Spike | Pass |
|---|---|
| Claude Code and Codex inside the allowlist fence, own sandbox off | Resume and run tools; typical builds work; the list of program folders is written |
| Claude Code sign-in with no keychain | A session folder holding only a short-lived token works for a long run, renewed by the person's own `claude` outside |
| Codex sign-in per session | A session `CODEX_HOME` with no renewal right keeps working as the node renews outside |
| Claude Code live approvals, questions, mid-turn message | An answer an hour later is honoured; a steer keeps accounting right, else queue |
| Codex approval policy and plan | `ask` asks for commands, edits, sub-processes and tools; a plan writes nothing |
| Store and copies | LFS and submodules work or say "No snapshot"; a large repository's new session under 5 s |
| iPhone request fetch while locked | Text appears only with the setting on |
| Memory per live process | Sets the capacity defaults |

## What we take from T3 Code

Verdicts: Match, Improve, Skip, Later. "0" to "5" are milestones CODE-0 to CODE-5.

| ID | Item | Verdict | In Bubble Code | M |
|---|---|---|---|---|
| **Sidebar and sessions** | | | | |
| SHELL-14 | Drag to resize with limits | Match | One width shared with Chat (`sidebarWidth.ts:6`), so switching doesn't jump | 1 |
| SHELL-32 | Order never follows activity | Match | Rows stay put | 1 |
| SHELL-36, RUN-35 | Running rows move to a Working group | Skip | A status word says it; the row stays | |
| SHELL-47 | Quiet rows recede | Match | Contrast means "needs you" | 1 |
| SHELL-48 | One status slot, worst wins | Improve | One word, fixed priority | 1 |
| SHELL-52 | Done means unread, needs focus | Match | Read state on the hub | 1 |
| SHELL-74 | Automatic titles | Improve | First words at once; better title later; yours is never replaced | 1 |
| SHELL-79 | Ignore clicks on rows that just moved | Match | 500 ms | 1 |
| SHELL-82 | Settle | Improve | Called Done | 1 |
| SHELL-83 | Done opens the next | Match | Next that needs attention | 2 |
| SHELL-92 | Archive | Skip | Done and Delete only | |
| SHELL-93 | Delete asks about its folder | Improve | Ask only if work would be lost | 1 |
| SHELL-95 | Undo instead of confirm | Match | 5 s | 1 |
| SHELL-114 | Home is a new draft | Improve | Home is the last session | 1 |
| SHELL-123 | Add project in the palette | Improve | Folder or URL, approved at the computer | 1 |
| SHELL-135 | Sidebar search with message text | Later | Palette searches titles first | 5 |
| SHELL-149 | Quiet notification rules | Match | Once each; never for what you watch | 2 |
| **Composer and control** | | | | |
| COMP-04 | Model and effort in one control | Match | Existing model chip, per session | 1 |
| COMP-05 | Access chip only when unusual | Skip | Always visible | 1 |
| COMP-19 | Type anywhere to focus | Match | With an exclusion list | 1 |
| COMP-25 | Queue on the server | Match | Hub queue | 1 |
| COMP-26 | Modifier does the other verb | Improve | Alt+Enter; the button says the word | 2 |
| COMP-30 | Stop hides when you type | Improve | Stop lives in the status line | 1 |
| COMP-34 | Resume a held queue | Match | Held after stop or failure | 1 |
| COMP-36 | Failed send restores the draft | Match | Never lose words | 1 |
| COMP-49 | Edit queued in the composer | Match | Draft kept aside | 1 |
| COMP-68 | App commands in the `/` menu | Match | Existing menu | 1 |
| COMP-71 | `@` file search | Match | Asked of the computer | 1 |
| COMP-105, RUN-09 | Four access modes, shown as icons | Improve | Ask first, Edit files, Full, in words; Plan apart | 2 |
| COMP-106 | Full access by default, hidden | Improve | Edit files by default; Full always shown | 1 |
| COMP-108 | No plan switch | Improve | Switch plus Implement | 2 |
| COMP-115 | Typing declines an approval | Skip | "Deny and send" is explicit | 2 |
| COMP-116 | Typing guard | Match | 1.5 s | 2 |
| COMP-118 | Questions with number keys | Match | 1-9 | 2 |
| **Timeline** | | | | |
| TIME-17 | Plain-words tool labels | Match | Reuse `toolLine` wording | 1 |
| TIME-18 | Group neighbouring calls | Match | One sentence per group | 1 |
| TIME-19 | Some rows never group | Match | Errors and cards | 1 |
| TIME-28 | Output loads on open | Match | 32 KB inline, 1 MB apart | 1 |
| TIME-29 | File edits without inline diff | Improve | First 20 lines | 2 |
| TIME-32 | A row per todo update | Improve | "2/5" in the status line | 2 |
| TIME-38 | Retry only on some errors | Improve | On every failed turn | 1 |
| TIME-49 | Finished turns fold | Match | "Worked for X" | 1 |
| TIME-51 | Stopped turn stays open | Match | So you can read it | 1 |
| TIME-63 | Follow the end, release on scroll | Match | Existing helpers | 1 |
| TIME-69 | Delayed status 400/400 | Match | Everywhere in Code | 1 |
| TIME-83 | Find in the whole session | Match | Hub-assisted | 2 |
| TIME-86 | Edit from here | Match | Rewind dialog | 2 |
| TIME-105 | No per-turn file summary | Improve | "4 files +120 −31" | 2 |
| **Review** | | | | |
| DIFF-01 | Thirteen panel tab kinds | Skip | Changes, Files, Run | |
| DIFF-20 | Panel width per session | Improve | One width | 2 |
| DIFF-24 | Panels open themselves | Skip | A line in the timeline instead | |
| DIFF-34 | Per-turn diff from checkpoints | Match | Last turn; patch kept on the hub | 2 |
| DIFF-42, RUN-41 | Changed words highlighted | Match | On, with row tint | 2 |
| DIFF-44 | Whitespace hidden by default | Improve | Shown | 2 |
| DIFF-45 | Files start closed | Improve | Open; generated and huge closed | 2 |
| DIFF-50 | No next-change keys | Improve | J/K, N/P | 2 |
| DIFF-51 | No viewed marks | Improve | Viewed, reset on change | 2 |
| DIFF-58 | File list first, patches on demand | Match | For large diffs | 2 |
| DIFF-78 | Comments collect, then send | Match | Chips | 2 |
| DIFF-80 | Comments follow moved code | Match | Or say "Code changed" | 2 |
| DIFF-85 | Tree shows no change marks | Improve | A, M, D, R | 2 |
| **Git, worktrees, run** | | | | |
| GIT-01 | One adaptive button | Improve | State table above | 3 |
| GIT-04 | One click commits everything unseen | Improve | Sheet with files and count | 3 |
| GIT-16 | Success without a link | Improve | "Created PR #12" opens it | 3 |
| GIT-20 | Refuse if the branch moved | Match | Every action | 3 |
| GIT-33 | Temporary branch, renamed later | Match | `bubble/<short id>` | 1 |
| GIT-44 | Setup progress card | Match | Four stages | 1 |
| GIT-46 | No env files or ports | Improve | Offer files (unticked), 10 ports, dependency reuse | 1 |
| GIT-51 | Cleanup off by default | Improve | On for clean, merged or pushed; 7 days to restore | 3 |
| GIT-66 | Arm to confirm | Match | Merge | 3 |
| GIT-71 | Fix findings into the composer | Improve | Sends, with Undo | 3 |
| GIT-83 | Watch a PR and wake the agent | Improve | Marks "Needs you" with "Checks failed · Fix"; never wakes it | 5 |
| TERM-09 | Exit removes the output | Improve | Keep log and exit code | 3 |
| TERM-35 | Run button for project commands | Match | Run tab | 3 |
| TERM-46 | Dev server detection | Later | Port shown meanwhile | |
| **Look, phone, desktop** | | | | |
| VIS-49 | Menus open instantly | Match | | 1 |
| MOB-25 | One button, right verb | Match | Send, Queue, Steer | 4 |
| MOB-49 | Select lines to comment on phone | Match | Long-press, tap end | 4 |
| MOB-68 | Offline outbox | Match | Words and answers wait | 4 |
| MOB-71 | Notification shows title and project | Improve | Generic by default; the request on the lock screen if you choose | 4 |
| MOB-73 | No approve from notification | Improve | Tap to the card; buttons if you choose | 4 |
| **Seen in the live run** | | | | |
| RUN-28 | Enter while running steers, and cut the turn off | Improve | Queue unless the app can steer | 2 |
| RUN-31 | Error shown twice, no Retry | Improve | Once, in the timeline, with Retry | 1 |
| RUN-34 | 78 px rows, about 9 per screen | Improve | 32 px rows | 1 |
| RUN-37 | Thread switch in 29-49 ms | Match | Under 50 ms from cache | 1 |

Also skipped (D25): workflows builder (GIT-90), issue pages (GIT-87), other Git hosts (GIT-108), stacked PRs (GIT-78), multi-repo (SHELL-132), review guides (GIT-77), theme editor (VIS-10), Wrapped (SET-64), environments map (SET-79), guest links (SET-90), side chats and merge-back (TIME-88, TIME-89), device preview (TERM-76), own terminal renderer (TERM-17).

## Milestones

Everything after CODE-0 sits behind the rollout switch `codeSessions`, off by default. It uses the switch module the Chat plan adds in C0 (`packages/core/src/rollout.ts`, per workspace, owner only). If Code gets there first, Code adds it. Merging to `main` reaches cloud hubs within about a day, so an unfinished screen must never be visible. Sizes are relative; there are no dates here on purpose.

### CODE-0: bring today's review and merge up to the new standard (M)

Ships on its own, with no flag, because people use these paths now, and it ships before anything else in this plan. The detailed scope and tests are kept outside this public file until it is released.

| Done when | Proof |
|---|---|
| Team review and merge pass the same Git, file-access and command suites that Code's own paths must pass | The suites, on macOS, Linux and Windows, and inside a VM |
| A reviewer sees all the work, and merging takes exactly what was reviewed | Compared with Git on the torture repo |
| Every app and tool that can merge works with the new rules, or says "Update Bubble to merge this" | Old-client and old-node tests |
| Existing team flows keep working | Current team-flow tests |
| Parallel first clones, parallel tool calls and leftover checkouts are handled | One test each |

### Design gate before CODE-1

No new screens until these are written down and tested with a fake harness:

| Gate | Agreed with |
|---|---|
| Xcode builds: what of them can run inside the fence | |
| Claude Code and Codex inside the fence: sign in, resume, run tools, and read nothing in the home folder that isn't on the list | |
| Project store and isolated session repos: speed and size on the Bubble repo and one large repo | |
| Recovery proved with a fake harness, a real database, cut connections and killed processes | |
| No secret in an environment or an argument, for any run Bubble starts on a computer that runs Code. The fence hides other processes' secrets folders, from Claude Code and Codex too; that part and its test are Code's | Chat plan, C0 ("Secrets travel privately"). It has to be done before CODE-1 |
| Each session has its own AI app state; sign-in handed over and renewed outside the fence (by the node, or by the person's own copy of the app), with no keychain access inside. An app that can't work this way isn't offered below Full | |
| `codeAccess()` and its test matrix, before `harness-run.ts` is split out | |
| One contract for run passes, `trust` and the budget ledger (`apps/hub/src/run-pass.ts`). Chat's plan holds the schema | Chat plan, 4.0 and 5.1; Market |
| How Git work crosses between a VM and its computer | Chat plan, C4 |
| Sandbox for setup and Run commands on macOS and Linux. It must install the Bubble repo, and a repo with one private dependency, without the command being able to read SSH keys. If a private install can't work that way, the error names what was blocked and offers the separate yes | |
| The controlled Git environment, proved on the torture repo | |

### CODE-1: one real session (XL)

Scope: tables, hub module, node module, journal, jobs, linking a folder, cloning, the project store, isolated copies and setup, **Bring into my folder**, "Also readable" folders, Recently deleted, the session screen, sidebar, composer with model and effort, queue, stop, reconnect. Snapshots are recorded from the first turn, with no screen for them yet. Access: Edit files and Full only. Desktop app and browser.

Build order, each step usable and testable by itself: (1) `harness-run.ts` split with no behaviour change; (2) tables, journal and ack with a fake harness; (3) projects and places; (4) project store, isolated copy and setup; (5) timeline and composer; (6) queue, stop, reconnect.

| Done when | Proof |
|---|---|
| A folder can be linked only at its own computer | Forged hub request is refused by a real node |
| A terminal or editor opened from Code runs nothing the agent planted in its copy | Planted Git settings, hooks, editor and shell files, and an install script that plants them (the buttons themselves arrive in CODE-3) |
| **Bring into my folder** adds one new branch to your repo, later moves only that branch forward, and changes nothing else there | Compared before and after, with a dirty checkout open |
| A command runs without the sandbox only after a yes at the computer for that one start | The agent edits the script, then a forged hub request asks for the run: nothing starts. An edit made during the run, and a planted ignored file, never reach it |
| Nothing planted in a session (a setting, hook or tool server) reaches your own AI app or another session | Planted-file tests per app |
| Deleting or cleaning up never loses a commit that exists nowhere else without asking | Commits on side branches, stashes and a detached HEAD; changed ignored files; restore after the base is gone |
| A new session in the Bubble repo installs, copies its env files and runs typecheck and the web, hub and node suites inside the fence. Suites that start a sandbox themselves, and iOS builds, are listed by name as needing **Run without sandbox** | Run on the Bubble repo itself |
| Two sessions of the same agent work at the same time and cannot reach each other's branches, snapshots or files, or write to your own repo | Live test with two real harnesses, plus attempts from inside a session |
| If someone else changes the agent, the next run waits for your yes | Test with a second member |
| Restarting the hub in the middle of a turn loses and doubles nothing | Fault-injection suite, every cut point |
| Restarting the computer's service marks the run interrupted and keeps the work | Same suite |
| Stop pressed while the computer is away lands when it returns, before anything else runs | Same suite |
| Opening a 200-turn session meets the budget | Measured with a recorded session |
| **Release gate:** at Edit files, neither the harness nor a command can read anything in the home folder that isn't on the list, Bubble's own data folder included. Neither can read the keychain, and a search of every other program's environment finds no secret that Bubble put there, apart from keys made for one process, which are refused once it ends and from anywhere else | Read attempts from each harness and from a command, on macOS and Linux |
| The access a live process really has equals what the screen says | Access matrix on real binaries |
| No sign-in, key or connector held by the hub reaches a code run | Traffic and process-environment check |
| After a restored backup, no session or job starts until **Start again** | Chat's C0 hold, with Code's sessions and jobs added to it |
| With `codeSessions` off, nothing in Bubble looks or behaves differently | Screenshot and route comparison |

### CODE-2: control and review (XL)

Scope: live approvals, questions, plans, Ask first, steer, Changes, comments, rewind, desktop and browser notifications, tree of files, find, shared work-log parts.

Starts with the spikes for Claude Code approvals, Claude Code steering, the Codex approval policy, checkpoints with LFS and submodules, and the diff library. Each has a pass line. If Ask first can't be proven for an app, it isn't offered for that app; nothing weaker takes its name.

| Done when | Proof |
|---|---|
| An approval answered an hour later still works; after a restart the card still works and starts a new run | Live test on Claude Code and Codex |
| Ask first asks before every command and edit on Claude Code and Codex; other apps say honestly when they ask | Access matrix on real binaries |
| No key press within 1.5 s of typing can answer a card | UI test |
| "All changes" equals what Git says, new files included | Compared with `git` on the torture repo |
| Changes opens with the computer asleep | Test with the node stopped |
| Rewind restores files exactly, refuses when something changed since the preview, and finishes or rolls back after a crash in the middle | Torture repo, each precondition, killed at every step |
| A 50-file diff scrolls smoothly and meets the budget | Measured |

**Dogfood gate.** The owner builds Bubble in Bubble Code for a normal working week, with at least three sessions running at once on most days. It passes with: no lost work; no run that ended without saying so; no approval missed because it wasn't visible; and the owner not going back to T3 Code except for things planned for later milestones. Until CODE-3, the agent commits in its copy, you press **Bring into my folder**, and you push and open the PR the way you do now. The agent can't push, because your keys are hidden from it. Anything that fails is fixed before CODE-3 starts.

### CODE-3: ship it (L)

Scope: the Git button, commit, push, pull request, checks, merge, Run commands, open in editor and terminal, cleanup of copies, usage and limits in the header, the computer's own tool servers after a yes there.

| Done when | Proof |
|---|---|
| Every row of the Git button table shows the right label and action | Table-driven test |
| What reaches GitHub is exactly the commit built from the list the person saw, and every outgoing commit was listed | Race tests: files, staged changes, branch, remote and HEAD moving between look and click |
| Without `gh`, the branch is pushed and the compare page opens | Test on a computer without it |
| No GitHub token is stored on or passes through the hub | Traffic and database scan in tests |
| A changed Run command needs a new yes at the computer | Digest tests |
| A tool server added to the computer's AI app later stays off in Code until someone says yes to it there | Test with a changed config |
| After a merge, a finished copy goes to Recently deleted and one with unsaved work stays with a reason | Cleanup tests |

After CODE-3, the workspace owner can turn `codeSessions` on, and each person can hide Code for themselves. Code joins the ten-persona test here, with the coding tasks listed under Target experience.

### CODE-4: iPhone and notifications (L)

Scope: five native screens, the outbox, notifications that open the request.

| Done when | Proof |
|---|---|
| From a locked phone: tap, unlock, read the real request, answer, and the run continues | On a real iPhone, on a mobile network |
| The lock screen shows no command, path or file name unless the person turned that on | Screenshot test |
| If the request can't be fetched, there are no answer buttons | Test with the hub unreachable |
| The relay sees ids and one of two fixed phrases only ("An agent needs you", "An agent stopped") | Payload snapshot test |
| A message written with no signal is sent once, later | Airplane-mode test |
| The largest normal diff scrolls without hitching on the oldest supported iPhone | Measured on the device |

Depends on the push relay (draft PR #277), which is not deployed or proven. Without it, self-hosters get everything in this milestone except alerts while the app is closed.

### CODE-5: joined up (L)

Scope: start a session from Chat; agent tools for sessions; projects inside Bubble Computers; PR watching; Bubble app projects with a live preview.

| Done when | Proof |
|---|---|
| "Fix the login bug in Bubble" in Chat makes a session and a card that links to it | Live test |
| Work that nobody asked for never starts or wakes a session, and neither does a run that has read outside text. Either one is enough. It leaves a card, and the click is the person's. **Pause all agents** (built in Chat C1) stops agent-started sessions and PR watching, never your own sessions | Test with each trigger |
| When a person asked for it, an agent can start or write to its own sessions only, at Edit files or lower, and loses that once a person raises access or takes over. It can never answer an ask, push or merge | Permission matrix for agent passes |
| A failed check marks the session "Needs you" with **Fix** | PR watching test |
| A session inside a Bubble Computer can't reach another agent's files, and uses the model connection Chat sets up for that computer | Depends on the Chat plan's C4 |
| A Bubble app project previews in Market's frame, with no access and no saved data, and only for the session's owner, also after the run has ended | Uses Market's preview route (Market plan 6.9). Needs Market M1 |
| **Use as an app** (Market M1) is the person's own click. **Publish** (Market M4) saves the app as a file and opens the Market website, where the person sends it for review | A code pass holds no Market operation |

### CODE-6: teams in Code (not sized: needs its own design)

Team coding tasks keep today's path, and Chat keeps that engine. A person can already put a fixed copy of a session's review on a task with **Share with team**. Moving team work into Code waits for a design that answers:

1. Who owns a session that a team workflow started?
2. Who can approve when that person is away?
3. How does a reviewer ask for changes, and when is a shared copy out of date?
4. Whose computer and whose AI sign-in does each step use?
5. What happens to work in progress when someone leaves?
6. How do branches already under way move over?

The design is written before CODE-3 ends, so nothing in CODE-3 makes it harder.

### Later, not planned in detail

A terminal for your own computer that only the desktop app can open; fork; switching agent mid-session; moving a session to another computer; working directly in your folder; waking an agent by itself when a check fails; web preview with element picking; sharing a session; running repo hooks with approval; GitLab and others.

## Risks

| Risk | Chance | Harm | What we do |
|---|---|---|---|
| Claude Code's live approvals or mid-turn messages don't work the way its docs suggest through the CLI | Medium | High: Ask first and Steer depend on it | Spike first. Fallbacks: orphaned-ask follow-ups instead of live answers, and Queue only |
| The event pipeline loses or doubles events at the edges | Medium | High: people stop trusting it | Fake-harness fault injection before any UI is built on it |
| Splitting `execute` in `apps/node/src/daemon.ts` breaks Chat | Medium | High | Its own change, no behaviour change, existing tests plus live harness runs before CODE-1 continues |
| Claude Code or Codex can't run inside Bubble's fence with their own sandbox off | Medium | High: every level below Full depends on it | First spike, before the tables. Fallback: the app's own sandbox, if it can be shown to hide the same paths. If neither works, that app isn't offered in Code |
| The scope grows toward T3 Code's size | High | High | The Skip list is a decision; adding to it needs the owner; three panel tabs, about 18 shortcuts |
| Large repos: slow first copy, snapshots and disk use | Medium | Medium | Borrowed objects, time box, "No snapshot" instead of waiting, copy-on-write dependencies, a visible size and cleanup |
| An AI app on a Mac can't work without the keychain or a shared settings folder | Medium | High for that app | Spike per app before CODE-1. Fallback: that app only at Full, or not at all on that Mac |
| The read list is too tight and ordinary tools fail | High at first | Medium | Start from the Bubble repo and five common stacks; an error names the folder and offers to open it at the computer |
| A harness update changes its protocol | High | Medium | Recorded replays per version; capabilities reported by the node; Chat and Code share one adapter |
| The push relay isn't ready | Medium | Medium | CODE-4 works without closed-app alerts |
| Memory: several live harnesses, builds and dev servers on one laptop | High | Medium | Four at once, a visible wait, measure before raising |
| The diff library is too big or too slow on the phone | Medium | Medium | Lazy load; second choice tested in the same spike; native renderer on iPhone |
| Provider terms change for apps that start a person's own CLI | Low to medium | High | Bubble only starts the person's own unmodified app with its own sign-in. Terms are reread before each release |
| Copying T3 Code too closely | Low | Medium | MIT covers the code and its notice is kept. Its names, marks and look are not used (`TRADEMARK.md` in its repo) |
| One SQLite writer shared by Chat and Code | Low | Medium | Coalesced text, capped items, an ingest load test with Chat traffic running |

## Decisions

Each one can be overturned by the owner. "Instead of" names what was rejected.

- **decision: D1, one app with a Chat / Code / Market switch.** Code lives at `#/code`, `#/code/p/<project>` and `#/code/s/<session>`. Today's terminal view moves to `#/code/terminals`. New work is behind the rollout switch `codeSessions`, in the module all three plans share. *Why:* agents, computers and sign-ins are shared, and a second app would split them. *Instead of:* a separate Bubble Code app, or a Marketplace feature switch, which presets and older workspaces would turn on by themselves.
- **decision: D2, a project is a real object, and a folder is linked at its own computer.** Cloning takes https and ssh addresses only, and a new host needs a yes at the computer. *Why:* whoever can point an agent at a folder decides what it can read and change. *Instead of:* a path typed in the browser.
- **decision: D3, sessions have their own tables and hub module.** *Why:* chat messages hold whole tool payloads in one row, chats are visible by channel rules, and `hub.ts` is already 3,498 lines. *Instead of:* reusing threads, which would be quicker at first and would carry those limits into a product that produces far more data. *Cost:* the Working list, search and push must learn about both.
- **decision: D4, every session belongs to an agent, with its own model, effort, access and plan switch.** *Why:* agents are what makes this Bubble, and today a model change in the composer changes the agent everywhere. *Instead of:* sessions that are only a model, which would need a second kind of identity.
- **decision: D5, every session gets its own isolated copy of the repo.** Bubble keeps two repositories of its own per project: a base that sessions borrow files from and can't change, and a private store for snapshots and commits waiting to be pushed, which agents can't even read. Each session gets a full repository of its own, so it is small and quick. Bubble never writes to your repo, except when you press **Bring into my folder**, which adds one new branch. *Why:* linked Git worktrees share branches and settings, so one session could change another's branch or yours. *Instead of:* linked worktrees, as T3 Code and Bubble's team tasks use. *Tested* with real Git in throwaway folders: on the Bubble repo a new copy took 0.6 s, and on a made-up 50,000-file repo 17.5 s. *Cost:* more to build, and large repos need a faster way to copy files. "Work in my folder" comes later, if at all.
- **decision: D6, Bubble sets up the copy.** A setup command, local files you tick, ten ports, a compose project name and copy-on-write dependencies. *Why:* missing `.env` and `node_modules` is a leading practical complaint about T3 Code. *Instead of:* leaving it to a script the person must write.
- **decision: D7, three access levels in words (Ask first, Edit files, Full) plus a Plan switch.** Edit files is the default. The level is always shown. Full is granted at the computer. *Why:* T3 Code starts at full access and hides the label there. *Instead of:* four modes, or each harness's own mode names.
  - The level a run gets is the lowest of the agent's own limit, the session, Plan, the computer's grant and what the sandbox can enforce. If a level can't be enforced, the run doesn't start.
  - Full for Code is its own grant: this agent, this project, this computer.
  - Agents set to read-only keep that limit: they can't be picked in CODE-1, and from CODE-2 their sessions are locked to Plan.
  - CODE-1 offers Edit files and Full. Ask first needs live approvals and arrives in CODE-2.
- **decision: D8, approvals are live, and a card outlives its process.** *Why:* a run that ends at every question is slow, and a card that expires is worse. *Instead of:* today's automatic answers. Typing never denies by itself; the button says "Deny and send".
- **decision: D9, a numbered journal on the node, acknowledged by the hub, and a change log for clients.** *Why:* the harness and the database are on different machines, so events can be lost between them. *Instead of:* full event sourcing, which T3 Code pays for and then prunes after about a day (ARCH-03).
- **decision: D10, a hub restart cancels nothing.** Only a restart of the computer's own service interrupts its runs. *Why:* hubs update themselves while agents work.
- **decision: D11, work for a computer is a durable job.** Offline parks it. Stop has its own lane. Commit, push, PR and merge expire after ten minutes undelivered. If Bubble can't tell whether something finished, it says so and never repeats it by itself. *Why:* nobody wants a push to happen hours later by surprise.
- **decision: D12, four sessions at once per computer.** *Why:* today one agent's coding work runs one at a time. Four is a cautious start until memory is measured.
- **decision: D13, the queue and drafts live on the hub, and the button says what it will do.** Enter steers where the harness can, otherwise queues. Alt+Enter does the other. *Why:* in T3 Code drafts stay in one browser. *Instead of:* interrupting a run to imitate steering.
  - Drafts are also kept on the device first, so typing never waits for the network.
- **decision: D14, checkpoints are hidden Git snapshots in the project store, and the hub keeps the patch.** *Why:* a harness's own file history misses changes made by commands and sub-agents, and review has to work while the computer sleeps. *Limits:* ignored files are not captured, and LFS and submodules are unproven.
- **decision: D15, the default diff is everything the branch changed, new files included, with words highlighted and whitespace shown.** First choice of library is `@pierre/diffs` (Apache-2.0), second `react-diff-view` (MIT). *Why:* T3 Code hides whitespace and starts with every file closed (DIFF-44, DIFF-45).
- **decision: D16, commit, push and PR run on the computer with the person's own Git and `gh`.** GitHub only. *Why:* no GitHub token to guard on the hub. *Instead of:* a Bubble GitHub App, which would allow PR work while the computer sleeps and would need a central service.
  - The sheet is built from a fixed snapshot. The commit is made from exactly that, and exactly that commit is pushed. Anything that changed meanwhile stays uncommitted.
  - Bubble's own Git commands never run repo hooks. The sheet says when a repo has hooks that were skipped.
- **decision: D17, a session is private to the person who started it, on computers that person owns.** Workspace owners are included in "others". *Why:* code sessions show file contents and command output. *Instead of:* chat's rule, where owners can open private chats. **Share with team** copies a fixed review onto a task; a task never reads from a session. Live sharing comes later.
- **decision: D18, scrub, cap and expire.** The node hides copied env values and common key shapes before anything is written to its journal; the hub hides Vault values before storing. Output is capped and deleted after 30 days. *Why:* agents print secrets, and tool output is most of the data.
- **decision: D19, no shell on your own computer through the hub.** Named commands approved at the computer and run inside a sandbox, plus Open in editor and Open in Terminal. Running one without the sandbox asks at the computer **every time**, because an agent can change the script behind a command you once approved. *Why:* hub-driven shells on personal computers were removed on purpose in 0.1.24, and that reason still holds. See question 1.
- **decision: D20, rows never move by themselves.** A "Needs you" strip lists what is waiting, and the badge counts it. Done, Snooze and Delete are the only ways to put work away. *Why:* moving rows cause wrong clicks, and T3 Code has more put-away verbs than people need.
- **decision: D21, iPhone is native, with five screens.** A notification says only that an agent needs you; tapping it unlocks the phone and opens the request. Showing requests on the lock screen is a setting, off by default. *Why:* commands and paths can be private, and approving something you can't read is worse than waiting.
- **decision: D22, working screens are instant.** Two things animate, for 150 ms: a row's status change and a finished turn folding. *Why:* the owner's standing rule, and T3 Code's own default for panels is 0 ms.
- **decision: D23, personal coding settings move from Chat to Code; team coding stays where it is until CODE-6.** See the table below. *Why:* projects and sessions belong to one person, team work doesn't, and nobody has settled who owns it.
- **decision: D24, the calm work log is shared.** The live step, "Worked for 4m", on-demand output and queue rows live in `apps/web/src/work/`, so Chat can adopt them. Chat's plan decides whether it does.
- **decision: D25, the Skip list.** Workflow builder, issue pages, other Git hosts, stacked PRs, multi-repo projects, review guides, theme editor, Wrapped, environments map, guest links, side chats, device preview, own terminal renderer. *Why:* most of T3 Code's size is here, and none of it is needed to build Bubble.
- **decision: D26, Market owns the app format and the frame; Code owns the project, session and preview pane.** Agreed with the Market plan. No preview runs on the hub's own origin.
- **decision: D27, a code run uses only the AI sign-in already on that computer.** Nothing the hub holds (model keys, plan sign-ins, connectors) is sent to it, and Bubble offers no Claude plan sign-in of its own. *Why:* an agent you may talk to should not carry its owner's accounts onto your computer, and this is how the provider's published terms read to us; that is not legal advice. *Cost:* someone whose only key is saved in Bubble signs in once on that computer. See question 6.
  - The computer's own tool servers (MCP) are off at first. From CODE-3 you can turn them on per project with a yes at that computer, which lists each one by name.
- **decision: D28, code runs may read memory and skills but not write them, until CODE-5.** *Why:* notes can be read by other agents and, in some folders, other people, and a code session is private. *Cost:* an agent doesn't learn from coding until then. See question 4.
- **decision: D29, you can pick any agent you created, and its instructions are fixed until you agree to a change.** What travels is its name, look, role and instructions; it reads only notes both of you may read. If anyone else changes its role, instructions, skills or AI app, the next run asks "Use the new version?". Its own access limit still counts, and being without a limit inside its own computer doesn't carry over. *Why:* someone who can edit an agent should not be able to steer it on your computer. Agents that usually run in their own computer are included, because leaving them out would exclude most of them. This is a deliberate exception to "your devices are tools": code has to run where the repo is.
- **decision: D30, one click on "Fix checks" or "Resolve conflicts" sends the work, and nothing does it without the click.** PR watching marks the session "Needs you". The check output or comment is marked as outside text, the mark sticks to what follows from it, and it never changes the access level. Comments from people who can't write to the repo are only placed in the composer. *Why:* check logs and comments can be written by strangers. *Instead of:* waking the agent by itself, as T3 Code does (GIT-83). That may come later.
- **decision: D31, nothing is deleted outright.** Deleted sessions and their copies sit in "Recently deleted" for seven days, and a rewind first saves everything it will overwrite. *Why:* ignored and copied files aren't in any snapshot, so a clean-looking copy can still hold the only version of something.
- **decision: D32, permissions, trust and budgets are shared with Chat; storage is not.** One run-pass module, one trust mark, one ledger (`usage_ledger`, Chat plan 5.1). A person's own messages are never held for budget; agent-started sessions, PR watching, titles and commit text count. *Instead of:* a second permission system inside Code.

- **decision: D35, each session has its own AI app state, and secrets go by private file.** Your own settings, hooks and tool servers for that app are never writable from a session, sign-ins are renewed outside the fence, and the keychain is closed inside it. *Why:* a file left in a shared settings folder would be run later by your own AI app, outside the fence. *Cost:* sign-in work for each app, and an app that can't do it isn't offered below Full.
- **decision: D36, whatever leaves the fence uses a clean checkout.** Running without the sandbox, Open in Terminal and Open in editor work in a folder Bubble makes from a snapshot, which agents can't touch. *Why:* an agent controls the Git settings, hooks and ignored files in its own copy, and your terminal or editor would run them. *Tested:* a planted setting ran from the agent's copy and did not from a clean checkout. Each unsandboxed run gets a fresh one. *Cost:* more disk and a second install, and your own edits there don't flow back yet.
- **decision: D34, an agent can read only what it needs.** The fence blocks the home folder and opens the session's copy, its temp and cache, the AI app's own sign-in, the programs it runs, and folders you add at the computer. *Why:* Edit files is the default and has network, so whatever an agent can read it could send. *Instead of:* hiding a list of known sensitive places, which misses everything nobody thought of. *Cost:* some tools will need a folder opened once.
- **decision: D33, Code runs on Mac and Linux first; Windows waits.** *Why:* everything below Full depends on a sandbox (the "fence") that Bubble doesn't have on Windows, and making Full the only choice there would break the safety promise. People on Windows can still open, read and steer sessions that run on another computer. *Instead of:* relying on each AI app's own Windows sandbox, which would differ from app to app.

### What works in which milestone

| | CODE-1 | CODE-2 | CODE-3 | CODE-4 | CODE-5 |
|---|---|---|---|---|---|
| Access levels | Edit files, Full | + Ask first, Plan | | | |
| Model and effort per session | yes | | | | |
| While it runs | Queue, Stop | + Steer, approvals, questions | | | |
| Snapshots | recorded | Changes, Last turn, rewind | | | |
| Git | the agent commits; **Bring into my folder**; you push as you do now | same | Commit, push, PR, merge | | PR watching |
| Commands | setup only | | Run | | |
| Notifications | | desktop, browser | | iPhone | |
| Screens | desktop, browser | | | iPhone | |
| Who can start a session | you | | | | + your agents, when you asked |
| Where | your Macs and Linux computers | | | | + Bubble Computers |

### What moves out of Chat

| Today in Chat | Goes to | When |
|---|---|---|
| Terminals view | Code, and still under Computers | CODE-1 |
| Model, effort, access for your own coding work | Per session, in Code's composer. The agent isn't changed | CODE-1, CODE-2 |
| Context meter | Code's header; Chat keeps its warning when nearly full | CODE-1 |
| Co-author line, sandbox network, shell environment, output style, verbosity | Code's project settings, under Advanced; network and environment are enforced on the computer | CODE-3 |
| Team "Code repository" and "Base branch", task diff, checks and merge | Stay | CODE-6 decides |
| **Stays in Chat:** agent name, look, instructions, memory, connectors, harness setup and its sign-in terminals, permissions for chat work | | |

Nothing leaves Chat until its replacement has shipped and works for people who had it.

## Fit with the other plans

What Code waits for, and what waits for Code:

| This | Needs | From |
|---|---|---|
| CODE-1 | Secrets by private file, the "Start again" hold, the rollout switch | Chat C0 |
| CODE-1 | One run-pass module | Chat C1, or Code builds it first |
| CODE-4, alerts while the app is closed | The push relay | Draft PR #277 |
| CODE-5, projects in Bubble Computers | Separate homes for agents | Chat C4 |
| CODE-5, previews and **Use as an app** | The app format and frame | Market M1 |
| CODE-5, **Publish** | The public Market | Market M4 |
| Chat C4, moving coding checkouts | `builder-checkout.ts` | CODE-0 |
| Chat C8, retiring the terminals view | Its replacement | CODE-1 |

CODE-0, CODE-2 and CODE-3 wait for nothing outside this plan.

| Topic | Chat | Market | Code |
|---|---|---|---|
| Where work runs | Every agent gets a Bubble Computer; personal devices are reached as tools | | Coding runs **on the computer that holds the project**, chosen per project. This is the one place where the computer matters to the person, so it is asked once, when the project is added |
| Computers inside Bubble Computers | Owns separation between agents | | Waits for it before putting projects there (CODE-5) |
| Advanced settings | One Advanced fold | | Shows model, effort and access openly: here they are the work |
| The switch | First place, and home | Third place. A full page with "Your apps" and "Browse"; opens from Explore until the switch ships; called "Apps" on iPhone | Owns the switch (D1) |
| The word "apps" | Follows Market's meaning | Things people build | Uses "AI app" only where a sentence needs it |
| App previews | | Owns the format, frame and bridge. Its frame has an opaque origin even though the hub serves the files | Owns the pane, and uses Market's rules unchanged. The computer sends the built files to Market's preview route only when the session's owner opens the preview. One live app per page, always: a preview closes any other live app, and the other way round |
| Run passes, trust, budget | Owns the model (4.0, 4.1, 5.1) | Uses it | Uses the same module and ledger, with its own list of routes. Whoever needs the module first builds it |
| Git from a VM | C4 moves clones into agents' private homes | | Commits cross as Git bundles streamed by the node. One module, `apps/node/src/builder-checkout.ts`, used by CODE-0 and C4, agreed before C4 starts |
| Answering from a notification | In the app only | | In the app by default. Buttons appear only if you turn on "Show requests on the lock screen" |
| Encrypted sign-ins on your computer | Can't be protected from a harness that reads everything | | So at Edit files and below, hiding Bubble's data from code runs is a release gate for CODE-1. At Full it can't be promised, and the grant says so |
| Leaving Chat | Code features stay until the replacement has shipped | | Same rule |
| Team coding | Keeps the engine | | Stays out until CODE-6 |
| AI sign-in | Model connections for Bubble Computers | | Your own computer: the sign-in already there. A Bubble Computer: Chat's model connection, because that computer is walled off |
| Work nobody asked for | Leaves a card | | Same rule: never starts or wakes a session |
| Notifications | One sender, quiet hours and mute; its table has a row for coding sessions | | Uses that sender |
| Push relay | Shares it | | Shares it; adds two fixed phrases |
| Encrypted saved keys | Owns it | | Stores no keys |
| Passing secrets to runs | Owns it (C0), Code's runs included | | Waits for it before CODE-1, and tests it from inside the fence |

## Open questions for the owner

1. **Do you want a built-in terminal for your own Mac?** Recommended: later, desktop app only, in a window the hub's page can't read, type into or open by itself. Until then Code has Run commands and Open in Terminal. If you can't work without one, it moves ahead of CODE-4.
2. **Should commit and push run your repo's hooks?** Recommended: no at first. Use a Run command for checks.
3. **Is Enter = steer right for you?** Recommended: yes, as in T3 Code, with the word on the button. The other choice is Enter = queue.
4. **Should agents save what they learn while coding?** Recommended: off until CODE-5, then to a notes folder that belongs to the project.
5. **Should Code ever be on by default?** Recommended: no. It is for people who code, so it stays something you turn on, after CODE-3. Turning it off hides Code and leaves projects and terminals alone.
6. **Claude sign-ins.** Two things should be compared with the provider's current terms before CODE-1: Bubble holding model sign-ins for agents, and handing a session a short-lived token that the person's own `claude` renews. If the second isn't allowed, Claude Code in Code needs an API key, or Full access.
7. **Four sessions at once per computer?** To be set by the memory measurement.
8. **Is Mac and Linux first right?** Recommended: yes. A Windows sandbox is a project of its own.

## What was not verified

- Bubble was not run for this plan. Claims about today's behaviour come from its code.
- Whether Claude Code and Codex run properly inside Bubble's own sandbox. Much of the safety design depends on it, so it is tested first.
- Whether each AI app can sign in without the keychain and with a state folder of its own.
- Live approvals, mid-turn messages and plan approval through the Claude Code CLI; the Codex approval policy per level; what each ACP app supports.
- Snapshots with LFS and submodules. Speed was measured once each, without the fence: on the Bubble repo 0.5 s for the first snapshot and about 0.1 to 0.2 s after; on a made-up 50,000-file repo 4.7 s and 0.3 to 0.4 s.
- Every number under Performance budgets is a target.
- The push relay, and anything on a real iPhone.

## Appendix: a verdict for every T3 Code item

The table above explains the items that shape the plan. This one covers all of them. Numbers are rows in [T3_CODE_TEARDOWN.md](T3_CODE_TEARDOWN.md), where each row has its reason.

How to read it: **Match** and **Improve** mean "when Bubble Code builds that part, do it this way". They are not promises to build every item. If this plan doesn't mention a thing anywhere else, it is not in CODE-0 to CODE-5. Where a teardown row and the table above disagree, this appendix already uses the plan's verdict.

| Area | Match | Improve | Later | Skip |
|---|---|---|---|---|
| SHELL | 01-04, 12, 14-18, 20-21, 24-25, 27, 29-35, 38, 43, 46-47, 50-56, 59-60, 63-64, 67, 69-73, 77-79, 81, 83, 85, 89, 95-96, 99, 102, 104-105, 108-109, 113, 115-117, 120, 124, 127, 131, 136-137, 139-144, 148-150, 154 | 05, 07, 09, 19, 22-23, 28, 37, 41-42, 45, 48-49, 61-62, 68, 74-75, 82, 87, 93, 98, 101, 112, 114, 118-119, 123, 126, 128, 146-147, 151 | 11, 13, 26, 39, 57-58, 65-66, 80, 84, 88, 90-91, 97, 103, 106, 110-111, 121-122, 125, 129-130, 132, 134-135, 138, 145, 152-153, 155 | 06, 08, 10, 36, 40, 44, 76, 86, 92, 94, 100, 107, 133 |
| COMP | 02-04, 07, 16-21, 24-25, 27-29, 31, 33-36, 44-46, 49-50, 52, 54-56, 59, 62, 68-71, 78, 80, 83, 85-88, 91, 99-100, 102, 107, 110-111, 114, 116-119 | 01, 06, 09-10, 13, 15, 22-23, 26, 30, 32, 37-39, 41, 47, 51, 53, 61, 66-67, 84, 92, 96, 98, 105-106, 108-109, 121-122 | 12, 14, 42, 48, 57-58, 63-65, 72-73, 76, 79, 81-82, 89-90, 94, 97, 101, 104, 113, 120, 123-126 | 05, 08, 11, 40, 43, 60, 74-75, 77, 93, 95, 103, 112, 115, 127-128 |
| TIME | 01-03, 05-06, 08, 13-21, 23, 25-26, 28, 31, 34-36, 39, 41-42, 47, 49-52, 54, 56-60, 62-63, 65-73, 77-78, 82-84, 86, 90, 93, 95, 97-99, 104, 106 | 04, 07, 09-11, 22, 24, 27, 29-30, 32-33, 37-38, 40, 55, 61, 64, 74-75, 80, 94, 96, 100-101, 105 | 43-45, 48, 76, 79, 81, 85, 87-88, 91, 102-103, 107 | 12, 46, 53, 89, 92 |
| DIFF | 02, 04-06, 10-12, 17-19, 21, 23, 26, 28-29, 31-34, 37-38, 41-43, 46-48, 52, 54, 56, 58-65, 68-70, 73, 75-76, 78-84, 86, 88, 91-92, 95-96, 98, 100, 109-110 | 03, 07-09, 13, 16, 20, 22, 36, 39, 44-45, 49-51, 55, 57, 66, 71, 74, 77, 85, 90, 93-94, 97, 102, 105, 108 | 15, 27, 35, 40, 53, 67, 72, 87, 89, 103-104, 106 | 01, 14, 24-25, 30, 99, 101, 107, 111 |
| GIT | 03, 05, 07, 09, 11, 13-14, 19-22, 25-28, 30-33, 38-39, 42, 44-45, 58, 63-66, 68, 70, 80-82, 96-97, 102, 106, 109-110 | 01, 04, 06, 08, 10, 12, 15-18, 29, 34-35, 37, 41, 46, 50-51, 56, 60-62, 67, 71, 73, 83-84, 95, 98, 101, 104-105, 107 | 23-24, 36, 40, 43, 47-48, 52, 54-55, 57, 69, 72, 74-77, 79, 87-89, 91-93, 99-100, 103 | 02, 49, 53, 59, 78, 85-86, 90, 94, 108 |
| TERM | 01, 03-04, 10-16, 18-19, 21, 23-35, 37-38, 40, 42, 47-49, 52-54, 56, 59-60, 65-66, 70-71, 74-75, 82-84, 87-90, 92-94, 98-101, 104-106, 108 | 05-09, 20, 22, 36, 39, 43, 45, 50, 55, 58, 63, 67-69, 86, 91, 97, 103 | 02, 41, 44, 46, 57, 62, 80, 85, 95, 102, 107 | 17, 51, 61, 64, 72-73, 76-79, 81, 96 |
| SET | 01-02, 05-06, 10-11, 19, 22-28, 31, 34, 37-38, 45, 51, 53-55, 57-58, 62, 65-68, 73-75, 82-84, 94, 98-102, 138, 141, 148, 178, 213, 223, 228, 236, 238, 241-242, 255 | 03, 08, 14-15, 17-18, 21, 29, 32, 35, 39-40, 44, 47, 52, 70, 72, 78, 80-81, 93, 96, 105, 108-109, 120-121, 144-145, 175, 177, 182, 191, 196, 205, 211, 221, 237, 247 | 04, 30, 33, 41-42, 46, 56, 59-60, 69, 71, 76, 86, 91, 95, 103, 106-107, 134, 146-147, 153, 163, 166, 172, 176, 188, 194, 198-199, 204, 207, 214, 220, 224-225, 231-232, 234, 246, 251, 254, 256 | 07, 09, 12-13, 16, 20, 36, 43, 48-50, 61, 63-64, 77, 79, 85, 87-90, 92, 97, 104, 110-111, 122-133, 135-137, 139-140, 142-143, 149-152, 154-162, 164-165, 167-171, 173-174, 179-181, 183-187, 189-190, 192-193, 195, 197, 200-203, 206, 208-210, 212, 215-219, 222, 226-227, 229-230, 233, 235, 239-240, 243-245, 248-250, 252-253 |
| VIS | 01, 06, 15, 19, 21, 23-26, 28-32, 34, 36-38, 40-42, 45, 47-52, 54, 56-61, 64, 66-67, 70-72, 75-77, 79-82, 84-87, 90-91, 93-95 | 02-05, 12, 18, 20, 22, 27, 33, 35, 39, 46, 53, 55, 63, 69, 73-74, 78, 89 | 11, 17, 43, 62, 68, 83, 88, 92 | 07-10, 13-14, 16, 44, 65, 96-97 |
| ARCH | 01-02, 04, 07, 09-12, 15-16, 18, 20, 22-23, 25-27, 34-39, 42, 44, 46, 49, 54-55, 59-60 | 03, 05-06, 08, 14, 17, 19, 21, 28, 31, 41, 47, 57-58 | 13, 24, 29, 32-33, 43, 50, 52, 56, 61 | 30, 40, 45, 48, 51, 53, 62 |
| MOB | 01-03, 06, 08-09, 11, 13-14, 17-21, 23-25, 27-28, 31, 33-36, 39-42, 45, 47, 49-50, 52-54, 61-65, 67-68, 70, 72, 74-76, 80, 83, 85-86, 88, 90, 92-98, 100, 102, 107, 109-116 | 04, 07, 12, 15, 22, 29, 32, 38, 48, 55, 71, 73, 77, 79, 87, 91, 99, 106, 108 | 16, 26, 30, 37, 43-44, 51, 57-58, 60, 66, 69, 78, 81-82, 89, 101, 103 | 05, 10, 46, 56, 59, 84, 104-105 |
| RUN | 03, 10-13, 15, 17-20, 22-23, 25-27, 29, 32-33, 37-38, 41-42, 49 | 01-02, 04-06, 08-09, 14, 16, 21, 28, 30-31, 34, 36, 39-40, 43-45 | 24, 46 | 07, 35, 47-48 |

Totals: 594 match, 287 improve, 203 later, 207 skip, 1,291 in all.
