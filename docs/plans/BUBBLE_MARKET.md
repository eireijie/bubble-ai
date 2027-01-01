# Bubble Market: plan

**Status:** plan only. Nothing here is built. Written January 1, 2027 against `main` at `fe9b6988` (0.1.25).
**Goes with:** `BUBBLE_CHAT.md`, `BUBBLE_CODE.md`. Yug's decisions come from the shared plan context.
**Words:** an **app** is something you or an agent made that has a screen. The **Bubble Market** is where you find and share things. A **connector** is an outside service such as Gmail. A **Bubble** or **hub** is one person's or group's own server.

## 1. The short version

- **Ask an agent for an app and use it a minute later.** It opens inside Bubble as a page, or as a panel beside a chat. It runs in a locked box that can't see your sign-in, your chats or the internet unless you say so.
- **One package for everything with a screen.** Yug's "features" (add-ons) and "apps" (full apps) are the same file format. Where it shows is a setting inside it.
- **Sharing an app never shares your data.** Give it to your workspace, send a file, send a link, or publish it.
- **The public Market comes fourth, not first.** Every Bubble runs on its own server, so a public Market is a new central service with accounts, review, reports and legal duties. Apps are useful without it.
- **Money comes last.** Paid apps, then paid boosts, then Bubble hosting, each behind its own go or no-go.

**What has to be true before any of this ships:** the box holds. We ran a hostile test page through the planned design in Chromium, WebKit and Firefox, and nothing got out (section 6.3). Real desktop and phone shells still have to pass the same test. That is milestone M0.

### What Yug asked for, and where it is

| Asked for | Where |
|---|---|
| Connectors, skills, agent and team templates | 3, 8, M4 |
| Features that plug into Bubble's UI, such as a trading dashboard | 4.1, 6, M1 and M2 |
| Apps built by agents, inside Bubble | 4.1, 7, M1 |
| Called "apps"; store called "Bubble Market" | D1, D2 |
| One package: signature, permissions, versions, sandbox | 5, 6, 8.2 |
| Shared privately, by link or as a file, no data shared | 4.3, M1 (file), M4 (link) |
| One-tap remix | 4.4, M1 (own and shared), M4 (Market) |
| Self-host first, Bubble hosting later with costs passed on | 9.4, M7 |
| Paid apps, 5–10% cut, Stripe Connect | 9.1, M5 |
| Paid ads to boost listings | 9.3, M6 |
| Apple and Google rules | 10 |
| A real website, not generic | 11.11, and its own plan |

## 2. Goals, and what we are not doing

**Goals**
1. Someone who can't code gets a working private app from one chat message.
2. Nobody has to trust an app's author to open it. The box and the permissions do that job.
3. An app can use your things (notes, connectors, an agent) only after you said yes to that exact thing.
4. Everything added from the Market says where it came from, which version it is, and how to report it.
5. Bubble's central service learns as little as possible: not what you search, not what you own (unless you paid), not what your apps store.

**Not in this plan**
- Native code, browser extensions, or apps that run shell commands. Connectors and agents already cover that.
- Apps with their own always-on server. Until M7, an app is a screen, saved data, and small scheduled jobs on your own hub.
- Copy protection for paid apps. Hubs are self-hosted, so it can't work honestly (D17).
- Ratings with stars at launch. Small numbers mislead and invite cheating. We show who made it, when it was checked, and what it can reach.
- The marketing site's design. It has its own plan; section 11.11 lists only the pages the Market needs.

## 3. What exists today

All of this was read in the code at `fe9b6988`, not run.

### 3.1 On the server

#### What we reuse

| Area | What is there | Cite |
|---|---|---|
| Connector catalogue | The public MCP Registry, searched live, plus a built-in list | `apps/hub/src/marketplace.ts:4,14-58,112-131`, `packages/core/src/connectors.ts` |
| Skills | Built in, plus public skills from two GitHub repos, with a licence label | `packages/core/src/skills.ts:66`, `apps/hub/src/skill-store.ts:5-11` |
| Connectors | `mcp-stdio`, `mcp-http` and `secret`, with encrypted values and OAuth sign-in. Granted per agent | `apps/hub/src/connectors.ts`, `secret-box.ts`, `connector-auth.ts` |
| Calling a connector from the hub | `openApp()` calls a tool with no model, directly or through a device | `apps/hub/src/mcp-watch.ts:499`, `apps/node/src/device-mcp.ts` |
| Agent sharing | `bubble-agent/1`: strict schema, scrubber, opt-in parts, hashed share codes for the same server | `apps/hub/src/api-agent-share.ts:97-180`, `share-scrub.ts` |
| Team templates | Built in, plus ones saved in the workspace | `packages/core/src/team-flow.ts:741,887,906-914` |
| Mods | One sandboxed QuickJS function with three memory permissions and saved state | `packages/core/src/mods.ts`, `apps/hub/src/mods.ts:27-52` |
| Agent-written code | An agent proposes a mod. A yes installs exactly the code on the card | `apps/hub/src/mod-build.ts:99-170` |
| Identity | `owner`, `member`, `guest`; bearer tokens; routes use `need()` | `apps/hub/src/auth.ts`, `api.ts:167,347` |
| Approvals | Typed cards, decided in one route | `apps/hub/src/api-computers.ts:825-975` |
| Database | Additive tables, `ADDED_COLUMNS`, hand-written migrations | `apps/hub/src/db.ts:5-478,481,632` |

#### What is missing

- A public catalogue, publishers, signatures, reports, ratings and revocation.
- An app screen (HTML), a package with files, and a sandboxed frame.
- Grants per person and per tool, with read and write told apart.
- Versions for skills and team templates, and updates for anything installed.
- A sharing format for teams. Agent share codes that work across servers.

#### What the new design must guarantee

These hold however the code is built.

1. An app view runs in an opaque origin. It can never read the sign-in token.
2. An app view cannot reach the network. Only the hub fetches, for listed hosts.
3. App files are served under `/api`, so the service worker does not keep them.
4. App logic never runs on the hub's main thread.
5. Permissions are granted per person and checked on every call.
6. App data is keyed to the installation, never to a slug or a publisher's id.
7. Whether a tool reads or writes is decided by the hub, not by the connector alone.
8. A fetch connects to the same address that was checked.
9. A connector's identity is its address, not its label.
10. Everything added from the Market is pinned by digest, scanned and licence checked.
11. A native bridge is reachable only from Bubble's own page, never from an app frame.
12. Gmail, Calendar and Drive apps need a working sign-in: a relay or the owner's own client ID (`apps/hub/src/app-signin.ts`).

### 3.2 On the screen

#### Web (and so desktop and Android)

| Screen | Where | Reuse | Blocks us / broken |
|---|---|---|---|
| Marketplace | `views/MarketplaceView.tsx`, route `#/marketplace` (`router.ts:119-133`), desktop pop-up 940×690 (`SettingsDialog.tsx:51`) | Search, chips, sections, rows, detail-replaces-list, "Make or bring your own" (`:1165`) | One 1,402-line file. No listing envelope: five detail page types. No report, no versions. |
| Connector page | `views/AppPages.tsx` | `ItemHead` + `Rows` + "More" layout for every listing page | Named "app" everywhere. |
| Skill pages | `views/SkillsView.tsx:186-380` | Page layout, link and file sharing | UI bug: members see "Add", but it always asks to give the skill to every agent (`MarketplaceView.tsx:260,534`), which only an owner may do, so it fails. Fix before the Market. |
| Agent and team templates | `views/MarketTemplates.tsx` | Cards, team sheet (`:139-170`) | Built-in list only. |
| Community (old mods) | `views/ModsView.tsx` | The review screen ("See the code", per-agent switches), file pick and paste, `madeBy` wording (`community.ts:80`) | Renders text, fields and buttons only. No HTML. Install is owner only (`api-mods.ts:60`). |
| Add a shared agent | `views/SharedAgentView.tsx` | "Check before you add it" pattern for file or link | Link works on the same hub only. |
| Connect card in chat | `components/ConnectCard.tsx`, rendered at `views/ChannelView.tsx:1424` | Pattern for the app card and for "Connect" inside the permission sheet | Message parts are a fixed union (`packages/core/src/types.ts:529-590`). |
| Beside the chat | `components/RightPane.tsx:34` (300-720 px, max 60% of window) | The app panel | Shared with threads. One pane at a time. |
| Rail | `components/Rail.tsx` | Pinned group | Lists chats only. Pins are chat keys, max 9 (`core/src/types.ts:77`). |
| Places | `components/Places.tsx:42-45` already has two tabs under "Apps" | Tabs become "Your apps" and "Market". No sixth Explore row. | Explore is held at five places (`ExploreMenu.tsx:47-59`). |
| Command palette, Explore search | `components/CommandPalette.tsx`, `searchIndex.ts:51-68`, `ExploreMenu.tsx:74-93` | Add an "Apps" result group | |
| Sandboxed screen | The PDF preview (`components/FilePreview.tsx:120`) | Nothing | The frame, the bridge and the frame headers are all new. |

#### Desktop (`apps/desktop`)

- Same web app in Electron. Reuse the existing window setup and main-frame checks (`trust.cjs`).
- Apps add a new kind of content to these windows, so requirements S3 to S5 in section 13 are new work.
- Only pairing links are handled today (`protocol.cjs`). The website's "Open the Bubble app" needs a new Market link.
- Menu item "Marketplace" (`main.cjs:1816`).

#### iPhone (`apps/ios`)

- Fully native. Marketplace tab with "Skills and apps | Community mods" (`Wisp/MainBar.swift:132-148`, `MarketplaceView.swift:51-56`).
- No web view for content. The one `WKWebView` is hidden and makes speech (`Wisp/BubbleVoice.swift:128-145`).
- No universal links, no associated domains, no file type for `.bubbleagent`, no App Shortcuts, no StoreKit.
- Widgets show values only and open a chat, agent, approval, computer or inbox (`WidgetShared/WidgetLinks.swift`).

#### Android (`apps/android`)

- One WebView of the web app (`MainActivity.kt`).
- Apps need a new native bridge and new navigation rules (S6, section 13).
- Back walks WebView history (`MainActivity.kt:655-657`), so apps need the Back rule in 11.4.

#### Site (`site/`)

- Astro, static: home, download, docs, privacy, terms, 404. No Market page.
- Rules today: no cookies, no third-party requests, and JavaScript only for one copy button (`site/README.md`). A Market site changes the last rule.
- No workflow deploys it. A domain the project controls, and a deploy, are needed before M4.

### 3.3 Words that clash today

Proposed words: **Bubble Market** (the store), **Apps** (things with a screen), **Connectors** (Gmail, Vercel…), **AI app** stays for Claude Code, Codex and Hermes. "Mod", "Community mods" and "tools" (meaning mods) leave. The connector rename needs Yug's yes.

| Place | Where | Says today | Proposed |
|---|---|---|---|
| Explore row, pop-up title | `ExploreMenu.tsx:56`, `Places.tsx:22`, `App.tsx:629` | Apps (the store) | Apps (opens Your apps) |
| Phone title | `Places.tsx:25` | Marketplace | Apps |
| Phone tab | `PhoneTabs.tsx`, iOS `MainBar.swift` | Marketplace | Apps |
| Place tabs | `Places.tsx:43-44` | Skills and apps, Community mods | Your apps, Market |
| Chips | `ConnectParts.tsx:20,27` | Apps; Community mods | Connectors; remove. "Apps" returns at M4 for real apps. |
| Section and search | `MarketplaceView.tsx:941,1112` | Apps; "Search apps, skills, agents and teams" | Connectors; "Search the Bubble Market" |
| Own connector | `MarketplaceView.tsx:1165` block, `ConnectorsView.tsx` title | Add your own app; Your own app | Add your own connector; Your own connector |
| Connect sheet | `SetupTour.tsx:115`, iOS `MarketplaceView.swift:278`, `ConnectApps.swift` | Connect apps | Connect |
| Agent profile | `agentPages.ts:38`, `AgentSetup.tsx:112`, `AgentSections.tsx:284`, iOS `AgentPages.swift:83-84` | Apps and skills; Apps | Connectors and skills; Connectors |
| Settings | `settings/map.ts:84,86`; `settings/five.tsx:173` | Apps; Outside apps; AI, apps and skills | Connectors; Outside AI apps; AI, connectors and skills |
| Onboarding | `onboarding.ts:283`, iOS `OnboardingModels.swift:114`, `HereView.swift:157-158` | Set up apps; "Continue with 2 apps" | Connect your accounts; "Continue with 2" |
| Palette words | `searchIndex.ts:57` | "connect apps and skills store shop connectors…" | "market connectors skills agents teams apps" |
| Community screen | `ModsView.tsx:92,133`, `community.ts:71`, `ExploreMenu.tsx:65`, iOS `CommunityView.swift:42,122`, `MarketplaceView.swift:54` | Community, tools, "Small tools people made" | Apps (folded at M2) |
| Web "app" for a harness | `AgentApp.tsx`, agent tab `app` (`router.ts:81`), `DevicePage.tsx:94,438` ("AI apps") | app, AI apps | Keep "AI app". Keep the route names. |
| Code names | `views/AppPages.tsx` (`AppPage`, `AppItem`), `appSignIn.ts` | "app" means connector | Rename to `ConnectorPage`, `ConnectorItem` in M1, before new `App*` files arrive |
| Addresses | `#/marketplace/app/<key>` is a connector page (`router.ts:127`) | app | Write `#/marketplace/connector/<key>`. Keep `/app/` parsing as an alias. |
| Apple, remote desktop | `settings/apple.tsx`, `DevicePage.tsx:94` | Apple apps, remote apps | Keep. These are real apps on a computer. |

## 4. What it should feel like

### 4.1 Build

1. You write to any agent: *"Make me a dashboard for my stocks. AAPL, NVDA, and my cash."*
2. The agent asks at most one question, then works. A card appears in the chat with a live picture of the app. It's usable straight away.
3. You press **Open**. It fills the page, with a thin Bubble bar on top showing its name.
4. You say *"make the losses red"*. The same card updates to version 2. **Go back** is one press away.
5. The app wants live prices. Bubble, not the app, asks: *"Stocks wants to get data from api.example.com."* **Allow** or **Not now**.

There is no code review card for a private app that asks for nothing, because it can't reach anything. Today's flow shows the owner the code of every mod before it runs. That is right for code with memory access, and too heavy for a to-do list. "See the code" is always one press away.

### 4.2 Use

- Apps live in **Your apps**, can be pinned in the side rail next to chats, and turn up in search.
- An app can sit beside a chat as a panel, so you and an agent look at the same thing.
- An agent can read and update an app's saved data if you let it. *"Add yesterday's run to my training log"* works with no special code.
- On a phone, apps open from **Your apps**, from a widget, or from a shortcut.

### 4.3 Share

| Way | Who gets it | Needs the central service |
|---|---|---|
| Just me | Only you. The default | No |
| This workspace | Members. An owner says yes | No |
| File (`.bubbleapp`) | Anyone you send it to | No |
| Link | Anyone with the link, for 30 days | Yes |
| Publish | Everyone, after a check | Yes |

The other person gets the app, empty. Never your data, your connections, your keys or your chat.

### 4.4 Remix

**Remix** makes your own copy and opens a chat: *"What should be different?"* The copy has a new identity and its own data, and says "Remixed from Stocks by @maker". Publishers choose whether remixing is allowed. Free listings start with it on, paid ones with it off.

