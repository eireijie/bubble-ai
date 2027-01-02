# Bubble Chat plan worklog

Append-only. Add a timestamped entry after every meaningful step: what was done, what was read, decisions and why, what the subagents did, review findings, and what's next. Never delete history.

## 2027-01-01 03:00 ET: setup (Grok Bot)
- Created worktree ~/kodi-plans on branch plans/chat-code-market from origin/main (fe9b6988, "Merge pull request #286 from eireijie/claude/release-0-1-25").
- Copied HOW_BUBBLE_WORKS.md and BUBBLE_FULL_HISTORY_AUDIT.md into docs/plans/, and wrote docs/plans/CONTEXT.md.
- Added subagents .claude/agents/builder.md (sonnet, effort high) and .claude/agents/researcher.md (haiku, which resolves to claude-haiku-5-5).
- Session launched: Opus 5.6 orchestrator, effort high.

## 2027-01-01 03:08 ET: read-in (Opus orchestrator, Chat session)
- Read: CONTEXT.md, HOW_BUBBLE_WORKS.md (all), BUBBLE_FULL_HISTORY_AUDIT.md (main findings, release gates, categories 2 and 3), docs/agents-work.md, docs/computers.md, docs/connector-events.md, docs/platform-parity.md, docs/mods.md, start of docs/memory.md, packages/core/src/types.ts (AgentSettings and around), table list in apps/hub/src/db.ts, file lists for hub, web and iOS.
- First finding, which shapes the plan: most of "always-on, cheap model first, daily budget" is ALREADY in main. `apps/hub/src/background.ts` + `triage.ts` + `watches.ts` + `page-diff.ts` + `limits.ts` do no-model polling → small-model sort → full check, with per-agent daily token and check limits. So the Chat plan is mainly consolidation and gap-closing, not a new engine.
- Second finding: saved browser sign-ins need encryption of our own. The owner's "MUST be encrypted" is real new work.
- Third finding: "EVERY agent gets a computer" reverses an existing choice (`headless`, `runIn`, `noShared`, `waitsForShared` in AgentSettings; shared VM default from Nov 2026). Needs a migration, and a resource answer for many desktops on one machine.
- Next: four Sonnet builders read code (proactive engine; computers and browser profiles; agent creation/profile/settings UI; home, widgets, notifications, App Shortcuts). Two Haiku researchers check the web (encryption at rest options per OS and for containers; iOS/Android widget, App Shortcuts and background limits, plus small-model pricing and prior art).

## 2027-01-01 03:06 ET: research fan-out started
- Sonnet builders, read-only: (1) proactive engine, (2) computers and browser profiles, (3) creation/profile/navigation UI, (4) widgets, notifications, context portability, voice boundary, approvals.
- Haiku researchers: (5) encrypting browser profiles, (6) widgets/shortcuts, push relays, small-model prices, always-on prior art, prompt injection.
- Their fact sheets come back to the orchestrator, who checks the key claims in the code before using them.

## 2027-01-01 03:08 ET: three of six reports in
- Haiku, encryption: Chrome on Linux without a keyring uses a fixed built-in key, and site storage is plain files either way, so whole-profile encryption is needed. fscrypt and LUKS need privileges; gocryptfs needs /dev/fuse, unproven on Apple container and Docker Desktop; "RAM + encrypted archive" works everywhere but loses data on a crash. Hosted rivals (Browserbase, Kernel) claim encrypted profiles. Electron safeStorage falls back to an unprotected key on Linux (basic_text), which we must refuse.
  - The researcher's claim that Chrome's "basic" store is plain text comes from an old Chromium page. The plan will say "not real protection" and not lean on the exact detail.
