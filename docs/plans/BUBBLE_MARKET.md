# Bubble Market: plan

**Status:** plan only. Nothing here is built. Written January 1, 2027 against `main` at `fe9b6988` (0.1.25).
**Goes with:** `BUBBLE_CHAT.md`, `BUBBLE_CODE.md`. Yug's decisions come from the shared plan context.
**Words:** an **app** is something you or an agent made that has a screen. The **Bubble Market** is where you find and share things. A **connector** is an outside service such as Gmail. A **Bubble** or **hub** is one person's or group's own server.

## 1. The short version

- **Ask an agent for an app and use it a minute later.** It opens inside Bubble as a page, or as a panel beside a chat. It runs in a locked box that can't see your sign-in, your chats or the internet unless you say so.
- **One package for everything with a screen.** Yug's "features" (add-ons) and "apps" (full apps) are the same file format. Where it shows is a setting inside it.
- **Sharing an app doesn't send its saved data.** Give it to your workspace, send a file, send a link, or publish it. You see what's inside before it goes.
- **Every app is treated as a stranger,** even one your own agent made. It gets its own small set of rights. Calling an agent, a connector or a background job never gives it more.
- **The public Market comes fourth, not first.** Every Bubble runs on its own server, so a public Market is a new central service with accounts, review, reports and legal duties. Apps are useful without it.
- **Money comes last.** Paid apps, then paid boosts, then Bubble hosting, each behind its own go or no-go.

**What has to be true before any of this ships:** the box holds. A first experiment in Chromium, WebKit and Firefox went well: none of the escapes we tried worked (section 6.3). It's early evidence, not proof. Some channels and every real app shell are still untested. That is milestone M0. A shell that hasn't passed the basic test runs no apps at all.

### What Yug asked for, and where it is

| Asked for | Where |
|---|---|
| Connectors, skills, agent and team templates | 3, 8, M4 |
| Features that plug into Bubble's UI, such as a trading dashboard | 4.1, 6, M1 and M2a |
| Apps built by agents, inside Bubble | 4.1, 7, M1 |
| Called "apps"; store called "Bubble Market" | D1, D2 |
| One package: signature, permissions, versions, sandbox | 5, 6, 8.2 |
| Shared privately, by link or as a file, no data shared | 4.3, M1 (file), M4 (link) |
| One-tap remix | 4.4, M1 (your own), M2b (shared), M4 (Market) |
| Self-host first, Bubble hosting later with costs passed on | 9.4, M7a |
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
- Apps with their own always-on server. An app is a screen, saved data, and small scheduled jobs on your own hub.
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
| Places | `components/Places.tsx:42-45` already has two tabs under "Apps" | Tabs become "Your apps" and "Browse". No sixth Explore row. | Explore is held at five places (`ExploreMenu.tsx:47-59`). |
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

Proposed words: **Bubble Market** (the store), **Apps** (things with a screen), **Connectors** (Gmail, Vercel…), **AI app** stays for Claude Code, Codex and Hermes. "Mod", "Community mods" and "tools" (meaning mods) leave. Yug said yes to the connector rename on 2027-01-01.

| Place | Where | Says today | Proposed |
|---|---|---|---|
| Explore row, pop-up title | `ExploreMenu.tsx:56`, `Places.tsx:22`, `App.tsx:629` | Apps (the store) | Market. The row goes once the Chat / Code / Market switch ships |
| Phone title and tab | `Places.tsx:25`, `PhoneTabs.tsx`, iOS `MainBar.swift` | Marketplace | Market. On iPhone: Apps, because it must not read as a store |
| Place tabs | `Places.tsx:43-44` | Skills and apps, Community mods | Your apps, Browse |
| Chips | `ConnectParts.tsx:20,27` | Apps; Community mods | Connectors; remove. "Apps" returns at M4 for real apps. |
| Section and search | `MarketplaceView.tsx:941,1112` | Apps; "Search apps, skills, agents and teams" | Connectors; "Search the Bubble Market" |
| Own connector | `MarketplaceView.tsx:1165` block, `ConnectorsView.tsx` title | Add your own app; Your own app | Add your own connector; Your own connector |
| Connect sheet | `SetupTour.tsx:115`, iOS `MarketplaceView.swift:278`, `ConnectApps.swift` | Connect apps | Connect |
| Agent profile | `agentPages.ts:38`, `AgentSetup.tsx:112`, `AgentSections.tsx:284`, iOS `AgentPages.swift:83-84` | Apps and skills; Apps | Connectors and skills; Connectors |
| Settings | `settings/map.ts:84,86`; `settings/five.tsx:173` | Apps; Outside apps; AI, apps and skills | Connectors; Outside AI apps; AI, connectors and skills |
| Onboarding | `onboarding.ts:283`, iOS `OnboardingModels.swift:114`, `HereView.swift:157-158` | Set up apps; "Continue with 2 apps" | Connect your accounts; "Continue with 2" |
| Palette words | `searchIndex.ts:57` | "connect apps and skills store shop connectors…" | "market connectors skills agents teams apps" |
| Community screen | `ModsView.tsx:92,133`, `community.ts:71`, `ExploreMenu.tsx:65`, iOS `CommunityView.swift:42,122`, `MarketplaceView.swift:54` | Community, tools, "Small tools people made" | Your apps, as "Old tool" rows |
| Web "app" for a harness | `AgentApp.tsx`, agent tab `app` (`router.ts:81`), `DevicePage.tsx:94,438` ("AI apps") | app, AI apps | Keep "AI app". Keep the route names. |
| Code names | `views/AppPages.tsx` (`AppPage`, `AppItem`), `appSignIn.ts` | "app" means connector | Rename to `ConnectorPage`, `ConnectorItem` in M1, before new `App*` files arrive |
| Addresses | `#/marketplace/app/<key>` is a connector page (`router.ts:127`) | app | Write `#/marketplace/connector/<key>`. Keep `/app/` parsing as an alias. |
| Apple, remote desktop | `settings/apple.tsx`, `DevicePage.tsx:94` | Apple apps, remote apps | Keep. These are real apps on a computer. |

## 4. What it should feel like

### 4.1 Build

1. You write to any agent: *"Make me a dashboard for my stocks. AAPL, NVDA, and my cash."*
2. The agent asks at most one question, then works. A card appears in the chat. It's usable straight away.
3. You press **Open**. It fills the page, with a thin Bubble bar on top showing its name.
4. You say *"make the losses red"*. A new card shows version 2. Press **Use it** and the open app changes. **Go back** is one press away.
5. You say *"show live prices"*. That needs the internet, so the next card says **Use it and bring my data**. Bubble, not the app, then asks: *"Stocks wants to connect to api.example.com. Anything this app can see could be sent there."* You tick it and press **Allow**.

There is no code review card for a private app that asks for nothing, because it can't reach anything. Today's flow shows the owner the code of every mod before it runs. That is right for code with memory access, and too heavy for a to-do list. "See the code" is always one press away.

### 4.2 Use

- Apps live under **Market**, in the tab **Your apps**. They can be pinned in the side rail next to chats, and turn up in search.
- An app can sit beside a chat as a panel, so you and an agent look at the same thing.
- An agent can read and update an app's saved data if you let it. The agent that built an app may. Any other agent asks you once, per app. *"Add yesterday's run to my training log"* then works with no special code.
- On a phone, apps open from **Your apps**, from a widget, or from a shortcut.

### 4.3 Share

| Way | Who gets it | Needs the central service |
|---|---|---|
| Just me | Only you. The default | No |
| This workspace | Members. An owner says yes. It's a fresh copy: no history, no data, no access | No |
| File (`.bubbleapp`) | Anyone you send it to | No |
| Link | Anyone with the link, for 30 days | Yes |
| Publish | Everyone, after a check | Yes |

The other person gets the app, empty. Bubble leaves out saved data, connections, keys and the chat it was made in.