### 4.5 Find

The Market opens on things worth adding, in five kinds: **Apps, Skills, Connectors, Agents, Teams**. One search covers all of them. Each listing answers four questions before anything else: what it does, who made it, what it can reach, and what it costs.

## 5. The package

### 5.1 One format

A `.bubbleapp` file is a zip:

```
bubble.json        the manifest
ui/index.html      the screen, with its own .js, .css, images and fonts
logic.js           optional: small functions the hub runs (agent tools, scheduled refresh)
README.md          optional: shown on the listing
signature.json     only when the file came from the Market
```

```json
{
  "format": "bubble-app/1",
  "id": "stocks",
  "version": "1.2.0",
  "name": "Stocks",
  "summary": "Your holdings and today's change.",
  "icon": "chart-line",
  "rating": "everyone",
  "license": "MIT",
  "minBubble": "0.3.0",
  "shows": {
    "page":   { "entry": "ui/index.html" },
    "panel":  { "entry": "ui/index.html", "minWidth": 320 },
    "widget": { "from": "logic:summary", "kind": "number" }
  },
  "tools": [
    { "name": "add_holding", "description": "Add shares you own.", "effect": "write",
      "input": { "type": "object", "properties": { "symbol": { "type": "string" }, "shares": { "type": "number" } } } }
  ],
  "permissions": [
    { "ask": "net", "hosts": ["api.example.com"], "key": { "label": "Example API key", "header": "x-api-key" }, "why": "Get live prices" },
    { "ask": "schedule", "every": "15m", "run": "logic:refresh", "why": "Keep prices fresh" }
  ],
  "storage": { "scope": "person" },
  "remixOf": null,
  "files": { "ui/index.html": { "sha256": "…", "size": 1840 } }
}
```

- **Strict.** Unknown fields, unknown permissions and a newer `format` are refused with a plain sentence. Today's mod format already works this way (`packages/core/src/mods.ts`).
- **`why` is required** for every permission, and is shown as the maker's words, never as Bubble's.
- **Limits:** 10 MB zipped, 25 MB unpacked, 500 files, 5 MB per file. Paths are checked for `..`, absolute paths, links and name clashes before anything is written. Unpacking stops at the limit, so a zip bomb fails.
- **Fingerprint (`digest`):** the SHA-256 of `bubble.json`, written in one fixed way. `files` holds every other file's hash and size, and the hub fills it in on save. So the fingerprint covers the whole package. `signature.json` is left out of it.
- **Icons:** a name from Bubble's own line-icon set. Listed apps may add a picture once a person has looked at it (D21).
- **Versions:** a save without a higher `version` gets the next patch number. Nobody has to think about it.
- **No remote code.** Everything that runs is in the package. This is also Chrome's rule for extensions, and it's what makes checking an app mean something.

### 5.2 What an app is called inside Bubble

| Name | Example | Used for |
|---|---|---|
| Installation id | `app_7f3k…`, random | Data, grants, pins, links. Never reused |
| Package id | `stocks` | What the maker calls it. Not unique |
| Market id | `@maker/stocks` | Only from the Market, and only with a valid signature |

Data and grants belong to the **installation**. Another package that picks the same name gets nothing.

### 5.3 The other kinds

They keep their own formats. The Market wraps each one in the same listing (maker, version, fingerprint, licence, age rating, what it can reach).

| Kind | Payload | Change needed |
|---|---|---|
| Skill | `SKILL.md` folder, the open Agent Skills format | Keep the licence and files; pin to a fingerprint |
| Agent | `.bubbleagent` (`bubble-agent/1`) | Carry apps the way it carries mods now |
| Team | New `bubble-team/1`, built from `templateFromTeam` in `packages/core/src/team-flow.ts` | Needs a format, a version, and the same scrubbing agents get |
| Connector | A pointer to an MCP server, plus how to sign in | No code of ours; names the server, version and maker |

## 6. How it works

### 6.1 The pieces

```mermaid
flowchart LR
  subgraph Screen[Your screen]
    Page[Bubble page] <-->|messages| Box[App in a locked frame]
  end
  Page -->|one endpoint| Hub
  Agent[Your agent] -->|app tools| Hub
  subgraph Hub[Your hub]
    Gate[Permission gate] --> Data[(App data)]
    Gate --> Notes
    Gate --> Conn[Connectors]
    Gate --> Net[Checked fetch]
    Gate --> Logic[logic.js in a worker]
  end
  Hub -->|whole signed catalogue, packages by fingerprint| Market[(Bubble Market)]
  Site[Market website] --> Market
```

### 6.2 The locked frame

The app's screen is an `<iframe sandbox="allow-scripts allow-forms">`. It is **never** given `allow-same-origin`. The browser then treats it as a stranger: no cookies, no storage, no way to read the page around it.

- **Where files come from:** `GET /api/app-frame/<ticket>/<path>` on your own hub. A ticket is random, lasts while the app is open, and is tied to one person, one installation and one version. It opens package files and nothing else. It's under `/api`, so the service worker leaves it alone. Tickets are hidden in logs the way invites are (`redactUrl` in `apps/hub/src/app.ts`).
- **The frame's policy:** `sandbox allow-scripts allow-forms; default-src 'none'; script-src <ticket path>; connect-src 'none'; frame-src 'none'; worker-src 'none'; form-action 'none'; base-uri 'none'`, with images, styles, fonts and media from the ticket path, `data:` and `blob:` where harmless.
- **Bubble's own page gains a `frame-src` rule,** so an app can't send its own frame to another site with your data in the address. Pages that need other frames (the PDF preview) keep working through `blob:`.
- **No inline scripts and no `eval`.** So every line of script comes through the hub. The hub puts one line in front of each file that removes `RTCPeerConnection` and its relatives, because browsers don't let a page policy block WebRTC today. Only files with a script type are served as script, and every one of those gets the line.
- **The builder handles this for the author:** `app_check` moves inline scripts into files and says so.
- **If a frame loads a second document, Bubble closes it.** The message channel belongs to the first load only.
- **A stuck app:** Bubble asks the app for a sign of life. If there's none for 10 seconds, the bar offers **Close**.

**Why not a second web address, as Claude and ChatGPT do?** They own their domains. Most Bubbles are reached at an IP address, `localhost` or a private network name, and can't be given a second one. A frame with no origin works everywhere with no setup (D5). Bubble-hosted servers can add a second address later as an extra wall.

### 6.3 What we already tested

A throwaway script ran a hostile page inside this exact setup on January 1, 2027.

| | Chromium 161 | WebKit 27.2 | Firefox 162 |
|---|---|---|---|
| Read the sign-in, storage or cookies around it | Blocked | Blocked | Blocked |
| fetch, WebSocket, image, beacon, style, prefetch to another server | 0 arrived | 0 arrived | 0 arrived |
| Open a window, move the whole page, send a form | Blocked | Blocked | Blocked |
| Move its own frame to another site | Blocked | Blocked | Blocked |
| Inline script, `eval`, blob script, blob worker | Blocked | Blocked | Blocked |
| WebRTC, also from a nested frame | Gone | Gone | Gone |

With the `frame-src` rule and the script line taken out, data escaped in all three through the frame's own address, and WebRTC packets left in Chromium and WebKit. **Both parts are needed, and both need a test that fails if someone removes them.**

**Not yet proven:** the packaged desktop app, iPhone and Android shells, tiny leaks through DNS lookups, WebRTC packets in Firefox (our control sent none either, though the API is gone), a frozen app freezing the page around it, and hubs behind a proxy or tunnel. All of these are M0.

### 6.4 The bridge

The app talks to Bubble by messages only. The names follow **MCP Apps** (the open standard Claude, ChatGPT and VS Code use for app screens), so the same screen code is close to portable, and Bubble can later show screens that come from connectors. We don't claim full MCP Apps support: that standard expects a second origin, and it has no permissions, versions or signatures. Bubble's own methods start with `bubble/`.

```
app  → page:  { jsonrpc: "2.0", id: 4, method: "bubble/net.fetch", params: { url: "https://api.example.com/q?s=AAPL" } }
page → hub:   POST /api/apps/app_7f3k/call   (your sign-in, added by Bubble's page)
hub:          is it installed? this version? did YOU allow this? within limits? → do it → write it down
hub  → page → app:  { id: 4, result: { status: 200, body: "…" } }
```

- The app never holds a token. The page forwards to **one** endpoint and never to a path the app chose.
- The page checks that a message came from that frame and that channel. The hub checks everything again, because the page is not the fence.
- The full method list is in section 7.3.

### 6.5 Small jobs on the hub

`logic.js` holds small functions for three things: tools an agent can call, scheduled refresh **with no AI model**, and the value a widget shows. They run in the QuickJS box mods use now (no network, files or Node), with three changes:

- They move to a **worker thread**, so a slow app never holds up chats.
- 1 second of computing and 64 MB per step, up to 8 steps and 30 seconds in all. Two run at a time per hub, and the rest queue.
- They ask for things in rounds, as mods do, through the **same permission gate** as the screen.

### 6.6 Permissions

| Permission | You choose | Before each use | On iPhone |
|---|---|---|---|
| Save its own data | Always on | | Yes |
| Read notes / change notes | Which folder. Its own new folder by default, or "All notes I can read" | | Yes |
| Read from a connector | Which connector, which actions | | Yes |
| Change things through a connector | Same | Bubble shows exactly what will be sent. "Always" is a separate choice for that one action, never offered for deleting or moving money | Yes |
| Ask an agent | Which agent. 10 a day to start | Counts on that agent's daily budget (Chat plan) | Yes |
| Post in a chat | Which chat | Shown before it's sent, unless "Always" | Yes |
| Get data from the internet | The listed hosts, and your key if it needs one | | Yes |
| Refresh by itself | How often. 5 minutes at the least | | Runs on the hub |
| Send you notifications | | 5 a day, always named after the app | Yes |
| Open a file you pick | | The picker is the yes | Not at first (Apple 4.7.2) |
| Copy to the clipboard | | Needs your click | Not at first (Apple 4.7.2) |

**Never offered:** sign-in tokens, saved passwords, computers and terminals, other apps' data, people's private chats, camera, microphone, location.

**Rules**
1. **Two yeses.** An owner lets an app into the workspace. Each person then decides what it may do with **their** things, the first time it asks. One person's yes never counts for another.
2. **A call can do no more than its caller.** An app opened by someone with limited access has that person's limits, minus whatever they didn't allow. An agent calling an app's tool is held to the agent's own access **and** the grant of the person it works for.
3. **Background work belongs to a person.** It runs as whoever turned it on and stops if they leave or take it back.
4. **Code changes are treated as changes.** Any new version clears "Always". If an agent writes a new version of an app that has access, it waits until you apply it. Apps with no access update at once.
5. **More access always asks again.** An update that wants a new permission, host, folder, connector action or shorter timer doesn't run until you answer. Meanwhile the old version keeps working.
6. **Combinations are spelled out.** If an app can read something of yours and also send things out, the sheet says so in one sentence: *"It can read your Gmail and send what it reads to api.example.com."* In the Market those always get a second, closer human look.
7. **Keys stay with Bubble.** An API key you type is sealed like other secrets (`apps/hub/src/secret-box.ts`), sent only to the host it was given for, and never shown to the app.
8. **You can always look.** "What it can reach" shows each permission, when it was last used, and a switch.

**Connectors need care,** because today they are given to agents, not to people or apps. Section 7.3 says who may lend which connector to an app, and how Bubble decides whether an action only reads. In short: lend only what is yours, and treat an action as a change unless there is good reason not to.

**Internet access goes through the hub,** never from the frame: `https` only, listed hosts only, public addresses only (checked after the name is looked up, and again on every redirect), 2 MB per answer, 60 a minute. The app's own requests carry no cookies.

### 6.7 What can still go wrong inside the box

| Risk | Answer |
|---|---|
| A fake sign-in screen drawn by an app | Bubble's bar is always on top and outside the frame. Bubble never asks for its password inside an app. Checked in review |
| An app that reads Gmail posts it to its own server | Only if you allowed both. Rule 6, and review |
| Text in an app steers an agent | What an app says to an agent is marked as coming from an app, not from you. It can't approve anything |
| An agent is tricked into building a nasty app | A new app reaches nothing. Every permission comes back to you, drawn by Bubble |
| Slow leaks through timing or DNS | Small. The real limit is what you let an app read. Measured in M0, and stated honestly |
| The box itself has a hole | One switch turns all apps off. The Market can revoke a single app. Engines update with the apps we ship |

## 7. Data and interfaces

### 7.1 Data

- All changes are additive. An older hub ignores them.
- An installation has a random id (`app_…`). Nothing is keyed by slug.
- **Never add a foreign key to `memberships`.** `addMember` uses `INSERT OR REPLACE` (`apps/hub/src/store.ts:294`). In SQLite that fires `ON DELETE CASCADE`. I checked with sqlite3 3.54: a role change would wipe the person's rows.
- Package bytes are files on disk, not rows: `<data>/apps/blobs/<first two hex>/<sha256>`, mode 0600. This is the drive's layout (`apps/hub/src/drive.ts:129,373-375`).
- A version's `digest` is the SHA-256 of `bubble.json`. The manifest lists every other file's hash, so this covers the whole package.

#### Hub DDL

