# Bubble Market plan worklog

Append-only. Add a timestamped entry after every meaningful step: what was done, what was read, decisions and why, what the subagents did, review findings, and what's next. Never delete history.

## 2027-01-01 03:00 ET: setup (Grok Bot)
- Created worktree ~/kodi-plans on branch plans/chat-code-market from origin/main (fe9b6988, "Merge pull request #286 from eireijie/claude/release-0-1-25").
- Copied HOW_BUBBLE_WORKS.md and BUBBLE_FULL_HISTORY_AUDIT.md into docs/plans/, and wrote docs/plans/CONTEXT.md.
- Added subagents .claude/agents/builder.md (sonnet, effort high) and .claude/agents/researcher.md (haiku, which resolves to claude-haiku-5-5).
- Session launched: Opus 5.6 orchestrator, effort high.

## 2027-01-01 03:05 ET: kickoff (Opus orchestrator)
- Read: docs/plans/CONTEXT.md, HOW_BUBBLE_WORKS.md (all), BUBBLE_FULL_HISTORY_AUDIT.md (Market/mods/skills/connectors rows), docs/mods.md, the agent definitions, and the owner's memory notes on Mods removal, the 2026-11-29 vision and releases.
- Facts that already shape the plan:
  - The sandbox starting point exists: packages/core/src/mods.ts + apps/hub/src/mods.ts (QuickJS, 100 ms, 16 MB, no network, three memory capabilities). It has no HTML surface.
  - "Mod" is a retired user-facing word (removed 2026-11-29; former mods are ordinary Marketplace items). The plan must not bring it back; Yug's word is "app".
  - There is no central Bubble server today. Every hub is self-hosted, so a public Market, signatures, payments and universal links all need a NEW central service. That is the biggest hidden cost.
  - Merging to main ships to cloud servers within about a day (HOW_BUBBLE_WORKS section 6), so phases need feature flags that default off.
  - Bubble has no domain of its own yet. The plan needs a domain decision before any Market URL or universal link.
- Next: two researcher (Haiku) jobs (store policy/payments; platform precedents/sandbox/hosting) and two builder (Sonnet) code readings (server side; UI, phone and site), while I read the mod runtime, CSP and auth myself.

## 2027-01-01 03:09 ET: my own reading, and builder #1 (server side) back
- I read packages/core/src/mods.ts, apps/hub/src/{mods,api-mods,mod-build,mcp-watch,app}.ts, apps/web/src/api.ts, and apps/android MainActivity.kt.
- My findings:
  - Apps must never share the hub page's origin: they run in an opaque origin. Hub page policy and the Android native bridge need hardening before any app runs [specifics kept in the private notes].
- Builder #1 (Sonnet, server-side inventory; code reading only, no tests run):
  - There is no Bubble-run catalogue. Sources are the public MCP Registry, a hard-coded connector list, and anthropics/skills + openai/skills on GitHub.
  - No ratings, reports, signatures or scanning anywhere.
  - The hub CAN call connector tools itself with no model: openApp in apps/hub/src/mcp-watch.ts:499 (HTTP directly, stdio through the node). It does not check grants; callers must. No route exposes it to people or apps.
  - No read/write split on connector grants. How read-only is decided needs to be stricter for apps.
  - Grants, saved data and where mod code runs all need to change for a public market [specifics kept in the private notes]. App files must stay out of the service worker's cache.
  - Team templates have no format, version or scrubber. Agent-share codes work only on the same hub.
  - The DB has no schema version; only additive tables plus ADDED_COLUMNS.
- Waiting on: builder #2 (UI, phone, site), researcher #1 (store policy, payments), researcher #2 (precedents, sandbox, hosting).