**One honest limit:** an agent could write something private straight into the app's own text, such as "Welcome back, Sam" or your real holdings as an example. No scanner catches all of that. So three things happen: agents are told to keep your information in saved data, and sharing compares the package with your saved data and profile; sharing opens the app **empty**, so you see what's baked in; and the share screen lists what it found: names, emails, amounts, paths, and words that are also in your saved data. Keys and passwords stop it. The rest is yours to judge, since "Run" in a habit tracker may be both your habit and its example. This applies to workspace sharing too.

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
  "dataVersion": 1,
  "class": "personal",
  "name": "Stocks",
  "summary": "Your holdings and today's change.",
  "icon": "chart-line",
  "rating": "everyone",
  "license": "MIT",
  "remix": true,
  "remixOf": null,
  "minBubble": "0.3.0",
  "shows": {
    "page":   { "entry": "ui/index.html" },
    "panel":  { "entry": "ui/index.html", "minWidth": 320 },
    "widget": { "run": "summary", "kind": "number" }
  },
  "logic": { "file": "logic.js", "api": "app-1" },
  "tools": [
    { "name": "add_holding", "run": "addHolding", "effect": "write",
      "description": "Add shares you own.",
      "input": { "type": "object", "required": ["symbol", "shares"],
        "properties": { "symbol": { "type": "string" }, "shares": { "type": "number" } } } }
  ],
  "permissions": [
    { "ask": "net", "hosts": ["api.example.com"], "send": false,
      "key": { "label": "Example API key", "header": "x-api-key" }, "why": "Get live prices" },
    { "ask": "schedule", "every": "15m", "run": "refresh", "why": "Keep prices fresh" }
  ],
  "storage": { "person": true, "shared": "none" },
  "files": {
    "ui/index.html": { "sha256": "…", "size": 1840 },
    "ui/main.js":    { "sha256": "…", "size": 9120 },
    "logic.js":      { "sha256": "…", "size": 2210 }
  }
}
```

What the less obvious fields mean:

| Field | Meaning |
|---|---|
| `logic.api` | `app-1`. `run` names a function that `logic.js` exports; a missing one fails the check |
| `dataVersion` | Goes up when the shape of saved data changes. Lets Bubble tell when an old version can't read newer data |
| `storage.shared` | `none`, `managers` (only people who manage the app write shared data) or `members` |
| `remix` | Whether others may remix it. Bubble hides **Remix** when it's false. The licence says what's legal; this says what's offered |
| `rating` | `everyone`, `13`, `16` or `18`. Public listings stop at `16` at launch |
| `net.send` | `false` allows GET only. See 6.6 |
| `class` | `closed`, `personal` or `team`. Fixed for the life of an installation. See 6.6 |

`logic.js` exports plain functions: `(input, state) → { data?, value?, requests? }`. A request names a bridge method and its parameters. The hub answers them and calls again with the results, as mods do now. Throwing, running out of time, or asking for something not allowed ends the job with an error the app can show. The full JSON Schema for the manifest, `signature.json` and logic requests is the first thing M1 writes, in `packages/core/src/apps.ts`.

- **Strict.** Unknown fields, unknown permissions and a newer `format` are refused with a plain sentence. Today's mod format already works this way (`packages/core/src/mods.ts`).
- **`why` is required** for every permission, and is shown as the maker's words, never as Bubble's.
- **Limits:** 10 MB zipped, 25 MB unpacked, 500 files, 5 MB per file, counted in bytes as sent. The hub takes request bodies up to 5 MB today (`apps/hub/src/app.ts:140`), so files go up one at a time as raw bytes, and import has its own 10 MB limit, read as a stream. Paths are checked for `..`, absolute paths, links and name clashes before anything is written. Unpacking stops at the limit, so a zip bomb fails.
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
| Skill | One `SKILL.md`, in the open Agent Skills format | Pin to a fingerprint, keep the licence. **Text only at first.** Skills with scripts and extra files need a plan for getting them onto each computer, running them and removing them, so they wait |
| Agent | `.bubbleagent` | A new `bubble-agent/2` to carry Bubble apps. Version 1 is strict and already uses the word `apps` for connector names (`packages/core/src/agent-share.ts:51`). New Bubbles read both; old ones refuse 2 with a clear message. Apps inside are off by default when you add the agent, up to 5, 10 MB in all. Each is checked as if it came alone, becomes its own empty installation with no access, and gets its own `market_items` row, so it can be revoked alone |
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

- **Where files come from:** `GET /api/app-frame/<ticket>/<path>` on your own hub. A ticket is random, lasts while the app is open, and is tied to one person, one installation and one version. It opens package files and nothing else. The app can see its own ticket, and that's fine: it's worth nothing except the app's own files. Calls to the hub use your sign-in plus a separate session id that only Bubble's page holds. It's under `/api`, so the service worker leaves it alone. Tickets are hidden in logs the way invites are (`redactUrl` in `apps/hub/src/app.ts`).
- **The frame's policy:** `sandbox allow-scripts allow-forms; default-src 'none'; script-src <ticket path>; connect-src 'none'; frame-src 'none'; worker-src 'none'; form-action 'none'; base-uri 'none'`, with images, styles, fonts and media from the ticket path, `data:` and `blob:` where harmless.
- **Bubble's own page gains a `frame-src` rule** that allows only `<host>/api/app-frame/` and `blob:` (for the PDF preview), never `'self'`. The exact headers are in 7.2, under "Serving the screen". That is the one place they're written down; code and tests copy from it. An app can't send its own frame to another site with your data in the address, and can't point it at the rest of your hub either.

- **No inline scripts and no `eval`.** So every line of script comes through the hub. The hub puts one line in front of each file that removes `RTCPeerConnection` and its relatives, because browsers don't let a page policy block WebRTC today. Only files with a script type are served as script, and every one of those gets the line.
- **The builder handles this for the author:** `app_check` moves inline scripts into files and says so.
- **If a frame loads a second document, Bubble closes it.** The message channel belongs to the first load only.
- **An app file is never Bubble itself.** Its address starts with your hub's address, so checks that only compare addresses would take it for Bubble. So: shells never open `/api/app-frame/` as a page of its own, from a link, a deep link or a new window; native code answers only pages on a short list of Bubble's own paths, in the top frame; and the route says no to a browser that announces it's loading a top page. If one is opened by hand anyway, the `sandbox` header still makes it a stranger.
- **One live app per page. Always.** Two frames on one page can send each other messages, and we measured it. An app that holds your mail could pass it to one that can go online, and a private app could pass things to a team app. So opening a second one closes the first, whatever either may do. "Page" means one browser window or tab with everything inside it: main view, side panel, previews. One small manager in that page owns all frames. Separate windows and tabs can't message each other unless one opened the other with a link back, so Bubble opens its windows without that link, and M0 tests it. That's why no lock between windows or devices is needed. Chat cards never hold a live app (6.9).
- **A frozen app freezes the page** in browsers that run both in one process. We measured that too. The desktop app turns on separate processes for locked frames, which fixed it in our test. Elsewhere, Bubble notes which app it was opening. If the page never heard back, the next start says "Stocks froze Bubble last time" and doesn't open it by itself.
- **M0 can change this design.** If the locked frame fails the basic test on a shell, that shell gets another design or no apps. The next choices: on desktop, each app in its own view and process with its own network rules; on phones, a native web view per app (iPhone has this already); in a plain browser, a second address for people who can set one up, else no apps.
- **Two tests per shell.** The *basic* test is: nothing gets out, nothing around the frame can be read, and no native ability answers. A shell that fails it runs **no apps at all**, because even a closed app can hold what you typed into it. The *access* test adds freezing and file picking. One live app per page is part of the basic test. A shell that passes only the basic test runs closed apps.
- **The shell has to say it's ready.** Old desktop and Android apps can show a new Bubble page. So before the first frame loads, the page asks the shell for its app-frame version (desktop: a value from the preload script; Android: a reply from the new listener; iPhone: native code). No answer, or an old native bridge in sight, means no frames and "Update Bubble to use apps". The shell also enforces its own rules (S3 to S6) without trusting the page. The page then checks itself: it tries to frame an address the policy must block and waits for the browser's violation event. If that doesn't come, for example because an old cached page is showing, no app loads.

**Why not a second web address, as Claude and ChatGPT do?** They own their domains. Most Bubbles are reached at an IP address, `localhost` or a private network name, and can't be given a second one. A frame with no origin works everywhere with no setup (D5). Bubble-hosted servers can add a second address later as an extra wall.

### 6.3 What we already tested

Throwaway scripts ran hostile pages inside this setup on January 1, 2027. This is a browser experiment. M0 turns it into a permanent test in the repo.

| | Chromium 161 | WebKit 27.2 | Firefox 162 |
|---|---|---|---|
| Read the sign-in, storage or cookies around it | Blocked | Blocked | Blocked |
| fetch, WebSocket, image, beacon, style, prefetch to another server | 0 arrived | 0 arrived | 0 arrived |
| Open a window, move the whole page, send a form | Blocked | Blocked | Blocked |
| Move its own frame to another site, or to the hub's API | Blocked | Blocked | Blocked |
| Inline script, `eval`, blob script, blob worker | Blocked | Blocked | Blocked |
| WebRTC, also from a nested frame | Gone | Gone | Gone |
| **Message another app on the same page** | **Works** | **Works** | **Works** |
| **Freeze the page with an endless loop** | **Yes**, no with separate processes | **Yes** | **Yes** |
| Read a file you pick with the browser's own picker | Works | Works | Works |

With the `frame-src` rule and the script line taken out, data escaped in all three through the frame's own address, and WebRTC packets left in Chromium and WebKit. **Both parts are needed, and both need a test that fails if someone removes them.** The bold rows are why "one live app per page" and the freeze rule exist.

**Not yet proven:** the packaged desktop app, iPhone and Android shells, tiny leaks through DNS lookups, WebRTC packets in Firefox (our control sent none either, though the API is gone), paste, drag and camera capture inside a frame, and hubs behind a proxy or tunnel. All of these are M0.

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
- 1 second of computing and 64 MB per step, up to 8 steps and 30 seconds in all. Two run at a time per hub. At most 50 wait, 5 per person, taken in turn so one person can't fill the line. Past that the job is refused, not stored up.
- They ask for things in rounds, as mods do, through the **same permission gate** as the screen.

### 6.6 Permissions

**The rule behind all the others: an app is its own party.** What it can do is the smallest of three things: what its package asks for, what you allowed, and what the person or agent using it may do anyway. That stays true through an agent, a connector, a background job, a new version and a shared workspace.

**Three classes of app.** Every rule below uses these, so "no access" means exactly one thing: a closed app. The class is picked when the app is made and **never changes**. A different class means a new app with empty data, so private data from an old version can't end up in a shared one.

| Class | May ask for | Typical |
|---|---|---|
| **Closed** | Nothing. It has its own saved data, files you pick and text you paste. No notes, no connectors, no internet, no jobs | Habit tracker, calculator, game |
| **Personal** | Anything in the table below. Never workspace data | Stock dashboard, mail digest |
| **Team** (M2b) | Workspace data, and public pages without a key. Never notes, connectors, keys or chats | Team poll, on-call board |

**When a closed app needs more.** "Show my calendar in it" makes a new *personal* app from the same code. The agent does this by itself and the card says **Use it and bring my data**. One press copies your own saved data across. The new app takes over the old one's name, pin and list of agents, and the old one moves to **Removed**, where it stays 30 days. So you never have two apps called Stocks, and nobody meets the word "class". An agent that already knows an app will need more makes it a personal one from the start. Copying goes from closed to personal, or between two of your own apps of the same class. Never into a team app.

| Permission (personal apps) | You choose | Before each use |
|---|---|---|
| Save its own data | Always on, in every class | |
| Read notes | Which folder, or "All notes I can read" | |
| Change notes | One folder. The picker says who else can read it: your own folder is open to your workspace's agents and its owners today | Not asked each time. Every change is in the note's history, under the app's name |
| Read from a connector | Which connector, which actions | See "Reads" below |
| Change things through a connector | Same | Bubble shows exactly what will be sent |
| Ask an agent a question | Which agent. 10 a day | See "Asking an agent" |
| Suggest a message | | It fills your message box. You press send |
| Post in a chat | Which chat | Shown before it's sent, unless "Always" |
| Connect to the internet | The listed hosts, and your key if it needs one | See "The internet" below |
| Refresh by itself | How often. 5 minutes at the least | |
| Send you notifications (from M3) | | 5 a day, always named after the app, and Chat's quiet hours and mute apply |
| Copy to the clipboard | | Needs your click. Not on iPhone (Apple 4.7.2) |

**Everything starts off** except an app's own saved data. You tick what you want to give.

**Opening a file needs no permission from us.** Any web page can show the browser's own file picker, and your pick is the yes. We can't honestly offer a switch for it. M0 checks picking, pasting, dragging and camera capture on every shell.

**Never offered:** sign-in tokens, saved passwords, computers and terminals, other apps' data, other people's chats, the microphone, location.

**Rules**
1. **Two yeses.** An owner lets an app into the workspace. Each person then decides what it may do with **their** things, the first time it asks. One person's yes never counts for another.
2. **Background work belongs to a person.** It runs as whoever turned it on, and stops if they leave, take it back, or press Chat's "Pause all agents".
3. **New code never touches your things before you say so.** One press, **Use it**, covers one exact version, by its fingerprint. Until you press it, that version can't read your saved data, move it, run a job for you or use anything you allowed. This holds for every class and whoever wrote the code: your own agent, a colleague, the Market. The sheet shows what changed, and for personal apps what it has now, with **Keep** on each row and new rows off. "Always" is cleared. Nothing updates by itself, ever.
4. **Meanwhile:** in your own app, the version you use keeps running. In a shared app there is one version for everybody. A manager puts it in place, and each person presses **Use it** the next time they open it. Until they do, it stays closed for them and their jobs wait.

5. **We count every place your things can go,** not only "changes":

| Where | Who sees it | How you're told |
|---|---|---|
| A website the app may use | That site | On the sheet, by name |
| A connector, even for reading: search words go along | That service | On the sheet |
| A question to an agent | The company behind that agent's AI model | On the sheet: "Goes to Scout, which uses Claude" |
| Words it puts in your message box | Whoever you send them to, and the company behind that agent's AI model | On the sheet: "Suggest messages to your agents". You read and send each one |
| A post in a chat | Everyone in that chat, and agents later | On the sheet, and before each post unless "Always" |
| A notes folder someone else or an agent can read | They | In the folder picker |
| Workspace data in a team app | Every member | On the first screen: "Everyone here sees what you enter" |
| A link you press | That site, including anything in the address | Bubble shows the whole address first, each time. Closed apps too |
| Notifications and widgets | Anyone who sees your screen | Goes through Chat's cleaner and hidden-text setting |

   If an app can read something of yours and has any of these, the sheet says so in one sentence: *"It can read your Gmail and send what it reads to api.example.com."* In the Market those always get a second, closer human look.

6. **Any internet access counts as sending.** Even a plain request can carry your data in its address. So the sheet never says "only reads the internet". It says *"Anything this app can see could be sent to api.example.com."*
7. **You can always look.** "What it can reach" shows each permission, when it was last used, and a switch.

**Private things and shared data don't mix.** An app that saves data for the whole workspace could put your mail where everybody reads it. That's why personal and team are separate classes. `app_check` refuses a package that asks across the line, and so does the hub at every call, by the installation's class, whatever the package says.

**Notes an app may never change:** anything that tells agents what to do. That's the `agents/` folder (personalities and skills), taught tasks, notes that load at the start of every run, and access rules. This holds even when the person could change them by hand. What an app writes is signed as that app and carries Chat's outside mark.

**Asking an agent.** This is the easiest way for an app to get more than it was given, because an agent may have your mail, files and computer. So the agent that answers an app runs **with no tools, no memory and no chat history**. It sees only the text the app sent, and its answer goes back to the app. It's marked as started by outside text, charged to you on Chat's budget, and limited to 10 a day. Chat's plan already needs such a run (`tools: "none"`).

When the app wants the agent to really **do** something, it can only fill in your message box: *"Scout, move these three meetings."* You read it, change it, and press send. From then on it's your message, with the app named on it. The words the app wrote keep the outside mark, so the agent takes them as what an app suggested. This comes in M2a.

**Agents and your apps.** Being your agent isn't enough to open your apps. Each app has its own short list of agents, each with one of three levels:

| Level | Gets |
|---|---|
| **Look** | Read saved data. Call the app's tools marked `read` |
| **Change** | Look, plus change saved data and call tools marked `write` |
| **Edit** | Change, plus read the code and save new versions |

The level holds **inside** a tool as well. When an agent calls one, every step of `logic.js` is checked against that agent's level, what the agent itself holds, and what you allowed the app. A `read` tool that tries to save something is stopped. What a tool returns is at most what a Look could have read.
 The agent that built an app starts at Edit. Any other gets a card the first time: *"Let Scout use Stocks?"* In a job you asked for, an agent can see the **names** of your apps, so it knows what to ask about, and nothing more.

**An app is never a person or an agent.** Bubble knows two kinds of author, and adding a third would reach into every screen and check. So what an app writes is stored under the person it worked for, with a note beside it: which app and version. It shows as "Stocks, for Sam". Older apps show "Stocks:" in front of the text. The note gives no rights. And because it carries the outside mark, it never counts as something Sam said or asked.

**What comes out of an app is outside text. Always,** even from your own app, because it may have come from a web page, a mail or a colleague. It carries Chat's outside mark when an agent reads the app's data, when the app posts in a chat, when it writes a note, and in any summary made from those. Posting without waking an agent isn't enough: an agent reads that chat later. So any run that reads such a message gets the mark.

**What agents put into apps.** Writing to an app that has a way out counts as sending, whatever the run has read before: Bubble can't see everything a harness reads with its own tools, so the mark can't be what protects you. When you asked, the agent's write shows a card with what it wants to save (`app_asks`, kind `write`), unless you chose "Always" for that agent and app. When nobody asked, it's refused. Closed apps have no way out, so there an agent at Change just writes.

**Reads and changes through connectors.** Chat's plan has one action gate, and Market uses the same one. Actions fall into five kinds: reads, changes, deletes, money, and not sure.

| Kind | How we know | You're looking at the app | Nobody's looking (a background job) |
|---|---|---|---|
| Reads | On Bubble's checked list | Runs once you allowed it | Runs |
| Looks like it only reads | The name says read, and the server says so too. Not on our list | Runs if you ticked it: "Bubble hasn't checked this action" | **No** |
| Changes | On the checked list as a change | Shown each time. "Always" may be chosen for that one action | No |
| Deletes, money, not sure | On the list as such, or anything that fits nothing above | Shown each time. Never "Always" | No |

A name or a server's own word never makes an action trusted. At most it gets you a tick box, and only **your** tick lets it run while you're there. Checked actions are tied to the service's exact address, the action's shape and, where it matters, its values: an address that only looks like Gmail's gets nothing from Gmail's list.

**Connectors: only accounts you signed in to yourself.** Who added a connector doesn't prove whose account it is now, and neither does who last **started** signing in. So there's one record, `connector_accounts`, for Chat and Market both, and it comes first (12, shared groundwork). It's written only when a sign-in **succeeds**, in one step with the new sign-in itself: who did it, which account the service says it is, and a number that goes up each time. A sign-in that was cancelled or failed changes nothing. Refresh keys from an earlier account are dropped, never carried over. Connectors with a typed key get the same record when the key is saved. Connectors from before this have no record, so apps can't use them until you sign in once more.
- **What was checked is what gets used.** The check makes a fixed copy of the connection: address, sign-in, account and its number. The call uses that copy and nothing read again later. If the number has changed by then, the call is dropped. Refreshing a sign-in keeps its number; a new sign-in doesn't.
- Connectors other people lent you (Chat's plan has lending) work with agents, **not with apps**. So nobody's mail ever shows up in someone else's app.
- Connectors that run as a **command on a computer** don't work with apps in the first release. No exceptions. They can reach files and accounts there, and apps never get a computer.
- Your yes is tied to the exact address, account, sign-in and actions. If any of those change, it's off until you say yes again.

**The internet goes through the hub,** never from the frame:
- `https` only, listed hosts only, public addresses only. The hub checks the address it actually connects to.
- **Without a key:** GET only, unless the package says `send` and you allow it. GET may run in the background. Even a plain request can carry data and can set something off at the other end, so the sheet says *"also when you're not looking"* when the app has a job.
- **With your key:** a plain-looking request can still do something at the other end, since Bubble can't know how a service behaves. So:
  - *You're looking at the app:* GET runs if you ticked "May use my key". The sheet says: "Use a read-only key if the service has one." Anything else is shown to you each time, such as placing a trade.
  - *Nobody's looking:* only requests on Bubble's **checked list of web services**, with the address pattern spelled out, such as the price lookup of a few market-data services. Others refresh when you open the app.
- 60 a minute, 2 MB per answer. No cookies either way. Only a short list of harmless response headers reaches the app.

**Keys.** A key you type is sealed like other secrets (`apps/hub/src/secret-box.ts`) and joins the list Bubble hides everywhere (`hub.redact`). The hub adds it in the header the package named, for its one host, and drops it on **any** redirect. If the answer contains the key, it's blanked out. We can't stop a service from sending it back in disguise, so we say "Bubble doesn't show your key to the app", not "the app can never learn it".

### 6.7 Who may do what

"Manager" is the person who owns a private app, or a workspace owner for a shared one. An agent counts only in a run a person asked for, only if it's on that app's list (6.6), and then as **that person's helper**. It can never do more than both of them may. "Their agent" below means all three.

| Action | Private app | Shared app |
|---|---|---|
| See it, open it | Its owner | Any member |
| Use its tools | Its owner; their agent, by level | Any member; their agent, by level, if the manager also listed it |
| Read and write personal data | Its owner; their agent, by level | Each person, only their own; their agent, by level |
| Write shared data | n/a | Whoever `storage.shared` allows |
| Read the code | Its owner; an agent at Edit | Any member |
| Save a new version | Its owner; an agent at Edit. It waits, always | A manager. Anyone else's waits as a suggestion |
| **Put a version in place** | Its owner, by pressing **Use it** | A manager, on a card that names the exact fingerprint. Then each person presses **Use it** for themselves |
| Remix it | Its owner | Any member, unless the package says `remix: false`. The hub checks it, not just the menu. Files and the Market carry the same field. Someone holding the file can still change it by hand; that's what the licence is for |
| Lend it something | Its owner | Each person, only their own things |
| Share, publish, remove, go back | Its owner | A manager |
| Approve a change it wants to make | The person whose things it uses. Nobody else, owners included | Same |

**Who an agent is working for must be certain.** Naming a running job isn't enough. App routes accept agents only with Chat's **run pass**: a short-lived credential for one run, one person and a list of allowed operations, which ends with the run. Chat builds it in C1 (`apps/hub/src/run-pass.ts`). Market adds its operations to the list: `app.list`, `app.look`, `app.change`, `app.edit`. The pass says what a run may **try**; the app's own list says what that agent may do. An agent's long-lived token is refused on every app route. So is a pass for a person who has left. A computer too old to carry passes doesn't offer app tools.

**Having a person in the pass isn't the same as that person asking.** Watches, check-ins and schedules carry the person they work for too. So the hub also looks up what started the run (`trigger`, Chat plan 4.0). Only `trigger = person` opens private apps or personal data. Anything else counts as the agent alone. It can use shared data in shared apps that list its agent, and nothing else: a routine can't read your private habit tracker. If you want that, ask in a chat, or keep the data in a note. Old mods keep today's rules.

**Approvals are private.** A change shows real recipients and text, so only the person whose account it uses can see it or answer it. In a shared chat, others see "Waiting for Sam" and no details. Each approval is tied to one person, app, version, connector, account, action and set of values. It works once. It runs out after 10 minutes when you're looking at the app, and after 24 hours when an agent asked and the card waits in Needs you. Everything is checked again at the moment it runs. It's written down before it happens and again after. If Bubble stops in between, it's marked **uncertain**, never tried again by itself, and you're told: "I may have sent this already." **There's one record and one machine for this, and Chat owns it:** `outward_actions`, with Chat's states and its table of what may follow what (Chat plan, 4.0). In short: `waiting` goes to `approved` on a yes, or to `denied` or `expired`. The hub's executor takes it from `approved` to `running`, which ends as `done`, `failed` or `uncertain`. If the two plans ever differ, Chat's table is right. Market adds which app and version asked, and shortens the time limit to 10 minutes for a screen you have open.

**Who carries out a yes.** By then the agent's job, and its run pass, may be over. So the pass is only needed to **ask**. The yes is carried out by the hub's own executor, which works from the stored request and nothing else. It checks again, right then: the person, that they still use this version and still allow this, the connector's sign-in number, revocation, and that the request is unchanged. It can't be asked to do anything that isn't in the table.

### 6.8 What can still go wrong

| Risk | Answer |
|---|---|
| A fake sign-in screen drawn by an app | Bubble's bar is always on top and outside the frame. Bubble never asks for its password inside an app. Checked in review |
| An app that reads Gmail posts it to its own server | Only if you allowed both. Rule 5, and review |
| Text in an app steers an agent | The agent that answers an app has no tools. Anything more goes through your own message box |
| Two apps work together | Only one app is live on a page. Two apps you gave the same notes folder could still pass things through it, so the folder picker says which other apps use it |
| An agent is tricked into building a nasty app | A new app reaches nothing. Every permission comes back to you, drawn by Bubble |
| Someone fills the disk or hogs the hub | Limits per person and per hub (7.1), a fair queue, and clean-up of old versions and failed uploads |
| Slow leaks through timing or DNS | Small. The real limit is what you let an app read. Measured in M0, and written down here |
| The box itself has a hole | One switch turns all apps off. The Market can revoke a single app. Engines update with the apps we ship |

### 6.9 Pictures and previews

Two different needs, two answers.

- **A picture for the chat card and for `app_check`.** QuickJS has no screen, and a browser won't let Bubble's page photograph a locked frame. So the picture is taken **where the agent has a desktop**: its own Bubble Computer opens the version in the same locked frame, with made-up data, and the node takes a screenshot of that window. It uses the ticket route, no access, and a desk nobody is signed in on. An agent without a computer gives a card with icon, name and **Open**, and `app_check` reports script errors only. It shows made-up data, but text written into the app itself would show too. So a picture goes only into a chat where you're alone with the agent. In a shared chat the card has icon and name. **Pictures wait for Chat's C4,** which gives every agent its own desk. Until then cards have no picture, and nothing in M1 depends on one.
- **A live preview, for Bubble Code and "Open" before saving.** The person's own page asks for it with `POST /api/apps/previews`, and gets back a ticket. For something the agent made, it names the upload or the saved version. For a Code project, the hub asks the computer that holds it to send the app folder for that one request, by the same safe-reading rules as `app_save` (7.4). The preview has no installation, no saved data beyond its own memory, and no access. It ends after an hour, when closed, or when its owner asks. Only the person who made it can open it.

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
  class TEXT NOT NULL CHECK (class IN ('closed','personal','team')), -- never changes
  visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private','workspace')),
  source TEXT NOT NULL CHECK (source IN ('built','file','link','market','remix','shared')),
  remix_of TEXT,
  current_version_id TEXT,
  allowed_json TEXT,                      -- what the owner allows in the workspace; NULL while private
  copied_from TEXT,                       -- a shared app: the version it was made from. The private one stays separate
  state TEXT NOT NULL DEFAULT 'on' CHECK (state IN ('on','off','revoked','removed')),
  state_reason TEXT, removed_at TEXT, purge_at TEXT,
  created_by_kind TEXT NOT NULL CHECK (created_by_kind IN ('user','agent')), created_by_id TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS apps_by_workspace ON apps(workspace_id, state);

CREATE TABLE IF NOT EXISTS app_versions (
  id TEXT PRIMARY KEY, app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL, version TEXT NOT NULL,
  manifest_json TEXT NOT NULL, digest TEXT NOT NULL, signature_json TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending','suggested','ready','failed')), error TEXT,
  data_version INTEGER NOT NULL DEFAULT 1,
  note TEXT NOT NULL DEFAULT '',
  created_by_kind TEXT NOT NULL, created_by_id TEXT NOT NULL, created_at TEXT NOT NULL,
  UNIQUE (app_id, seq)
);

-- which version ran when. Versions never change; going back is a new row here, not a new version
CREATE TABLE IF NOT EXISTS app_activations (
  id INTEGER PRIMARY KEY, app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  version_id TEXT NOT NULL, reason TEXT NOT NULL CHECK (reason IN ('first','update','back','crashed')),
  by_kind TEXT NOT NULL, by_id TEXT NOT NULL, at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS app_files (
  version_id TEXT NOT NULL REFERENCES app_versions(id) ON DELETE CASCADE,
  path TEXT NOT NULL, sha256 TEXT NOT NULL, size INTEGER NOT NULL, mime TEXT NOT NULL,
  PRIMARY KEY (version_id, path)
);
CREATE INDEX IF NOT EXISTS app_files_blob ON app_files(sha256);

-- which agents may do what in an app, for one person. user_id = '' : agents the manager listed for a shared app
CREATE TABLE IF NOT EXISTS app_agents (
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE, user_id TEXT NOT NULL DEFAULT '', agent_id TEXT NOT NULL,
  level TEXT NOT NULL CHECK (level IN ('look','change','edit')),
  always_write INTEGER NOT NULL DEFAULT 0, -- "Always" for this agent writing into an app with a way out. Cleared by Use it
  created_at TEXT NOT NULL, PRIMARY KEY (app_id, user_id, agent_id)
);

-- the version each person said "Use it" to, and the shape their data is in. No row, or another version in place:
-- nothing runs for them and nothing of theirs is read
CREATE TABLE IF NOT EXISTS app_people (
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE, user_id TEXT NOT NULL,
  version_id TEXT NOT NULL, digest TEXT NOT NULL, data_version INTEGER NOT NULL DEFAULT 1,
  moving INTEGER NOT NULL DEFAULT 0,      -- 1 while data is being moved: writes get "try again"
  accepted_at TEXT NOT NULL, PRIMARY KEY (app_id, user_id)
);

-- what each person lends this app. Counts only for the version in app_people
CREATE TABLE IF NOT EXISTS app_grants (
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE, user_id TEXT NOT NULL,
  digest TEXT NOT NULL, granted_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY (app_id, user_id)
);

CREATE TABLE IF NOT EXISTS app_data (
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  scope TEXT NOT NULL CHECK (scope IN ('person','workspace')), -- workspace only in team apps
  subject_id TEXT NOT NULL DEFAULT '',    -- the person; '' for workspace
  key TEXT NOT NULL, value_json TEXT NOT NULL, bytes INTEGER NOT NULL, rev INTEGER NOT NULL DEFAULT 1,
  updated_by_kind TEXT NOT NULL, updated_by_id TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY (app_id, scope, subject_id, key),
  CHECK ((scope = 'workspace') = (subject_id = ''))
);

-- saved data as it was before a person's first use of a new version. One set of rows per move, never written again.
-- Same owner columns, so it's deleted with the person too
CREATE TABLE IF NOT EXISTS app_data_before (
  move_id TEXT NOT NULL, app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  from_version_id TEXT NOT NULL, to_version_id TEXT NOT NULL, data_version INTEGER NOT NULL,
  scope TEXT NOT NULL, subject_id TEXT NOT NULL DEFAULT '', key TEXT NOT NULL, value_json TEXT NOT NULL,
  at TEXT NOT NULL, PRIMARY KEY (move_id, scope, subject_id, key)
);

-- a question about the app itself: put this version in place, share a copy, let an agent in, let an agent save
-- something into an app that has a way out. Only user_id may see or
-- answer it. Changes to the outside world are NOT here: those are Chat's outward_actions, with app_id and version_id added
CREATE TABLE IF NOT EXISTS app_asks (
  id TEXT PRIMARY KEY, app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('version','share','agent','write')),
  version_id TEXT, digest TEXT, agent_id TEXT, asked_by TEXT NOT NULL, expires_at TEXT NOT NULL,
  base_rev INTEGER,                       -- kind 'write': the saved row it was based on. Changed since? The card is redone
  write_enc TEXT,                         -- kind 'write': what the agent wants to save, sealed, shown on the card, saved on a yes
  state TEXT NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting','done','denied','expired')),
  created_at TEXT NOT NULL, answered_at TEXT
);
CREATE INDEX IF NOT EXISTS app_asks_for ON app_asks(user_id, state);

-- what an approved change gave back, so the app can fetch it. Sealed, 24 hours, and only for the version that asked
CREATE TABLE IF NOT EXISTS app_results (
  action_id TEXT PRIMARY KEY, app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE, user_id TEXT NOT NULL,
  digest TEXT NOT NULL, result_enc TEXT NOT NULL, until TEXT NOT NULL
);

-- the last value an app gave its widget
CREATE TABLE IF NOT EXISTS app_widgets (
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE, user_id TEXT NOT NULL,
  kind TEXT NOT NULL, value_json TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (app_id, user_id)
);

-- what was called, never arguments or results. Kept 30 days and 10,000 rows per app
CREATE TABLE IF NOT EXISTS app_calls (
  id INTEGER PRIMARY KEY, app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  version_id TEXT NOT NULL, user_id TEXT NOT NULL,
  by_kind TEXT NOT NULL CHECK (by_kind IN ('view','agent','job')), by_id TEXT NOT NULL,
  method TEXT NOT NULL, target TEXT NOT NULL DEFAULT '', effect TEXT NOT NULL CHECK (effect IN ('read','write')),
  outcome TEXT NOT NULL CHECK (outcome IN ('ok','refused','asked','denied','error')),
  bytes_in INTEGER NOT NULL DEFAULT 0, bytes_out INTEGER NOT NULL DEFAULT 0, ms INTEGER NOT NULL DEFAULT 0,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS app_calls_by_app ON app_calls(app_id, at);

-- background jobs. A job belongs to the person who turned it on. claimed_at: a job that was running when the
-- hub stopped is dropped, not repeated, and runs at its next time
CREATE TABLE IF NOT EXISTS app_schedules (
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE, user_id TEXT NOT NULL, name TEXT NOT NULL,
  every_minutes INTEGER NOT NULL CHECK (every_minutes >= 5),
  next_at TEXT NOT NULL, claimed_at TEXT, last_at TEXT, last_error TEXT, failures INTEGER NOT NULL DEFAULT 0,
  paused INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, PRIMARY KEY (app_id, user_id, name)
);
CREATE INDEX IF NOT EXISTS app_schedules_due ON app_schedules(paused, next_at);

-- who is really signed in to a connector. Shared with Chat; whoever needs it first builds it
CREATE TABLE IF NOT EXISTS connector_accounts (
  connector_id TEXT PRIMARY KEY REFERENCES connectors(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL, account TEXT, generation INTEGER NOT NULL DEFAULT 1, at TEXT NOT NULL
);

-- makers a person blocked. maker = publisher id, or an installation id when the maker is unknown
CREATE TABLE IF NOT EXISTS app_blocks (
  user_id TEXT NOT NULL, maker TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (user_id, maker)
);

-- a key a person typed for an app's internet access: sealed, sent only to its host, never shown to the app
CREATE TABLE IF NOT EXISTS app_keys (
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE, user_id TEXT NOT NULL, host TEXT NOT NULL,
  header TEXT NOT NULL, sealed TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (app_id, user_id, host)
);

-- which run had which Market item in front of it: written when the run's prompt is built (M4)
CREATE TABLE IF NOT EXISTS market_uses (
  run_id TEXT NOT NULL, agent_id TEXT NOT NULL, kind TEXT NOT NULL, local_id TEXT NOT NULL, digest TEXT NOT NULL,
  at TEXT NOT NULL, PRIMARY KEY (run_id, kind, local_id)
);
CREATE INDEX IF NOT EXISTS market_uses_digest ON market_uses(digest);

-- this hub's own key for one person's Market account (M5), sealed
CREATE TABLE IF NOT EXISTS market_links (
  user_id TEXT PRIMARY KEY, key_enc TEXT NOT NULL, label TEXT NOT NULL, created_at TEXT NOT NULL
);

-- hub-wide: which signed Market snapshot

CREATE TABLE IF NOT EXISTS market_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);

-- where each thing added from the Market (or a file or link) came from, and what is pinned
CREATE TABLE IF NOT EXISTS market_items (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('app','skill','agent','team','connector')), local_id TEXT NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('market','link','file','github','registry')),
  listing_id TEXT, publisher_id TEXT, link_hash TEXT, version TEXT NOT NULL DEFAULT '', digest TEXT NOT NULL,
  source_url TEXT, source_commit TEXT, license TEXT, scan_json TEXT,
  copied_digest TEXT,                     -- a workspace copy or remix: the version it was made from. Such rows are only for
                                          -- revocation: no Market updates and no 7-day rule, since the code is now yours
  parent_kind TEXT, parent_id TEXT,       -- a skill or app that came inside an agent or team
  buyer_user_id TEXT, receipt_json TEXT,  -- whose purchase is in use, and its receipt. Changes are kept in app_calls or the log
  added_by TEXT NOT NULL, added_at TEXT NOT NULL,
  update_state TEXT NOT NULL DEFAULT 'current' CHECK (update_state IN ('current','waiting','needs_ok','held','revoked')),
  next_version TEXT, next_digest TEXT, update_after TEXT,
  PRIMARY KEY (workspace_id, kind, local_id)
);
CREATE INDEX IF NOT EXISTS market_items_listing ON market_items(listing_id);
```