- Haiku, widgets/push/models/prior art: iOS allows at most 10 App Shortcuts per app (Apple DTS forum, not a docs page); Android pinned shortcuts from API 26; Mattermost and Matrix send only an id through the push relay; OpenClaw heartbeat cost complaints support "don't wake a model on a timer". Haiku 5.5 and gpt-6-luna prices are still to be checked by me.
- Sonnet, proactive engine: full pipeline, routes and nine gaps.
- I checked the claims the plan leans on in the code myself, and they hold: the sort timeout counts from created_at, so a sort that waited for an offline device is cancelled (triage.ts sweep); follow-ups are marked done while what they carry is only in memory (background.ts pendingFollowups); routines and team schedules only stop at a reached plan limit, not at the daily budget (routines.ts, team-schedules.ts); undelivered previews are wiped after 24h and events attached to a queued run after 7 days (watches.ts prune). One more, about what a sort may use, is in the private notes.
- Decision: the plan fixes these first (a reliability milestone) before adding any new always-on feature.
- Waiting for: computers, UI, widgets/notifications/context reports.

## 2027-01-01 03:09 ET: UI report in
- Sonnet, UI: on web the compact New agent sheet shows name, harness, model and "Runs on" by default. The iPhone short sheet shows "Runs on". Harness is also asked in onboarding. The profile's Setup tab shows model, effort, fast mode, harness, computer and permissions with no Advanced fold. "Simple/Advanced" is three unrelated switches, and `UserPrefs.experience` hides nothing. The iPhone has two overlapping computer pages. The full rename table and the list of code features to move to Bubble Code are in the report and go into the plan.
- Decision: one "Advanced" fold, built the same way everywhere, replaces the three switches. Code view, terminals, task review/merge and team repo fields are handed to Bubble Code; sign-in terminals stay in Chat.
- A web-fetch agent is checking small-model prices on the official pages.

## 2027-01-01 03:10 ET: prices confirmed, computers report in
- web-fetch, from the official pricing pages: Haiku 5.5 $0.10 in / $0.50 out per million tokens (up to 100K prompt); gpt-6-luna $0.10 / $0.50. Big models: Sonnet 5.6 and gpt-6.1-sol $2 / $10, Opus 5.6 $4 / $20. So a small model costs about 20 to 40 times less.
- Sonnet, computers: on the shared VM each agent ALREADY has its own screen and Chrome profile, but agents there aren't separated from each other the way the plan needs. Specifics are in the private notes.
- I checked that report against docker/computer/ and docker.ts, and it holds. Separating agents on one computer, and encrypting saved sign-ins with a key that isn't kept beside them, come before the Bubble Computer is called finished.
- Decisions so far:
  1. "Bubble Computer" = one computer per person with a desktop AND a Linux user per agent. "Private computer" = its own container/VM. That keeps the owner's two names meaningful: ordinary separation versus a hard wall.
  2. Browser profiles live in memory inside the computer and are sealed by the node on the host. The key never enters the container, and opening needs a share from the hub and a share from the device's key store. FUSE, LUKS and fscrypt are rejected as the base because they need extra privileges or don't work on every engine.
  3. `window` computers stop keeping sign-ins at all (temporary profile).
- Waiting for the last report (widgets, notifications, context, voice boundary).

## 2027-01-01 03:13 ET: last report in, design fixed
- Sonnet, widgets/notifications/context: full fact sheet. I checked the main claims in the code, and they hold: pushes for direct chats don't respect mute, approval pushes need to go only to people who can decide, and some saved keys still need sealing (specifics in the private notes). Draft PR #277 has a push relay for self-hosters; its alerts pass through the relay as readable text, as its own doc says.
- My own checks:
  - Full background checks ALREADY run on the small model by default (hub.ts, checkModel), and nothing escalates to the agent's main model. So the missing half of the owner's idea is the escalation, not the cheap checks.
  - "Ask before" rules need enforcing in code, not only in the prompt. Open PR #207 (claude/action-gate) starts on this, but it dates from Nov 30 and conflicts with main. The plan rebuilds it on current main.