```sql
-- apps (apps.ts): one row per installation. Data hangs off id, never off slug.
CREATE TABLE IF NOT EXISTS apps (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  slug TEXT NOT NULL, name TEXT NOT NULL, summary TEXT NOT NULL DEFAULT '', icon TEXT NOT NULL DEFAULT '',
  owner_id TEXT NOT NULL,
  visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private','workspace')),
  source TEXT NOT NULL CHECK (source IN ('built','file','link','market','remix','mod')),
  remix_of TEXT, legacy_mod_id TEXT,
  current_version_id TEXT,
  allowed_json TEXT,                      -- what the owner allows in the workspace; NULL while private
  agents_json TEXT NOT NULL DEFAULT '[]', -- agents that may call its tools, besides work the owner asked for
  state TEXT NOT NULL DEFAULT 'on' CHECK (state IN ('on','off','revoked','removed')),
  state_reason TEXT, removed_at TEXT, purge_at TEXT,
  created_by_kind TEXT NOT NULL CHECK (created_by_kind IN ('user','agent')), created_by_id TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS apps_by_workspace ON apps(workspace_id, state);
CREATE UNIQUE INDEX IF NOT EXISTS apps_from_mod ON apps(workspace_id, legacy_mod_id) WHERE legacy_mod_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS app_versions (
  id TEXT PRIMARY KEY, app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL, version TEXT NOT NULL,
  manifest_json TEXT NOT NULL, digest TEXT NOT NULL, signature_json TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending','ready','failed','rolled_back')), error TEXT,
  note TEXT NOT NULL DEFAULT '',
  data_before_sha TEXT,                   -- blob: app_data as it was when this version took over
  created_by_kind TEXT NOT NULL, created_by_id TEXT NOT NULL, created_at TEXT NOT NULL,
  UNIQUE (app_id, seq)
);

CREATE TABLE IF NOT EXISTS app_files (
  version_id TEXT NOT NULL REFERENCES app_versions(id) ON DELETE CASCADE,
  path TEXT NOT NULL, sha256 TEXT NOT NULL, size INTEGER NOT NULL, mime TEXT NOT NULL,
  PRIMARY KEY (version_id, path)
);
CREATE INDEX IF NOT EXISTS app_files_blob ON app_files(sha256);

-- one row per person: what they lend this app
CREATE TABLE IF NOT EXISTS app_grants (
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE, user_id TEXT NOT NULL,
  version_id TEXT NOT NULL,               -- the version whose "why" lines they saw
  permissions_hash TEXT NOT NULL,         -- of that version's permissions; a wider set asks again
  granted_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY (app_id, user_id)
);

CREATE TABLE IF NOT EXISTS app_data (
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  scope TEXT NOT NULL CHECK (scope IN ('person','workspace')),
  user_id TEXT NOT NULL DEFAULT '',       -- '' for workspace scope
  key TEXT NOT NULL, value_json TEXT NOT NULL, bytes INTEGER NOT NULL, rev INTEGER NOT NULL DEFAULT 1,
  updated_by_kind TEXT NOT NULL, updated_by_id TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY (app_id, scope, user_id, key),
  CHECK ((scope = 'workspace') = (user_id = ''))
);

-- audit: what was called, never arguments or results
CREATE TABLE IF NOT EXISTS app_calls (
  id INTEGER PRIMARY KEY, app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  version_id TEXT NOT NULL, user_id TEXT NOT NULL,
  by_kind TEXT NOT NULL CHECK (by_kind IN ('view','agent','schedule')), by_id TEXT NOT NULL,
  method TEXT NOT NULL, target TEXT NOT NULL DEFAULT '', effect TEXT NOT NULL CHECK (effect IN ('read','write')),
  outcome TEXT NOT NULL CHECK (outcome IN ('ok','refused','asked','declined','error')),
  bytes_in INTEGER NOT NULL DEFAULT 0, bytes_out INTEGER NOT NULL DEFAULT 0, ms INTEGER NOT NULL DEFAULT 0,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS app_calls_by_app ON app_calls(app_id, at);

CREATE TABLE IF NOT EXISTS app_schedules (
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE, user_id TEXT NOT NULL, name TEXT NOT NULL,
  every_minutes INTEGER NOT NULL CHECK (every_minutes >= 5),
  next_at TEXT NOT NULL, last_at TEXT, last_error TEXT, failures INTEGER NOT NULL DEFAULT 0,
  paused INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL,
  PRIMARY KEY (app_id, user_id, name)
);
CREATE INDEX IF NOT EXISTS app_schedules_due ON app_schedules(paused, next_at);

-- makers a person blocked. maker = publisher id, or an installation id when the maker is unknown
CREATE TABLE IF NOT EXISTS app_blocks (
  user_id TEXT NOT NULL, maker TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (user_id, maker)
);

-- a key a person typed for an app's internet access: sealed, sent only to its host, never shown to the app
CREATE TABLE IF NOT EXISTS app_keys (
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE, user_id TEXT NOT NULL, host TEXT NOT NULL,
  header TEXT NOT NULL, sealed TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (app_id, user_id, host)
);

-- hub-wide: which signed Market snapshot this hub holds
CREATE TABLE IF NOT EXISTS market_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);

-- where each thing added from the Market (or a file or link) came from, and what is pinned
CREATE TABLE IF NOT EXISTS market_items (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('app','skill','agent','team','connector')), local_id TEXT NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('market','link','file','github','registry')),
  listing_id TEXT, publisher_id TEXT, version TEXT NOT NULL DEFAULT '', digest TEXT NOT NULL,
  source_url TEXT, source_commit TEXT, license TEXT, scan_json TEXT,
  receipt_json TEXT,                      -- signed receipt for a paid item
  added_by TEXT NOT NULL, added_at TEXT NOT NULL,
  update_state TEXT NOT NULL DEFAULT 'current' CHECK (update_state IN ('current','waiting','needs_ok','held','revoked')),
  next_version TEXT, next_digest TEXT, update_after TEXT,
  PRIMARY KEY (workspace_id, kind, local_id)
);
CREATE INDEX IF NOT EXISTS market_items_listing ON market_items(listing_id);
```

Two columns in `ADDED_COLUMNS`:

```ts
// may other people lend this connector to an app: "mine" (only whoever added it) or "members"
["connectors", "app_lending", "TEXT NOT NULL DEFAULT 'mine'"],
// an app waiting for a yes: a write by an agent, sharing with the workspace, or a wider new version
["approvals", "app_json", "TEXT"],
```

#### `granted_json`

```json
{ "notes": { "folder": "people/usr_x/apps/app_x", "write": true },
  "connectors": [ { "kind": "linear", "connectorId": "conn_x", "agentId": null,
      "tools": [ { "name": "list_issues", "effect": "read", "shape": "sha256…" } ], "always": [] } ],
  "agentId": "agt_x", "chatId": "chn_x", "net": ["api.example.com"], "notify": true, "schedule": true }
```

`effect` and `shape` are set by the hub. The client never sends them.

#### State keys, uniqueness and quotas

| Thing | Key | Limit |
|---|---|---|
| Installation | `apps.id` | Two apps may share a slug |
| Version | `(app_id, seq)` | Keep the last 10, plus the current and previous |
| Grant | `(app_id, user_id)` | One per person |
| Personal data | `(app_id,'person',user_id,key)` | key 200 chars, value 256 KB, 1,000 keys, 5 MB per person |
| Shared data | `(app_id,'workspace','',key)` | Same per key; 5 MB |
| All data of one app | sum of `bytes` | 25 MB |
| Audit | `app_calls.id` | 30 days, and 10,000 rows per app |
| Market item | `(workspace_id, kind, local_id)` | One origin per local thing |

`rev` allows compare-and-set, so a view and an agent do not overwrite each other.

#### Deletion

| Event | What happens |
|---|---|
| Uninstall | `state='removed'`, `purge_at` = now + 30 days. Grants, keys and schedules are deleted at once. Data and versions wait |
| Restore within 30 days | Data returns. Permissions are asked again |
| Purge | An hourly sweep deletes the row (cascade), then any blob no `app_files` or `data_before_sha` row names |
| Member removed | In the `removeMember` transaction (`apps/hub/src/store.ts:306`): delete their grants, keys, personal data, schedules and private apps. Apps they shared stay and pass to the owner who removed them |
| Member becomes a guest | Delete their grants and schedules |
| Agent removed | Take it out of `agents_json`. Grant entries that name it stop working |
| Connector removed | The grant entry fails at the next call |
| Workspace deleted | Cascade, then the blob sweep. `market_items` cascades too |
| Skill, agent, team or connector removed | Delete its `market_items` row in that route (no foreign key is possible) |

#### Backup

- Everything is in the hub's data folder: `wisp.db`, `apps/blobs`, and the cached catalogue in `market/`. `docs/deploy.md:31` already says to back up the whole folder.
- Blobs never change, so copy the database first and blobs second.
- `app_data` is not encrypted. Apps are never given secrets. `app_keys` is sealed like other secrets.
- Purged data stays in older backups. The privacy page must say so.

#### Carrying mods over

**Step 1, adapter (M1).** No tables change. `GET /api/apps` also lists each `community_mods` row as an app with id `mod:<mod id>`. Opening it uses today's mod view and `/api/mods/:id/run`.

**Step 2, convert (M2).** One repeatable migration, guarded by `legacy_mod_id`.

| From | To |
|---|---|
| `community_mods` row | An `apps` row: `source='mod'`, `visibility='workspace'`, owner = first workspace owner |
| `package.code` | `logic.js`, run by the old request-round runner. The manifest needs one field saying so (`logic.api: "mod-1"`) |
| Fields, text and actions | One stock `ui/` that Bubble ships |
| `memory.search`, `memory.read` | `notes.read` |
| `memory.write` | `notes.write` |
| `grants_json` | `allowed_json` only. **No person grants are made.** Each person is asked on first use |
| `agents_json` | `agents_json` |
| State for `user:<id>` | `app_data`, person scope, key `state` |
| State for `agent:<id>` | `app_data`, workspace scope, key `mod-state:agent:<id>` |

- The old tables are never changed or dropped. An older hub still runs the mods. It will not see data written after the conversion.
- `.bubbleagent` files can carry mods (`packages/core/src/agent-share.ts:53`). Import converts them.
- `mod_list`, `mod_run`, `mod_check` and `mod_propose` stay as aliases for one release.

#### When an update fails

1. Write the new version as `pending`. Unpack to blobs. Check every hash, the manifest and the limits. Load `logic.js` once in the worker.
2. Any failure marks it `failed`. `current_version_id` does not move.
3. On success, save a snapshot of `app_data` (`data_before_sha`), then move the pointer in one transaction.
4. If the new logic crashes 3 times in a row, or the view never answers `ui/initialize` 3 times, move the pointer back. Mark it `rolled_back` and set `market_items.update_state='held'`.
5. "Go back" moves the pointer and leaves data alone. If the old version can't read the newer data, Bubble offers to put the data back too, and says newer entries will be lost. In a shared app that covers the shared data and your own, never other people's.

#### Market service (D1)

```sql
CREATE TABLE accounts (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','suspended','deleted')));
CREATE TABLE account_tokens (hash TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('signin','session')), expires_at TEXT NOT NULL, used_at TEXT);
CREATE TABLE passkeys (id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  public_key TEXT NOT NULL, counter INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
CREATE TABLE publishers (id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id),
  handle TEXT NOT NULL UNIQUE, name TEXT NOT NULL, domain TEXT, domain_verified_at TEXT,
  stripe_account_id TEXT UNIQUE,          -- the seller's connected account (M5)
  stripe_ready INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','suspended')), created_at TEXT NOT NULL);
CREATE TABLE listings (id TEXT PRIMARY KEY, publisher_id TEXT NOT NULL REFERENCES publishers(id),
  kind TEXT NOT NULL CHECK (kind IN ('app','skill','agent','team','connector')),
  slug TEXT NOT NULL, name TEXT NOT NULL, summary TEXT NOT NULL, category TEXT, license TEXT NOT NULL,
  age_rating TEXT NOT NULL DEFAULT 'all', price_cents INTEGER NOT NULL DEFAULT 0, currency TEXT NOT NULL DEFAULT 'usd',
  status TEXT NOT NULL CHECK (status IN ('draft','public','hidden','removed')),
  latest_version_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE (publisher_id, kind, slug));
CREATE TABLE versions (id TEXT PRIMARY KEY, listing_id TEXT NOT NULL REFERENCES listings(id),
  version TEXT NOT NULL, digest TEXT NOT NULL, blob_key TEXT NOT NULL, size INTEGER NOT NULL,
  manifest_json TEXT NOT NULL, source_commit TEXT,
  status TEXT NOT NULL CHECK (status IN ('uploaded','checking','waiting','published','rejected','revoked')),
  submitted_at TEXT NOT NULL, published_at TEXT, UNIQUE (listing_id, version));
-- our checks and the human look; kind 'user' is there for ratings later
CREATE TABLE reviews (id TEXT PRIMARY KEY, version_id TEXT NOT NULL REFERENCES versions(id),
  kind TEXT NOT NULL CHECK (kind IN ('auto','human','appeal','user')), account_id TEXT,
  verdict TEXT, rating INTEGER CHECK (rating BETWEEN 1 AND 5), notes_json TEXT, at TEXT NOT NULL);
CREATE TABLE reports (id TEXT PRIMARY KEY, listing_id TEXT REFERENCES listings(id), version_id TEXT,
  link_hash TEXT,                         -- a report about a shared link; one of the two is set
  reason TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', contact TEXT, ip_hash TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','acting','closed')), due_at TEXT NOT NULL, at TEXT NOT NULL);
CREATE TABLE revocations (seq INTEGER PRIMARY KEY AUTOINCREMENT, listing_id TEXT NOT NULL, digest TEXT,
  severity TEXT NOT NULL CHECK (severity IN ('malware','policy','publisher')), reason TEXT NOT NULL, at TEXT NOT NULL);
-- the package is encrypted before upload; digest and size are of the encrypted bytes
CREATE TABLE share_links (token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id),
  kind TEXT NOT NULL, digest TEXT NOT NULL, blob_key TEXT NOT NULL, size INTEGER NOT NULL,
  expires_at TEXT NOT NULL, revoked_at TEXT, downloads INTEGER NOT NULL DEFAULT 0, max_downloads INTEGER NOT NULL DEFAULT 100, at TEXT NOT NULL);
-- direct charges: the charge lives on the seller's account; the seller is merchant of record
CREATE TABLE orders (id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id),
  listing_id TEXT NOT NULL REFERENCES listings(id), publisher_id TEXT NOT NULL REFERENCES publishers(id),
  stripe_account_id TEXT NOT NULL, checkout_session_id TEXT NOT NULL UNIQUE, payment_intent_id TEXT,
  amount_cents INTEGER NOT NULL, application_fee_cents INTEGER NOT NULL, currency TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open','paid','refunded','disputed')), at TEXT NOT NULL);
CREATE TABLE stripe_events (id TEXT PRIMARY KEY, at TEXT NOT NULL); -- each webhook handled once
-- an entitlement is a signed receipt. No DRM.
CREATE TABLE entitlements (account_id TEXT NOT NULL REFERENCES accounts(id), listing_id TEXT NOT NULL REFERENCES listings(id),
  order_id TEXT REFERENCES orders(id), source TEXT NOT NULL CHECK (source IN ('purchase','free','gift')),
  receipt_json TEXT NOT NULL, key_id TEXT NOT NULL, signature TEXT NOT NULL,
  at TEXT NOT NULL, revoked_at TEXT, PRIMARY KEY (account_id, listing_id));
CREATE TABLE boosts (id TEXT PRIMARY KEY, listing_id TEXT NOT NULL REFERENCES listings(id),
  account_id TEXT NOT NULL REFERENCES accounts(id), slot TEXT NOT NULL, starts_at TEXT NOT NULL, ends_at TEXT NOT NULL,
  budget_cents INTEGER NOT NULL, payment_ref TEXT,   -- Bubble's own charge, not a seller's
  status TEXT NOT NULL CHECK (status IN ('waiting','running','ended','refused')));
CREATE TABLE audit (id INTEGER PRIMARY KEY AUTOINCREMENT, account_id TEXT, action TEXT NOT NULL,
  target_kind TEXT NOT NULL, target_id TEXT NOT NULL, detail_json TEXT, at TEXT NOT NULL);
```

- Published versions are never edited or reused. Account deletion blanks the email and keeps order records as the law requires.
- Blobs live in R2, named by digest.
- Payments use Stripe Connect **direct charges**. The seller is the merchant of record and Stripe bills the seller. Bubble takes an application fee. No card data reaches Bubble.
- A receipt names the account, listing, order and date, signed by the Market. It unlocks download and updates. A hub keeps it and never blocks a running app over it. Only a revocation for harm stops an app.

### 7.2 Hub routes

"Person" is `need({ member: true })`. "Person or agent" is `need({ notGuest: true })`. "Owner" is `need({ owner: true })`. Every body is parsed with a strict zod schema. No route is added to `VISITOR_ROUTES` or to `widgets.answering`.

One helper, `appFor(caller, id)`, returns 404 unless the app is in the caller's workspace and either shared with it, or owned by the person the caller is or works for (`requesterOf`).