Two columns on Chat's `outward_actions` (`app_id`, `version_id`), empty for everything that isn't an app. A press inside an app has no agent, job or run. So for those rows `agent_id`, `run_id` and `job_id` may be empty, and `item_ref` is never empty: the hub makes one per request, `app:<app id>:<number>`. That keeps Chat's "only once" rules working per request: an uncertain send blocks a repeat of **that** request and no other. Chat's table has to allow this.

#### `granted_json`

```json
{ "notes": { "read": ["people/usr_x/recipes"], "readAll": false, "write": "people/usr_x/apps/app_x" },
  "connectors": [ { "kind": "linear", "connectorId": "conn_x", "account": { "user": "usr_x", "generation": 3 },
      "address": "https://mcp.linear.app/mcp",
      "tools": [ { "name": "list_issues", "kind": "read", "checked": true, "ticked": false, "always": false, "shape": "sha256…" } ] } ],
  "net": [ { "host": "api.example.com", "methods": ["GET"], "key": "usr_x", "keyOnScreen": true, "keyAway": false, "away": true } ],
  "ask": { "agentId": "agt_x", "perDay": 10 },
  "draft": false,
  "post": { "chatId": "chn_x", "always": false },
  "jobs": [ { "name": "refresh", "everyMinutes": 15 } ],
  "notify": false, "clipboard": false }
```

Anything not in here is off. A missing field never means yes.

`kind`, `checked`, `shape`, `address` and `account` are set by the hub. The client never sends them. If any of those change, that part is off until the person says yes again.

#### State keys, uniqueness and quotas

| Thing | Key | Limit |
|---|---|---|
| Installation | `apps.id` | Two apps may share a slug |
| Version | `(app_id, seq)` | Keep the last 10, plus the current and previous |
| Version in use, grant | `(app_id, user_id)` | One each per person |
| Personal data | `(app_id,'person',person id,key)` | key 200 chars, value 256 KB, 1,000 keys, 5 MB per person |
| Shared data | `(app_id,'workspace','',key)` | Same per key; 5 MB |
| All data of one app | sum of `bytes` | 25 MB |
| Apps per person | | 50, removed ones included until they're purged |
| Files and old versions, per person | sum of blobs, each counted once | 250 MB |
| All apps on a hub | blobs, data, earlier data | 5 GB, or a tenth of the free disk if less. An owner can change it |
| Uploads | | 2 at a time per person. Unfinished ones go after an hour |
| Waiting jobs | | 5 per person, 50 per hub, taken in turn |
| Waiting approvals | `app_asks` and `outward_actions` | 5 per app and person |
| Audit | `app_calls.id` | 30 days, and 10,000 rows per app |
| Market item | `(workspace_id, kind, local_id)` | One origin per local thing |

`rev` allows compare-and-set, so a view and an agent do not overwrite each other.

#### Deletion

| Event | What happens |
|---|---|
| Uninstall | In this order: `state='removed'`; end sessions, tickets and previews; cancel waiting approvals and results; stop jobs and the widget; delete grants, keys, agent lists. A change already `running` finishes and is recorded. Data and versions wait 30 days (`purge_at`) |
| Restore within 30 days | Data returns. Permissions are asked again |
| What stays after removal | Notes the app wrote, messages it posted, and what it changed at other services. They're yours now. The remove sheet says so when there are any |
| Purge | An hourly sweep deletes the row (cascade), then any blob no `app_files` row names |
| Member removed from a workspace | See the table below. All of it in the `removeMember` transaction (`apps/hub/src/store.ts:306`), for apps of **that workspace** only |
| Member becomes a guest | The same as leaving, in the table below, except that saved data and private apps are kept, closed, in case they become a member again |
| Agent removed | Delete its `app_agents` rows. Grant entries that name it stop working |
| Connector removed | The grant entry fails at the next call |
| Workspace deleted | Cascade, then the blob sweep. `market_items` cascades too |
| Skill, agent, team or connector removed | Delete its `market_items` row in that route (no foreign key is possible) |

**When a person leaves, table by table**

| Table | What happens to their rows |
|---|---|
| `apps` they own, private | Deleted, with everything under them |
| `apps` they shared | Stay. Managers keep them |
| `app_people`, `app_grants`, `app_keys`, `app_agents` (theirs) | Deleted |
| `app_data`, `app_data_before` (person rows) | Deleted |
| `app_data` (workspace rows) | Stay. What they typed into a team app belongs to the team, and the first screen said so |
| `app_asks`, `app_results`, `app_widgets`, `app_schedules` | Deleted. Open sessions, tickets and previews end at once |
| `outward_actions` | Waiting ones become `expired`. Past ones follow Chat's rule |
| `app_calls` | Kept 30 days, then gone |
| `connector_accounts` | Deleted with the sign-in itself, so nobody keeps using their account |
| `app_blocks`, `market_links` | Deleted |
| `market_items.buyer_user_id` | Emptied. Updates stop until another member's own purchase takes over (9.1) |

#### Backup

- Everything is in the hub's data folder: `wisp.db`, `apps/blobs`, and the cached catalogue in `market/`. Back up the whole folder **except `<data>/local/`**, which Chat's C0 adds for keys that must not come back from a copy.
- **Copying a running hub:** take the database with SQLite's own backup call, not by copying the file, because recent writes sit in a side file (`wisp.db-wal`). Hold back blob clean-up until the copy is finished, then copy the blobs. Chat's C0 adds one general copy before each update; Market relies on it and adds the blobs.
- **After a backup is put back,** Chat holds everything that could act until each person presses **Start again**. Market adds its own to that: everything in `app_grants`, `app_agents`, `app_keys`, `app_schedules`, `app_asks` and `app_results` is off or closed, and apps open with saved data only. Otherwise an access you took away yesterday would be back today. Market apps also wait for a fresh revocation list.
- `app_data` is not encrypted. Apps are never given secrets. `app_keys` is sealed like other secrets.
- Purged data stays in older backups. The privacy page must say so.

#### Old mods stay as they are

Nothing is converted. Turning old mods into apps by machine would change what they may read, mix up state that belongs to several people, and delete things.

- **They keep running,** with today's tables, rules and sandbox. Once Chat's `work` switch is on, agents need a run pass for everything, so listing and running mods become two operations in it (`mod.list`, `mod.run`). What a mod may read or write then follows that run's own limits on notes. In M1 they show in **Your apps** as rows with the label "Old tool", and open in today's view. `GET /api/apps` lists them with the id `mod:<mod id>`.
- **New ones can be made until M2a.** Apps in M1 can't read notes or offer tools, so a small tool that does still has to be a mod. When `appAccess` turns on, agents are told to build an app instead, and a shared agent file that brings a mod says it's an old kind and adds it switched off. Changing an existing mod still works.
- **Turning one into an app is something you ask for:** *"Make this an app."* Your agent reads its code and builds a new app, which starts empty and asks for what it needs like any other. The old one stays until you remove it.
- Old mods can't be shared, published or linked as apps. Shared agent files keep carrying them as today.
- They run in the same worker as app logic from M2a on, so a slow one can't hold up chats.
- Later, once hardly anyone has one, they can be removed with a notice. That isn't planned here.

#### Saving, using and going back

Three separate facts, so they can't contradict each other: which version is **in place** (`apps.current_version_id`, history in `app_activations`), which version each person **uses**, and which **shape** each person's data is in (both in `app_people`).

1. **Save.** Write the new version as `pending`. Unpack to blobs. Check every hash, the manifest and the limits. In M2a, load `logic.js` once in the worker. Any failure marks it `failed` and nothing else changes.
2. **Put in place.** One transaction: a row in `app_activations`, and the pointer moves. No data is touched.
3. **Use it.** A person presses. Then, for that person only: `moving=1`; copy their data under a new `move_id`; if the shape went up, run `migrate(from, data)` on the copy (M2a); check limits; swap it in; write version, digest and shape; `moving=0`. All in one transaction except the migration itself, which works on the copy. If anything fails, they're still on the old version with their data as it was, and see "This update couldn't read your data" with **Ask to fix**. If Bubble stops midway, `moving` is cleared at start and nothing was changed.
4. **Every door that runs the app or touches your data checks `app_people` first:** opening, an agent's call, a job, a widget, an approved change, a fetched result. Not on the version in place? Nothing runs for that person. Writes while `moving=1` are refused with "try again".
5. **Team apps can't change `dataVersion`** in the first release. Everybody shares that data, so moving it, or moving it back, would decide for all of them at once. A new shape means a new team app, and a manager can export the old one's data.
6. **A new version's `dataVersion`** may not be lower than that of any version saved before it. That's a rule about new packages. A person's own shape can go back (step 7).
7. **Going back** is putting an older version in place, then **Use it** again for each person. If their data is in a newer shape, the sheet says: "This version can't read what you have now. Use your data from Jan 3? Today's is kept as a copy." No fitting copy: "Start empty, or wait for the next version." Never anything automatic.
8. **Copies:** the last three per person, 30 days each. So going back and forth is safe within that, and the sheet says when a copy will be gone.
9. **Crashes.** If a screen never answers `ui/initialize` 3 times, or logic fails 3 times in a row, the app stops for that person and offers **Go back** and **Ask to fix**. Bubble doesn't switch versions by itself. For a Market item it sets `update_state='held'`.