## 2027-01-01 03:09 ET: builder #2 (UI, phone, site) back
- CORRECTION to my kickoff entry: "mod" is NOT fully retired in the UI. "Community mods" is still on screen (apps/web/src/components/Places.tsx:44, ConnectParts.tsx:27, ExploreMenu.tsx:65, iOS MarketplaceView.swift:54), and the same screen also says "tools" and "Community".
- Naming clash to settle in the plan: the UI already uses "Apps" for connectors (Marketplace header "Apps", #/marketplace/app/<key>), for Apple apps, and "app" for a harness. Yug's new meaning of "apps" (things people build) collides with all three.
- Electron and the web page policy need hardening before they host apps [specifics kept in the private notes].
- iPhone: Marketplace is native; no web surface for app UI, no universal links, no StoreKit, no .bubbleagent import. BubbleVoice.swift:128 has a locked-down WKWebView with a custom scheme handler that is a good pattern.
- Widgets are values only and belong to an agent (agent_id NOT NULL).
- Site: Astro, never deployed, no Market page; no owned domain. No billing, no Bubble accounts, no central service.
- Install rights differ by kind today (owner / member / any non-guest). One package format needs one rule.
- Likely existing bug to record in the plan: a member pressing Add on a skill sends allAgents: true and the hub answers 403 (MarketplaceView.tsx:260,534 vs api-connectors.ts:620).
- Waiting on: both researchers.

## 2027-01-01 03:12 ET: researcher #2 (precedents, sandbox, hosting) back; decisions brief written
- Researcher (Haiku) results used:
  - MCP Apps (spec 2026-01-26, text/html;profile=mcp-app, ui:// resources, postMessage bridge) is the shared standard, and OpenAI's Apps SDK now uses it too. It covers the view and bridge only: no manifest, signing, versions or grants. Its sandbox proxy wants a second origin.
  - CSP cannot stop WebRTC: webrtc 'block' has shipped nowhere, and navigate-to was removed from the spec.
  - Lessons: GlassWorm (auto-update of a trusted package is the attack path), ClawHub (341 of 2,857 skills malicious in Feb 2026, detectors beaten repeatedly), Chrome MV3 (no remote code; an update that wants more is switched off until you accept), Figma (declared network list), my.home-assistant.io (remembering a self-hosted address).
  - Costs: Cloudflare Worker + D1 + R2 about $5/month for the registry; Workers for Platforms $25/month for hosting later. Deno Deploy is being shut down, so it's out.
  - Not verified by the researcher: CSP inheritance for srcdoc/blob, WKURLSchemeHandler origins, WKContentRuleList on custom schemes. The plan avoids depending on these, or tests them in M0.
- My decisions (reasons go into the plan's decision list): one word "app"; one package bubble-app/1; opaque-origin frame instead of a second hostname (self-hosted Bubbles are reached by IP or private names and can't be given one); all network through the hub; no inline scripts, so every script passes the hub and WebRTC can be removed; data keyed to the installation; grants per person; no approval for a private app with no permissions; hubs download the whole signed catalogue and search locally; skills treated as riskier than apps.
- Gave the brief to both Sonnet builders (context kept) to draft the server and client sections as fragments in the session scratchpad. I told them to push back rather than quietly change a decision. I write the architecture, security, payments, milestones, risks and decisions.
- Waiting on: researcher #1 (store policy and payments).

## 2027-01-01 03:16 ET: redacted this worklog before its first push
- The Code session pointed out that eireijie/bubble-ai is a PUBLIC repo. I confirmed it with gh.
- Nothing of mine had been pushed. I replaced specifics about weak spots that are still in the released app with "[specifics kept in the private notes]". The unredacted text is kept whole in .claude/private/ (git-ignored), so no history is lost.
- Rule from here on: the plan states what must be true ("the native bridge answers only Bubble's own page"), not how today's version falls short. Details go in .claude/private/MARKET_SECURITY_NOTES.md.
- I won't stage CONTEXT.md, HOW_BUBBLE_WORKS.md or BUBBLE_FULL_HISTORY_AUDIT.md: the audit holds private quotes and local paths. The Code session is asking Yug.

## 2027-01-01 03:16 ET: sandbox proof run (throwaway script, no product code), and researcher #1 back
- Ran a hostile test page inside the planned frame in Chromium 161, WebKit 27.2 and Firefox 162 (Playwright, scratch folder; copy in .claude/private/market-spike).
- With the planned design, all three engines: origin is "null"; no access to the parent's storage or cookies; fetch, WebSocket, images, beacon, styles, prefetch, popups, top navigation, forms, eval, inline scripts, blob scripts and workers never reached the other server. 0 requests, 0 STUN packets.
- With two parts removed as a control (the shell's frame-src rule and the script prelude), data DID leave through the frame navigating itself in all three, and STUN packets left in Chromium and WebKit. So both parts are load-bearing, not decoration.
- Two problems with my first run, fixed before I trusted it: the STUN control never started gathering (so it proved nothing), and Chromium gave no report. The cause was the form attack: the shell's rule blocked it and Chromium swapped the app's frame for an error page. Without that one attack the full Chromium table matches the others.
- NOT proven: DNS-prefetch leaks (not measurable this way), Firefox STUN (no packets even in the control), real Electron, real iPhone WKWebView, Android WebView, and a busy loop freezing the page. These are M0 work.
- Researcher #1 (Haiku), checked at the source by me where marked *:
  - *Apple 4.7 to 4.7.5 and 3.2.2(i) text. 3.2.2(i) bans an interface for third-party apps "similar to the App Store or as a general-interest collection". Nothing says browsing must be off iOS, and 4.7.4 in fact REQUIRES an index with universal links. CONTEXT.md's reading is a cautious choice, not a rule.
  - *4.7.2: no native platform APIs for mini apps without Apple's permission. 4.7.3: consent "in each instance".
  - Apple's Mini Apps Partner Program is live (15% commission, needs Advanced Commerce API and Declared Age Range).
  - US external purchase links are allowed today; the Supreme Court hears Epic v. Apple on 2027-01-11, so this may change.
  - *Stripe: if Stripe bills sellers directly, the platform pays no Connect fees. If the platform sets pricing, it pays $2 per paid account per month plus 0.25% + 25c per payout. At 5% of a $5 app, Bubble would LOSE about 20c per sale if it also paid the card fee.
  - Stripe Managed Payments excludes marketplaces. Lemon Squeezy shuts down 2027-03-31.
  - Marketplaces usually owe sales tax/VAT on sellers' behalf. Needs an adviser before M5.
- Next: merge the builders' two fragments, write the rest of the plan.

## 2027-01-01 03:17 EST: builder #1 (server side) drafted the server fragment
- Read: the scratchpad BRIEF.md; docs/plans/CONTEXT.md, HOW_BUBBLE_WORKS.md (sections 4 to 8), docs/mods.md; packages/core (marketplace, shop, features, connectors, skills, agent-share, team-flow, mods, access, widgets); apps/hub (marketplace, discover, logos, connectors and their routes, connector sign-in, mcp-watch, watches, device-apps, skill-store, agent-share, share-scrub, mods, mod-build, db, before-update, auth, api, api-computers, store, drive, policy); apps/node (device-mcp, daemon); packages/mcp/src/server.ts. Code reading only; the product was not run.
- Drafted (scratchpad market/server.md; no plan file touched): what exists and what we reuse; hub DDL and D1 DDL; hub routes, bridge methods, MCP tools, Market service routes; files per milestone; pushback.
- Checked: both DDL blocks load in SQLite; a scope CHECK and a workspace cascade behave. SQLite 3.54 check showed INSERT OR REPLACE on a parent row fires ON DELETE CASCADE, so new tables must not have a foreign key to memberships.
- Decided: package bytes as content-addressed files under the data folder; installation id keys all data; per-person grants with a hub-set read/write effect that needs both the tool's hint and its name (or a reviewed list); only whoever added a connector that holds a secret can let others lend it; app logic in a worker thread; paid items use Stripe Connect direct charges (seller is merchant of record, application fee to Bubble) with signed receipts and no DRM.
- Because the repo is public, code-level specifics about the released version are kept out of this log and the fragment; they are in a private scratchpad file for the orchestrator.
- Pushed back on: new versions inheriting permissions; auto-update after a publisher or code change; folder-only notes access for converted mods; relying on a script prelude against WebRTC; matching connector kinds by label alone; link sharing without an account; promising privacy from whoever runs the server.

## 2027-01-01 03:18 EST: client-side draft fragment (Sonnet builder)
- Read: the orchestrator's decisions brief; the web Marketplace, connector, skill, template, Community and shared-agent screens; routing, App, rail, places, Explore, command palette and pop-up sizes; the desktop app's window and permission code; the iPhone Marketplace, Explore, widget and deep-link code; the Android app; the site.
- Drafted (scratchpad, not merged): what exists today per platform and the naming clashes; 15 screens with routes, controls, states and phone versions; files per milestone; eight security requirements (S1 to S8); pushback.
- Decided in the draft, for the orchestrator to accept or change:
  - The place is "Apps" with tabs "Your apps" and "Market", so Explore stays at five places. Marketplace addresses are kept.
  - An open app is a page at #/apps/<installationId>, or a pane beside a chat. Bubble draws the bar, permission sheet and write confirmation outside the frame.
  - Pins in the rail use keys for installations. Never the slug.
  - iPhone shows only "Your apps" (owned or shared), with report, block a maker, age rating, per-app consent, and an index with universal links. No public listings there, and no clipboard or native file picker for apps without Apple's permission.
  - "Connectors" replaces "Apps" for outside services (needs the owner's yes).
- Pushback raised: frame history can break Back; CSP alone may not close every network path; the Android bridge change must work with older hubs; Apple needs a rating field and maker blocking in the package; "Always for this app" is too wide; mods folding at M2 leaves two kinds of app in M1; icons from packages invite fake brands.
- Every new screen must be designed in Claude Design and approved before building.
- Next: orchestrator merges.

## 2027-01-01 03:21 ET: first full draft of BUBBLE_MARKET.md (Opus)
- I wrote: short version, goals, experience, package, architecture, permissions, Market service, money, store rules, milestones, risks, questions, decisions, fit with the other plans, sources. Merged the two Sonnet fragments as sections 3, 7, 11 and 13.
- Pushback I accepted: an agent's new version waits if the app has access (D12); no auto-update across a change of maker or key; "Always" is per action and cleared on any code change (D13); "All notes I can read" as a choice; connectors matched by address, not label; links need an account (D18); no privacy promise against whoever runs the server (D20); rating field and blocking a maker; icons from Bubble's set (D21); mods listed in Your apps from M1; the place is "Apps" with a "Market" tab (Q3).
- Pushback I answered with a test instead: the WebRTC script line. It held in all three engines, nested frame included. Real shells stay in M0.
- Settled between the fragments: scheduled writes without "Always" are refused, not queued; confirmations last 10 minutes; removed apps can come back for 30 days; going back leaves data alone unless the old version can't read it.
- Added to the data model: app_blocks, app_keys (sealed keys the app never sees), passkeys, reports about links, encrypted share links with a use limit. Both SQL blocks load in SQLite.
- Corrected the shared context on one point: Apple does not say browsing must be off iPhone (section 10, D16). The plan keeps the cautious choice anyway.
- Next: commit, push, then the independent Codex review.

## 2027-01-01 03:29 ET: Codex review, round 1 (gpt-6.3-astra, medium, read-only), and the big revision
- Model accepted, no fallback needed. Result: 6 P0, 14 P1, 12 P2, 6 P3. Verdict: keep the direction, redo the security design before M1. I agree with almost all of it. Full text is in the private notes.
- P0s and what I changed:
  1. An agent could get the wrong person's rights (the plan leaned on a helper that guesses). Now every app call needs a running job named by id and asked for by a current member, with no fallback (6.7, 7.2).
  2. Seeing an app and changing its code were mixed up. New table of who may do what (6.7), one function for it, suggestions for everyone else.
  3. Asking an agent was a way around every permission. The agent that answers an app now has no tools, memory or history. Real work goes through your own message box (D23).
  4. "Holds no secret" was used as "safe to lend". Now: only your own connectors, or ones the owner opened. Command connectors are out, apart from a checked list (D28).
  5. The box was claimed too strongly. Reworded as an experiment, M0 is a real security milestone per shell, access stays off on a shell that hasn't passed.
  6. Approvals could be seen or answered by the wrong person. New private approvals, for one person, one exact action, one use (app_asks).
- I checked two code claims behind the P0s myself (requesterOf/currentRun fallbacks; rowHoldsSecrets) and both are right.
- New measurements (throwaway script, 3 engines): a path-limited frame rule works; two apps on one page CAN message each other; the browser's own file picker works in the frame; an endless loop DOES freeze the page, but not in Chromium with separate processes for locked frames. These led to "one app with access at a time" (D24), dropping the file permission as something we can't promise, and the "froze last time" guard.
- P1s: all 14 fixed. Main ones: folder limit inside search itself; agent-private mod data stays private; internet access described as "could be sent there"; keys never follow redirects; grants tied to account and address; one version per shared app; files always arrive as a new app; revocation at every door; limits for the whole hub; converted mods run one way only; background jobs fetch but never act; earlier copies of data are deleted with the person.
- P2s and P3s: all fixed. Skills are text only at first. M3 includes a small first slice of the Market service. M7 is split, and the part that runs without your hub isn't planned until it has its own design.
- Turned down: nothing outright. Softer than the reviewer on one point: actions that look like reads but aren't on the checked list can run if the person ticks them, labelled as unchecked. Blocking them would make most connectors useless in apps.
- Lined up with BUBBLE_CHAT.md at the same time: its rollout switch, action gate, outside mark, budget, deep link format and shortcut file.
- Next: round 2.

## 2027-01-01 03:36 ET: Codex review, round 2 (gpt-6.3-astra), and fixes
- Result: 4 P0, 10 P1, 9 P2, 3 P3. All accepted. The pattern: wherever my rule needed an exception, the exception was the hole. So this round removes features from the first release instead of adding rules.
- P0s:
  1. A job id alone isn't proof of who an agent works for. Apps now need Chat's run pass (C1), and M1 depends on it.
  2. Two different frame rules in one document. There's now one place with the exact headers (7.2). A shell that fails the basic test runs no apps at all.
  3. A shared app could put one person's mail in workspace data. Private access and workspace data can't be in one app for now (D31).
  4. Who added a connector isn't who is signed in. Only accounts you signed in to yourself work with apps; lent ones don't (D30).
- P1s: a yes per agent and app (D34); everything an app returns is outside text, always (D32); notes that steer agents are off limits; apps with access never update silently (D33); data moves to a new shape per person, on a copy, with clear ways back; old mod rows are deleted at conversion; safe rules for reading an agent's folder; no command connectors at all (D28); the shell must announce itself and the page tests its own policy; previews and pictures have a design (6.9).
- P2s and P3s fixed: sharing makes a copy (D35), "uncertain" sends use Chat's table, revocation list format, offline rule only for Market things, a proper database copy, purchase checks at download time, staff accounts and where checks run, one place in the menu.
- M2 is split: M2a (your things, private apps) and M2b (sharing, old mods).
- From the other plans: run passes, outward_actions, connector lending and the general pre-update copy from Chat; the Chat / Code / Market switch from Code (Q3 changed: the place is "Market", with "Your apps" and "Browse"; on iPhone "Apps").
- Next: tell Chat and Code what changed, then round 3.

## 2027-01-01 03:42 ET: Codex review, round 3, answers from Chat and Code, and fixes
- Chat and Code agreed to all alignment points. Chat asked me to keep its state names, so approvals now use: waiting, approved, running, done, failed, uncertain, denied, expired.
- Round 3 result: 4 P0, 11 P1, 9 P2, 4 P3. All accepted. They're about how rules behave across versions, people and sign-ins.
- P0s:
  1. The field I used last round to prove whose account a connector uses doesn't prove it. I checked the code and the reviewer is right (details in the private notes). Market now needs its own record, written only when a sign-in succeeds (connector_accounts).
  2. A manager could swap a shared app's code and keep everybody's yes. A yes now covers one exact version, for each person (D33).
  3. Private data from an old version could end up in a later, shared version. Apps now have a fixed class: closed, personal or team (D31).
  4. "GET" isn't proof that a request is harmless. Unattended use of your key needs a checked service (D38).
- P1s: one approval record and one executor, owned by Chat (D36); what "no access" means is now a class; notes folder is no longer given by default; who can read a folder is shown; agent state from old mods is sealed for 90 days instead of guessed at; Market skills don't get links to remote scripts; closed sessions and a list of traces after a skill is revoked; M1 has no logic.js and no jobs (D37), so its needs match its tables; M0 may pick another design.
- My own mistake, caught by the review: an edit last round had deleted the app_calls and app_schedules tables. Restored. The SQL check now lists the tables so a loss shows.
- P2s and P3s fixed, including bubble-agent/2 for carrying apps, whose purchase it is on a shared Bubble, signed files, a removal order, and a contract for what Code's runs may do (one operation: preview).
- Next: round 4.

## 2027-01-01 03:47 ET: Codex review, round 4, and fixes
- Result: 4 P0, 11 P1, 10 P2, 5 P3. All accepted.
- P0s:
  1. New code could read data saved by an older version before you agreed. Now nothing updates by itself: every version waits for **Use it**, which covers the code, your saved data and its access (D33). This one rule replaced the separate rules for closed apps, own apps, shared apps and Market updates.
  2. Chat and Market used different records for whose account a connector is. Chat checked my correction in the code, agrees, and now uses connector_accounts too. It's shared groundwork, needed before both.
  3. A sign-in could change between the check and the call. Calls now use a fixed copy of the connection and stop if the account number changed; the action's shape is compared on the live list.
  4. An app's file address starts with the hub's address, so it must never be taken for Bubble itself. New requirement S9, and tests in M0 and M1.
- P1s: levels for agents (Look, Change, Edit) that hold inside tools too; a full table of where things can go, including AI companies, search words and links; a smaller note answer for apps; old mod state that can't be tied to one person is deleted instead of handed over; authorship as "Stocks, for Sam" without a new kind of author; a record of which run had which Market item; saving, using and going back written as three separate facts.
- P2s and P3s: a table of what happens to every table when a person leaves, a full example of a grant, M3 and M4 no longer depend on each other, the preview operation, shared agents that carry apps, public pages only for closed apps in a runtime of their own.
- Chat and Market crossed messages about the "approved" state. Settled: Chat's table is the reference and mine points to it.
- New part in the milestones: G, the shared groundwork, with an owner for each piece.
- Next: round 5.

## 2027-01-01 03:48 ET: Codex round 5 did NOT finish (usage limit)
- The run stopped before giving any findings: "You've hit your usage limit ... try again at 7:59 AM". It is not a pass.
- gpt-6.1-sol is the fallback for a rejected model. This is a limit on the account, so it wouldn't help. I'm not buying credits; that's Yug's decision.
- Until then: one fresh Claude reviewer (Opus, no knowledge of my reasoning) gets the same brief. It's an extra check, not a replacement. A Codex run is queued for just after the reset.
- Small addition meanwhile: a closed app that needs more becomes a new personal app, with one press to bring your data (6.6).

## 2027-01-01 03:53 ET: independent Claude review, and fixes
- A fresh Opus reviewer read the whole plan, Chat, Code and the cited code, with no view of my reasoning. Result: 0 P0, 2 P1, 12 P2, 9 P3. I accepted all 23. This is an extra check; the required Codex re-review is still to come.
- P1s, both because Chat's plan had moved on:
  1. Every run pass carries a person, also for watches and schedules. So "has a person" doesn't mean "that person asked". The hub now looks up what started the run.
  2. I had tied a protection to the outside mark, which Chat rightly calls a label and not a wall. Agent writes into an app that can send things out now need a card or "Always", and are refused when nobody asked.
- Cut from the first release: Composio in apps, data-shape changes in team apps, the message-box button in closed apps, private universal links on iPhone.
- Also fixed: a bad version can always be undone; the M2a write test uses Notion, because the built-in Google, GitHub and Linear sign-ins are read-only today; sharing isn't blocked by harmless words that match saved data; M1 no longer waits for all of Chat C1 and C2; previews are asked for by the person's own page, so a code run needs no Market operation; a mod conversion that would have failed; missing tables and wrong milestone rows.
- Next: tell Chat and Code, then the Codex run at 8:02.

## 2027-01-01 04:42 ET: Codex re-review dropped at Yug's word
- Yug: "dont worry about codex just continue". The queued 8:02 run is cancelled.
- So the plan has four finished Codex rounds (all findings fixed) but no clean final Codex pass. The final check is a second fresh Claude reviewer on the current text, running now.
- Chat confirmed all three last contract changes. Passes with no person are gone from this plan.

## 2027-01-01 04:48 ET: second fresh Claude review, Chat's cross-check, and fixes
- Result: 0 P0, 2 P1, 13 P2, 10 P3. All accepted. Chat's own cross-check of the three plans added four points, also in.
- P1s, both solved by removing work:
  1. Turning old mods into apps clashed with switches being off by default, and deleted data. Dropped. Old mods keep running as they are and show as "Old tool"; you can ask an agent to rebuild one as an app (D39). M2b is now only about sharing.
  2. Links and publishing needed a Market sign-in on your Bubble, which only comes in M5. Both now happen on the website, from a saved file (D40).
- From Chat: "It did" and "Send again" for uncertain changes, so they can end; the ledger's fifth call; "Pause all agents"; <data>/local/ stays out of backups; "Start again" after putting a backup back.
- Other changes worth knowing: one live app per page, always (simpler, and it closed a gap between private and team apps); the exact checked list is read before the word test; the permission sheet now carries every warning section 6.6 promises; copies and remixes of a stopped app are stopped or paused too; only the Market service ever signs; each milestone's tests only need what exists by then.
- Next: a last check of the changed parts, then done.

## 2027-01-01 04:50 ET: last check done, Market plan finished
- The same reviewer checked its 25 findings against the new text: 22 fixed, 3 partly. Of those, one was in this plan (fixed now) and two are in the Chat and Code plans (told them).
- New: 0 P0, 0 P1, 3 P2, 6 P3, all fixed here. Main ones: copying your data out of a shared app never removes it for others; agents keep access to old mods once Chat's run passes are on; new mods stay possible until apps can do the same work (M2a).
- Verdict from that reviewer: no P0 or P1 left.
- State of reviews, plainly: four full Codex rounds, all findings fixed; a fifth stopped by the usage limit; a clean Codex pass was dropped at Yug's word. Two fresh Claude reviewers plus this check stand in for it. None of this tested a running product.
- Open for Yug: Q1 to Q10 in section 15. Q1 (a web address), Q2 ("Connectors") and Q3 (the name of the place) come first.
- CONTEXT.md, HOW_BUBBLE_WORKS.md and BUBBLE_FULL_HISTORY_AUDIT.md are still not committed, because the repo is public.

## 2027-01-01 23:06 ET: Yug answered Q2 and Q3
- Q2: yes. Gmail and the like become "Connectors"; "Apps" means apps made in Bubble.
- Q3: yes. "Market" in the switch, with "Your apps" and "Browse"; "Apps" on iPhone.
- Q1 (web address) is still open. Yug asked for a fuller explanation first.