- Design fixed in a brief all drafters follow. Main decisions: four stages (Notice, Sort, Look, Act); one budget ledger; Bubble Computer per person with a Linux user per agent; sealed browser profiles with a split key; one Advanced fold; context kept on the hub; milestones C0 to C8, each behind a flag that is off by default.
- Kept in mind from the other sessions' worklogs: the word "apps" already means connectors and harnesses (Market). Code found no project object and will need the Code view.
- Next: the four builders draft their sections from the brief into the session scratchpad; I merge, cut and check.

## 2027-01-01 03:15 ET: the repo is public, so details were moved
- The Code session pointed out that this repo is public. I confirmed it with `gh repo view`; nothing from this branch had been pushed yet.
- What changed: working specifics of weaknesses not yet fixed in the released version were reworded in the entries above, and the owner's name was replaced. The unedited original is kept in the git-ignored .claude/private folder, so no history is lost. This is the one exception to append-only, made before the first push.
- Rule from here: the pushed plan says what gets hardened, in what order and how we'll test it. It doesn't say how to misuse today's version.
- Not staged by me: CONTEXT.md, HOW_BUBBLE_WORKS.md and BUBBLE_FULL_HISTORY_AUDIT.md. They hold private quotes and local paths, so the owner decides whether they're published.

## 2027-01-01 03:17 ET: always-on part drafted (Sonnet builder)
- The builder drafted the section from the brief and challenged it. Accepted corrections:
  - Only Sort can run with every device off. Look and Act need a device, so "always on" must say so honestly.
  - Stopping a run at 3x its reserve isn't possible today for Claude Code and Codex, which report usage at the end. The plan caps tool calls per stage until they report while running.
  - ACP harnesses can't be made tool-less by refusing permission requests. They use the hub-direct checker, or skip Sort.
  - Unknown apps can't start a generic watch without a model once: a per-app table, else the agent picks the tool one time.
  - Proven bug fixes in C0 ship without flags. Only behaviour changes get a flag.
  - `origin` has to travel with follow-ups and tasks too, or work started by outside content loses its mark.
- Waiting for: computers and sign-ins, screens, context/notifications/widgets.

## 2027-01-01 03:18 ET: computers and sign-ins part drafted (Sonnet builder)
- Accepted corrections to my brief:
  - Running the harness INSIDE the agent's computer moves from C6 into C4. Separation and sealing only mean something for agents that run inside, so the product may only claim them for those.
  - Existing containers never pick up a new image by themselves. C4 needs one recreate per computer, which loses system packages installed inside. People are warned first.
  - On a server that holds both hub and node, both key shares sit on one disk. The plan says "weaker" there instead of claiming more.
  - A page read every 30 minutes would keep waking desks that stop after 15 idle minutes. Reads get batched and spaced by what the host can carry.
  - A computer belongs to one person per workspace, and whoever runs the host machine can still read it. The app says so when the host isn't the person's own.
  - "Refuse an older sealed file" now means older than the last one the hub acknowledged.
- Five spikes come before C4 and four before C5, each with a fallback, because engine behaviour (Docker, Podman, Apple container) can't be settled by reading code.

## 2027-01-01 03:20 ET: first full draft of BUBBLE_CHAT.md
- All four parts came back with a "problems with the brief" list. I merged them, wrote the summary, architecture overview, risks, open questions, 22 decisions and the fit with the other plans myself, and settled the conflicts:
  - Running inside the computer now lives only in C4.
  - Session epochs go in the session name the hub already sends, so old nodes work too.
  - Chat summaries get their own sweep on the hub: nothing fires when a chat ends today, and the memory pass doesn't always run.
  - A new rollout switch is a C0 task, because features.ts holds Marketplace items, not hidden switches.
  - The screens draft cut onboarding pages the owner had approved (Mac access, Apple apps, Introduce yourself). I put them back, and turned the Simple/Advanced page into an open question.
  - Added: agents watch by default, what "always on" can really promise, whose budget is charged, and a real Set up button, since a plain Mac can't run a computer today.
- Checked by script: every file path cited exists, apart from new files the plan proposes. No names, local paths or weakness details in the text.
- C0 gained a role check: who may change an agent, see its computer and answer its cards. Specifics are in the private notes, and I'll raise it with the owner directly.
- Next: independent review with codex, gpt-6.3-astra, read-only.