| Method and path | Who | What |
|---|---|---|
| `GET /api/apps` | Person or agent | Apps the caller can see |
| `GET /api/apps/:id` | Person or agent | Manifest, state, own grant |
| `GET /api/apps/:id/files/*` | Person or agent | "See the code", as plain text |
| `GET /api/apps/:id/export` | Person | `.bubbleapp` file. No data. Refused if a secret is found |
| `POST /api/apps/check` | Person or agent | Validate files and run logic on sample input. Saves nothing |
| `POST /api/apps` | Person or agent | Create an app from files. Private to the person |
| `POST /api/apps/:id/versions` | Person or agent | Save a new version |
| `GET /api/apps/:id/versions` | Person | History |
| `POST /api/apps/:id/revert` | Person (who may manage it) | Go back, optionally with data |
| `POST /api/apps/inspect`, `POST /api/apps/import` | Person | File or link. Plan and hash first; import must send the same hash, as agent share does |
| `POST /api/apps/:id/remix` | Person | Copy with a new id and `remixOf`, no data or grants |
| `POST /api/apps/:id/open` | Person | Returns `{ticket, frameUrl, versionId, needs}` |
| `GET /api/app-frame/:ticket/*` | Ticket only | Package files, never data |
| `PUT`, `DELETE /api/apps/:id/grant` | Person, own grant only | Lend or take back |
| `POST /api/apps/:id/call` | Person | The bridge |
| `POST /api/apps/:id/confirm` | Person | Approve one waiting write |
| `POST /api/apps/:id/run` | Person or agent | Call one of the app's own tools |
| `GET`, `PUT /api/apps/:id/data` | Person or agent | `app_data_get`, `app_data_put` |
| `PUT`, `DELETE /api/apps/:id/keys/:host` | Person, own key only | Save or remove an API key. Never read back |
| `GET`, `PUT`, `DELETE /api/apps/blocks` | Person | Block or unblock a maker |
| `GET /api/apps/:id/activity` | Person (own rows); owner (shared apps) | The audit |
| `POST /api/apps/:id/share` | Person | Ask for "This workspace". An owner's card |
| `PUT /api/apps/:id/allowed`, `.../agents` | Owner | What a shared app may ask for, and which agents |
| `DELETE /api/apps/:id`, `POST .../restore` | Whoever manages it | Uninstall, restore |
| `GET /api/market/search` | Person or agent | Searches the local snapshot only |
| `GET /api/market/items/:id` | Person or agent | One listing |
| `POST /api/market/inspect`, `POST /api/market/add` | Person (shared apps and connectors follow today's owner rules) | Plan and hash, then add |
| `GET /api/market/updates`, `POST /api/market/updates/:kind/:id` | Person who manages it | See and accept updates |
| `POST /api/market/suggest` | Agent | Puts a card in the chat. Never adds |

A private app is managed by its owner. A shared app is managed by workspace owners.

#### Serving the screen

`GET /api/app-frame/:ticket/*`

- Ticket: 32 random bytes, kept in memory, 10 minutes, renewed while the view is open. Bound to person, app and version.
- It serves only paths in `app_files`. It maps extensions to a fixed MIME list.
- Headers:

```
Content-Security-Policy: sandbox allow-scripts allow-forms; default-src 'none';
  script-src <origin>/api/app-frame/<ticket>/; style-src <origin>/api/app-frame/<ticket>/ 'unsafe-inline';
  img-src data: blob: <origin>/api/app-frame/<ticket>/; font-src <origin>/api/app-frame/<ticket>/;
  media-src blob: <origin>/api/app-frame/<ticket>/; connect-src 'none'; form-action 'none'; frame-src 'none';
  worker-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'
Access-Control-Allow-Origin: *
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
X-DNS-Prefetch-Control: off
Cache-Control: private, no-store
```

- `Access-Control-Allow-Origin` is needed. The frame's origin is `null`, and browsers load module scripts and fonts with CORS.
- `<origin>` is the host the person's browser used, written without a scheme, since a hub behind a proxy may not know the real one. M0 checks this through Tailscale and a tunnel.
- Every file with a script type starts with the line that removes WebRTC (6.2). `nosniff` stops any other file from running as a script.
- The hub's own page adds `frame-src 'self' blob:`.

### 7.3 The bridge, and who may lend what

`postMessage`, JSON-RPC 2.0. The host page checks `event.source` is the frame, adds the ticket, and forwards to `POST /api/apps/:id/call {ticket, method, params}`. The frame never gets a token.

From the MCP Apps vocabulary (check the names against the spec in M0):

| Method | Handled by |
|---|---|
| `ui/initialize`, `ui/notifications/size-changed`, `ui/notifications/host-context-changed`, `ui/request-display-mode` | Host page |
| `ui/open-link` (https only, shows the address first) | Host page |
| `tools/call {name, arguments}` (the app's own logic tools) | Hub |

Bubble methods:

| Method | Params | Permission | Result | Limits |
|---|---|---|---|---|
| `bubble/storage.get`, `.list` | `{scope, key}` or `{scope, prefix, cursor}` | storage | `{value, rev}` or `{items, cursor}` | 100 per page |
| `bubble/storage.set`, `.delete` | `{scope, key, value, ifRev?}` | storage | `{rev}` | quotas above |
| `bubble/notes.list`, `.read`, `.search` | `{path}` or `{query}` | `notes.read` | notes | 1 MB, 20 hits |
| `bubble/notes.write` | `{path, content, ifVersion?}` | `notes.write` | `{path}` | 1 MB |
| `bubble/connector.call` | `{connector, tool, args}` | `connector.read` or `.write` | `{content, structuredContent?, isError?}` | 60 s, 1 MB, 30 a minute |
| `bubble/agents.ask` | `{prompt}` | `agents.ask` | `{askId}`, then `bubble/agents.answered` | 4,000 chars; 10 a day; counts on the agent's daily budget |
| `bubble/chats.post` | `{text}` | `chats.post` | `{messageId}` | 4,000 chars; 10 an hour |
| `bubble/net.fetch` | `{url, method, headers, body}` | `net` | `{status, headers, body}` | 30 s, 1 MB up, 2 MB down, 60 a minute |
| `bubble/notify` | `{title, body}` | `notify` | `{}` | 5 a day |
| `bubble/schedule.set`, `.clear` | `{name, everyMinutes}` | `schedule` | `{nextAt}` | min 5 minutes; 5 per person |
| `bubble/files.pick` | `{accept}` | `files.pick` | `{name, mime, size, data}` | Host page only; 5 MB |
| `bubble/clipboard.write` | `{text}` | `clipboard.write` | `{}` | Host page only; needs a click |
| `bubble/permissions.request` | `{}` | none | `{granted}` | Host page draws the sheet |

Across all methods: 1 MB per message, 120 calls a minute and 8 at once per person per app.

Errors:

| Code | Name | HTTP | Meaning |
|---|---|---|---|
| -32601 | unknown method | 404 | |
| -32602 | bad params | 400 | |
| -32001 | not_permitted | 403 | Not in the manifest, or the owner did not allow it |
| -32002 | needs_grant | 403 | This person has not said yes yet |
| -32003 | declined | 403 | The person said no to this write |
| -32004 | quota | 413 | Storage or size |
| -32005 | slow_down | 429 | Rate or budget |
| -32006 | upstream | 502 | The connector or site failed |
| -32007 | offline | 503 | The device is off |
| -32008 | revoked | 410 | The app was stopped |

Notes on three methods:

- **Notes:** reuse the existing note routes as the person, as mods do (`apps/hub/src/api-mods.ts:106-118`). Check the folder **after** the path is normalised (`noteFor`, `apps/hub/src/api.ts`), never on the raw string. The default folder is `people/<user>/apps/<app id>/`.
- **Agents and chats:** `chats.post` uses `route: false`, so app text cannot wake or command agents. `agents.ask` posts into the person's own chat with the chosen agent, labelled with the app, so it is visible.
- **Net:** https only, exact listed hosts, public addresses only, at most 5 redirects, each on the list. Resolve once, check the address, and connect to that address.

#### Connectors through `POST /api/apps/:id/call`

Checks, in this order, on **every** call:

1. `need({ member: true })`, then `appFor`. The app is `on`.
2. The ticket is this person's, this app's and this version's.
3. The manifest of that version declares the connector kind and tool.
4. For a shared app, `allowed_json` allows it.
5. The person's grant names a connector id and that tool.
6. **Authorize the connector.** `openApp` is a transport, so all of this happens before it:
   - The connector is in this workspace and enabled.
   - `mayLend(person, connector)` is still true (table below).
   - Its kind still matches. For a built-in kind, both `catalogId` and the address host match the catalogue.
   - The tool's name, input schema and annotations still hash to `shape`. If not, ask again.
7. Classify read or write. A write needs `connector.write`, then a confirm unless "Always for this app".
8. `link = await openApp(hub, connector, agentId, userId)`, then `listTools`, `callTool`, `close`.
9. Hide known secrets in the result (`hub.redact`). Write the audit row.

`openApp` refreshes sign-ins, refuses disabled and key-only connectors, and applies the device rules for stdio (`apps/hub/src/mcp-watch.ts:404,499-514`). Who may use the connector is decided by this route, in step 6.

##### Who may lend which connector

A connector being granted to an agent gives a **person** no right to lend it.

| Connector | May this person put it in their grant? |
|---|---|
| They added it | Yes |
| Someone else added it and it holds no secret (`holdsSecrets`) | Yes |
| Someone else added it, it holds a secret, `app_lending='members'` | Yes |
| Someone else added it, it holds a secret, `app_lending='mine'` | No. "Ask <name>, or connect your own" |
| Old row with no `created_by` | Owners only |
| `kind='secret'` | No. It has no tools |

- Only the person who added a connector can set `app_lending='members'`. A workspace owner cannot open a member's Gmail to others.
- Stdio connectors also keep today's rules: added by an owner or on its creator's device (`apps/hub/src/connectors.ts:405`). One with no home device needs an `agentId` that holds it and that this person may use.
- **When an agent is the caller**, the agent must also hold the connector (`connectors.forAgent`), and its own note access applies. Otherwise an app would be a way around agent permissions.

##### Read or write

The hub decides. The manifest can raise a tool to write, never lower it. Take the first row that fits:

| Test | Result |
|---|---|
| `destructiveHint: true` or `readOnlyHint: false` | write |
| A writing word in the name (`WRITES`, `apps/hub/src/mcp-watch.ts:35`) | write |
| A verified built-in connector, and the tool is on Bubble's reviewed read list | read |
| `readOnlyHint: true` **and** a reading word in the name | read |
| Anything else, including no hint | write |

- Both signals are required. Neither the hint nor the name is enough alone.
- A tool that runs other tools (Composio) is never called directly. The manifest names the inner tool, and the hub builds the wrapper with `runnerCall` (`apps/hub/src/mcp-watch.ts:116-134`). The app controls only the inner arguments.
- A hostile server can still lie. The user already trusts that server with the data. The fence protects against an app misusing an honest one.

##### Confirming a write

- From a view: `/call` returns `{status:"confirm", confirmId, connector, tool, args}`. The host page draws it outside the frame. `/confirm {confirmId, approve, always}` runs exactly the stored arguments, once, within 10 minutes. The bridge never forwards `/confirm`.
- From an agent: an approval card (`app_json`). A yes runs that exact call once.
- From a schedule: writes run only if already "Always". Otherwise they are refused and logged.

#### App logic

- `logic.js` runs in QuickJS in a `worker_threads` worker, never on the main thread.
- Keep today's request-round pattern: return requests, the hub checks and runs them, call again. No live host functions inside the sandbox.
- Limits: 64 MB, 1 s CPU a round, 8 rounds, 30 s in total, 2 workers per hub.

### 7.4 Tools for agents

New file `packages/mcp/src/app-tools.ts`, registered like the others in `packages/mcp/src/server.ts`, hidden when the hub is too old.

| Tool | Input | Does |
|---|---|---|
| `app_check` | `{files}` or `{app_id}` | What is wrong, or what it renders |
| `app_save` | `{app_id?, files: [{path, content, base64?}], note?}` | New app or version, and a preview card |
| `app_list` | `{}` | Apps the person asking can see, with their tools |
| `app_get` | `{app_id, path?}` | Manifest or one file, to edit or remix |
| `app_call` | `{app_id, tool, arguments}` | Runs one of the app's tools |
| `app_data_get` | `{app_id, scope?, key? , prefix?}` | Reads data |
| `app_data_put` | `{app_id, scope?, key, value, ifRev?}` | Writes data, so a view stays fresh with no code |
| `market_search` | `{query, kind?}` | Searches the local snapshot |
| `market_suggest` | `{ids, why}` | A card for the person. Never installs |

- An agent acts for the person who asked for its run. With nobody asking, it reaches only shared data of shared apps that list it.
- A new app with no permissions needs no approval. A new version of an app that holds permissions is covered by D12.
- `bubble_guide` gets an `apps` topic (`apps/hub/src/guide.ts`).

### 7.5 Market service routes

Hubs only use the first group. They send no hub id, account or search.

| Route | Who | What |
|---|---|---|
| `GET /v1/root.json`, `/timestamp.json`, `/snapshot.json`, `/catalogue.json.gz`, `/revocations.json` | Anyone | Signed metadata |
| `GET /v1/blobs/:digest` | Anyone (paid ones need a signed receipt) | Package bytes |
| `GET /v1/links/:token` | Anyone with the link | Shared package |
| `POST /v1/reports` | Anyone, rate limited | Report a listing |
| `POST /v1/auth/email`, `/v1/auth/verify`, `/v1/auth/github` | Anyone | Sign in by emailed code or GitHub |
| `POST /v1/auth/passkey` | Account | Add a passkey, and prove it before publishing |
| `POST /v1/publisher`, `POST /v1/publisher/domain` | Account | Create, prove a domain |
| `POST /v1/listings`, `PATCH /v1/listings/:id` | Publisher | Create, edit, hide |
| `POST /v1/listings/:id/versions` | Publisher | Upload, which starts the checks. Needs a fresh passkey |
| `GET /v1/versions/:id` | Publisher | Check results |
| `POST /v1/links`, `DELETE /v1/links/:id` | Account | Share by link |
| `GET /v1/admin/queue`, `POST /v1/admin/reviews`, `POST /v1/admin/revocations` | Our staff | The human look and kill switch |
| `POST /v1/publisher/stripe` (M5) | Publisher | Start Stripe onboarding for the seller's account |
| `POST /v1/checkout` (M5) | Account | A Checkout Session on the seller's account, with our application fee |
| `GET /v1/entitlements` (M5) | Account | Signed receipts |
| `POST /v1/stripe/webhook` (M5) | Stripe, signature checked | Connected-account events: paid, refunded, disputed |
| `POST /v1/boosts` (M6) | Publisher | Ads, always labelled |

## 8. The Market service

### 8.1 Why it has to be new

There is no central Bubble server today. "Publish" puts a mod in your own workspace's list. The places things come from now are the public MCP Registry, two GitHub repos of skills, and lists inside the code. A public Market needs somewhere to keep packages, accounts, reviews, reports and a way to pull something bad.

**Keep it small:** one Cloudflare Worker, a D1 database and R2 file storage, next to the website. Listed prices put that at about $5 a month at low volume. It lives in this repo as `services/market`, and it is the only piece Bubble runs for everyone.

### 8.2 Trust: signatures, updates, pulling things back

- **One signed catalogue.** The Market publishes a file with every public listing, version and fingerprint. Your hub downloads the **whole** thing (small, compressed, once a day or when you open the Market) and searches it on your own computer. Packages are fetched by fingerprint.
- **Two keys.** An offline root key, held by Yug on a hardware key with a sealed backup, names the online key. The online key signs the catalogue. Every Bubble ships with the root key's public half. If the online key leaks, the root replaces it.
- **No going backwards.** The catalogue has a rising number and expires after 7 days. A hub refuses an older one, and says "Can't check for updates" when it's out of date. Installed apps keep working.
- **The Market signs what it checked:** this maker's account published this fingerprint, and a person looked at it. A `.bubbleapp` file from the Market carries that, so it still checks out when passed along. Makers don't need to handle keys (D9).
- **Pulling back:** a signed list of revoked fingerprints and makers, checked every 6 hours and when you open an app. Revoked for harm: the app stops, your data stays and can be exported, and you're told why. Revoked for other reasons, such as a copyright claim: no new installs, yours keeps working.
- **Updates wait.** A new version reaches hubs 3 days after it's listed, unless it fixes a safety problem. It updates by itself only if it asks for nothing new and comes from the same maker and signing key. That pause is the answer to attacks where a trusted add-on is taken over and quietly pushes a bad update, which is how the big editor marketplaces were hit in 2025 and 2026.
- **Skills never update by themselves.** See 8.4.

### 8.3 What the Market learns about you

| You do this | The Market sees |
|---|---|
| Search or browse inside Bubble | Nothing. It's your own copy |
| Add something free | A download of one fingerprint, as any file host would. No hub id, no account. We keep a daily count and no addresses |
| Open a shared link | That the link was used |
| Report something | What you wrote, and a contact if you give one |
| Publish or buy | Your account, and for sales what the law and Stripe need |

No tracking pixels, no third-party scripts on Market pages, no ads aimed at a person.

### 8.4 Checking what gets listed

**Skills are riskier than apps.** An app sits in a box. A skill is instructions to an agent that may have your computer. In February 2026 one audit found 341 harmful skills among 2,857 on another public registry, most using fake "install this first" steps, and scanners were beaten again later. So no scanner alone decides anything here.

| Step | Apps | Skills, agents, teams | Connectors |
|---|---|---|---|
| 1. Automatic | Format, limits, secrets, hidden characters, known-bad files, permissions against actual use, run in a test box | Secrets, hidden characters, commands that download and run things, links, scripts, requests for passwords or for turning off safety | Address answers, maker owns the domain or repo, what it can change |
| 2. A Bubble agent writes a report | Yes | Yes | Yes |
| 3. A person decides | Yes | Yes | Yes |
| 4. A second, closer look | Reads something **and** can send it out; changes things; money, health, children | Carries scripts, or asks for full access | Money or health |

- **Everything public is looked at by a person before it's listed.** At launch that person is Yug or someone Yug names. Goal: an answer within 3 days. If the queue passes 50, new makers wait; we don't lower the bar.
- **Updates get the same checks.** A small change from a maker in good standing can be approved from the report and the difference. New permissions and new scripts get a full look.
- **Skills:** pinned to one exact version. An update shows what changed, in words and as a difference, and waits for you.
- **Labels are plain:** "Checked by Bubble on Jan 12" and "Not checked". Never "safe" or "verified secure".
- **Copied from elsewhere:** skills from public GitHub repos keep their licence and maker. We list only open licences, as `skillLicense` in `packages/core/src/shop.ts` does now.

**Reports.** Every listing, link and running app has **Report**. Reports of harm are looked at first. Three separate credible reports hide a listing until someone looks, and makers can't be knocked out by one person with three accounts because new accounts don't count. Makers are told why, and can appeal once to a different look. Everything is logged.

**Not allowed:** malware, stealing sign-ins, sexual content, hate, gambling for money, weapons, medical or money advice dressed up as fact, copies of other people's brands, apps for children under 13. Age rating is set by the maker and checked.

### 8.5 Accounts

- **You never need one to use free things.**
- **Makers** sign in with GitHub or an email code, pick a handle, and turn on a passkey. A maker who claims a company name proves the domain. Publishing a new version asks for the passkey again, and an email goes out each time.
- A new account waits 7 days before its first public listing. Links and files work at once.
- Deleting an account removes listings. People who have the app keep it.

### 8.6 Links

**Share → Link** uploads the package and gives you `…/l/<code>`.

- The package is **locked with a key that stays in the part of the link after `#`**, which browsers don't send. The Market stores something it can't read. The other person's hub unlocks it and runs the same automatic checks.
- It lasts 30 days and 100 adds, and you can switch it off.
- The screen says **"Nobody has checked this. Only add it if you trust who sent it."**
- **The cost of that privacy:** we can't scan links for bad things. So they can't be listed, searched or boosted, are small in number per account, need an account to make, and a report kills the link by its code.

### 8.7 From the website to your Bubble

A website can't know where your Bubble is. Home Assistant solved the same problem: the page remembers your address **in your own browser**. **Add to your Bubble** then opens your hub at the listing, and your hub shows its own sheet. The website can never add anything by itself. On a computer with the desktop app, it opens that instead.

**Before this works we need a web address we own** (Q1).

## 9. Money

### 9.1 Paid apps

**Recommendation: Stripe Connect with direct charges. The maker is the seller, Stripe bills the maker for card fees, and Bubble takes its cut on top.**

| | Maker pays card fees (recommended) | Bubble pays card fees |
|---|---|---|
| Stripe's charges to Bubble | None listed for this setup | $2 a month per paid maker, 0.25% + 25¢ per payout, and the card fee |
| $5 app at 5% | Bubble keeps $0.25, maker about $4.31 | **Bubble loses about 20¢** |
| $5 app at 10% | Bubble keeps $0.50, maker about $4.06 | Bubble keeps about 5¢, before the $2 and payout fees |
| $20 app at 5% | Bubble keeps $1.00, maker about $18.12 | Bubble keeps about 12¢, before the $2 and payout fees |
| $20 app at 10% | Bubble keeps $2.00, maker about $17.12 | Bubble keeps about $1.12, before the $2 and payout fees |

(US cards at 2.9% + 30¢, before tax. Prices read January 1, 2027.)

- **Cut: 10%,** at the top of Yug's range, with 5% as a deal for the first makers. At 5% the income won't cover reviewing (D15).
- **Lowest price: $3.** Below that, card fees eat the sale.
- **One-time prices only at first.** Subscriptions need renewals, failed cards and cancelling rules. Later.
- **Refunds:** 14 days, no questions. A direct charge comes out of the maker's balance. Bubble gives its cut back.
- **What you get:** a signed receipt tied to your Market account. You link your Bubble once with a short code. It then may download that app and its updates, and works offline afterwards.
- **No copy protection.** We say so to makers. They sell convenience, updates and trust.
- **Tax is the open hole.** Many US states and countries make the marketplace collect sales tax or VAT even when the maker is the seller. Stripe's own "we handle tax for you" product doesn't accept marketplaces. **M5 can't start without a tax adviser's answer** (Q5).

### 9.2 Before the first dollar

A company to hold the contracts (Q4), maker terms, buyer terms, refund policy, a privacy policy for the Market, a registered copyright agent in the US, a contact address, and the EU's basic duties for platforms (notice and takedown, reasons, contact). Small platforms are likely let off the heavier EU rules on tracing sellers and labelling ads. We plan to do both anyway, because they're good practice and cheap at this size. A lawyer confirms all of this.

### 9.3 Boosts (ads)

- A maker pays a flat weekly price for a **Sponsored** spot in one category or one search word. No bidding, no tracking, no aiming at people.
- Marked **"Ad"** with who paid. At most one in the first ten results, never in "Recommended", never on iPhone.
- Only listings that passed review, with no open harm report.
- Spots are part of the signed catalogue, so showing one tells nobody anything. Makers see taps on the website only.
- **Don't start before about 200 good listings and steady visitors.** An ad in an empty shop is a bad look.

### 9.4 Hosting

- **Now:** everything runs on your own hub, free.
- **M7:** two separate things people might pay for: (a) a public page for an app, open to people without Bubble; (b) an app that keeps going when your hub is off. Cloudflare Workers for Platforms fits: $25 a month to start, listed, then by use. Costs pass through with a small, visible margin and a hard monthly cap the person sets. Same package, same permissions.
- Skip it if M4 doesn't show people asking.

## 10. Phones and the store rules

Read from Apple's page on January 1, 2027. **This corrects one thing in our notes.** Apple does not say all browsing must be off the iPhone. It bans a screen for other people's apps "similar to the App Store or as a general-interest collection" (3.2.2(i)), and at the same time **requires** an index of the mini apps you do offer, with universal links (4.7.4).

| Rule | What we do |
|---|---|
| 3.2.2(i): no App Store look-alike | iPhone shows **Your apps** only: ones you made, were given, or added on the web. No browsing of other people's apps, no charts, no prices, no ads |
| 4.7.1: filter, report, block | Report on every app, block a maker, revocation list, content rules |
| 4.7.2: no native abilities for mini apps without Apple's yes | The bridge offers Bubble's own things only. No clipboard, file picker, camera or contacts for apps on iPhone |
| 4.7.3: consent for each app, each time data is shared | Permissions are per app and per person. Ask Apple whether our "remember" choice is fine (Q6) |
| 4.7.4: index with universal links | A public page per listed app, and an index page. Needs our own web address. Private apps are listed in Your apps; ask Apple how to treat them |
| 4.7.5: age | Age rating on each app, held back by the phone's declared age |
| 3.1.1, 3.1.3(b): digital goods | Something bought on the web may be used on iPhone only if it's also sold there through Apple. So **paid apps don't open on iPhone at first**, with a neutral "Not available on iPhone" |

- **Apple's Mini Apps Partner Program** is live: 15% to Apple, and it needs Apple's purchase system, its Advanced Commerce API and age checks. It's the clean route to paid apps on iPhone. Decide after M5 shows sales.
- **Links to pay on the web** are allowed in the US today. The Supreme Court hears that case on January 11, 2027. Don't build on it yet.
- **Skills, connectors and templates** are already browsable in the iPhone app. They are text and settings, not software that runs in the app. Keep them free, and ask Apple if review objects.
- **TestFlight** first. Ask App Review about the design in writing before M3 ends.
- **Google Play** allows JavaScript in a web view and bans downloaded native code. Play's rules on selling digital goods match Apple's closely, so the same "no paid apps at first" holds in a Play build. Google also warns about giving web pages native abilities, which matches our own rule: **on Android, the native bridge must answer only Bubble's own page, never a frame, before apps are switched on.**

**How apps run on a phone**
- **iPhone:** one locked web view per open app, with throwaway storage and one message handler. The phone fetches the package with its own sign-in and hands the files to the view under a private scheme, so the app has no hub address at all. If M0 shows the page policy doesn't hold that way, it loads the ticket address instead. `BubbleVoice.swift` already runs a locked-down web view to learn from.
- **Android:** the app is a web view of your hub, so apps run in the same frame as on the web, once the bridge is fixed.

## 11. Screens

### 11.0 Rules for every screen

**Gate:** every screen here is designed in Claude Design and approved by Yug before anyone builds it. The words below are the input to that design.

**Taste rules for all screens** (from `apps/web/src/tokens.css:1-60`, `components/kit.tsx`, and the owner's taste):

- Simple by default. Settings sit behind a menu or "More".
- Very little explanatory text.
- Plain line icons. No letter tiles.
- Sharp, not childish: 8 px buttons, 12 px cards, round only for Bubble things.
- No motion in working screens. Sheets and menus open at once.
- Back goes to where you came from, else the last chat or home (`router.ts` `goBack`).
- Web and iPhone change together.

| State | Rule |
|---|---|
| Loading | The existing `Loader`. No shimmer. No layout jump. |
| Error | One red line with "Try again". Keep what was already on screen. |
| Offline | The existing "Reconnecting…" banner (`Banners.tsx:24`). Buttons that write are off. |
| Guest | No Apps place in v1. An app link shows "Guests can't use apps." |
| Phone | Full page, not a pop-up. Sheets come from the bottom. Targets 44 px. |

New routes:

| Address | Screen | Desktop |
|---|---|---|
| `#/apps` | Your apps | Pop-up (same size and key as the Market, so tabs do not move) |
| `#/apps/<installationId>` | Open app | Page beside the rail (not in `isDialogRoute`, `router.ts:317`) |
| `#/c/<channelId>/app/<installationId>` | App beside a chat | Right pane |
| `#/marketplace` | Market home | Pop-up, as today |
| `#/marketplace/get/<listingId>` | Market listing (M4) | Pop-up detail |

`<installationId>` is the random `app_…` id. Never the slug.

### 11.1 Market home and search

- **Purpose:** find something to add.
- **Lives:** `#/marketplace`, `MarketplaceView.tsx`. Keep the address.
- **Layout:** title "Apps". Tabs **Your apps | Market**. "{n} added" at top right. Search box. Chips. Sections, two rows wide.
- **Controls:** search ("Search the Bubble Market"). Chips **All · Apps · Connectors · Skills · Agents · Teams · More**. The Apps chip appears only when there are app listings (M4). "Community mods" goes. Row button: **Add**, **Connect**, **Use**, **Use this team**, or a check with **Added** / **Connected**. "Show all {n}". "Make or bring your own" adds **Add an app from a file**.
- **All order:** as today (`MarketplaceView.tsx:1022`), with **Apps** first once it exists. Do not redesign the rest in this plan.
- **Search:** over the local catalogue and what is on the hub. Nothing typed leaves the hub for Bubble listings. Connector search still asks the public MCP Registry through the hub (`api-connectors.ts:206`); say so in the privacy page.

| State | Text |
|---|---|
| No match | "Nothing matches." Button **Ask an agent** |
| Catalogue stale | "Couldn't update the Market." **Try again** |
| Never had a catalogue | "The Market isn't loaded yet." **Try again**. Built-in connectors, skills and templates still show. |
| Offline | Browse works. Add buttons are off. |

- **Phone (web and Android):** same list, one column. Chips scroll sideways. The iPhone app has no Market (11.14).

### 11.2 Listing page (one shape, five kinds)

- **Purpose:** decide whether to add it.
- **Lives:** replaces the list inside the Market, with Back. Connectors and skills reuse today's pages. Market items use `#/marketplace/get/<listingId>`.
- **Layout:** icon, name, "{Kind} · by {maker}". One main button. Pictures (apps only). One card of rows. "More" holds description, license, website, file list. **Report** at the bottom.
- **Rows:** **What it can reach**, **Made by**, **Version**, **Age rating** (apps), **Who can use it** (once added), **More**.
- **Maker line:** "Made by {name}". Add "Checked by Bubble" only for reviewed listings. Files and links say "Nobody has checked it."

| Kind | "What it can reach" says | Versions | Main button |
|---|---|---|---|
| App | The permission list, one plain line each. None: "Only its own data." | Version, date, what changed | **Add**, then **Open** |
| Connector | What agents can do through it (`connectSummary`, `ConnectorsView.tsx`) | None shown | **Connect**, then **Connected** |
| Skill | Row **Instructions** (full text). Line: "Your agent follows these. It can do anything that agent can." | Pinned. Updates show **See what changed** and never apply alone | **Add**, then **Added** |
| Agent | Role, skills, routines (off), connectors it asks for | Version, date | **Use** |
| Team | Roles and steps | Version, date | **Use this team** |

- **Block:** **Block {maker}** sits beside Report. Their apps stop showing and running for you. Undo under More in Your apps, **Blocked makers**.
- **Report:** sheet "Report {name}". Choices **Harmful**, **Broken**, **Copies someone**, **Something else**. A text box. **Send report**. Only for Market items and files or links. Sent to the Market service; say what is sent before sending.
- **States:** loading; "This isn't in the Market anymore."; "Taken down for safety." with no Add button; "Needs a newer Bubble." with Add off.
- **Phone:** same, one column. Main button full width.

### 11.3 Your apps

- **Purpose:** open what you have.
- **Lives:** `#/apps`, new `views/AppsView.tsx`. Explore row **Apps** opens it. Tab **Your apps**.
- **Layout:** search. Rows, two wide: line icon, name, one line, right side empty or a short state. Groups **Yours** and **From this workspace**. Headings show only when both have something.
- **Controls:** row opens the app. Row menu (right click, or "…"): **Open**, **Open beside chat**, **Pin to sidebar**, **Share**, **Remix**, **Remove**. Top right: **New app**.
- **New app:** asks "Which agent?" then opens that chat with the box reading "What should the app do?".
- **App icon:** a name from a fixed line-icon set (start from `community.ts:46` `toolIcons`). No letter tiles.

| State | Text |
|---|---|
| Empty | "No apps yet." Buttons **Ask an agent to make one**, **Add from a file** |
| Row states | "Needs sign-in", "Stopped", "Update wants more", "Off" |
| Remove | "Remove {name}? You can bring it back for 30 days." **Remove**, **Cancel**. "Save as a file" keeps the app, not its data |

- **Pins in the rail:** pinned apps sit in the Pinned group as a line icon with the name. Same 9-pin limit. Needs pin keys `app:<id>` in `sidebarLayout.ts`, `Rail.tsx`, `SideList.tsx` and the core layout type. Older clients filter unknown keys out of view; test that they do not erase them on save.
- **Command palette and Explore search:** group **Apps**, one row per app, Enter opens. Also places "Your apps" and "Bubble Market". ⌘3 stays on the Market. No new shortcut.
- **Phone:** tab **Apps**. Segments **Your apps | Market** (web) under the title.

### 11.4 An open app

Two shells, one frame component (`components/apps/AppFrame.tsx`).

**Page** (`#/apps/<id>`, `views/AppView.tsx`) and **panel** (`#/c/<channelId>/app/<id>`, inside `RightPane`).

- **Bubble-drawn bar** (never inside the frame, so an app cannot fake or cover it):

| Control | Page | Panel |
|---|---|---|
| Back | yes | Close (X) |
| Icon, name | yes | yes |
| Maker: "by you", "by {agent}", "by {publisher}", "Not checked" | yes | in "…" |
| **Reload** | button | in "…" |
| **What it can reach** | button (shield icon) | button |
| **Share** | button | in "…" |
| Open full size | no | button |
| "…" menu | **Change it**, **Remix**, **Versions**, **See the code**, **Open beside chat**, **Pin to sidebar**, **Report** and **Block maker** (not yours), **Remove** | same, plus Reload and Share |

- **Body:** the frame fills the rest. Bubble passes theme colors and text size to the app.
- **Panel rules:** one right pane at a time. Opening a thread closes the app. Phones open the page instead.
- **Small windows:** the desk bubble and compact chat windows have no panel. Cards there say **Open in Bubble**.
- **Keys:** keys typed in the app stay in the app. The SDK passes only Escape and ⌘K up.
- **Dragging:** while the sidebar or pane edge is dragged, set `pointer-events: none` on frames, or the drag sticks.
- **State:** leaving the page unloads the app. Apps save through `storage`.
- **Desktop title strip:** bar buttons must be outside the window drag region.

| State | What shows |
|---|---|
| Loading | Bar at once. `Loader` in the body until the app says ready. |
| No answer after 10 s | "This app didn't start." **Reload**, **Ask {agent} to fix it** |
| Ticket expired | Refresh it silently. No message. |
| Offline | "Reconnecting…". The app stays on screen. Calls fail with a clear error. |
| New version while open | Strip under the bar: "Updated." **Reload** |
| Removed or no access | "This app isn't here." **Your apps** |

- **Back:** moving around inside a frame can add steps to the window's history. So Back takes the frame away first, then moves. M0 proves it.

### 11.5 Permission sheet

- **Purpose:** one clear yes or no before an app touches your things.
- **Lives:** `components/apps/AppAccessSheet.tsx`. Drawn by Bubble over the app. Opens on first use, and from **What it can reach**.
- **Heading:** "{Name} wants to". Under it: "by {maker}", plus "Nobody has checked it" when true.
- **Layout:** one card. One row per permission: line icon, plain words, the app's reason under it (prefixed "Says:"), a switch. Rows that need a choice have a picker.

| Permission | Row words | Extra control |
|---|---|---|
| `notes.read` / `notes.write` | Read notes in {folder} / Change notes in {folder} | Folder picker, own folder by default |
| `connector.read` / `connector.write` | Read from {Gmail} / Change things in {Gmail}, with the exact actions under "More" | **Connect** if not signed in |
| `agents.ask` | Ask {agent} | Agent picker |
| `chats.post` | Post in {chat} | Chat picker |
| `net` | Get information from {host, host} | |
| `notify` | Send you notifications | |
| `schedule` | Update by itself | |
| `files.pick` | Open files you choose | |
| `clipboard.write` | Copy to your clipboard | |

- **Buttons:** **Allow**, **Not now**. "Not now" opens the app with its own data only.
- **Switches:** reads start on, writes start on, but every write still asks (11.12). All off is allowed.
- **Owner step:** putting an app in front of the workspace asks "Let everyone here use {Name}?" **Allow for everyone**, **Cancel**. Each person still sees this sheet for their own data.
- **Update wants more:** heading "{Name} wants more". Only new rows, marked "New". Buttons **Allow**, **Keep version {n}**.
- **What it can reach** (after): same rows, editable, plus **Stop all access**.
- **States:** saving (buttons off); "Couldn't save that." **Try again**; waiting on the owner: "Waiting for {owner}."
- **No permissions:** no sheet at all.
- **Phone:** bottom sheet, buttons full width.

### 11.6 In-chat card while an agent builds

- **Purpose:** see it take shape, open it, ask for a change.
- **Lives:** new message part `{type: "app", installationId, version}` (`core/src/types.ts:529`), `components/apps/AppCard.tsx`, rendered beside `ConnectCard` (`ChannelView.tsx:1424`). The message carries a text line so older clients show something.
- **Layout:** icon, name, "by {agent}". One status line. Live preview, 16:10, card width. Buttons.
- **Preview:** real app, no permissions, throwaway data. It never shows your things.

| State | Status line | Buttons |
|---|---|---|
| Building | "Writing", then "Checking" (text only) | **Stop** |
| Ready | "Version {n}" | **Open**, **Change it**, "…": **See the code**, **Remove** |
| Failed | "It didn't work: {plain reason}" | **Ask to fix** |
| Older version in history | "Version {n}. Newer one below." | **Open** |
| Removed | "Removed." | |

- **Ask for a change:** **Change it** goes to the chat that built it, opens the app beside it (desktop), and puts an "{App name}" chip on the message box with "What should change?". If nobody here built it: "Which agent?" then the same. The new version posts a new card. The open app shows "Updated. Reload".
- **Only your own agents** can change your private app.
- **Phone:** card full width. **Open** goes to the app page.

### 11.7 Versions and Go back

- **Lives:** **Versions** in the app's "…" menu. A dialog.
- **Layout:** newest first. "Version {n}", "{date} · {who}", one line of what changed. Current one has a check.
- **Row actions:** **Go back to this**, **See what changed**, **See the code**.
- **Confirm:** "Go back to version {n}? Your data stays as it is." **Go back**, **Cancel**.
- **Rules:** going back makes a new version with the old files. Data is not rolled back unless the old version can't read it (7.1); say so. If the old version wants more access, show 11.5.
- **States:** one version: "This is the first version."; loading; "Couldn't go back." **Try again**.
- **Market apps:** only versions this hub installed. "Stay on this version" turns off auto-update for this app.
- **Phone:** full page list. Code view read only.

### 11.8 Share

- **Lives:** **Share** on the app bar. Dialog "Share {name}".
- **Rows:**

| Row | Who sees it | Milestone |
|---|---|---|
| **Just me** (check) | always | M1 |
| **Everyone here** | owner; others see "Ask an owner" | M2 |
| **Save as a file** | maker or owner | M1 |
| **Make a link** | hidden until the Market service exists | M4 |
| **Publish to the Bubble Market** | same | M4 |

- One line at the bottom: "Your data never goes with it."
- **Before File, Link or Publish:** "Checking…" for secrets. If found: "Something secret is in here: {file}, line {n}." **Ask to fix**, **Back**. No override.
- **Link:** **Copy link**, **Turn off link**.
- **Remix** is in the "…" menu. It makes your own copy with a new id and empty data, then opens a chat: "What should change?"
- **Phone:** sheet. "Save as a file" uses the system share sheet.

### 11.9 Add from a file or link

- **Lives:** Market "Make or bring your own" → **Add an app from a file**. Also drop a file on Your apps, or paste a link there. `components/apps/AppAdd.tsx`, modelled on `ModsView.tsx:202` (`Look`) and `SharedAgentView.tsx:28`.
- **Step 1:** **Choose a file**, or a box "Paste a link".
- **Step 2:** "Add {name}?" · "Made by {publisher}. Nobody has checked it." · **What it can reach** rows · **See the code**. Buttons **Cancel**, **Add**.
- **Same name or slug already here:** default adds a separate copy. A second choice, **Update {name} instead**, with "The new one will see that app's data." Never update by slug alone.

| Error | Text |
|---|---|
| Wrong format | "That isn't a Bubble app." |
| Too big | "Too big. Apps are up to 10 MB." |
| Newer format | "This needs a newer Bubble." |
| Signed file changed | "This file was changed after it was signed." |
| Revoked | "Bubble stopped this app for safety." (no Add) |

- **Phone:** web and Android: same. iPhone: see 11.14.

### 11.10 Publish flow and publisher page (M4)

- **In the app:** **Publish to the Bubble Market** opens a dialog with: Name, One line, Icon, Pictures (1 to 4), Category, License. Button **Continue in browser**.
- **In the browser:** sign in (the only place an account appears), pick a publisher name, check the summary, **Send for review**.
- **Back in the app:** a row in Share: "In review", "Live", "Needs changes: {reason}", "Taken down". Buttons **Update listing**, **Take down**.
- **Your listings** (website, signed in): name, version, status, reports count.
- **Publisher page** (public): name, one line, website, their listings, **Report**. "Verified" only if the domain was proven.
- **States:** "Fix these first: {list}"; "Couldn't send it." **Try again**; offline: off.

### 11.11 The Market website (M4)

Lives in `site/`. Static pages built from the catalogue. Small API for publish, report and links.

| Page | Path | Layout and controls |
|---|---|---|
| Home | `/market/` | Search. Kind links. Featured row. New row. |
| Kind | `/market/apps/`, `/connectors/`, `/skills/`, `/agents/`, `/teams/` | Search, category filter, list |
| Listing | `/market/<kind>/<publisher>/<slug>/` | Name, maker, pictures, What it can reach, versions, **Add to your Bubble**, **Report** |
| Publisher | `/market/by/<publisher>/` | As 11.10 |
| Add | `/market/add/?item=<id>` | See below |
| Report | `/market/report/?item=<id>` | Reason, details, optional email, **Send report**. No account. |

- **Add to your Bubble:** first time: "Your Bubble's address" box, "Remember on this browser". Buttons **Add to your Bubble**, **Open the Bubble app**. It sends only the listing id to `…/#/marketplace/get/<id>`. The hub fetches the item from its own signed catalogue and always asks before adding. Never pass a download address.
- **No Bubble yet:** "Get Bubble" → `/download/`.
- **States:** not found: "This isn't in the Market."; taken down: "Taken down for safety."
- **Phone:** one column. The site must work on a phone.
- **Site changes:** JavaScript rule in `site/README.md` changes; privacy page covers local storage, publisher accounts and reports. Still no cookies for visitors and no third-party requests.
- **No prices or ads** until M5 and M6.

### 11.12 Write confirmation

- **Purpose:** nothing leaves in your name without you seeing it.
- **Lives:** `components/apps/AppConfirm.tsx`. Bubble draws it over the frame. The app cannot see or press it.
- **Layout:** "{App} wants to {send an email}". "Gmail · you@…". Every argument as a label and value, full length, scrollable. All recipients shown.
- **Buttons:** the verb (**Send**, **Post**, **Delete**, else **Do it**), **Don't**. Checkbox "Always for this", for that one action. Never shown for deleting or paying.
- **Queue:** one at a time, "1 of 3".
- **Asked by an agent:** it becomes a card in Needs you (today's approvals). **On a schedule:** it's refused unless you chose "Always", so cards don't pile up while you're away.
- **States:** "Sending…"; "Didn't send: {reason}" **Try again**; offline: verb button off; no answer in 10 minutes: dropped, app told "Not allowed".
- **Phone:** bottom sheet. Same content.

### 11.13 Stopped, crashed, signed out

One component, in the body of the app page or panel. The bar stays.

| State | Headline | Line | Buttons |
|---|---|---|---|
| Revoked | "Bubble stopped this app" | "Your data is kept." | **Why**, **Remove** |
| Turned off by owner | "Turned off" | "{owner} turned this off." | **Your apps** |
| Crashed (frame or logic) | "This app stopped working" | plain reason | **Reload**, **Ask {agent} to fix it**, **Go back a version** |
| Connector signed out | "Sign in to {Gmail} again" | | **Sign in** |
| Connector removed | "{Gmail} isn't connected" | | **Connect** |
| Needs newer Bubble | "Update Bubble to use this" | | **Updates** |
| Daily budget used (ask agent) | "{Agent} is done for today" | | none |

The app can also get "signed out" as an error and keep running. The strip under the bar then shows **Sign in**.

### 11.14 Phones

**iPhone: Your apps and the runner**

The iPhone shows only apps you own or were given. It never shows public listings, prices, ads or anything that looks like a store.

- Tab 4 becomes **Apps** and shows **Your apps**. One **Add** button opens today's setup screens (connect accounts, built-in skills, agents, teams). No public Market listings there either.
- **Your apps** is also the index Apple asks for: every app on this phone, each with a universal link on the project's domain (**Copy link**).
- List: icon, name, maker, age rating. Same row states as 11.3. Row menu: **Open**, **Copy link**, **Report**, **Block maker**, **Remove**. Empty: "No apps yet." **Ask an agent to make one**.
- **Blocked makers:** a plain list with **Unblock**. A blocked maker's apps do not show or run.
- **Age:** each app carries a rating. Above the person's declared age range: "Not available for your age." If the age is unknown, show only apps rated for everyone.
- **Consent:** 11.5 appears for each app, for each person, before that app gets any data.
- **Runner** (`AppRunnerView.swift`, pushed page): native bar with Back, name, "…" (**Reload**, **What it can reach**, **Change it**, **Share**, **Report**, **Block maker**, **Remove**). Web view below. Permission sheet and write confirmation are native.
- **No native features for apps** without Apple's permission: no clipboard and no native file picker. Their permission rows read "Not on iPhone" and the calls return an error. Notifications come from Bubble itself, not from the app (confirm with Apple).
- **Files:** opening a `.bubbleapp` goes to a native "Add {name}?" page, same words as 11.9. M3 at the earliest; Apple review first.
- States as 11.13. Offline: "Can't reach Bubble." **Try again**.

**Android**

- Gets the web phone layout (11.1 to 11.13).
- Back must leave the app page, not walk the app's own history.
- The bridge change (S6, section 13) ships before apps reach Android.

### 11.15 Widget and App Shortcut (M3)

The Chat plan owns widgets and notifications. Market only needs:

| Need from Chat plan | Why |
|---|---|
| A widget row can belong to an installation, not only an agent | `widgets.agent_id` is required today (`apps/hub/src/widgets.ts` schema); `PUT /api/widgets` is agent only (`api-widgets.ts:140`) |
| Values come from `logic.js` only, in the existing five shapes (`core/src/widgets.ts:23`) | No app HTML on a Home Screen |
| A tap link `wisp://app?id=app_…` and a `WidgetLink.app` case | `WidgetLinks.swift` has no app target |
| The snapshot lists the person's apps (id, name, icon) | For the widget picker and the shortcut |
| App Shortcut "Open {app}" | A discoverable intent and an `AppShortcutsProvider`. Today every intent is hidden (`WidgetIntents.swift:39-55`). |
| Refresh and notification limits apply per app | Today one background push per 20 minutes (`widgets.ts`) |

Opening from a widget or shortcut uses the app's own sign-in, never the widget token.

## 12. Milestones

Sizes are relative: S, M, L. Each milestone ships behind a switch that is **off by default**, because merging to `main` reaches cloud servers within about a day. Every new screen is designed in Claude Design and approved by Yug before it's built.

### M0. Proof and decisions (S)

Prove the box in the real shells, and settle what only Yug can settle.

**Done when**
- [ ] The hostile page from 6.3, kept in the repo as an automatic test, passes in Chromium, WebKit and Firefox, in the packaged desktop app on Mac and Windows, in an iPhone web view and in an Android web view: **0 requests and 0 packets** reach the test server.
- [ ] The same test **fails** when the `frame-src` rule or the script line is removed, so neither can quietly disappear.
- [ ] DNS lookups (`dns-prefetch`, `preconnect`) are measured with a name server we control. The result is written into 6.7, good or bad.
- [ ] Module scripts, fonts, images and styles load in the frame on a hub reached by IP, by `localhost`, through Tailscale and through a Cloudflare tunnel.
- [ ] An app with an endless loop: Bubble's page still answers, or the plan gets a changed answer for that shell.
- [ ] Back works after an app has moved around inside its own frame.
- [ ] iPhone: one of the two ways to load app files (custom scheme, or the ticket address) is chosen on test results, and the page policy is shown to hold in it.
- [ ] Two sample apps (a to-do list and a stock dashboard with fake prices) run in the prototype.
- [ ] Yug has answered Q1, Q2 and Q3.

**Stop if** data can leave on a shell we ship and can't be stopped. Then apps on that shell get no access to notes or connectors, or no apps at all.

### M1. Your apps (L)

Build, open, change, go back, save as a file. Web, desktop and Android. No access to anything but the app's own data. Security requirements S1 to S8 ship here.

**Done when**
- [ ] From a fresh Bubble, *"make me a habit tracker"* gives a working app in the chat with no approval card, using Claude Code and using Codex. 9 of 10 tries work without a fix. Real models, a throwaway Bubble.
- [ ] *"Make it darker"* makes version 2; **Go back** returns version 1, with the data intact.
- [ ] An agent adds a row with `app_data_put` and the open app shows it within 2 seconds.
- [ ] A file saved on one Bubble opens on another, empty. A search of the file finds no name, path, key or data from the first.
- [ ] Another member, a guest and another person's agent can't list, open or read a private app or its data. Automatic tests cover each route.
- [ ] Two apps with the same package id never see each other's data.
- [ ] Zip bombs, `..` paths, links and oversized files are refused before anything is written.
- [ ] Removing an app stops it at once. Restoring it within 30 days brings the data back.
- [ ] Installed mods show in Your apps and still run. "Community mods" is gone from the screen.
- [ ] A desktop or Android app too old for S3 to S6 gets "Update Bubble to use apps", not the app.
- [ ] Six of ten testers, including at least three who don't code, make an app they come back to within a week.

### M2. Apps that use your things (L)

Permissions, connectors, notes, internet, asking an agent, small jobs, sharing with the workspace, mods folded in.

**Done when**
- [ ] The stock dashboard shows live prices through the hub with the person's own key, refreshes every 15 minutes with no AI model, and the key never appears in the app, the logs or an export.
- [ ] An app reads Gmail only after that person allowed it. A second person in the same workspace is asked separately and gets their own mail, never the first person's.
- [ ] Sending an email shows the real recipients and text, drawn by Bubble. Nothing is sent if the person walks away.
- [ ] Every row of the connector table in 7.3 has a test, above all: nobody can lend a connector that holds someone else's sign-in.
- [ ] A fetch to a private address, a listed name that points at a private address, and a redirect off the list are all refused.
- [ ] A new version that asks for more keeps the old one running until the person answers. An agent's new version of an app **with** access waits for the person.
- [ ] A slow or looping `logic.js` doesn't delay a chat message: under 100 ms added at the 95th percentile.
- [ ] Every mod that ran before runs after conversion, and an older hub opens the same database.
- [ ] "What it can reach" shows each use and turns it off at once.
- [ ] A separate security review finds nothing serious open.

### M3. Phones, widgets, shortcuts (M)

**Done when**
- [ ] The M1 and M2 sample apps work on a real iPhone and a real Android phone, on the phone's own network, with no crash in a 30-minute session.
- [ ] The hostile page passes on those same devices.
- [ ] Report, block a maker, age rating and consent work on iPhone.
- [ ] A widget shows an app's number, and a tap opens the app. "Open Stocks" works as a shortcut.
- [ ] Apple's written answer to Q6 is in hand, or a review passed with apps switched on.

### M4. The public Market, free (L)

The service, the website, publishing, checks, reports, links, signed catalogue. Starts with about 40 things made or checked by us: 10 apps, 15 skills, 10 connectors, 5 agents or teams.

**Done when**
- [ ] A maker with no help from us publishes an app and gets an answer within 3 days.
- [ ] **Add to your Bubble** works from a computer and a phone to a self-hosted Bubble, and always asks there first.
- [ ] A network recording of a hub searching, browsing and adding a free app shows no search words, no account and no hub id leaving.
- [ ] A changed package, an older catalogue, an expired catalogue and a wrong key are all refused.
- [ ] A test app marked as harmful stops on a connected hub within 6 hours, or the next time it's opened. Its data can still be exported.
- [ ] We practised replacing the online key, and restoring the service from backup.
- [ ] 20 planted bad items (10 apps, 10 skills): **all** the ones that could do harm are stopped before listing. Any miss is fixed and the test repeated.
- [ ] Updates wait their 3 days; skill updates show the difference and wait for a yes.
- [ ] Terms, privacy, copyright contact and the takedown process are live and read by a lawyer.
- [ ] Teams and agents shared publicly are scrubbed, and the scrubber's tests cover teams.

### M5. Paid apps (M)

**Start only if** M4 has at least 50 outside makers or 10 who ask to charge, a tax adviser has answered Q5, and a company exists (Q4).

**Done when**
- [ ] A real purchase, refund and dispute run end to end, with the right amounts at the maker, Stripe and Bubble.
- [ ] A bought app installs on a self-hosted Bubble, updates, and keeps working offline.
- [ ] Each payment message is handled once, even if it arrives twice.
- [ ] Nothing about price or buying shows on iPhone.
- [ ] Bubble's cost per sale is lower than its cut in the real statement, not just in the table.

### M6. Boosts (S)

**Start only if** there are about 200 good listings and 10,000 visits a month.

**Done when** a boost is always labelled with who paid, never beats the limit in 9.3, never shows on iPhone, and a hub shows it without telling anyone.

### M7. Bubble hosting (L)

**Start only if** at least 30 people ask for it by name. **Done when** the same package runs unchanged, a monthly cap stops spending at the cap, and the bill matches the provider's within 2%.

### Order across the three plans

```mermaid
flowchart LR
  M0 --> M1 --> M2 --> M3
  M2 --> M4 --> M5
  M4 --> M6
  M4 --> M7
  Chat1[Chat: daily budget] --> M2
  Chat2[Chat: widgets and notifications] --> M3
  M2 --> Code5[Code: Bubble app projects]
  Domain[A web address we own] --> M4
```

M4 needs M2, not M3. If the phones are slow, the website can open first.

### Trying it with people

Ten testers at mixed skill levels, then more. Each gets a job, not instructions.

| When | Job | We watch |
|---|---|---|
| M1 | "Make something you'd use tomorrow" | Where they get stuck, and whether they open it on day 3 and day 7 |
| M2 | "Connect it to something of yours" | Can they say, in their own words, what they just allowed? 8 of 10 should |
| M4 | "Find something useful and add it"; for two of them, "publish yours" | Time to the first useful thing; do they notice "Not checked"? |

## 13. Files this touches

Server files first, then each client. New names are suggestions.

### Server and shared

Everything ships behind a flag that is off, because merging to `main` reaches cloud servers within a day. Use a feature key listed in `UNLISTED_FEATURES` and `OFF_UNTIL_ADDED` (`packages/core/src/features.ts`). Without the second list, older workspaces get it turned on.

| Milestone | File | Change |
|---|---|---|
| M0 | `apps/hub/src/app-frame.ts` (new) | Ticket route and headers, behind a flag |
| M0 | `apps/hub/src/app.ts:146-149` | Add `frame-src 'self' blob:` |
| M0 | `apps/hub/test/app-frame.test.ts` (new), plus the hostile page as a browser test | The checks in 6.3, and that each fence failing makes the test fail |
| M1 | `packages/core/src/apps.ts` (new), `index.ts`, `features.ts` | Manifest schema, limits, flag |
| M1 | `apps/hub/src/db.ts` | `apps`, `app_versions`, `app_files`, `app_data`, `app_grants`, `app_calls`, `market_items` |
| M1 | `apps/hub/src/apps.ts`, `app-package.ts`, `api-apps.ts` (new) | Store, blobs, zip in and out (new zip dependency; guard paths and zip bombs), routes |
| M1 | `apps/hub/src/api.ts` | Register routes |
| M1 | `apps/hub/src/store.ts:306`, `api-settings.ts:315` | Delete a removed member's app rows |
| M1 | `apps/hub/src/guide.ts`, `packages/mcp/src/app-tools.ts` (new), `server.ts`, `packages/sdk/src/index.ts` | Agent tools and guide |
| M1 | `apps/web/src/apps/` (new), `router.ts`, `App.tsx`, `views/MarketplaceView.tsx` | Frame, bridge, list, history, code view |
| M1 | `apps/desktop/src/page-permissions.cjs`, `main.cjs` | Deny all in app frames, block frame navigation |
| M2 | `apps/hub/src/db.ts` | `app_schedules`, the two new columns |
| M2 | `apps/hub/src/app-call.ts`, `app-effects.ts`, `app-net.ts` (new) | Permissions, connector calls, read/write, safe fetch |
| M2 | `apps/hub/src/app-logic.ts`, `app-logic-worker.mjs` (new), `mods.ts` | Worker runtime; mods run there too |
| M2 | `apps/hub/src/mcp-watch.ts` | Export the name test, runner test and `runnerCall` use |
| M2 | `apps/hub/src/connector-auth.ts` | Export a pinned-address public fetch |
| M2 | `apps/hub/src/connectors.ts`, `api-connectors.ts` | `app_lending`, `mayLend` |
| M2 | `apps/hub/src/api-computers.ts`, `store.ts`, `packages/core/src/types.ts` | `app` approval card |
| M2 | `apps/hub/src/app-mods.ts` (new), `api-mods.ts`, `agent-share.ts` | Convert mods, keep aliases |
| M2 | `apps/web/src/views/ModsView.tsx` | Removed once converted |
| M3 | `apps/ios/Wisp/AppWebView.swift` (new) | Locked `WKWebView`, following `BubbleVoice.swift:128` |
| M3 | `apps/android/.../MainActivity.kt` | Origin-scoped message listener, in place before any app runs |
| M3 | `apps/hub/src/widget-snapshot.ts`, `widgets.ts`, `packages/core/src/widgets.ts` | Widget values from app logic; app approvals open in the app |
| M4 | `services/market/` (new Worker, D1, R2) | Catalogue, publishing, links, reports |
| M4 | `apps/hub/src/market.ts`, `market-trust.ts`, `api-market.ts` (new), `db.ts` (`market_state`) | Signed snapshot, local search, updates, revocations |
| M4 | `packages/core/src/team-flow.ts`, `skills.ts`, `apps/hub/src/skill-store.ts` | Versioned team format, scrubbed; skills pinned to a commit and scanned |
| M5 | `services/market/` | Stripe onboarding, direct-charge checkout, webhooks, signed receipts |
| M6 | `services/market/`, `site/` | Boosts |
| M7 | `services/` (new), cloud setup | Bubble hosting |

M0 proof · M1 Your apps · M2 uses your things · M3 phones and widgets · M4 public Market.

### Web (`apps/web`)

| File | Change | M |
|---|---|---|
| `src/router.ts` | `apps` route, `/c/<id>/app/<id>`, `marketplace/get/<id>`, `connector/<key>` alias; popup size and key; guest redirect | M1 (get: M4) |
| `src/App.tsx` | `viewFor` and preload entries; `AppsView`, `AppView`; tab group | M1 |
| `src/views/AppPages.tsx` | Rename to `ConnectorPage.tsx` | M1 |
| `src/views/AppsView.tsx`, `AppView.tsx` (new) | 11.3 and 11.4 | M1 |
| `src/components/apps/` (new) | `AppFrame`, `AppBar`, `AppCard`, `AppVersions`, `AppShare`, `AppAdd`, `bridge.ts` | M1 |
| `src/components/apps/` | `AppAccessSheet`, `AppConfirm`, `AppStopped` | M2 |
| `src/views/ChannelView.tsx` | App card part; app panel in `RightPane` | M1 |
| `src/components/Places.tsx`, `ExploreMenu.tsx`, `PhoneTabs.tsx`, `searchIndex.ts`, `CommandPalette.tsx` | Tabs, words, app results | M1 |
| `src/components/Rail.tsx`, `SideList.tsx`, `src/sidebarLayout.ts` | App pins; frames ignore the pointer while dragging | M1 |
| `src/views/MarketplaceView.tsx`, `components/ConnectParts.tsx` | Words; skill "Add" bug; "Add an app from a file" | M1 |
| `src/views/ModsView.tsx`, `community.ts` | Folded into apps, then removed | M2 |
| `src/views/MarketplaceView.tsx` | Apps chip, listing page, report | M4 |
| `src/save.ts`, `clipboard.ts`, `push-android.ts` | Speak both the new Android bridge (S6) and the current one | M1 |
| `public/sw.js` | Add a test that app files are never cached (S7) | M1 |

### Security requirements (all platforms)

File-by-file detail is kept outside this repository.

| Id | Requirement | Files | M |
|---|---|---|---|
| S1 | Bubble's own page may frame only itself and `blob:` documents. The PDF preview still works. | `apps/hub/src/app.ts` | M0 |
| S2 | App files are served by one new route with the headers below. The app has no origin and never holds a sign-in. | new hub route | M0 |
| S3 | Desktop: only Bubble's own top page is ever granted a permission. An app frame gets none. | `apps/desktop/src/page-permissions.cjs` | M0 |
| S4 | Desktop: a frame inside Bubble may go only to app files, `blob:`, `about:blank` or the built-in PDF viewer, in every window. | `apps/desktop/src/main.cjs` | M0 |
| S5 | Desktop: every native call checks it came from Bubble's own top page. | `apps/desktop/src/main.cjs` | M1 |
| S6 | Android: the native bridge answers only Bubble's own page. A frame cannot open the system browser or get the microphone. | `apps/android/.../MainActivity.kt` | M0 proof, M1 ship |
| S7 | App files are never cached by the service worker, and tickets never reach logs. | `apps/web/public/sw.js`, `apps/hub/src/app.ts` | M1 |
| S8 | The hub shows apps only to a desktop or phone app new enough to meet S3 to S6. | hub | M1 |

App-frame response headers:

```
Content-Security-Policy:
  default-src 'none'; script-src H/api/app-frame/T/; style-src H/api/app-frame/T/ 'unsafe-inline';
  img-src data: blob: H/api/app-frame/T/; font-src H/api/app-frame/T/; media-src blob: H/api/app-frame/T/;
  connect-src 'none'; form-action 'none'; frame-src 'none'; worker-src 'none'; object-src 'none';
  base-uri 'none'; frame-ancestors 'self'; sandbox allow-scripts allow-forms
Access-Control-Allow-Origin: *
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
Cache-Control: private, no-store
X-DNS-Prefetch-Control: off
```

Notes for the builder:

- `Access-Control-Allow-Origin: *` is required. The frame has no origin, and browsers load JS modules and fonts in CORS mode. The ticket is the secret. No cookies are involved.
- `nosniff` stops a `.txt` file being run as a script without the prelude.
- Write `H` as host and path without a scheme. Behind a proxy the hub may not know the real scheme.
- The prelude must remove `webkitRTCPeerConnection` as well as `RTCPeerConnection`.
- Inline styles are allowed. Inline scripts are not.
- The frame element: `sandbox="allow-scripts allow-forms"`, `referrerpolicy="no-referrer"`, no `allow=` list.
- The bridge accepts a message only when `event.source` is that frame's window. It never trusts a name or id sent by the app.

### Desktop (`apps/desktop/src`)

| File | Change | M |
|---|---|---|
| `page-permissions.cjs` | S3 | M0 |
| `main.cjs`, and the chat and computer window files | S4, S5 | M0, M1 |
| `protocol.cjs`, `main.cjs` | Handle `wisp://market?item=<id>`. Open the listing; never add by itself. | M4 |
| `main.cjs:1816` | Menu label "Marketplace" to "Bubble Market" | M1 |

### iPhone (`apps/ios`)

| File | Change | M |
|---|---|---|
| `Wisp/MainBar.swift:132-148`, `MarketplaceView.swift` | Tab "Apps" with Your apps and one Add button; connector wording; Community out | M3 (words: M1) |
| `Wisp/AppsView.swift`, `AppRunnerView.swift`, `AppWeb.swift`, `Store+Apps…` (new; `Store+Apps.swift` already exists for connectors, so rename it) | List, runner, native sheets | M3 |
| `Wisp/ExploreSheet.swift`, `SearchView.swift` | App results | M3 |
| `WidgetShared/WidgetLinks.swift`, `WidgetModels.swift`, `WidgetIntents.swift`, `Wisp/WispApp.swift:21` | App link, app list, shortcut | M3 |
| `Wisp/AppsView.swift` and a small blocked-makers list; `Wisp/ReportSheet.swift` | Report, block, age rating, universal links | M3 |
| `project.yml`, `Wisp.xcodeproj` | New files; `.bubbleapp` type; associated domains once a domain exists | M3, M4 |

`WKWebView` setup, copying what works in `BubbleVoice.swift`:

| Setting | Why / source |
|---|---|
| `websiteDataStore = .nonPersistent()` | `BubbleVoice.swift:130` |
| A custom scheme handler serves the files; the phone fetches them from the hub with its own sign-in and sets the CSP headers above itself | `:131`, `:255-293`. The page never holds a token and has no hub URL. |
| Navigation delegate allows only that app's scheme URLs | `:183-185` |
| Script messages go through a weak relay, and are dropped unless `message.frameInfo.isMainFrame` or the frame is the app frame we made | `:132`, `:173-177` |
| `WKContentRuleList` blocks every `http(s)` and `ws(s)` load | a second fence; new |
| `uiDelegate` denies camera, mic and location; no new windows; no link preview; no swipe back | new |
| Handle `webViewWebContentProcessDidTerminate` → 11.13 "stopped working" | `:182` |
| Same prelude; same bridge messages, carried over `WKScriptMessageHandlerWithReply` | new |

### Android (`apps/android`)

| File | Change | M |
|---|---|---|
| `MainActivity.kt` | S6. For hubs that have apps, use an origin-scoped message listener. For older hubs, keep the current bridge, since they show no apps. | M0 proof, M1 ship |
| `MainActivity.kt` | Back leaves the app page instead of walking frame history | M1 |

### Site (`site/`)

| File | Change | M |
|---|---|---|
| `src/pages/market/…` (new) | 11.10 and 11.11 | M4 |
| (the API is `services/market/`, above) | | M4 |
| `src/pages/privacy.astro`, `terms.astro`, `README.md` | New data, new rules | M4 |
| `astro.config.mjs` | The final domain, controlled by the project | before M4 |
| `.github/workflows/` (new) | Deploy the site and sign the catalogue | M4 |

## 14. Risks

| # | Risk | Chance | Harm | What we do |
|---|---|---|---|---|
| R1 | A hole in the box exposes a person's Bubble | Low | Very high | No shared origin, every call checked on the hub, hostile test on every build, one off switch, revocation |
| R2 | A harmful skill gets listed | High | High | A person looks at every one, pinned versions, no silent updates, fast reports. Say plainly that a skill acts with the agent's powers |
| R3 | A trusted maker's account is taken over | Medium | High | Passkey to publish, email each time, 3-day wait, more access asks again |
| R4 | Review eats all of Yug's time | High | Medium | Agent-written reports, a cap on the queue, links and files for everything else |
| R5 | Apple says no to apps on iPhone | Medium | High | Ask early in writing, no store front, no native abilities. The web app still runs them |
| R6 | Agents make ugly or broken apps | High | High | A small set of ready-made parts in Bubble's look, good examples in the guide, `app_check` with a picture, one-press "fix it" |
| R7 | An app runs up AI costs | Medium | Medium | Ten asks a day, counted on the agent's daily budget. Refresh without a model |
| R8 | Hubs differ: old versions, odd networks, proxies | High | Medium | `minBubble`, M0 network list, clear "update Bubble" messages |
| R9 | The Market is empty | High | Medium | Useful without it. Start with 40 good things, import open skills with credit |
| R10 | Tax or consumer law surprises | Medium | High | Nothing paid until an adviser has answered |
| R11 | The root key is lost or stolen | Low | High | Hardware key, sealed backup, a second root key shipped in the app from day one, a practised replacement |
| R12 | Losing focus: this is a fourth product | High | High | M1 alone is worth having. Each later step has its own start rule |
| R13 | People share something private inside an app | Medium | Medium | Secrets block the export; names, paths and emails are shown to them first; data never included |

## 15. Open questions for Yug

| # | Question | Recommendation | Needed by |
|---|---|---|---|
| Q1 | **Which web address?** Bubble has none of its own yet. Market links, universal links, the signed catalogue and "Add to your Bubble" all need one | Buy one now and keep every Bubble service under it | M0 (used from M4) |
| Q2 | **May "Apps" become "Connectors" for Gmail and the like?** Today the screen calls those "Apps". Two meanings would confuse everyone | Yes. Table in 3.3 | M0 |
| Q3 | **What is the place called in the menu?** | **Apps**, with two tabs: "Your apps" and "Market". The store's full name stays "Bubble Market" | M0 |
| Q4 | **Is there a company** to sign with Stripe, makers and Apple? | Needed before M5. Ideally before M4, so the terms have a party | M4 |
| Q5 | **Who pays sales tax and VAT** when the maker is the seller? | Ask an adviser. Start US-only if it's messy | M5 |
| Q6 | **What does Apple say** about private apps in the index, remembered consent, and connectors and skills in the iPhone app? | Ask App Review in writing during M2 | M3 |
| Q7 | **Who reviews** when it isn't Yug? | Yug for the first 100, then one paid person, part time | M4 |
| Q8 | **10% or 5%?** | 10%, with 5% for the first 20 makers for a year | M5 |
| Q9 | **May members make private apps without an owner's yes?** | Yes. They reach nothing until that member lends something of their own | M1 |
| Q10 | **Is the Android app going on Google Play?** | If yes, paid apps stay off there too | M3 |

## 16. Decisions

Each can be changed. Changing D5, D7 or D8 after M1 is expensive.

- **decision D1: one word, "app".** Yug's features and apps become one thing. *Why:* the only difference was where it shows. Two words would mean two formats, two stores and two sets of bugs.
- **decision D2: the store is the "Bubble Market"; "mod" leaves the screen.** *Why:* Yug chose the name. "Mod" was already retired once and came back with a different meaning. Code names stay until the files are touched.
- **decision D3: one package, `bubble-app/1`, new instead of stretching `bubble-mod`.** *Why:* a mod is one function with no screen and no files. Its good parts carry over: strict format, no network, the sandbox, rounds of requests, exact-code approval.
- **decision D4: skills, agents and connectors keep their own formats.** *Why:* `SKILL.md` is an open standard others read. Wrapping beats converting.
- **decision D5: a frame with no origin, served by your own hub.** *Why:* works on any address with nothing to set up, and it held in three engines. *Turned down:* a second web address (most Bubbles can't have one); `srcdoc` (inherits the page's policy, and we want our own); drawing screens from a list of parts as mods do (can't make a dashboard people love).
- **decision D6: no inline scripts, no `eval`, no remote code.** *Why:* every script then passes the hub, which is what lets us remove WebRTC, and lets a reviewer see everything that will run. *Cost:* some libraries need a build step. Agents can handle that.
- **decision D7: data belongs to the installation, grants to the person.** *Why:* names can be copied. And one person's yes must never open another person's mail.
- **decision D8: the hub is the fence, not the page.** *Why:* pages can be tricked. One endpoint, checked every time, is something we can test.
- **decision D9: the Market signs; makers don't manage keys.** *Why:* most makers won't look after a key, and a lost key is worse than none. *Cost:* you trust the Market's account security, so publishing needs a passkey. Maker keys can be added later without changing the format.
- **decision D10: hubs download the whole catalogue.** *Why:* private, fast, works offline, and nearly free to run. *Limit:* at about 20,000 listings we'd split it by kind.
- **decision D11: no approval for a private app that asks for nothing.** *Why:* it can't reach anything, and a code card stops ordinary people. This changes the mod rule, which fits code that has memory access.
- **decision D12: an agent's new version of an app with access waits for you.** *Why:* otherwise a tricked agent could rewrite an app you already trusted. Raised by the builder who read the server code.
- **decision D13: a change through a connector asks each time.** "Always" is per action, never offered for deleting or money, and cleared whenever the code changes. *Why:* "always post" shouldn't also mean "always delete".
- **decision D14: a person looks at everything public.** *Why:* scanners have been beaten again and again on other registries. At our size a person is affordable, and it's a reason to trust us.
- **decision D15: 10%, maker is the seller, maker pays card fees.** *Why:* at 5% on a $5 app with Bubble paying the fees, Bubble loses money on every sale.
- **decision D16: iPhone runs your apps and shows no store.** *Why:* the cautious reading of 3.2.2(i), and what Yug's notes already say. Apple's rule is softer than the notes say, so this can loosen after Apple answers.
- **decision D17: no copy protection.** *Why:* the code sits on the buyer's own server. Pretending otherwise would be dishonest and annoying.
- **decision D18: links are encrypted and need a maker account.** *Why:* people will share half-private things by link. An account gives us someone to switch off. *Cost:* we can't scan them, so we say "Nobody has checked this".
- **decision D19: no promise that an app "can't go online" until M0 measures DNS.** *Why:* we only say what we tested. The screens say what an app **may** reach.
- **decision D20: whoever runs the server can read what's on it.** App data isn't hidden from them, and the screens never claim it is.
- **decision D21: app icons come from Bubble's line-icon set.** A listed app may use its own picture after a person has seen it. *Why:* no fake Gmail icons, and it fits the look.

## 17. How this fits with Chat and Code

| Topic | Who owns it | What the Market plan assumes |
|---|---|---|
| Package format, frame, bridge, permissions, publishing | **Market** | Code and Chat call it; they don't define their own |
| Code projects, editor, preview pane, git | **Code** | A "Bubble app" project type comes in a later Code milestone and shows the app in the Market's frame. Ordinary web previews are Code's own problem and need a different, separate origin |
| An agent's daily budget and always-on checks | **Chat** | `agents.ask` counts on that budget and stops when it's used up |
| Widgets, notifications, App Shortcuts | **Chat** | They accept an app as an owner and as a tap target (11.15) |
| Watching a page, an inbox or a price | **Chat** | App refresh is for filling an app's own screen. If the point is to tell you something, it's an agent's watch |
| Every agent gets a computer | **Chat** | Apps never get one |
| Advanced settings stay out of sight | **Chat** | "See the code", hosts and connector actions sit under "More" |

## 18. Sources

Read January 1, 2027. Rules and prices move, so check again before building on them.

- Apple: [App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/), [Mini Apps Partner Program](https://developer.apple.com/programs/mini-apps-partner/)
- US case on purchase links: [Supreme Court docket 25-1311](https://www.supremecourt.gov/docket/docketfiles/html/public/25-1311.html)
- Google Play: [Device and Network Abuse](https://support.google.com/googleplay/android-developer/answer/9888379), [Payments](https://support.google.com/googleplay/android-developer/answer/10281818)
- Stripe: [Connect pricing](https://stripe.com/connect/pricing), [charge types](https://docs.stripe.com/connect/charges), [tax for marketplaces](https://docs.stripe.com/tax/tax-for-marketplaces), [Managed Payments limits](https://docs.stripe.com/payments/managed-payments/eligibility)
- App screens: [MCP Apps, 2026-01-26](https://raw.githubusercontent.com/modelcontextprotocol/ext-apps/main/specification/2026-01-26/apps.mdx), [Agent Skills format](https://agentskills.io/specification)
- Lessons: [341 harmful skills on ClawHub](https://thehackernews.com/2026/02/researchers-find-341-malicious-clawhub.html), [GlassWorm in editor marketplaces](https://securityweek.com/supply-chain-attack-targets-vs-code-extensions-with-glassworm-malware), [Chrome extension permission updates](https://developer.chrome.com/docs/extensions/develop/concepts/permission-warnings), [Figma plugin manifest](https://developers.figma.com/docs/plugins/manifest/)
- Signing: [TUF overview](https://theupdateframework.io/docs/overview/)
- Hosting: [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/), [Workers for Platforms](https://developers.cloudflare.com/cloudflare-for-platforms/workers-for-platforms/reference/pricing/)
- Ads: [FTC guide to native advertising](https://www.ftc.gov/business-guidance/resources/native-advertising-guide-businesses)
- **Not verified:** the exact EU wording (read from a mirror), Google's user-content policy (only parts), US copyright-agent fees.