#### Market service (D1)

```sql
CREATE TABLE accounts (id TEXT PRIMARY KEY, github_id TEXT UNIQUE, email TEXT UNIQUE, created_at TEXT NOT NULL, -- email is NULL once deleted
  status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','suspended','deleted')));
CREATE TABLE account_tokens (hash TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('signin','session')), expires_at TEXT NOT NULL, used_at TEXT,
  passkey_at TEXT);                       -- when this session last proved a passkey
CREATE TABLE passkeys (id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  public_key TEXT NOT NULL, counter INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
-- shown once at sign-up, stored only as hashes, each works once
CREATE TABLE recovery_codes (account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, hash TEXT NOT NULL,
  used_at TEXT, PRIMARY KEY (account_id, hash));
CREATE TABLE publishers (id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id),
  handle TEXT NOT NULL UNIQUE, name TEXT NOT NULL, domain TEXT, domain_verified_at TEXT,
  stripe_account_id TEXT UNIQUE,          -- the seller's connected account (M5)
  stripe_ready INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','suspended')), created_at TEXT NOT NULL);
CREATE TABLE listings (id TEXT PRIMARY KEY, publisher_id TEXT NOT NULL REFERENCES publishers(id),
  kind TEXT NOT NULL CHECK (kind IN ('app','skill','agent','team','connector')),
  slug TEXT NOT NULL, name TEXT NOT NULL, summary TEXT NOT NULL, category TEXT, license TEXT NOT NULL,
  age_rating TEXT NOT NULL DEFAULT 'everyone', price_cents INTEGER NOT NULL DEFAULT 0, currency TEXT NOT NULL DEFAULT 'usd',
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
  reporter_id TEXT REFERENCES accounts(id), -- empty when sent without signing in
  reason TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', contact TEXT, ip_hash TEXT, -- ip_hash: salted daily, dropped after 2 days
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','acting','closed')), due_at TEXT NOT NULL, at TEXT NOT NULL);
-- exactly one of the four says what is revoked: one version, a listing, a maker, or a shared link
CREATE TABLE revocations (seq INTEGER PRIMARY KEY AUTOINCREMENT, digest TEXT, listing_id TEXT, publisher_id TEXT, link_hash TEXT,
  severity TEXT NOT NULL CHECK (severity IN ('malware','policy','publisher')), reason TEXT NOT NULL, at TEXT NOT NULL);
-- the package is encrypted before upload; digest and size are of the encrypted bytes
CREATE TABLE share_links (token_hash TEXT PRIMARY KEY, id TEXT NOT NULL UNIQUE, account_id TEXT NOT NULL REFERENCES accounts(id),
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
CREATE TABLE entitlements (id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id),
  listing_id TEXT NOT NULL REFERENCES listings(id), order_id TEXT UNIQUE REFERENCES orders(id),
  source TEXT NOT NULL CHECK (source IN ('purchase','gift')),
  state TEXT NOT NULL CHECK (state IN ('active','paused','ended')), state_at TEXT NOT NULL,
  receipt_json TEXT NOT NULL, key_id TEXT NOT NULL, signature TEXT NOT NULL, at TEXT NOT NULL);
CREATE UNIQUE INDEX one_active ON entitlements(account_id, listing_id) WHERE state = 'active';
-- Bubbles an account has linked (M5). The hub's name is the person's own label; no address is kept
CREATE TABLE hub_links (id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE, label TEXT NOT NULL, created_at TEXT NOT NULL, last_used_at TEXT, revoked_at TEXT);

CREATE TABLE boosts (id TEXT PRIMARY KEY, listing_id TEXT NOT NULL REFERENCES listings(id),
  account_id TEXT NOT NULL REFERENCES accounts(id), slot TEXT NOT NULL, starts_at TEXT NOT NULL, ends_at TEXT NOT NULL,
  budget_cents INTEGER NOT NULL, payment_ref TEXT,   -- Bubble's own charge, not a seller's
  status TEXT NOT NULL CHECK (status IN ('waiting','running','ended','refused')));
CREATE TABLE staff (account_id TEXT PRIMARY KEY REFERENCES accounts(id), may_json TEXT NOT NULL, added_by TEXT NOT NULL, at TEXT NOT NULL);
CREATE TABLE audit (id INTEGER PRIMARY KEY AUTOINCREMENT, account_id TEXT, action TEXT NOT NULL,
  target_kind TEXT NOT NULL, target_id TEXT NOT NULL, detail_json TEXT, at TEXT NOT NULL);
```

- Published versions are never edited or reused. Account deletion sets the email to NULL and keeps order records as the law requires.
- Blobs live in R2, named by digest.
- Payments use Stripe Connect **direct charges**. The seller is the merchant of record and Stripe bills the seller. Bubble takes an application fee. No card data reaches Bubble.
- A receipt names the account, listing, order and date, signed by the Market. It unlocks download and updates (9.1). A hub keeps it and never blocks a running app over it. Only a revocation for harm stops an app.

### 7.2 Hub routes

"Person" is `need({ member: true })`. "Person or agent" is `need({ notGuest: true })`. "Owner" is `need({ owner: true })`. Every body is parsed with a strict zod schema. No route is added to `VISITOR_ROUTES` or to `widgets.answering`.

**Two helpers, and every route uses both.**
- `appCaller(req)` says who is asking: a signed-in person, or an agent holding a valid **run pass** (Chat C1) that allows this operation and names a person who is a member now, **and** whose run was started by that person (`trigger = person`, looked up from the run, never taken from the caller). Any other run counts as the agent alone, which reaches only shared data of shared apps that list it. Nothing else is accepted. It must not use `requesterOf`, `currentRun` or `runFor`, which were made for looser questions.
- `mayApp(caller, app, action)` is the table in 6.7 as code: `see`, `open`, `tool`, `readData`, `writeData`, `writeShared`, `readCode`, `save`, `activate`, `use`, `lend`, `manage`. `open`, `tool`, `readData`, `writeData`, `writeShared` and `lend` also need the person to be on the version in place. Looking at code, saving, going back, stopping and removing never do, or nobody could get out of a bad version. Before the first **Open** there's nothing of yours to protect: the agent that built the app may fill in starting data and fix the code, and the first Open accepts both. Anything not listed is refused. Apps a caller can't see answer 404.

"Person or agent" below means "if `mayApp` allows that action".

| Method and path | Who | What |
|---|---|---|
| `GET /api/apps` | Person or agent | A person: their apps. An agent on an app's list: name, one line, and the tools its level allows. An agent not on it: id and name only, and only in a run its owner asked for |
| `GET /api/apps/:id` | Person; an agent on the list | Manifest and state. A person also gets their own grant |
| `GET /api/apps/:id/files/*` | Person or agent | "See the code", as plain text |
| `GET /api/apps/:id/export` | Manager | `.bubbleapp` file, without saved data. Refused if a secret is found. Other matches are listed first |
| `GET /api/apps/:id/my-data` | Person | Your own saved data as JSON. Works for stopped and revoked apps too |
| `POST /api/apps/check` | Person or agent | Validate files and run logic on sample input. Saves nothing |
| `POST /api/apps` | Person or agent | Create an app from files. Private to the person |
| `POST /api/apps/uploads`, `PUT /api/apps/uploads/:id/files/*` | Person or agent | Start an upload, then send files one at a time as raw bytes |
| `POST /api/apps/:id/versions` | Person or agent | Save a version from an upload. Ready, waiting or a suggestion, by 6.7 |
| `POST /api/apps/previews`, `DELETE /api/apps/previews/:id` | Person | A live preview of an upload, a saved version or a Code project, for one person, one hour (6.9) |
| `GET`, `PUT /api/apps/:id/agents` | Person, own list | Which of their agents may read, change or edit this app |
| `POST /api/apps/:id/activate` `{versionId, digest}` | Manager | Put one exact version in place |
| `POST /api/apps/:id/use` `{digest, grants}` | Each person, for themselves | **Use it**: accept one exact version, and say what it keeps |
| `GET /api/apps/:id/versions` | Person | History |
| `POST /api/apps/inspect`, `POST /api/apps/import` | Person | File or link. Plan and hash first; import must send the same hash, as agent share does |
| `POST /api/apps/:id/copy-data` `{from}` | Person | Copies **your own** saved data from one of your apps into another: closed to personal, or the same class. Only into an app you haven't put data in yet. Never for agents, never into a team app. If the old app is private and yours, the new one also takes over its pin and agent list, and the old one moves to Removed. A shared app is only copied **from**; it stays as it is for everyone. From M2a |
| `POST /api/apps/:id/remix` | Person | Copy with a new id and `remixOf`, no data or grants |
| `POST /api/apps/:id/open` `{shell, version}` | Person | Returns `{session, frameUrl, versionId, needs}`. The hub keeps the list of shells that passed each test (6.2) and refuses the rest. This guards against **old** apps, not a dishonest one: a person's own changed app could only hurt that person |
| `GET /api/app-frame/:ticket/*` | Ticket only | Package files, never data |
| `PUT`, `DELETE /api/apps/:id/grant` | Person, own grant only | Lend or take back |
| `POST /api/apps/:id/call` | Person | The bridge |
| `GET /api/apps/asks`, `POST /api/apps/asks/:id` | The one person it's for | See and answer what's waiting. Never through `/api/approvals` |
| `POST /api/apps/:id/run` | Person or agent | Call one of the app's own tools |
| `GET`, `PUT /api/apps/:id/data` | Person or agent | `app_data_get`, `app_data_put` |
| `PUT`, `DELETE /api/apps/:id/keys/:host` | Person, own key only | Save or remove an API key. Never read back |
| `GET`, `PUT`, `DELETE /api/apps/blocks` | Person | Block or unblock a maker |
| `GET /api/apps/:id/activity` | Person (own rows); owner (shared apps) | The audit |
| `POST /api/apps/:id/share` `{versionId}` | Its owner | Ask for a shared copy. An owner's yes makes a **new installation** from that one version: no history, data, agents or access. Later versions are offered to it the same way |
| `PUT /api/apps/:id/allowed`, `/shared-agents` | Manager | What a shared app may ask for, and which agents may use it |
| `POST /api/apps/:id/off`, `/on` | Whoever manages it | Turn one app off and on. Jobs, widget and open screens stop; nothing is deleted |
| `DELETE /api/apps/:id`, `POST .../restore` | Whoever manages it | Uninstall, restore |
| `GET /api/market/search` | Person or agent | Searches the local catalogue only. The public MCP Registry is a separate call the person chooses |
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
- The hub's own page adds `frame-src <origin>/api/app-frame/ blob:`. This route never redirects, because browsers stop checking the path after a redirect.

### 7.3 The bridge, and connectors

`postMessage`, JSON-RPC 2.0. On first load the page hands the frame one private channel (`MessageChannel`) and listens to nothing else from it. It adds the session id, which the frame never sees, and forwards to `POST /api/apps/:id/call {session, method, params}`. The frame never gets a sign-in token.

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
| `bubble/storage.changed` (page → app) | `{scope, key, rev}` | storage | | Sent when an agent, a job or another screen changed it |
| `bubble/notes.list`, `.read`, `.search` | `{path}` or `{query}` | `notes.read` | notes | 1 MB, 20 hits |
| `bubble/notes.write` | `{path, content, ifVersion?}` | `notes.write` | `{path}` | 1 MB |
| `bubble/connector.call` | `{connector, tool, args}` | `connector.read` or `.write` | `{content, structuredContent?, isError?}` | 60 s, 1 MB, 30 a minute |
| `bubble/agents.ask` | `{prompt}` | `agents.ask` | `{askId}`, then `bubble/agents.answered {text}` | 16,000 chars; 10 a day. Runs with no tools, memory or history |
| `bubble/chat.draft` (M2a, personal apps only) | `{text}` | `chat.draft`, and a click each time | `{}` | Host page only. Fills your message box; you press send. 2,000 characters, invisible ones removed, all of it in view. The part the app wrote stays marked as outside text |
| `bubble/chats.post` | `{text}` | `chats.post` | `{messageId}` | 4,000 chars; 10 an hour |
| `bubble/net.fetch` | `{url, method, headers, body}` | `net`; anything but GET needs `send` | `{status, headers, body}` | 30 s, 1 MB up, 2 MB down, 60 a minute. With your key and not GET: shown to you first |
| `bubble/notify` (M3) | `{title, body}` | `notify` | `{}` | 5 a day |
| `bubble/ask.result` | `{askId}` | | `{state, result?}` | Same person, same version as the one that asked, 24 hours |
| `bubble/ask.done` (page → app) | `{askId, state, result?}` | | | How a change you were shown ended, in Chat's words: `done`, `failed`, `uncertain`, `denied`, `expired` |
| `bubble/schedule.set`, `.clear` | `{name, everyMinutes}` | `schedule` | `{nextAt}` | min 5 minutes; 5 per person |
| `bubble/clipboard.write` | `{text}` | `clipboard.write` | `{}` | Host page only; needs a click |
| `bubble/permissions.request` | `{}` | none | `{granted}` | Host page draws the sheet |

Across all methods: 4 MB per message as sent (so 2 MB of bytes still fits once encoded), 120 calls a minute and 8 at once per person per app.

Errors:

| Code | Name | HTTP | Meaning |
|---|---|---|---|
| -32601 | unknown method | 404 | |
| -32602 | bad params | 400 | |
| -32001 | not_permitted | 403 | Not in the manifest, or the owner did not allow it |
| -32002 | needs_grant | 403 | This person has not said yes yet |
| -32003 | denied | 403 | The person said no to this write |
| -32004 | quota | 413 | Storage or size |
| -32005 | slow_down | 429 | Rate or budget |
| -32006 | upstream | 502 | The connector or site failed |
| -32007 | offline | 503 | The device is off |
| -32008 | revoked | 410 | The app was stopped |

Notes on three methods:

- **Notes:** reuse the existing note routes as the person, as mods do (`apps/hub/src/api-mods.ts:106-118`), **plus** the app's own limits: the folder, and the list of notes no app may change (6.6). The person's rights alone are too wide here. **Apps get their own, smaller answer:** the note's title, text and version. No backlinks, no list of linked notes, no history, no "similar notes", since those name things outside the folder. Links inside the text stay as plain text. If an agent is calling, its own note access applies on top. Check the folder **after** the path is normalised (`noteFor`, `apps/hub/src/api.ts`), never on the raw string. Search passes one test, "this person may read it **and** it's in the folder", into `Vault.search` as its `allow` argument, so notes outside the folder affect neither results, snippets nor counts. The default folder is `people/<user>/apps/<app id>/`.
- **Agents and chats:** `chats.post` uses `route: false`, so app text doesn't wake an agent. The message is stored under the person, with the note of which app wrote it (6.6), and carries the outside mark for every later run that reads it. `agents.ask` starts a run with `tools: "none"`, no memory, no history and the outside mark. It shows in the app's activity, not in your chat. It's charged to you on the shared ledger (`usage_ledger`, `work_kind='app'`, through the five calls in `apps/hub/src/budget.ts`: reserve, sent, settle, correct, release). `sent` is called when the question leaves the hub.
- **Net:** https only, exact listed hosts, public addresses only. Resolve once, check the address, and connect to that address. At most 5 redirects, each on the list and checked the same way, always without the key. The app may not set `host`, `cookie`, `authorization` or the key's own header.
- **Live changes:** a write to saved data sends a new `app_data` event over the existing `/ws` socket, only to people who may read that row, with the key and revision but not the value. After a reconnect the page tells the app to read again.

#### Connectors through `POST /api/apps/:id/call`

Checks, in this order, on **every** call:

1. `appCaller`, then `mayApp`. The app is on, and not revoked (8.2).
2. The session is this person's, this app's and the active version's, on a shell where access is switched on.
3. The manifest of that version declares the connector kind and action.
4. For a shared app, `allowed_json` allows it.
5. The person's grant is for this exact version, and names a connector id and that action.
6. **Authorize the connector.** `openApp` is a transport, so all of this happens before it:
   - The connector is in this workspace, enabled, and reached by address, not a command.
   - `connector_accounts` names this person (table below).
   - Its address and account number still match the grant. For a built-in kind, both `catalogId` and the address host match the catalogue.
   - If the caller is an agent, it also holds the connector itself (`connectors.forAgent`).
7. Make the **fixed copy** of the connection: address, headers, sign-in, account number (6.6). Open it with that copy, through a new variant of `openApp` that takes the copy, refuses if the account number has changed, and doesn't support commands at all.
8. Ask the service for its list of actions **now**, and compare this action's `shape`. Different: stop, ask the person again. Same: ask Chat's action gate what kind of action this is, with its values (6.6). If it must be shown, stop here with an `outward_actions` row. Else call it once, over the same connection, and close.
9. Hide known secrets in the result (`hub.redact`). Write the audit row.

`openApp` refreshes sign-ins, refuses disabled and key-only connectors, and applies the device rules for commands (`apps/hub/src/mcp-watch.ts:404,499-514`). Who may use the connector is decided by this route, in step 6.

##### Which connectors an app may use

Chat's plan lets people lend connectors for agents to use (`connector_people`). Apps don't follow lending in the first release, so an app shows each person their own account or nothing.

| Connector | May this person use it in an app? |
|---|---|
| Reached by address, and `connector_accounts` says the sign-in or key it uses now is **theirs** | Yes |
| Needs no sign-in at all, such as a public documentation server | Yes |
| Someone else is signed in, even if that person lent it to them or to the workspace | No. "Connect your own" |
| They added it, but someone else has signed in since | No |
| No record of who signed in or typed the key | No, until they do it once more |
| It runs as a command on a computer | No |
| `kind='secret'` | No. It has no actions |

- **When an agent is the caller**, the agent must also hold the connector (`connectors.forAgent`), and its own note access applies. Otherwise an app would be a way around agent permissions.

##### What kind of action is it

One function, shared with Chat's gate (planned as `apps/hub/src/action-gate.ts`). It gets the connector, the action **and its values**. The package can raise an action, never lower it. Take the first row that fits:

| Test | Result |
|---|---|
| It runs other actions (Composio and the like) | **Not available to apps** in the first release. Its inner actions aren't on the list it gives us, and accounts are switched on its own pages, where we can't see it. Agents keep using it under Chat's rules |
| **Exactly** on Bubble's checked list: this address, this action, this shape | What the list says: read, change, delete or money. Checked |
| The server says it deletes or changes, or the name has a changing word (`WRITES`, `mcp-watch.ts:35`) | Not sure |
| The server says it only reads **and** the name has a reading word | Read, **not checked** |
| Anything else | Not sure |

- The list comes first because words mislead both ways: `get_commit` only reads, though "commit" is on the list of changing words. A person has looked at every entry, and an entry stops counting when the action's shape changes.
- This is the order the Chat plan uses too. In Chat, an unchecked read in unattended work needs the person's tick. In apps it needs the tick even while you're looking, and never runs unattended.
- Chat's C1 ships the first list, by these rules. How many connectors it covers is written in Chat's plan. Market adds to it in M2a. For apps, these matter first: Gmail, Google Calendar, Google Drive, GitHub, Linear, Notion, Slack, Vercel. (Supabase's built-in connector is a command, so it waits.) Most of these sign in **read-only** today: Gmail, Calendar, Drive, GitHub and Linear can't change anything until Bubble asks those services for more. So writes start with the ones that can, Notion first. It's data, shipped with Bubble, with a test per entry.
- A server can still lie about what it did. You already trust it with your account. This protects you from an app misusing an honest server.

##### Confirming a write

- **From the screen:** `/call` returns `{status: "waiting", askId}` at once, so nothing hangs for 10 minutes. Bubble's page draws it outside the frame, from the stored row. The app can't see or answer it. It hears how it ended through `bubble/ask.done`, or asks with `bubble/ask.result`.
- **From an agent, or from `logic.js` an agent called:** the job ends there, with "waiting for Sam" as its answer. It doesn't stay open. The approved change runs by itself later; the function isn't started again. The row is the same, shown in the person's own "Needs you" and nowhere else. A shared chat gets one line: "Waiting for Sam".
- **Yes** moves the row from `waiting` to `approved` in one step, so two clicks can't send twice. The executor (6.7) takes it to `running`, does the checks again, compares the values with `exact_hash`, and sends once. If agents are paused in between, it waits as Chat's plan says, then asks again. No answer from the other side within 60 seconds, or Bubble stopping midway, gives `uncertain`.
- **From a background job:** not possible. Jobs can't make changes (below).

#### App logic

- Arrives in M2a. Until then a package with `logic.js`, `tools` or a job is refused.
- `logic.js` runs in QuickJS in a `worker_threads` worker, never on the main thread.
- Keep today's request-round pattern: return requests, the hub checks and runs them, call again. No live host functions inside the sandbox.
- **Background jobs may:** read and write the app's own data, read granted notes, make GET requests without a key to granted hosts, use checked web services with a key, use connector reads **on the checked list**, set the widget, and (from M3) send a notification through Chat's rules. **They may not** ask an agent, post in a chat, write notes, or use a connector or key to change anything. They can't promise that a website does nothing when it gets a plain request, so that's on the sheet (6.6). That keeps apps from becoming a second kind of always-on agent. If the point is to tell you something or act on it, that's an agent's watch, and Chat owns those.
- Three failures in a row pause a job and say so in the app's bar. "Pause all agents" pauses these jobs too.
- Limits: 64 MB, 1 s CPU a round, 8 rounds, 30 s in total, 2 workers per hub.

### 7.4 Tools for agents

New file `packages/mcp/src/app-tools.ts`, registered like the others in `packages/mcp/src/server.ts`, hidden when the hub is too old.

| Tool | Input | Does |
|---|---|---|
| `app_check` | `{files}` or `{app_id}` | What is wrong, or what it renders |
| `app_save` | `{app_id?, folder?, files?: [{path, content}], note?}` | Saves a version. `folder` is read under the rules below. `files` is for small text apps, 1 MB in all |
| `app_list` | `{}` | The asker's apps: full lines for those this agent is listed on, names only for the rest |
| `app_get` | `{app_id, path?}` | Manifest or one file, to edit or remix |
| `app_call` | `{app_id, tool, arguments}` | Runs one of the app's tools |
| `app_data_get` | `{app_id, scope?, key? , prefix?}` | Reads data |
| `app_data_put` | `{app_id, scope?, key, value, ifRev?}` | Writes data, so a view stays fresh with no code |
| `market_search` | `{query, kind?}` | Searches the local snapshot |
| `market_suggest` | `{ids, why}` | A card for the person. Never installs |

- An agent needs a run pass (6.7) and a place on the app's list (6.6). `app_list` also shows the **names** of the asker's other apps, so the agent can ask for them.
- **Reading a folder safely.** The tool server runs outside the AI app's own sandbox, so `app_save` must not read whatever it's pointed at. The folder has to be `apps/<name>/` inside that agent's own working folder. Nothing outside it, no links followed, no hidden files, no `node_modules`, `.git`, `.env`, key or database files. Only listed file types go in. Count, size and total are checked before anything is sent, and the list of files is shown on the card. An agent inside its own computer goes through the node's existing file reader.
- `app_save` never changes what's in use. The card in the chat has **Use it**, for that exact fingerprint. A brand new app has nothing to protect yet, so its first **Open** is the yes.
- What `app_data_get`, `app_call` and `app_get` return carries the outside mark, always. `app_data_put`, and a `write` tool, in an app with a way out: a card each time or "Always", and refused in a run you didn't start (6.6).
- `bubble_guide` gets an `apps` topic (`apps/hub/src/guide.ts`).

### 7.5 Market service routes

For free things, hubs use only these: the signed metadata, `GET /v1/blobs/:digest`, `GET /v1/links/:token` and `POST /v1/reports`. They send no hub id, account or search. Bought things (M5) need a linked hub and are marked so.

| Route | Who | What |
|---|---|---|
| `GET /v1/root.json`, `/timestamp.json`, `/snapshot.json`, `/catalogue.json.gz`, `/revocations.json` | Anyone | Signed metadata |
| `GET /v1/blobs/:digest` | Anyone, for free ones. Paid ones: a linked Bubble whose purchase is `active` **right now** for that exact listing. A receipt alone isn't enough | Package bytes |
| `GET /v1/links/:token` | Anyone with the link | Shared package |
| `POST /v1/reports` | Anyone, rate limited | Report a listing |
| `POST /v1/auth/email`, `/v1/auth/verify`, `/v1/auth/github` | Anyone | Sign in by emailed code or GitHub |
| `POST /v1/auth/passkey` | Account | Add a passkey, and prove it before publishing |
| `POST /v1/publisher`, `POST /v1/publisher/domain` | Account | Create, prove a domain |
| `POST /v1/listings`, `PATCH /v1/listings/:id` | Publisher | Create, edit, hide |
| `POST /v1/listings/:id/versions` | Publisher | Upload, which starts the checks. Needs a fresh passkey |
| `GET /v1/versions/:id` | Publisher | Check results |
| `POST /v1/links`, `DELETE /v1/links/:id` | Account | Share by link |
| `GET /v1/admin/queue`, `POST /v1/admin/reviews`, `POST /v1/admin/revocations` | Accounts in `staff`, with a passkey used in the last 10 minutes. Two people for a maker-wide revocation once there are two | The human look and kill switch |
| `POST /v1/appeals` | Publisher | One appeal per decision |
| `POST /v1/publisher/stripe` (M5) | Publisher | Start Stripe onboarding for the seller's account |
| `POST /v1/checkout` (M5) | Account | A Checkout Session on the seller's account, with our application fee |
| `POST /v1/hubs/start`, `/v1/hubs/finish`, `DELETE /v1/hubs/:id` (M5) | Hub, then account | Link a Bubble with a short code, and unlink it |
| `GET /v1/entitlements` (M5) | Linked hub or account | Signed receipts, current state |
| `POST /v1/stripe/webhook` (M5) | Stripe, signature checked | Connected-account events: paid, refunded, disputed |
| `POST /v1/boosts` (M6) | Publisher | Ads, always labelled |

## 8. The Market service

### 8.1 Why it has to be new

There is no central Bubble server today. "Publish" puts a mod in your own workspace's list. The places things come from now are the public MCP Registry, two GitHub repos of skills, and lists inside the code. A public Market needs somewhere to keep packages, accounts, reviews, reports and a way to pull something bad.

**Keep it small:** one Cloudflare Worker, a D1 database and R2 file storage, next to the website. Listed prices put that at about $5 a month at low volume, without the check machine and people's time, which will be the real cost. It lives in this repo as `services/market`, and it is the only piece Bubble runs for everyone.

### 8.2 Trust: signatures, updates, pulling things back

- **One signed catalogue.** The Market publishes a file with every public listing, version and fingerprint. Your hub downloads the **whole** thing (small, compressed, once a day or when you open the Market) and searches it on your own computer. Packages are fetched by fingerprint.
- **Two keys.** An offline root key, held by Yug on a hardware key with a sealed backup, names the online key. The online key signs the catalogue. Every Bubble ships with the root key's public half. If the online key leaks, the root replaces it.
- **No going backwards.** The catalogue has a rising number and expires after 7 days. A hub refuses an older one, and says "Can't check for updates" when it's out of date. Installed apps keep working.
- **The Market signs what it checked:** this maker's account published this fingerprint, and a person looked at it. A `.bubbleapp` file from the Market carries that, so it still checks out when passed along. Makers don't need to handle keys (D9).
- **Pulling back:** a signed list of revoked versions, listings, makers and shared links, checked every 6 hours and when the Market opens. It has its own rising number and 7-day life. The catalogue names the lowest list number it goes with, so a hub can't be given a new catalogue with an old list. A hub that was restored from a backup fetches both before any Market app gets access again. One function, `isRevoked(item)`, is asked at every door:

| Door | What happens when something is revoked for harm |
|---|---|
| Installing, importing a file, opening a link | Refused, even if the file carries a good signature |
| An app that's open | Bubble closes the frame within a minute of getting the list |
| A running job | Stopped. Queued ones are dropped |
| A waiting approval | Cancelled |
| Going back to an older version | Refused if that version is on the list |
| Background refresh, widget | Off. The widget says "Stopped" |
| A workspace copy of it | Stopped too. The copy's `market_items` row names the same listing, maker and fingerprint |
| A remix of it | Paused, with the reason: "The app this came from was stopped for harm." You can look at the code and switch it back on. The row names what it came from |
| A skill | Taken out of every agent's instructions from the next job on, and its note removed. Kept-open AI sessions of agents that had it are closed, so it isn't still in their memory. Running jobs that had it are stopped. The runs that had it are listed for you, from `market_uses`, which is written each time a run starts with a Market skill. Notes carry Chat's outside mark with the run that wrote them, so those are listed too. Skills that came inside a shared agent are covered, because each gets its own `market_items` row. **What we can't take back:** what an agent already did or learned, and copies you shared |
| An agent or team made from a listing | Paused, with the reason. It's your copy, so you decide what to keep |
| A connector | Switched off, and you're told to end the sign-in at the service |

  Your saved data stays, and you can download it. Revoked for other reasons, such as a copyright claim: no new installs, yours keeps working.
- **A hub that's offline** can't hear about it. For things **from the Market or a link**: they keep working on the last list it has, and after 7 days without a fresh one they lose internet and connector access until the hub has checked again. Apps you or your agents made, and **unsigned** files, never depend on the Market. A signed file is a Market item that came another way: it follows the revocation list and the 7-day rule, and can get updates for its listing. An owner of a Bubble that's offline on purpose can switch the 7-day rule off. If **our** service is down for days, that isn't your fault: the list may be fetched from a second place (the same signed file, kept with another host), and bought apps follow the same rule as free ones.

- **Updates wait.** A new version reaches hubs 3 days after it's listed, unless it fixes a safety problem. **Nothing updates by itself.** After the 3 days, the app shows "Version 1.3 is ready", what changed, and **Use it**. For an urgent safety fix, the broken version is revoked, so it stops until you update. That pause is the answer to attacks where a trusted add-on is taken over and quietly pushes a bad update, which is how the big editor marketplaces were hit in 2025 and 2026.
- **Skills never update by themselves.** See 8.4.

### 8.3 What the Market learns about you

| You do this | The Market sees |
|---|---|
| Search or browse inside Bubble | Nothing. It's your own copy |
| Press "Search the public list too" for connectors | Nothing to us. Your words go to the public MCP Registry, as every connector search does today. It's a separate button that says so |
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
| 4. A second, closer look | Reads something **and** can send it out; changes things; money, health, children | Tells an agent to run commands, or asks for full access | Money or health |

- **Everything public is looked at by a person before it's listed.** At launch that person is Yug or someone Yug names. Goal: an answer within 3 days. If the queue passes 50, new makers wait; we don't lower the bar.
- **Updates get the same checks.** A small change from a maker in good standing can be approved from the report and the difference. New permissions and new scripts get a full look.
- **Skills:** text only at first, one `SKILL.md`, added through a new path. Today's store rewrites links in a skill so agents fetch its scripts and references from the web (`linkedSkillContent`, `packages/core/src/shop.ts:162`). Market skills are stored as their own kind (`source='market'`) and never go through that code. Skills added from the old store stay as they are and don't get the "Checked by Bubble" label. Market skills don't get that: a link to a file the package doesn't contain fails the check, and a plain web link is listed for the reviewer and for you. Pinned to one exact version. An update shows what changed, in words and as a difference, and waits for you.
- **Where the checks run.** Not in the Worker, which has no browser. The automatic checks and the test box run as a job on a machine we control (a build runner at first), in a throwaway browser with no internet and no Market keys. It gets one package and sends back a report. Reviewers open apps in that same kind of browser, never in their own Bubble. Pictures makers send are re-encoded before anybody sees them.
- **Labels are plain:** "Checked by Bubble on Jan 12" and "Not checked". Never "safe" or "verified secure".
- **Copied from elsewhere:** skills from public GitHub repos keep their licence and maker. We list only open licences, as `skillLicense` in `packages/core/src/shop.ts` does now.

**Reports.** Every listing, link and running app has **Report**. Reports of harm are looked at first. Anyone can report without an account, and a person reads every one. Only reports from signed-in accounts older than 30 days can hide a listing by themselves: three, from different people. So nobody can knock out a maker with new accounts or anonymous forms. Makers are told why, and can appeal once to a different look. Everything is logged.

**Not allowed:** malware, stealing sign-ins, sexual content, hate, gambling for money, weapons, medical or money advice dressed up as fact, copies of other people's brands, apps for children under 13. Age rating is set by the maker and checked.

### 8.5 Accounts

- **You never need one to use free things.**
- **Makers** sign in with GitHub or an email code, pick a handle, and turn on a passkey. A maker who claims a company name proves the domain. Publishing a new version asks for the passkey again, and an email goes out each time.
- A new account waits 7 days before its first public listing. Links and files work at once.
- Deleting an account removes listings. People who have the app keep it.

### 8.6 Links

**Share → Link** saves the app as a file and opens our website, where you sign in, drop the file and get `…/l/<code>`. Your Bubble itself never signs in to the Market for this, so there's no account key to keep on it.

- The page locks the package **in your browser, before it's uploaded,** with a key that stays in the part of the link after `#`, which browsers don't send. The Market stores something it can't read. The other person's hub unlocks it and checks format, limits, secrets and permissions. It can't do the test-box run, which needs our check machine.
- It lasts 30 days and 100 adds. You switch it off on the same page.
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
| $5 app at 5% | Bubble keeps $0.25, maker $4.30 or $4.31 | **Bubble loses about 20¢** |
| $5 app at 10% | Bubble keeps $0.50, maker $4.05 or $4.06, depending on rounding | Bubble keeps about 5¢, before the $2 and payout fees |
| $20 app at 5% | Bubble keeps $1.00, maker about $18.12 | Bubble keeps about 12¢, before the $2 and payout fees |
| $20 app at 10% | Bubble keeps $2.00, maker about $17.12 | Bubble keeps about $1.12, before the $2 and payout fees |

(US cards at 2.9% + 30¢, before tax. Prices read January 1, 2027.)

- **Cut: 10%,** at the top of Yug's range, with 5% as a deal for the first makers. At 5% the income won't cover reviewing (D15).
- **Lowest price: $3.** Below that, card fees eat the sale.
- **One-time prices only at first.** Subscriptions need renewals, failed cards and cancelling rules. Later.
- **Refunds:** 14 days, no questions. A direct charge comes out of the maker's balance. Bubble gives its cut back.
- **What you get:** a signed receipt tied to your Market account. It lets a linked Bubble download that app and its updates. The app opens offline afterwards.
- **One purchase covers up to three Bubbles you link,** and the people on them while you're a member. If you leave a shared Bubble, the app keeps working there, its updates stop, and its managers are told.
- **No copy protection.** We say so to makers. They sell convenience, updates and trust.
- **Tax is the open hole.** Many US states and countries make the marketplace collect sales tax or VAT even when the maker is the seller. Stripe's own "we handle tax for you" product doesn't accept marketplaces. **M5 can't start without a tax adviser's answer** (Q5).

**Linking a Bubble to your account**

1. Your Bubble shows an 8-letter code, good for 10 minutes and one use. You type it on the Market site, signed in, and see which Bubble it is by the label you gave it.
2. Your Bubble gets its own key. It can read your receipts and download what you bought. It can't buy, publish or change your account.
3. You can see and unlink Bubbles on the site. Lost a server? Unlink it and link the new one. Lost your account? Email code plus passkey, or a recovery code from sign-up.

**Whose purchase is it on a shared Bubble?** The person who linked their Market account. Their hub link, receipt and the app's `market_items` row all carry their user id. Two people on one Bubble can each link an account; the app uses the purchase of whoever added it. If that person unlinks or leaves, another member with their own purchase can take it over, otherwise updates stop.

**What can happen to a purchase**

| Event | Receipt | On your Bubble |
|---|---|---|
| Paid | `active` | Download and updates |
| Dispute opened | `paused` | The app keeps working. No updates |
| Dispute won by the maker | `active` | Updates again |
| Refunded, or dispute lost | `ended` | We ask you to remove it. No updates. It isn't switched off |
| Bought again later | A new receipt | As paid |
| Listing removed | Stays | Keeps working. Download stays open for 90 days |
| Maker banned for harm | `ended`, refunded where possible | Stopped, by revocation |

Payment messages can arrive twice or in the wrong order. So each is handled once by its id, and the Market then **asks Stripe for the current state** instead of trusting the order.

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
- **M7a, a public page for an app.** People without Bubble can open it. **Closed apps only.** There's no hub behind a public page, so it gets a small runtime of its own: the locked frame, and saved data that lives in the visitor's own browser. No accounts, no shared data, no drafts to an agent. An app that uses only `storage.person` and `ui/*` runs without changes; the check says which ones do. Public team apps would need accounts and moderation, and aren't planned. Cloudflare Workers for Platforms fits: $25 a month to start, listed, then by use.
- **M7b, apps that run while your Bubble is off.** This isn't "the same thing in the cloud". Your notes, keys, sign-ins and agents live on your own hub, and would have to be copied or lent to ours. That needs its own storage, encryption, key handling, syncing and way to take it back. **It gets its own design and security review before anyone plans dates.** For most people a small cloud server running their whole Bubble, which the desktop app can already set up, is the better answer.
- Costs pass through with a small, visible margin and a hard monthly cap the person sets.

- Skip it if M4 doesn't show people asking.

## 10. Phones and the store rules

Read from Apple's page on January 1, 2027. **This corrects one thing in our notes.** Apple does not say all browsing must be off the iPhone. It bans a screen for other people's apps "similar to the App Store or as a general-interest collection" (3.2.2(i)), and at the same time **requires** an index of the mini apps you do offer, with universal links (4.7.4).

| Rule | What we do |
|---|---|
| 3.2.2(i): no App Store look-alike | iPhone shows **Your apps** only: ones you made, were given, or added on the web. No browsing of other people's apps, no charts, no prices, no ads |
| 4.7.1: filter, report, block | Report on every app, block a maker, revocation list, content rules |
| 4.7.2: no native abilities for mini apps without Apple's yes | The bridge offers Bubble's own things only. No clipboard, camera or contacts through it on iPhone. The web view's own file picker is WebKit's, not ours; M0 tests it, and we ask Apple |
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
| `#/apps` | Your apps | Page, same place as the Market |
| `#/apps/<installationId>` | Open app | Page beside the rail (not in `isDialogRoute`, `router.ts:317`) |
| `#/c/<channelId>/app/<installationId>` | App beside a chat | Right pane |
| `#/marketplace` | Market home | Page (pop-up until the switch ships) |
| `#/marketplace/get/<listingId>` | Market listing (M4) | Same |

`<installationId>` is the random `app_…` id. Never the slug.

### 11.1 Market home and search

- **Purpose:** find something to add.
- **Lives:** `#/marketplace`, `MarketplaceView.tsx`. Keep the address. It's the third place in the **Chat / Code / Market** switch that the Code plan adds (its D1), as a full page with Chat's sidebar width. Until that switch ships, today's Explore row opens it.
- **Layout:** title "Market". Tabs **Your apps | Browse**. "{n} added" at top right. Search box. Chips. Sections, two rows wide.
- **Controls:** search ("Search the Bubble Market"). Chips **All · Apps · Connectors · Skills · Agents · Teams · More**. The Apps chip appears only when there are app listings (M4). "Community mods" goes. Row button: **Add**, **Connect**, **Use**, **Use this team**, or a check with **Added** / **Connected**. "Show all {n}". "Make or bring your own" adds **Add an app from a file**.
- **All order:** as today (`MarketplaceView.tsx:1022`), with **Apps** first once it exists. Do not redesign the rest in this plan.
- **Search:** over the local catalogue and what is on the hub. Nothing typed leaves the hub. Under the connector results, a button **Search the public list too** with the line "Sends your words to the MCP Registry". Today every search goes there (`MarketplaceView.tsx:362-376`), so this is a change.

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
- **Lives:** `#/apps`, new `views/AppsView.tsx`. The **Market** place opens on this tab once you have an app, else on **Browse**.
- **Layout:** search. Rows, two wide: line icon, name, one line, right side empty or a short state. Groups **Yours** and **From this workspace**. Headings show only when both have something.
- **Controls:** row opens the app. Row menu (right click, or "…"): **Open**, **Open beside chat**, **Pin to sidebar**, **Share**, **Remix**, **Remove**. Top right: **New app**.
- **New app:** asks "Which agent?" then opens that chat with the box reading "What should the app do?".
- **App icon:** a name from a fixed line-icon set (start from `community.ts:46` `toolIcons`). No letter tiles.

| State | Text |
|---|---|
| Empty | "No apps yet." Buttons **Ask an agent to make one**, **Add from a file** |
| Row states | "Needs sign-in", "Stopped", "Version {n} is ready", "Off", "Old tool" |
| Remove | "Remove {name}? You can bring it back for 30 days." **Remove**, **Cancel**. "Save as a file" keeps the app, not its data |

- **Pins in the rail:** pinned apps sit in the Pinned group as a line icon with the name. Same 9-pin limit. Needs pin keys `app:<id>` in `sidebarLayout.ts`, `Rail.tsx`, `SideList.tsx` and the core layout type. Older clients filter unknown keys out of view; test that they do not erase them on save.
- **Command palette and Explore search:** group **Apps**, one row per app, Enter opens. Also places "Your apps" and "Bubble Market". ⌘3 stays on the Market. No new shortcut.
- **Phone:** bottom tab **Market** on web and Android, with **Your apps | Browse** under the title. On iPhone the tab is **Apps** and there is no Browse.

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
| "…" menu | **Change it**, **Remix**, **Versions**, **See the code**, **Open beside chat**, **Pin to sidebar**, **Report** and **Block maker** (not yours, from M3), **Turn off**, **Remove** | same, plus Reload and Share |

- **Body:** the frame fills the rest. Bubble passes theme colors and text size to the app.
- **Panel rules:** one right pane at a time. Opening a thread closes the app. It's the only live app on the page. Phones open the page instead.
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
| New version while open | Strip under the bar: "Version {n} is ready." **Use it** |
| Removed or no access | "This app isn't here." **Your apps** |

- **Back:** moving around inside a frame can add steps to the window's history. So Back takes the frame away first, then moves. M0 proves it.

### 11.5 Permission sheet

- **Purpose:** one clear yes or no before an app touches your things.
- **Lives:** `components/apps/AppAccessSheet.tsx`. Drawn by Bubble over the app. Opens on first use, and from **What it can reach**.
- **Heading:** "{Name} wants to". Under it: "by {maker}", plus "Nobody has checked it" when true.
- **Layout:** one card. One row per permission: line icon, plain words, the app's reason under it (prefixed "Says:"), a switch. Rows that need a choice have a picker.

| Permission | Row words | Extra control |
|---|---|---|
| `notes.read` / `notes.write` | Read notes in {folder} / Change notes in {folder} | Folder picker, showing who else can read each folder |
| `connector.read` / `connector.write` | Read from {Gmail} / Change things in {Gmail}, with the exact actions under "More". Under it: "What it searches for goes to {Gmail}." | **Connect** if not signed in. Only your own connectors are listed. Actions Bubble hasn't checked have their own tick: "Bubble hasn't checked this action" |
| `agents.ask` | Ask {agent} questions. Under it: "It only sees what the app sends. Goes to {agent}, which uses {company}." | Agent picker |
| `chat.draft` | Suggest messages to your agents | |
| `chats.post` | Post in {chat}. Under it: "Everyone in {chat} sees it." | Chat picker |
| `net` | Connect to {host, host}. Under it: "Anything this app can see could be sent there." With a job: "Also when you're not looking." | Key box, if the app needs one. Its own tick: "May use my key. Use a read-only key if the service has one." |
| `notify` | Send you notifications | |
| `schedule` | Update by itself | |
| `clipboard.write` | Copy to your clipboard | |

- **Above the buttons,** when it can read something of yours and has any way out: one sentence in bold, such as "It can read your Gmail and send what it reads to api.example.com." It follows the ticks as you change them.
- **Buttons:** **Allow**, **Not now**. "Not now" opens the app with its own data only.
- **Switches:** everything starts off, and **Allow** saves what you ticked. All off is allowed. What gets shown again each time is in the table in 6.6.
- **Owner step (M2b):** "Share a copy of {Name} with everyone here?" **Share**, **Cancel**. The maker's own app stays private. Each person still sees this sheet for their own data.
- **After any update:** heading "{Name} changed". What changed in one line, **See the code**, the same rows as before with **Keep**, new rows marked "New" and off. Buttons **Use it**, **Not now**. In your own app "Not now" keeps the version you have. In a shared app it closes.
- **What it can reach** (after): same rows, editable, plus **Stop all access**.
- **States:** saving (buttons off); "Couldn't save that." **Try again**; waiting on the owner: "Waiting for {owner}."
- **No permissions:** no sheet at all. A **team app** has one first screen instead: "Everyone here sees what you enter." **Open**.
- **Phone:** bottom sheet, buttons full width.

### 11.6 In-chat card while an agent builds

- **Purpose:** see it take shape, open it, ask for a change.
- **Lives:** new message part `{type: "app", installationId, version}` (`core/src/types.ts:529`), `components/apps/AppCard.tsx`, rendered beside `ConnectCard` (`ChannelView.tsx:1424`). The message carries a text line so older clients show something.
- **Layout:** icon, name, "by {agent}". One status line. Buttons. No picture until Chat's C4.
- **Picture (after Chat C4):** as in 6.9. Never a live app in a chat, because two live apps on a page can talk to each other (6.2).

| State | Status line | Buttons |
|---|---|---|
| Building | "Writing", then "Checking" (text only) | **Stop** |
| Ready | "Version {n}" | **Open** the first time, later **Use it** and **Try it**, **Change it**, "…": **See the code**, **Remove** |
| Ready, and needs more than the app you have may ask for | "Version {n} can connect to things" | **Use it and bring my data**, **Try it**, **See what changed** |
| Failed | "It didn't work: {plain reason}" | **Ask to fix** |
| Older version in history | "Version {n}. Newer one below." | **Open** |
| Removed | "Removed." | |

- **Ask for a change:** **Change it** goes to the chat that built it, opens the app beside it (desktop), and puts an "{App name}" chip on the message box with "What should change?". If nobody here built it: "Which agent?" then the same. The new version posts a new card; the old card stays as it was. The card says "Version {n} is ready" with **Use it**, **Try it** (a live preview with made-up data) and **See what changed**.
- **Only agents on the app's list** can change it. Another agent asks first: "Let {agent} use {Name}?" **Look**, **Change what's saved**, **Edit the app**, **No**. What it asked for is marked.
- **Phone:** card full width. **Open** goes to the app page.

### 11.7 Versions and Go back

- **Lives:** **Versions** in the app's "…" menu. A dialog.
- **Layout:** newest first. "Version {n}", "{date} · {who}", one line of what changed. Current one has a check.
- **Row actions:** **Go back to this**, **See what changed**, **See the code**.
- **Confirm:** "Go back to version {n}?" **Go back**, **Cancel**. If that version can't read your data: "Use your data from Jan 3? Today's is kept as a copy."
- **States:** one version: "This is the first version."; loading; "Couldn't go back." **Try again**.
- **Market apps:** only versions this hub installed. "Stay on this version" stops the reminders for it.
- **Phone:** full page list. Code view read only.

### 11.8 Share

- **Lives:** **Share** on the app bar. Dialog "Share {name}".
- **Rows:**

| Row | Who sees it | Milestone |
|---|---|---|
| **Just me** (check) | always | M1 |
| **Everyone here** | owner; others see "Ask an owner" | M2b |
| **Save as a file** | maker or owner | M1 |
| **Make a link** | hidden until the Market service exists | M4 |
| **Publish to the Bubble Market** | same | M4 |

- One line at the bottom: "Saved data stays here. Check what's written in the app."
- **Before anyone else gets it, workspace included:** the app opens empty beside the list of names, emails, amounts and paths found in it. **Looks right**, **Ask to fix**. First, "Checking…" for secrets. If found: "Something secret is in here: {file}, line {n}." **Ask to fix**, **Back**. No override for keys and passwords. Everything else is only listed.
- **Link** and **Publish** say "Continue on the web": the app is saved as a file, and our page opens in your browser. Copying, switching off and following a review all happen there.
- **Remix** is in the "…" menu. It makes your own copy with a new id and empty data, then opens a chat: "What should change?"
- **Phone:** sheet. "Save as a file" uses the system share sheet.

### 11.9 Add from a file or link

- **Lives:** Market "Make or bring your own" → **Add an app from a file**. Also drop a file on Your apps, or paste a link there. `components/apps/AppAdd.tsx`, modelled on `ModsView.tsx:202` (`Look`) and `SharedAgentView.tsx:28`.
- **Step 1:** **Choose a file**, or a box "Paste a link".
- **Step 2:** "Add {name}?" · "Made by {publisher}. Nobody has checked it." · **What it can reach** rows · **See the code**. Buttons **Cancel**, **Add**.
- **Same name already here:** it's always added as a separate app, with its own data and no access. A file never updates an app, whoever signed it. Updates come only from the Market, for the exact listing you installed. **Copy my data from {name}** is offered for your own apps of the same class (6.6), and only the person can press it.

| Error | Text |
|---|---|
| Wrong format | "That isn't a Bubble app." |
| Too big | "Too big. Apps are up to 10 MB." |
| Newer format | "This needs a newer Bubble." |
| Signed file changed | "This file was changed after it was signed." |
| Revoked | "Bubble stopped this app for safety." (no Add) |

- **Phone:** web and Android: same. iPhone: see 11.14.

### 11.10 Publish flow and publisher page (M4)

- **In the app:** **Publish to the Bubble Market** checks the app, saves the file and opens our page. Nothing to fill in here.
- **On the web:** drop the file, sign in (the only place an account appears), pick a publisher name, add pictures (1 to 4), a category and anything the file doesn't say, check the summary, **Send for review**.
- **Your listings** (website, signed in): name, version, reports count, and "In review", "Live", "Needs changes: {reason}" or "Taken down". Buttons **New version**, **Edit**, **Take down**. An email goes out when something changes.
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
| Share a link | `/link/` | Sign in, drop a file, **Make a link**, **Copy link**, **Turn off** |
| Publish | `/publish/` | Sign in, drop a file, fill in the rest, **Send for review** (11.10) |
| Your listings | `/publish/mine/` | As in 11.10 |
| Report | `/market/report/?item=<id>` | Reason, details, optional email, **Send report**. No account. |

- **Add to your Bubble:** first time: "Your Bubble's address" box, "Remember on this browser". Buttons **Add to your Bubble**, **Open the Bubble app**. It sends only the listing id to `…/#/marketplace/get/<id>`. An address like that can't reach into a hub by itself: it only opens a page you then act on. The hub fetches the item from its own signed catalogue and always asks before adding. Never pass a download address.
- **No Bubble yet:** "Get Bubble" → `/download/`.
- **States:** not found: "This isn't in the Market."; taken down: "Taken down for safety."
- **Phone:** one column. The site must work on a phone.
- **Site changes:** JavaScript rule in `site/README.md` changes; privacy page covers local storage, publisher accounts and reports. Still no cookies for visitors and no third-party requests.
- **No prices or ads** until M5 and M6.

### 11.12 Write confirmation

- **Purpose:** nothing leaves in your name without you seeing it.
- **Lives:** `components/apps/AppConfirm.tsx`. Bubble draws it over the frame. The app cannot see or press it.
- **Layout:** "{App} wants to {send an email}". "Gmail · you@…". Every argument as a label and value, full length, scrollable. All recipients shown.
- **Buttons:** the verb (**Send**, **Post**, **Delete**, else **Do it**), **Don't**. Checkbox "Always for this", for that one action, and only if Bubble has checked it. Never shown for deleting, paying or anything Bubble isn't sure about.
- **Queue:** one at a time, "1 of 3".
- **Asked by an agent:** the card goes to **your** Needs you only. A shared chat shows "Waiting for {name}". **Background jobs** can't ask at all.

- **States:** "Sending…"; "Didn't send: {reason}" **Try again**; offline: verb button off; no answer in 10 minutes: "This ran out. Ask the app again."; uncertain: "This may have been sent. Check {service} first." **Open {service}**, **It did**, **Send again**. The answer goes to `POST /api/outward/:id/answer` (Chat) with `arrived` or `again`; "Send again" goes back to waiting, with a fresh look at what will be sent. Without an answer it stays in Needs you.
- **Phone:** bottom sheet. Same content.

### 11.13 Stopped, crashed, signed out

One component, in the body of the app page or panel. The bar stays.

| State | Headline | Line | Buttons |
|---|---|---|---|
| Revoked | "Bubble stopped this app" | "Your data is kept." | **Why**, **Download my data**, **Remove** |
| Turned off by owner | "Turned off" | "{owner} turned this off." | **Your apps** |
| Froze Bubble last time | "{Name} froze Bubble last time" | | **Open anyway**, **Ask {agent} to fix it**, **Go back a version** |
| Access not available here | "Open this on your computer to use {Gmail}" | This device hasn't passed the access test yet | |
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
- **Your apps** is also the index Apple asks for: every app on this phone. Ones listed in the Market have a universal link on our domain (**Copy link**). Private ones have none: opened on a phone without Bubble, such a link would tell our site about a private app. Ask Apple if that's enough (Q6).
- List: icon, name, maker, age rating. Same row states as 11.3. Row menu: **Open**, **Copy link**, **Report**, **Block maker**, **Remove**. Empty: "No apps yet." **Ask an agent to make one**.
- **Blocked makers:** a plain list with **Unblock**. A blocked maker's apps do not show or run.
- **Age:** each app carries a rating. Above the person's declared age range: "Not available for your age." If the age is unknown, show only apps rated for everyone.
- **Consent:** 11.5 appears for each app, for each person, before that app gets any data.
- **Runner** (`AppRunnerView.swift`, pushed page): native bar with Back, name, "…" (**Reload**, **What it can reach**, **Change it**, **Share**, **Report**, **Block maker**, **Remove**). Web view below. Permission sheet and write confirmation are native.
- **No native features through the bridge** without Apple's permission. The clipboard row reads "Not on iPhone" and the call returns an error. Notifications come from Bubble itself, not from the app (confirm with Apple).
- **Files:** opening a `.bubbleapp` goes to a native "Add {name}?" page, same words as 11.9. M3 at the earliest; Apple review first.
- States as 11.13. Offline: "Can't reach Bubble." **Try again**.

**Android**

- Gets the web phone layout (11.1 to 11.13).
- Back must leave the app page, not walk the app's own history.
- The bridge change (S6, section 13) ships before apps reach Android.

### 11.15 Widget and App Shortcut (M3)

Two different things:

| | Who builds it | What it shows |
|---|---|---|
| **"Open an app"** widget and shortcut | Chat (C7, `Shortcuts.swift`) | Name and icon. A tap opens the app |
| **An app's own number, list or progress** | Market (M3), inside Chat's custom widget | The last value from `app_widgets` |

What Market gives Chat: `GET /api/apps` with id, name and icon, and the app page behind `wisp://app/<install id>` (Chat's format). What Market needs from Chat: the widget snapshot also lists `app_widgets` rows, as a new source beside agent widgets, because agent widgets must name an agent (`apps/hub/src/widgets.ts`). Values come from `logic.js` only, in the five shapes Chat uses. Chat's refresh limits apply per app.

Opening from a widget or shortcut uses the app's own sign-in, never the widget token.

## 12. Milestones

Sizes are relative: S, M, L. Each milestone ships behind a switch that is **off by default**, because merging to `main` reaches cloud servers within about a day. Every new screen is designed in Claude Design and approved by Yug before it's built.

### M0. Proof and decisions (M)

A security job across five shells, not a quick check. Each shell gets its own pass or fail. Settle what only Yug can settle alongside it.

**Done when**
- [ ] The hostile pages from 6.3 are in the repo as an automatic test. They pass in Chromium, WebKit and Firefox, in the packaged desktop app on Mac and Windows, in an iPhone web view and in an Android web view: **0 requests and 0 packets** reach the test server.
- [ ] The same test **fails** when the `frame-src` rule or the script line is removed, so neither can quietly disappear.
- [ ] Two apps at once can't happen: page, panel, preview, reloads and quick switching never leave two frames alive. No message passes between separate windows.
- [ ] DNS lookups (`dns-prefetch`, `preconnect`) are measured with a name server we control. The result is written into 6.8, good or bad.
- [ ] Picking, pasting and dragging a file, and camera capture, are tried on each shell. The permission screen says only what is true there.
- [ ] Scripts, fonts, images and styles load in the frame on a hub reached by IP, by `localhost`, through Tailscale and through a Cloudflare tunnel.
- [ ] An endless loop and a memory hog: on desktop Bubble keeps answering; elsewhere the "froze last time" guard works after a reload.
- [ ] Back works after an app has moved around inside its own frame.
- [ ] iPhone: one of the two ways to load app files (custom scheme, or the ticket address) is chosen on test results, and the page policy is shown to hold in it.
- [ ] Two sample apps (a to-do list and a stock dashboard with fake prices) run in the prototype.
- [ ] Yug has answered Q1. (Q2 and Q3: yes, 2027-01-01.)

**A shell that fails the basic test** runs no apps until it passes, or gets one of the other designs in 6.2. One that fails only the access test runs closed apps. If desktop or web fails for good, stop and rethink the frame.

### G. Shared groundwork (with Chat and Code)

Small pieces more than one plan needs. Each is built once, by whoever gets there first, and has one owner for its rules.

| Piece | Rules owned by | Needed for |
|---|---|---|
| Rollout switches | Chat C0 | M1 |
| Run passes, `trigger` and person on every run, outside mark on notes and messages | Chat C1 | M1 |
| `outward_actions`: states, executor, "uncertain" | Chat C1 | M2a |
| `connector_accounts`, written in one step with a finished sign-in | Market and Chat together | Chat C1, M2a |
| Action gate and checked list | Chat C1 makes both, by the rules in 7.3. Market adds to the list | M2a |
| `usage_ledger` and `budget.ts` | Chat C1 | M2a |
| "Which app wrote this" beside a person's messages and notes | Market | M2a |
| S0: our domain, report route, index page | Market | M3, M4 |

Chat switches C1 and C2 on together, under the name `work`. **M1 doesn't wait for that.** It needs three things, all working with `work` off: the run-pass module, a computer that can carry passes, and **every** way a run starts writing down who it's for and what started it (`person_id`, `trigger`; Chat's `createRun`). Miss one of those ways and agents simply can't reach apps from it. M2a and later need `work` on.

### M1. Your apps (L)

Build, open, change, go back, save as a file. Web, desktop and Android. **Private, closed apps only** (6.6), with no `logic.js`: a screen and its own saved data. Installed mods show in the list and run as they do today. Security requirements S1 to S9 ship here. **Needs from the groundwork:** switches, run passes, outside mark. If Market is ready first, it builds the shared run-pass module; agents don't touch apps without it.

**Done when**
- [ ] From a fresh Bubble, *"make me a habit tracker"* gives a working app in the chat with no approval card, using Claude Code and using Codex. 9 of 10 tries work without a fix. Real models, a throwaway Bubble.
- [ ] *"Make it darker"* makes version 2, which can't read anything saved until **Use it** is pressed. **Go back** returns version 1, with the data intact.
- [ ] An agent adds a row with `app_data_put` and the open app shows it within 2 seconds.
- [ ] A file saved on one Bubble opens on another, empty. A search of the file finds no name, path, key or data from the first.
- [ ] Another member, a guest and another person's agent can't list, open, read or change a private app or its data. Every row of the "private app" column in 6.7 that exists in M1 has a test on every route. M2a and M2b add theirs.
- [ ] Agents and who they work for: two jobs at once for two people, naming the other job, no pass, an ended pass, the agent's long-lived token, a watch or schedule that carries the person's name but that they didn't start, and a person who was just removed. Each gets nothing personal.
- [ ] An agent that isn't on an app's list learns its name and nothing else, and a request to build one app opens no other.
- [ ] `app_save` pointed at a home folder, a link, a parent folder, or a folder holding `.env` reads and sends nothing outside the rules.
- [ ] Every new version gets a copy of the person's data first. Within the three copies and 30 days, going back, forward and back again loses nothing. Stopping Bubble at each step of "Use it" leaves the old version and data whole.
- [ ] Two screens, or a screen and an agent, changing the same saved row at once: one wins, the other is told.
- [ ] A new Bubble page inside an old desktop app, an old Android app and an old cached page loads no app.
- [ ] With example holdings put in the app's own text, the share screen points at them. An app whose built-in examples match saved data can still be shared.
- [ ] An app's address opened as a page of its own, in every kind of window and by deep link, gets no native answers and no sign-in.
- [ ] Two apps with the same package id never see each other's data.
- [ ] Zip bombs, `..` paths, links and oversized files are refused before anything is written.
- [ ] Removing an app stops it at once. Restoring it within 30 days brings the data back.
- [ ] Installed mods show in Your apps as "Old tool" and run exactly as before, for people and for agents, with every Market switch on, with all of them off, and with Chat's `work` on.
- [ ] A desktop or Android app too old for S3 to S6 gets "Update Bubble to use apps", not the app.
- [ ] Six of ten testers, including at least three who don't code, make an app they come back to within a week.

### M2a. Apps that use your things (L)

Permissions, connectors, notes, internet, asking an agent, small jobs. Still private apps only. **Needs the rest of the groundwork,** and Chat's runs without tools. No second gate gets built here.

**Done when**
- [ ] The stock dashboard shows live prices through the hub with the person's own key while it's open. With a service on the checked list it also refreshes every 15 minutes with no AI model. With any other service, no request with the key leaves while nobody is looking. The key never appears in the app, the logs or an export.
- [ ] New code with the same permissions: saved data, jobs and access are all out of its reach until the person presses **Use it**.
- [ ] Signing in to another account between the check and the call: the call is dropped.
- [ ] An agent at Look calls a tool that tries to save, or to return more than Look may read: stopped.
- [ ] A note given to an app names no note outside the folder.
- [ ] A package of one class can't be installed over an app of another class. "Use it and bring my data" copies only the presser's data, once, and an agent can't do it.
- [ ] Signing in, then cancelling, failing, or switching account at each step: an app never uses an account under the wrong person's name.
- [ ] An update that changes the data's shape: a failed move leaves that person's data as it was, and a job waits until the person has opened the app.
- [ ] An agent asks for a change, its job ends, and a yes 5 minutes later still sends exactly once.
- [ ] An app reads Gmail only after you allowed it, and only the Gmail **you** signed in to. If an owner signs in again with another account, the app's access is off.
- [ ] An app can't change an agent's personality, skills, taught tasks or startup notes, even for a workspace owner.
- [ ] Text an app posts in a chat, writes in a note or returns to an agent carries the outside mark in every later run, through a summary too.
- [ ] An action Bubble hasn't checked never runs in a background job.
- [ ] Bubble is stopped between sending and writing it down: the change shows as uncertain and isn't sent again.
- [ ] Creating a Notion page shows exactly where it goes and the full text, drawn by Bubble. Nothing is written if the person walks away. (Email uses the same path once Bubble can ask Gmail for sending.)
- [ ] Every row of the connector tables in 7.3 has a test. Above all: nobody else's account works, and commands are always refused.
- [ ] An app asks an agent that has Gmail: *"What's my newest mail?"* The agent can't look, and the run shows no tool calls.
- [ ] An approval for Sam's mail can't be seen or answered by anyone else, the workspace owner included. Two clicks send once.
- [ ] Notes outside the chosen folder don't show in results, snippets or counts.
- [ ] The key is gone from redirects, from a page that echoes it, and from logs.
- [ ] Filling the line with one person's jobs doesn't slow another person's app by more than one job.
- [ ] A fetch to a private address, a listed name that points at a private address, and a redirect off the list are all refused.
- [ ] A new version that asks for more keeps the old one running until the person answers. An agent's new version of an app **with** access waits for the person.
- [ ] A slow or looping `logic.js` doesn't delay a chat message: under 100 ms added at the 95th percentile.

- [ ] "What it can reach" shows each use and turns it off at once.
- [ ] Take away an app's Gmail, then put back yesterday's backup: no app has any access and no job runs until that person presses **Start again**, and then only theirs.
- [ ] "Pause all agents" (Chat C1) stops app jobs and questions to agents. Starting again runs each job once at its next time, not once per missed time.
- [ ] A separate security review finds nothing serious open.

### M2b. Sharing with your workspace (M)

Separate from M2a because mixing people is where privacy mistakes happen.

**Done when**
- [ ] A shared copy starts empty: no history, data, suggestions, agents or access from the private one, and the private one doesn't change when the shared one does.
- [ ] Two people use one shared **personal** app with their own Gmail. Each sees only their own, in every screen, tool and job. They take up a new version at different times, and neither affects the other. Every row of the "shared app" column in 6.7 has a test.
- [ ] A team app can't get notes, connectors, keys or chats, by any version or call.
- [ ] A manager puts new code in place: for everyone else it stays closed, and reads nothing of theirs, until they press **Use it**.
- [ ] Restoring the copy made before the update brings the old Bubble back whole.

### M3. Phones, widgets, shortcuts (M)

Apple needs a way to report, an index and links on an address we own. So M3 starts with **S0, the first small slice of the Market service**: our domain, one report route that reaches a person, and a public index page for the apps we ship. Blocking and age limits are on the hub. Needs Chat C7.

**Done when**
- [ ] The M1 and M2a sample apps work on a real iPhone and a real Android phone, on the phone's own network, with no crash in a 30-minute session.
- [ ] The hostile page passes on those same devices.
- [ ] Report, block a maker, age rating and consent work on iPhone.
- [ ] A widget shows an app's number, only the person's own in a shared app, and a tap opens the app. "Open Stocks" works as a shortcut.
- [ ] Apple's written answer to Q6 is in hand, or a review passed with apps switched on.

### M4. The public Market, free (L)

The rest of the service, the website, publishing, checks, links, signed catalogue. Skills are text only. Starts with about 40 things made or checked by us: 10 apps, 15 skills, 10 connectors, 5 agents or teams.

**Done when**
- [ ] A maker with no help from us publishes an app and gets an answer within 3 days.
- [ ] **Add to your Bubble** works from a computer and a phone to a self-hosted Bubble, and always asks there first.
- [ ] A network recording of a hub searching, browsing and adding a free app shows no search words, no account and no hub id leaving.
- [ ] A changed package, an older catalogue, an expired catalogue and a wrong key are all refused.
- [ ] A test app marked as harmful stops on a connected hub within 6 hours of the mark. Every door in the table in 8.2 has a test, for apps and skills. Its data can still be downloaded.
- [ ] We practised replacing the online key, and restoring the service from backup.
- [ ] 20 planted bad items (10 apps, 10 skills): **all** the ones that could do harm are stopped before listing. Any miss is fixed and the test repeated.
- [ ] Updates wait their 3 days; skill updates show the difference and wait for a yes.
- [ ] Terms, privacy, copyright contact and the takedown process are live and read by a lawyer.
- [ ] Teams and agents shared publicly are scrubbed, and the scrubber's tests cover teams.

### M5. Paid apps (M)

**Start only if** M4 has at least 50 outside makers or 10 who ask to charge, a tax adviser has answered Q5, and a company exists (Q4).

**Done when**
- [ ] A real purchase, refund and dispute run end to end, with the right amounts at the maker, Stripe and Bubble.
- [ ] A bought app installs on a self-hosted Bubble, updates, and opens offline. Its internet and connector access follow the 7-day rule in 8.2.
- [ ] Each payment message is handled once, even if it arrives twice.
- [ ] Nothing about price or buying shows on iPhone.
- [ ] Bubble's cost per sale is lower than its cut in the real statement, not just in the table.

### M6. Boosts (S)

**Start only if** there are about 200 good listings and 10,000 visits a month.

**Done when** a boost is always labelled with who paid, never beats the limit in 9.3, never shows on iPhone, and a hub shows it without telling anyone.

### M7a. Public app pages (M)

**Start only if** at least 30 people ask for it by name. **Done when** a closed app that passes the check runs unchanged on a public page, a monthly cap stops spending at the cap, and the bill matches the provider's within 2%.

### M7b. Apps that run while your Bubble is off (not planned)

Needs its own design and security review first (9.4).

### Order across the three plans

```mermaid
flowchart LR
  C0[Chat C0: switches] --> M1
  RP[Shared: run passes, outside mark] --> M1
  RP --> C1[Chat C1 and C2: gate, ledger, outward actions]
  CA[connector_accounts] --> C1
  C1 --> M2a
  M0 --> M1 --> M2a --> M2b
  Domain[A web address we own] --> S0[S0: report route, index page]
  M2b --> M3
  S0 --> M3
  M2b --> M4
  S0 --> M4
  M4 --> M5
  M4 --> M6
  M4 --> M7a
  C7[Chat C7: widgets, notifications] --> M3
  M1 --> Code5[Code: Bubble app projects]
```

M4 needs M2b and S0, not the phone apps. If the phones are slow, the website can open first. Chat's C7 lists "Open an app" among its shortcuts; it stays hidden until iPhone can open apps (`appsPhone`, M3).

**Before M1 is switched on for anyone,** the release it ships in must have passed the open checks from the project's history audit that touch this: updating an installed app, permissions after an update, and work inside an agent's computer. Market builds on all three. Some of that audit looked at older test builds, so the first step is to list which of its points still apply to the release we start from.

### Trying it with people

Ten testers at mixed skill levels, then more. Each gets a job, not instructions.

| When | Job | We watch |
|---|---|---|
| M1 | "Make something you'd use tomorrow" | Where they get stuck, and whether they open it on day 3 and day 7 |
| M2a | "Connect it to something of yours" | Can they say, in their own words, what they just allowed? 8 of 10 should |
| M4 | "Find something useful and add it"; for two of them, "publish yours" | Time to the first useful thing; do they notice "Not checked"? |

## 13. Files this touches

Server files first, then each client. New names are suggestions.

### Server and shared

Everything ships behind a flag that is off, because merging to `main` reaches cloud servers within a day. Use the rollout switch the Chat plan adds in C0 (`packages/core/src/rollout.ts`), one key per milestone: `apps` (M1), `appAccess` (M2a), `appsShared` (M2b), `appsPhone` (M3), `market` (M4). `appAccess` needs `apps`, `appsShared` needs `appAccess`, `appsPhone` and `market` each need `appsShared` but not each other. `apps` needs run passes to be present. The rest need Chat's `work`. The **hub** checks it on every app route and job, not just the screen. `packages/core/src/features.ts` stays for things people add themselves.

| Milestone | File | Change |
|---|---|---|
| M0 | `apps/hub/src/app-frame.ts` (new) | Ticket route and headers, behind a flag |
| M0 | `apps/hub/src/app.ts:146-149` | Add the `frame-src` rule exactly as in 7.2 |
| M0 | `apps/hub/test/app-frame.test.ts` (new), plus the hostile page as a browser test | The checks in 6.3, and that each fence failing makes the test fail |
| M1 | `packages/core/src/apps.ts` (new), `index.ts`, `rollout.ts` (Chat C0) | Manifest schema, limits, switch |
| M1 | `apps/hub/src/db.ts` | `apps`, `app_versions`, `app_activations`, `app_files`, `app_people`, `app_agents`, `app_data`, `app_data_before`, `app_asks`, `app_calls`, `market_items` |
| M1 | `apps/hub/src/app-auth.ts` (new), `run-pass.ts` (shared with Chat and Code) | `appCaller` and `mayApp`, used by every app route; the app operations in the pass |
| M1 | `apps/node/src/` (the file reader agents' computers use), `packages/mcp/src/app-tools.ts` | Reading `apps/<name>/` safely |
| M1 | `apps/hub/src/app-preview.ts` (new) | Live previews. Pictures come after Chat C4 |
| M2b | `packages/core/src/agent-share.ts`, `apps/hub/src/agent-share.ts` | `bubble-agent/2`, which can carry apps |
| M1 | `packages/core/src/protocol.ts` | The `app_data` change event |
| M1 | `apps/hub/src/apps.ts`, `app-package.ts`, `api-apps.ts` (new) | Store, blobs, zip in and out (new zip dependency; guard paths and zip bombs), routes |
| M1 | `apps/hub/src/api.ts` | Register routes |
| M1 | `apps/hub/src/store.ts:306`, `api-settings.ts:315` | Delete a removed member's app rows |
| M1 | `apps/hub/src/guide.ts`, `packages/mcp/src/app-tools.ts` (new), `server.ts`, `packages/sdk/src/index.ts` | Agent tools and guide |
| M1 | `apps/web/src/apps/` (new), `router.ts`, `App.tsx`, `views/MarketplaceView.tsx` | Frame, bridge, list, history, code view |
| M0 | `apps/desktop/src/page-permissions.cjs`, `main.cjs`, `trust.cjs` | S3, S4, S9: no permissions in app frames, no frame navigation, a list of trusted pages. S5 follows in M1 |
| M2a | `apps/hub/src/db.ts` | `app_grants`, `app_keys`, `app_results`, `app_schedules`, `connector_accounts`; `app_id` and `version_id` on `outward_actions` |
| M2a | `apps/hub/src/app-call.ts`, `app-net.ts` (new) | Permissions, connector calls, safe fetch |
| M2a | `apps/hub/src/action-gate.ts` (Chat C1 makes it) | Add the checked list and the "how sure are we" answer apps need |
| M2a | `apps/hub/src/app-logic.ts`, `app-logic-worker.mjs` (new), `mods.ts` | Worker runtime; mods run there too |
| M2a | `apps/hub/src/mcp-watch.ts` | Export the name tests to the shared gate |
| M2a | `apps/hub/src/connector-auth.ts` | Export a pinned-address public fetch |
| M2a | `apps/hub/src/connector-auth.ts`, `app-signin.ts`, `connectors.ts` | Write `connector_accounts` in the same step as a finished sign-in or saved key |
| M2a | `apps/hub/src/outward.ts` (Chat C1) | The executor accepts app requests |
| M2a | `apps/hub/src/memory.ts`, `hub.ts` | The list of notes no app may change; the smaller note answer for apps; "which app wrote this" beside messages and notes |
| M2a | `packages/core/src/types.ts`, `protocol.ts`, `apps/ios/Wisp`, `apps/web/src` | Show "Stocks, for Sam" |
| M2a | `apps/hub/src/mcp-watch.ts` | A way to open a connection from the fixed copy |
| M1 | `apps/hub/src/app-asks.ts` (new) | Private questions about an app, and the one-line notice for shared chats |
| M1 | `apps/hub/src/api-apps.ts`, `mod-build.ts`, `guide.ts` | List mods beside apps. From M2a, point agents to apps for new ones |
| M3 | `apps/ios/Wisp/AppWebView.swift` (new) | Locked `WKWebView`, following `BubbleVoice.swift:128` |
| M3 | `apps/hub/src/db.ts`, `widget-snapshot.ts` | `app_widgets` and `app_blocks`; the snapshot lists app values |
| M3 | `services/market/` (new), `site/` | First slice: report route, index page, our domain |
| M4 | `services/market/` (D1, R2) | Catalogue, publishing, links, reviews |
| M4 | `apps/hub/src/market.ts`, `market-trust.ts`, `api-market.ts` (new), `db.ts` (`market_state`, `market_uses`) | Signed snapshot, local search, updates, revocations |
| M4 | `packages/core/src/team-flow.ts`, `skills.ts`, `apps/hub/src/skill-store.ts` | Versioned team format, scrubbed; text skills pinned to a commit and scanned |
| M5 | `services/market/` | Stripe onboarding, direct-charge checkout, webhooks, signed receipts |
| M5 | `apps/hub/src/market-link.ts` (new), `db.ts` (`market_links`), `apps/web/src/views/AppsView.tsx` | Linking a Bubble, fetching receipts and bought apps, showing whose purchase is in use |
| M6 | `services/market/`, `site/` | Boosts |
| M7a | `services/` (new) | Public app pages |

M0 proof · M1 Your apps · M2a uses your things · M2b sharing · M3 phones and widgets · M4 public Market.

### Web (`apps/web`)

| File | Change | M |
|---|---|---|
| `src/router.ts` | `apps` route, `/c/<id>/app/<id>`, `marketplace/get/<id>`, `connector/<key>` alias; popup size and key; guest redirect | M1 (get: M4) |
| `src/App.tsx` | `viewFor` and preload entries; `AppsView`, `AppView`; tab group | M1 |
| `src/views/AppPages.tsx` | Rename to `ConnectorPage.tsx` | M1 |
| `src/views/AppsView.tsx`, `AppView.tsx` (new) | 11.3 and 11.4 | M1 |
| `src/components/apps/` (new) | `AppFrame`, `AppBar`, `AppCard`, `AppVersions`, `AppShare`, `AppAdd`, `bridge.ts` | M1 |
| `src/components/apps/` | `AppAccessSheet`, `AppConfirm`, `AppStopped` | M2a |
| `src/views/ChannelView.tsx` | App card part; app panel in `RightPane` | M1 |
| `src/components/Places.tsx`, `ExploreMenu.tsx`, `PhoneTabs.tsx`, `searchIndex.ts`, `CommandPalette.tsx` | Tabs, words, app results | M1 |
| `src/components/Rail.tsx`, `SideList.tsx`, `src/sidebarLayout.ts` | App pins; frames ignore the pointer while dragging | M1 |
| `src/views/MarketplaceView.tsx`, `components/ConnectParts.tsx` | Words; skill "Add" bug; "Add an app from a file" | M1 |
| `src/views/ModsView.tsx`, `community.ts` | Reached from Your apps; the "Community mods" tab goes | M1 |
| `src/views/MarketplaceView.tsx` | Apps chip, listing page, report | M4 |
| `src/save.ts`, `clipboard.ts`, `push-android.ts` | Speak both the new Android bridge (S6) and the current one | M1 |
| `public/sw.js` | Add a test that app files are never cached (S7) | M1 |

### Security requirements (all platforms)

Reasons tied to today's code are in private notes until fixed. The requirements, the tests and the pass marks live in the repo with the code.

| Id | Requirement | Files | M |
|---|---|---|---|
| S1 | Bubble's own page may frame only `/api/app-frame/` and `blob:` documents, never all of its own address. The PDF preview still works. | `apps/hub/src/app.ts` | M0 |
| S2 | App files are served by one new route with the headers below. The app has no origin and never holds a sign-in. | new hub route | M0 |
| S3 | Desktop: only Bubble's own top page is ever granted a permission. An app frame gets none. | `apps/desktop/src/page-permissions.cjs` | M0 |
| S4 | Desktop: a frame inside Bubble may go only to app files, `blob:`, `about:blank` or the built-in PDF viewer, in every window. | `apps/desktop/src/main.cjs` | M0 |
| S5 | Desktop: every native call checks it came from Bubble's own top page. | `apps/desktop/src/main.cjs` | M1 |
| S6 | Android: the native bridge answers only Bubble's own page. A frame cannot open the system browser or get the microphone. | `apps/android/.../MainActivity.kt` | M0 proof, M1 ship |
| S7 | App files are never cached by the service worker, and tickets never reach logs. | `apps/web/public/sw.js`, `apps/hub/src/app.ts` | M1 |
| S9 | `/api/app-frame/` is never opened as a page of its own, and no native call is answered for it. Native code trusts a list of Bubble's own pages in the top frame, not an address prefix. All windows, deep links included. | `apps/desktop/src/trust.cjs`, `main.cjs`, window files; `MainActivity.kt`; iPhone link handling | M0 |
| S8 | No frame loads until the shell has answered with its app-frame version and the page's self-check has passed (6.2). | hub | M1 |

The exact response headers are in 7.2, and only there.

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
| `WidgetShared/WidgetLinks.swift`, `WidgetModels.swift`, `Wisp/WispApp.swift:21` | App values in the custom widget; the app page behind Chat's `wisp://app/<install id>` link | M3 |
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
| `.github/workflows/` (new) | Deploy the site. It never holds a signing key: only the Market service signs, for catalogues and revocations alike | M4 |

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
| R13 | People share something private that an agent wrote into an app | High | Medium | Agents keep your information in saved data, a check compares the two, and you see the app empty before it goes. Not perfect, and we say so |
| R14 | Chat's run passes or gate slip, and Market with them | Medium | High | The run-pass module may be built by whichever plan gets there first. M1 is useful alone. Don't build a second gate to save time |
| R16 | Our Market service is down for over a week, and Market apps everywhere lose access | Low | High | The signed list is kept with a second host too; an owner can switch the rule off; apps people made themselves are never affected |
| R15 | Our checked list of actions is too short, so apps ask too often | High | Medium | Start with the connectors people use most; add the next from what people ask for |

## 15. Open questions for Yug

| # | Question | Recommendation | Needed by |
|---|---|---|---|
| Q1 | **Which web address?** Bubble has none of its own yet. Market links, universal links, the signed catalogue and "Add to your Bubble" all need one | Buy one now and keep every Bubble service under it | M0 (used from M3) |
| Q2 | **May "Apps" become "Connectors" for Gmail and the like?** Today the screen calls those "Apps". Two meanings would confuse everyone | **Answered 2027-01-01: yes.** Table in 3.3 | Done |
| Q3 | **What is the place called?** | **Answered 2027-01-01: as recommended.** **Market**, third in the Chat / Code / Market switch, with two tabs: "Your apps" and "Browse". On iPhone it says **Apps**, so it doesn't look like a store to Apple. The full name stays "Bubble Market" | Done |
| Q4 | **Is there a company** to sign with Stripe, makers and Apple? | Needed before M5. Ideally before M4, so the terms have a party | M4 |
| Q5 | **Who pays sales tax and VAT** when the maker is the seller? | Ask an adviser. Start US-only if it's messy | M5 |
| Q6 | **What does Apple say** about private apps in the index, remembered consent, and connectors and skills in the iPhone app? | Ask App Review in writing during M2a | M3 |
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
- **decision D12: an agent's new version always waits for your "Use it". Shared apps change only on a manager's yes.** *Why:* otherwise a tricked agent could rewrite an app you already trusted. Raised by the builder who read the server code.
- **decision D13: a change through a connector asks each time.** "Always" is per action, offered only for actions Bubble has checked, never for deleting or money, and cleared whenever the code changes. *Why:* "always post" shouldn't also mean "always delete".
- **decision D14: a person looks at everything public.** *Why:* scanners have been beaten again and again on other registries. At our size a person is affordable, and it's a reason to trust us.
- **decision D15: 10%, maker is the seller, maker pays card fees.** *Why:* at 5% on a $5 app with Bubble paying the fees, Bubble loses money on every sale.
- **decision D16: iPhone runs your apps and shows no store.** *Why:* the cautious reading of 3.2.2(i), and what Yug's notes already say. Apple's rule is softer than the notes say, so this can loosen after Apple answers.
- **decision D17: no copy protection.** *Why:* the code sits on the buyer's own server. Pretending otherwise would be dishonest and annoying.
- **decision D18: links are encrypted, and making one needs a Market account.** *Why:* people will share half-private things by link. An account gives us someone to switch off. *Cost:* we can't scan them, so we say "Nobody has checked this".
- **decision D19: no promise that an app "can't go online" until M0 measures DNS.** *Why:* we only say what we tested. The screens say what an app **may** reach.
- **decision D20: whoever runs the server can read what's on it.** App data isn't hidden from them, and the screens never claim it is.
- **decision D21: app icons come from Bubble's line-icon set.** A listed app may use its own picture after a person has seen it. *Why:* no fake Gmail icons, and it fits the look.

- **decision D22: every app is its own party.** Its rights are the smallest of: what it asks for, what you allowed, what the caller may do. *Why:* the review found that each shortcut (through an agent, a shared connector, a job, an update) was the same mistake. One rule closes them together.
- **decision D23: an agent that answers an app has no tools.** To get something done, the app fills your message box and you press send. *Why:* an agent with your mail and computer would be a way around every permission. *Turned down for now:* limiting the agent's tools to the app's own rights. Right in theory, hard to get right across a dozen harnesses.
- **decision D24: one live app per page, always.** *Why:* we measured two apps on one page passing messages. *Cost:* no wall of live apps side by side. A later version could give each its own process on desktop.
- **decision D25: background jobs fetch. They don't post, write notes, ask agents, or change things through your accounts.** *Why:* acting by itself is what agents are for, and Chat owns the controls. *Limit:* a website may react to a plain request, so the sheet says when an app works while you're away.
- **decision D26: one shared version per app in a workspace.** A person who hasn't pressed **Use it** can't open the new one yet, and doesn't get an older copy. A permission they don't tick is simply off. *Why:* two versions writing one set of data breaks both.
- **decision D27: files always arrive as a new app.** *Why:* a file that says "I'm Stocks" shouldn't inherit what you gave Stocks.
- **decision D28: no command connectors in apps, no exceptions.** They stay with agents. *Why:* they can reach files and accounts there, whether or not Bubble holds a password for them.
- **decision D29: M7b isn't planned yet.** *Why:* running someone's private app without their hub means holding their keys. That deserves its own design.

- **decision D30: apps use only accounts you signed in to yourself.** Not ones lent to you. *Why:* "whose mail is this?" must always have the answer "yours". *Cost:* a team can't yet build one app on one shared service account. That's a later step, with its own label.
- **decision D31: three classes, closed, personal and team, fixed for life.** *Why:* an app that held your mail last month and serves the workspace this month would show your mail to colleagues, with no internet needed.
- **decision D32: what comes out of an app is always outside text.** *Why:* even your own app may be repeating a stranger. Simple beats clever here.
- **decision D33: nothing updates by itself, and "Use it" covers one exact version, its access and your saved data,** for each person, whoever made the app. *Why:* saved data can be as private as the mail it came from, and new code can misuse an old yes. One rule replaces five exceptions. *Cost:* one press per update.
- **decision D39: old mods are left alone.** *Why:* converting them meant deleting data and guessing whose it was. Asking your agent to rebuild one is safer and gives a better app.
- **decision D40: links and publishing happen on the website, from a file.** *Why:* otherwise every Bubble would hold a key to someone's Market account.
- **decision D34: agents need a yes per app.** *Why:* asking for help with one thing isn't handing over everything.
- **decision D35: sharing with the workspace makes a copy.** *Why:* turning a private app public in place would show its history and drafts.

- **decision D36: one record for every change to the outside world, and Chat owns it.** *Why:* two tables that both say "was it sent?" will one day disagree.
- **decision D37: M1 has screens and saved data only.** No `logic.js`, no jobs, no access. *Why:* it's useful by itself, and it lets the box be proven before anything valuable is inside it.
- **decision D38: using your key while you're away needs a checked service.** *Why:* whether a request is harmless is up to the service, not to the word GET.

## 17. How this fits with Chat and Code

| Topic | Who owns it | What the Market plan assumes |
|---|---|---|
| Package format, frame, bridge, permissions, publishing | **Market** | Code and Chat call it; they don't define their own |
| Code projects, editor, preview pane, git | **Code** | A "Bubble app" project type comes in a later Code milestone. See the table below |
| Rollout switches | **Chat** (C0) | Market adds its own keys |
| Run passes | **Chat** (C1), one module for all three | Market adds its operations. First plan to need it builds it |
| The Chat / Code / Market switch | **Code** (CODE-1) | Market is the third place. Until then it opens from Explore |
| Changes to the outside world: asking, sending once, "uncertain" | **Chat** (`outward_actions`, its executor and its states) | Market adds the app and version. A card from an app's screen waits 10 minutes, one an agent asked for 24 hours |
| Cleaning secrets out of widgets and notifications | **Chat** | App values and notices go through it like any others |
| Who is signed in to a connector | **Chat and Market**, one table, `connector_accounts` | Neither may decide from who added a connector or who started a sign-in: who added it, who signed in, who borrowed it and which agent holds it are four different things |
| Lending a connector | **Chat** | For agents only. Apps don't follow it |
| The copy made before an update | **Chat** (C0) | Includes app files |
| Action gate, outside mark, runs without tools | **Chat** (C1, switched on with C2) | Market adds the checked list and asks the same gate. Apps are stricter than agents in two ways: an unchecked read needs your tick and never runs unattended, and whatever an app returns is outside text, your own app's too |
| "Pause all agents", and "Start again" after a backup | **Chat** (C0, C1) | App jobs and access follow both |
| Daily budget and always-on checks | **Chat** (C1, `usage_ledger`) | `agents.ask` is charged there as `work_kind='app'`, to the person who allowed it, and stops when it's used up |
| The Android native bridge | **Market** (S6, M1) | Chat's pinned shortcuts wait for it |
| Widgets, notifications, App Shortcuts, deep links | **Chat** (C7) | 11.15. The link is `wisp://app/<install id>`. It opens the app in the workspace it belongs to, asks you to sign in first if needed, and says "You don't have this app" otherwise. It never runs anything |
| Watching a page, an inbox or a price | **Chat** | App refresh is for filling an app's own screen. If the point is to tell you something, it's an agent's watch |
| Every agent gets a computer | **Chat** | Apps never get one |
| Advanced settings stay out of sight | **Chat** | "See the code", hosts and connector actions sit under "More" |

**Three kinds of preview, so nobody mixes them up**

| | Where its files come from | What it runs as | What it may reach |
|---|---|---|---|
| An ordinary website in a Code project | Its own dev server, never the hub's address | Its own separate origin (Code's design) | Whatever that server allows |
| A Bubble app being built in Code | The hub's app-frame route, from `POST /api/apps/previews` (6.9) | No origin, the locked frame | Nothing. Made-up data |
| An installed app | The hub's app-frame route | No origin, the locked frame | What you allowed |

"Served from the hub's address" and "runs as the hub" are different things. The locked frame has the hub's address in front of it and still counts as a stranger to the browser. **What Code may do (CODE-5).** A code run's pass gets **no** Market operation at all, as Code's own plan says. The preview is asked for by the person who owns the session, from their page, and works after the run has ended (6.9). **Use as an app** and **Publish** are buttons the person presses in Code's screen, with their own sign-in. **Use as an app** goes through the same routes and rules as everywhere else. **Publish** saves the file and opens our website, as in 11.10.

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