## 2027-01-01 03:26 ET: review round 1 (codex, gpt-6.3-astra, medium, read-only) and the fixes
- The model was accepted. Result: 4 P0, 13 P1, 12 P2, 6 P3. Almost all were fair. It saw the Market plan, but BUBBLE_CODE.md didn't exist yet.
- **P0.1, the gate can't keep its promise:** work started by outside text now gets no shell, web or browser at all, and asks for more on a card. A yes names one job and its sites. The promise was reworded to exactly what can be enforced. New table of what each stage may use (4.0), tested on every surface.
- **P0.2, runs aren't identified well enough:** a pass per run, checked by the hub, in C1 before anything depends on it. The per-run file the tool server already reads can carry it.
- **P0.3, unsealed fallbacks:** removed. No sealing means a temporary browser. Migration seals before any browser starts, and going back never writes plain files.
- **P0.4, a shared agent could use someone else's accounts:** a desk now belongs to an agent and a person. Others get a guest desk unless the owner names them.
- **P1s:** endings and models go by stage; separate facts instead of one "origin" label; every outward action is written down first and an uncertain one is never repeated by itself; each item has its own outcome; the budget is called a brake, not a cap, and belongs to one person; the exact list of what a direct sort sends; deleting a message also ends the open session; computers move side by side with a health check; "sign out everywhere" became "Forget sign-ins", which is what it does; coding checkouts get their own way across; old nodes get no outside-started work; one read-or-write rule shared with Market.
- **P2s and P3s fixed:** app-owned widgets, Market's link form, app questions count on the budget, old computer requests still work, no "No computer" choice for new agents, harness and place chosen together, catch-up per service, limits on what waits, per-person Live Activity text, buttons per item, summary as its own stage, switch dependencies, the Advanced row no longer names the harness, quiet hours merged, the message size rule, and a cost example that fits the budget.
- Decisions D23 to D27 added. Before-and-after copies and the full review text are in the private folder.
- Next: round 2 with the same command.

## 2027-01-01 03:31 ET: review round 2 (gpt-6.3-astra) and the fixes
- Result: 5 P0, 12 P1, 10 P2, 5 P3. It now also compared the Code and Market plans. The first round's P0s were mostly closed; the new ones go deeper into the same area.
- **P0s:**
  1. A yes was too broad. Now every extra (browser on named sites, commands without internet, devices, full tools) is its own tick, and the promise names them.
  2. Only the browser was split per person. Now everything a run gets is worked out for the person it's for: connectors, desk, open session, device yes. Guests get a desk each.
  3. Trust changing halfway couldn't be enforced. Now work with nobody there always starts restricted. An ordinary chat keeps its tools, everything that goes through the hub tightens, and the plan says plainly what that doesn't cover (D28), with a switch for more caution.
  4. Old profiles may not belong to one person. With more than one person, agents start signed out; with one, they're asked.
  5. Apps asking an agent: added the `question` stage with no tools, memory or history, as the Market plan defines.
- **P1s:** passes instead of agent tokens everywhere, shared with Code as one module; device yes per job; session names include the person; budget overrun stated as at most 3 runs; budget tables; what the action record can and can't cover; retention limits and sealing ship in C0 with the longer waiting; browsers stay off during a move; running on the Mac is said before Create and for as long as it's true; missing key file handled without making a new one.
- **P2s and P3s:** per-change verdicts, late schedules, shared classifier with Market's order, where deleted text can still live, context sized to the real window, external dependencies table, app notifications, isolation tests block the release (an engine that fails gets a container per agent), situations tested by script before the personas.
- Lined up with Market's latest text: link form `wisp://app/<install id>`, and app widgets in Market's own table.
- Next: round 3.

## 2027-01-01 03:37 ET: review round 3 (gpt-6.3-astra) and the fixes
- Result: 5 P0, 13 P1, 10 P2, 5 P3. It went past single runs to things that last: saved passwords, storage access, old browser copies, generated memory, schedules, other systems.
- **P0s:**
  1. Everything lent to an agent, not only connectors, now needs two yeses: the person may use it, and the agent was given it. Saved passwords, storage, Drive, attachments and standing yeses are in the table, and anything not listed is refused. Until desks can be kept apart, other people's requests get no computer.
  2. A page read names the desk, watch and person, and the hub checks all three first.
  3. A yes covers exactly what was shown, using the Market plan's approval contract.
  4. Unattended work can only offer a coding session. The mark, job, budget and access travel with it.
  5. A table of every place a browser sign-in can be, what happens to each, and a check at every start.
- **P1s:** jobs, so a yes belongs to one piece of work; marks follow messages, skills and generated memory; jobs for restricted runs are built from nothing; passes are ordinary token rows with a label, as Code planned; numbered actions; schedule times as rows; one run holds an item at a time; a table of what may start under which limit; summaries know their sources; what can't be switched back off; old sign-ins start signed out unless only one person ever used that Bubble.
- **P2s and P3s:** all taken. Context counting is more careful, session names are a fixed-length fingerprint, early voice runs go through the same builder with no voice file changed, cards expire, Pause all is defined, and the copy before an update stops the update if it fails.
- The Market session sent five points to line up. All fit, and all are in: run passes for app operations, the classifier order, the outside mark on everything an app returns or posts, lending for agents only, and app questions showing in the app.
- Next: round 4.

## 2027-01-01 03:42 ET: review round 4 (gpt-6.3-astra) and the fixes
- Result: 5 P0, 12 P1, 10 P2, 4 P3. Narrower than before, and several were places where my own text disagreed with itself.
- **P0s:** a connector belongs to whoever signed in to the account, not whoever added it; the device yes is a new grant per job, and the old sentence that kept the current one is gone; passes are refused-unless-listed, with no side doors (steering, retries, nodes, leaving the workspace, voice's early start); the plan now says what Bubble can't see (what a harness reads with its own tools) and treats such runs as marked, and unattended work gets its own folder; looking at a site and using it are separate yeses, and the browser runs as its own user behind a broker.
- **P1s:** host and sign-in chosen together; agents that run directly on a device answer only its owner; nothing is deleted in a move until it's sealed and checked; key shares stay out of every backup; enforcement moved from C2 into C1, with one switch for both; "off" stops new work and never brings old rules back; one approval contract with Market; one ledger table for all three plans; every wake source listed and sent the same way; sessions end when a chat is edited or access changes; a checker choice is for one exact provider, address, account and place.
- **P2s and P3s:** all taken. Changed by this round: with no small model, checks wait and the person is asked, instead of quietly using the big one.
- Told the Code and Market sessions about the ledger table and the approval states.
- Next: round 5.

## 2027-01-01 03:47 ET: review round 5 (gpt-6.3-astra), and a simplification
- Result: 5 P0, 13 P1, 10 P2, 5 P3. Three of them came from rules that depend on something nobody can prove. Patching those again would only move the problem, so I changed the rules:
  - **Spotting outside text:** no protection depends on it any more. Work with nobody there is always restricted, whatever it reads. The mark stays as a label (D37).
  - **"The person asked for exactly that":** gone. Every change outside Bubble shows the finished thing with one button, or has a standing "Always", never for deletes, payments or unclear ones. This adds a press in ordinary chats, so it's question 12 for the owner.
  - **Whose old browser sign-ins are these:** nobody can tell, so none are carried over and everyone signs in once more (D33).
- **Other P0s:** someone else's request never gets a shell, because the harness holds the agent's AI sign-in; a second wall between a harness and its own browser, with its own test, and no signed-in unattended work on an engine that fails it; one function makes every run, and it refuses a run without its job, person and limits; passes have one table, written exactly as the Code plan writes it, and today's token check can't mistake them.
- **P1s:** key shares out of the schema; old profiles never copied unsealed; older versions refuse a database that needs a newer one; a durable approved state, and the hub sends after a yes, not the agent; grants in their own table; people who leave take their schedules with them; leases so two workers can't send twice; clearer ledger states; checker choice tied to the exact account; what a restored backup switches off; incognito for temporary browsers.
- **From the other sessions:** Market corrected itself on who a connector belongs to (checked in the code, and right), so both plans use connector_accounts. Code's lock-screen exception is now off by default, and Code supplies the module that moves commits.
- **Caught before it went in:** calls accept a spoken yes today. I had written that voice never counts. Voice is off-limits, so that stays as it is.
- Next: round 6.

## 2027-01-01 03:49 ET: round 6 did NOT finish
- `codex exec` stopped partway: "You've hit your usage limit ... try again at 7:59 AM." No findings came back. This is not a clean review. Another model on the same account would hit the same limit, and buying credits is the owner's choice, so I did neither.
- Plan: run the same command again after 7:59 AM. Until then a fresh Claude reviewer, which hasn't seen my reasoning or the earlier reviews, reads the plan against the code and the other two plans. That helps, but it doesn't replace the codex review the owner asked for.
- Put in from the other sessions: team review, merge and repo fields stay in Chat until Code has a design for team work (its CODE-6); only the terminals view and personal coding settings move at C8. `run_passes` is written down once, in section 5.1, and the other plans point to it. Market's operations are now named app.list, app.look, app.change, app.edit and app.preview.
- The shared branch is on GitHub: the Market session pushed it, with my commits up to c588c3d3 in it.

## 2027-01-01 03:54 ET: interim review by a fresh Claude reviewer, and the fixes
- This is not the codex review the owner asked for. It filled the wait until the limit resets. The reviewer was told not to read earlier reviews.
- Result: no P0, 8 P1, 12 P2, 7 wording leftovers, each with exact lines. I spot-checked the code claims, and they held. All are fixed.
- **P1s:** an approved routine could be rewritten by an unattended run (approval is now tied to the exact words, and unattended runs can't write there); Bubble's own tools were missing from the table, including watching a new address; three rules disagreed on who an agent on someone's device answers; teams a person starts keep that person's tools; keeping a browser on one site now pins where the page goes, not what it loads; AI apps connected by web address have a rule; a coding session may wake on a failed check if its person switched that on; a computer move copies only a fixed list, so no sign-in of any kind comes along.
- **Simpler:** because old sign-ins are never carried over, they're no longer sealed and kept. The person gets a week's notice, and they're deleted at the switch-over.
- **P2s:** one shape for the pass table, how a restored backup is noticed, sign-in keys on networks without HTTPS, calls for agents that run inside, computer words appear only when they're true, two switches got a home, a table of what may follow what for outward actions, and Pause described once.
- **From Market:** rows for a press inside an app may have no agent, run or job; operations are app.list, app.look, app.change and app.edit; Market M1 needs only the pass module.
- Next: the codex review again at about 8:03 AM, then the final cross-check.

## 2027-01-01 03:54 ET: lined up with Code and Market
- Code refuses agent-started sessions when a run is unattended or marked outside, and points to Chat 5.1 for the pass table. Sessions waking by themselves on a failed check is now written as "allowed later", because Code doesn't ship it in CODE-5.
- Market no longer relies on passes without a person. Nothing is open between the three plans that I know of. The final cross-check still comes after the codex review.

## 2027-01-01 03:59 ET: Chat takes on how secrets reach programs
- The Code session asked Chat to own one rule for every run on a computer: secrets go by private file or pipe, never in the environment or arguments. Agreed, because it concerns Chat's runs as much as Code's. It's in C0, and it has to be done before CODE-1. The reason is in the private notes.
- I added what the request left open: some AI apps only accept a key from the environment. For those the node hands over a key that's good for that run only, and adds the real one itself.
- Also lined up: code runs leave `stage` empty, Pause all never stops a session a person started, and Code waits for "Start again" after a restored backup.

## 2027-01-01 04:07 ET: two timing fixes from the Code session
- Secret files now belong to a process, not a run: an app kept open between messages can't be given new sandbox rules halfway. The pass inside is replaced at each turn, and an old one is refused.
- Noticing a restored backup, and "Start again", moved from C5 to C0. It doesn't depend on sealed sign-ins, and Code needs it from CODE-1. Later milestones add to what it holds.

## 2027-01-01 04:42 ET: the owner said to go on without codex
- The 8:03 codex run is cancelled. So the codex review never reached "no P0/P1": its last finished round was round 5, and round 6 was cut off by the usage limit. Everything from round 5 was fixed, and an independent Claude review after that found no P0 and 8 P1s, also fixed.
- Last step now: a fresh reviewer cross-checks the three plans and looks for P0s and P1s left by the many edits.

## 2027-01-01 04:46 ET: final cross-check, and done
- A fresh reviewer read all three plans side by side. Result for Chat: 1 P0, 8 P1, and some small mismatches. One P1 each for Market and Code, sent to those sessions. It found no conflict with what the owner asked for.
- **P0, fixed:** if someone backs up the whole data folder, the plan couldn't notice an old backup coming back. Now there are three checks (a rising number that connected computers also remember, a marker file, and a folder that backups leave out), and the backup guide changes in C0.
- **P1s, fixed:** what C0 can really hide for secrets, and what waits for Code's sandbox; the old-pass test moved to C1; Pause all and a first checked list of connector actions are built in C1, because other work relies on them; a fifth ledger call, `sent`; cards for AI apps connected by web address; a test for coding sessions moved to where they exist; routes and tables for actions that were used but never defined.
- **Small ones, fixed:** a notification row for coding sessions, output style and verbosity go to Code, and one name for "Hide message text".
- Script checks: cited paths exist or are marked new, decisions D1 to D39 and questions 1 to 12 are in order, tables are even, no names or local paths.
- **State of the reviews, plainly:** codex finished five rounds and never reached "no P0/P1"; its sixth was cut off by a usage limit, and the owner said to go on without it. Two Claude reviews came after. Everything they found at P0 and P1 is fixed, and the very last fixes haven't been reviewed again.
- **For the owner:** the 12 questions in section 10, and whether the three background documents should be published. Not done on purpose: no PR, no merge, no product code.

## 2027-01-01 04:48 ET: three matching words with Market
- Market and Code have both taken the points from the final cross-check.
- Changed here to match Market: an exact match on the checked list is looked at before the changing-word test; a Look may read only shared team apps that list the agent; "Open an app" waits for Market M3, because iPhones can't open apps before that.

## 2027-01-01 04:50 ET: last four points from Market
- The Market plan is finished. Added here: installed mods keep working once `work` is on (mod.list, mod.run); every run records its person, job and trigger and carries a pass even with `work` off, which Market M1 needs; app_asks are described correctly; the size of the first checked list is Chat's call, and stays as written in C1.

## 2027-01-01 23:20 ET: question 12 answered
- The owner's answer: yes, a card for every outside change, unless a person lets their agent do whatever it wants.
- Added "Act without asking" (4.0, D40): one switch per agent, off by default, covering deletes and payments too. My addition: a separate tick for work done while the person is away, because that work is often started by text from strangers.
- Also changed: the action table, grants, profile row, one route, C1 and C2 tests, risk R1, question 12.
- The owner asked for a view on publishing the three background documents. Suggested: keep all three out of this public repo. They stay uncommitted.

## 2027-01-01: one setting, and a proposed safety check
- The owner asked why not just keep the harnesses' permissions, then agreed to one setting: Read only, Can edit files, Do anything. It replaces the separate "Act without asking" switch (4.0, D40).
- The owner suggested a second AI that compares an action with what was asked, and asks for a password when it looks wrong. Added as a proposal (4.0, question 13) with tests. It can only make Bubble stricter.
- Looked up Jev and one paper on this kind of check, through search summaries only. Jev's speed and price are its maker's claims.
