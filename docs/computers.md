# Computers

Agents in Bubble AI work on computers of their own, the way people do. An agent opens apps and websites, signs in once and stays signed in, and keeps its files there. You can watch any computer live, take control whenever you like, and hand it back. Agents are only headless (no computer) when someone chooses that on the agent's **Computer** tab.

The usual computer is a **VM on one of your devices**: its own Linux desktop, separate from everything else on the device. In Welcome, **Where should it work** picks the shared computer. A device is connected from **Settings → Devices → Add a device**. The **Computers** page is where that VM shows up.

There are three kinds of computer an agent can have:

| Kind | What it is | Needs |
| --- | --- | --- |
| **VM on a device** | A Debian 13 desktop with a dock (Google Chrome, Terminal, Files) on one of your devices. Its own screen, files and sign-ins, so agents never touch yours. | Apple's `container` (Macs with Apple silicon), Docker (Docker Desktop, OrbStack, Colima, Docker Engine) or Podman. `bubble-ai setup` installs one. |
| **A window on a device** | A browser window of the agent's own on one of your devices, apart from your browser, sign-ins and screen. Public websites only; no files, apps or commands. You watch it, and take over, in Bubble AI. | Google Chrome, Microsoft Edge, Brave or Chromium on that device |
| **Orgo cloud computer** | A Linux desktop from [orgo.ai](https://orgo.ai) that keeps running when your devices are off. | An Orgo API key in **Settings → Devices** |

Several agents can share one computer. They share its files, browser and sign-ins, so they can hand work to each other.

## Setting one up

- Welcome's **Where should it work**, **Computers → Add a computer**, an agent's **Computer** tab, or when you add an agent.
- `bubble-ai doctor` on a device says whether it can run VMs and offer its screen.

### VMs

On the device, run `bubble-ai setup` once. It checks what's installed, offers to install a VM engine (asking first: Apple's `container` with Homebrew on a Mac with Apple silicon; on Linux it shows the commands for Docker or Podman), and gets the VM image. Connecting a device does not download that image on its own. The image is fetched when a computer is created, or earlier by `bubble-ai setup` after you agree.

The image comes from `docker/computer`. Its tag is a hash of that recipe, so devices download the image CI published for exactly that recipe (`ghcr.io/<owner>/wisp-computer:<hash>`, from `.github/workflows/vm-image.yml`; make the package public so devices can pull it) and build it themselves when there isn't one (a few minutes, once).

Each VM is a Debian 13 ("trixie") desktop with a dock of three apps: Google Chrome (from Google's own repository, on Intel and ARM), a terminal and a file manager, both opening in `~/files`. Chrome opens maximized above the dock, and links open in it. The desktop is set up the same way at every start. The kernel comes from the VM engine, not Debian: Apple's container gives each VM its own (6.18 at the time of writing), and Docker uses the host's or Docker Desktop's.

A VM's home folder lives in a volume, so browser profiles and sign-ins survive restarts. Its `~/files` folder is shared with the device, and Chrome saves downloads there. The VM publishes no ports: its VNC server and browser debugging port only listen inside it, and the device reaches them with the engine's `exec`.

Settings in the device's `~/.bubble-ai/node.json`: `"vmEngine": "container"`, `"docker"` or `"podman"` to pick the engine (by default: Apple's container on a Mac, then Docker, then Podman).

### Agents that run inside their VM

Claude Code, Codex, Hermes and Kimi CLI come with the VM, so an agent using them can run entirely inside its VM: its shell, files and browser all stay there, and it can't touch the device. That's the default for a new agent with a VM on its own device, and you can switch on its **Computer** tab (**Where it runs**). Inside its VM an agent has full access (the VM is its sandbox) unless it's set to read-only, so it can install what it needs and finish the job.

Sign the harness in once per VM: on the agent's **Computer** tab press **Sign in to Claude Code** (or Codex, Hermes, Kimi CLI). A terminal opens on the VM's screen and you get control to finish signing in; the browser for it opens in the VM too. The terminal runs the harness's own sign-in: `claude`, `codex login`, `hermes setup` (pick a provider and model, or sign in to Nous) or `kimi login`. Agents that share a VM share that sign-in.

Coding tasks work the same: the agent gets its own clone of the team's repo in the VM's shared folder, and its commits come back to the device's copy for reviews and merges.

Hermes and Kimi CLI run there over [ACP](adapters.md): Bubble AI starts `hermes acp` or `kimi acp` inside the VM with the in-VM `bubble-ai-mcp` and the VM's browser tools. Hermes is installed from Nous Research's own installer, pinned to a release, in `/opt/hermes` (its settings and sessions live in `~/.hermes`, in the VM's home volume); Kimi CLI is the `@moonshot-ai/kimi-code` npm package (settings in `~/.kimi-code`). Both are installed in the image for Intel and ARM. Bringing in an existing Hermes profile copies its soul and notes; its provider keys stay on the device, so sign Hermes in on the VM once. Agents that were set up to run on the device before keep running there until you pick **Inside its computer**.

Harnesses that don't come with the VM (Gemini CLI, OpenCode…) run directly on the device, where only the device's owner can ask them for things.

### Your own computer

Bubble AI has no way to control your own computer's screen, mouse or keyboard from somewhere else. A Bubble AI sign-in, yours or a stolen one, can't be used to reach it. An agent that runs on your device can use its files, and run commands, as far as its access allows; it can't use its screen.

**Together, on a Mac.** While you're at your Mac you can have an agent work in the apps there with you: in Bubble AI's Mac app, call the agent, open the screen page (top right) and pick **This Mac**. The strip at the top shows what it's doing and in which app; talk to it, type, or press Stop (there, or in the menu bar).

- It starts only right after a click or key in the Mac app's own window (after Stop, the Mac app asks before it starts again), and ends on Stop, when you hang up, and when the Mac locks, sleeps or switches to another user.
- Only the request you just made, in that chat, at that Mac, reaches it. A routine, a background check, another agent, someone else the agent is answering at the same time, or anyone else holding the agent's token can't. Nor can you from your phone or another window: while the Mac is shared, only what you type or say there puts it to work, and anyone signed in as you somewhere else can't steer it, watch it or take it over.
- The Mac app asks "Let Scout use Numbers?" about each app, every time you start. Only a click on that question counts: not your voice, not the web page, not the hub.
- It reads the app's window and presses, fills and types there through macOS Accessibility. Your pointer stays yours and the app stays where it is, so you can carry on in another one. Things that need the pointer (drawing, some games) it can't do.
- Before a step that can't be taken back (buy, send, publish, delete, agree, Return outside a document) the Mac app asks about that very button: "Let Scout press “Place order” in Shop?". It reads the button itself, and a yes is good for that one press of what you saw. A button it doesn't know (no words, unusual ones, another language) is asked about too; only plainly harmless ones (Add, Next, Save, Search) and buttons inside a document go ahead. Links and rows open without asking unless their words say otherwise.
- That is judged by the words the app or website puts on things, so it has limits: a buy button called "Next", a switch that acts at once, or saving over a file isn't recognised, and the question names the button, not who a message goes to. Until you press Stop, everything else in an app you allowed goes ahead without asking. Allow only the apps the job needs, and watch the strip.
- Your clipboard is never used: no copy, cut or paste.
- Always off limits: password boxes, System Settings, Finder, other file managers and windows for choosing files, Keychain and password managers, terminals and code editors, remote desktop and virtual machine apps, automation and other AI apps, and Bubble AI itself, also when it's open in a browser.
- The strip, the outline and the questions are the Mac app's own windows. The hub only fills in the words of the call, so a hub that was broken into can't start this, hide it, answer for you or see which apps are open.
- macOS asks you to turn on Bubble AI under Accessibility the first time. Screen Recording isn't needed; if it's on, the agent can also ask for a picture of the window it's working in.

**Watch, Show me, Together.** You can also share your screen, or one window, with an agent: **Share my screen** keeps you typing, **Start live session** makes it a call. How far it goes is yours to pick on the Mac app's own bar: **Watch** (it sees what you share and answers), **Show me** (it also points and draws while you do the clicking), **Together** (it also works in the apps you allow, as above). **On its own** stops sharing and leaves it its own computer.

- The agent gets only the tools for the way you're on. A step that way rules out is turned down by Bubble AI before it reaches your Mac, and your Mac judges it again. Going down needs no yes; going up is only ever your click on the bar.
- Paused: nothing is seen or done, and no new request reaches your Mac.
- If the agent's device, computer, app, model connection or instructions change, the chat moves or its instructions change, or the agent is removed, sharing stops and says why (unless you made the change yourself at that Mac, or allowed the move there).
- With **Settings → Screen content** set to your own computers only, an agent whose model runs elsewhere can't be shared with, and one switched to such a model meanwhile is paused, with why.
- What it reads or types with these tools isn't kept: the chat shows only that it looked, or which app it worked in and how, and it doesn't go into memory unless you ask.
- When you send a message while sharing, a few words about what's on screen go with it, to that one turn only, marked as screen content rather than your words. Bubble AI holds them in memory for at most two minutes, hides your Vault's secrets in them, and never writes them to its database, your chats, its memory or its logs. The AI app answering keeps them in its own conversation, as it does anything it reads.
- Ask it to forget what it saw and your Mac clears what it remembered of the last few minutes, and Bubble AI drops its copy. What you sent it in a message stays until you delete that message.

**On its own, from any chat.** Say "do that on your computer instead", or ask for something long, and the agent can take it on in a session of its own beside your chat, with your files and what you pointed at, but never your Mac. You keep talking meanwhile. When it's done, one message arrives where you asked, "Finished on its own" and the result. See [agents-work.md](agents-work.md#work-on-its-own-beside-the-chat).

How it's built: `apps/desktop/native/hands` (the helper, checked by `scripts/hands-check.mjs`), `apps/desktop/src/hands.cjs` and `final-step.cjs` (what is allowed, and what needs a yes), `work.cjs` (the windows), `apps/hub/src/mac-work.ts` (passes each step of the one request to the one Mac app that started it) and `own-work.ts` (the agent's own sessions). Windows and Linux can't share their screen with an agent.

### Orgo

Add your key under **Settings → Devices** (owners only). Bubble AI checks it, then makes computers in an Orgo workspace called "Bubble AI", or connects one you already have by its ID. The key stays on the hub, and so does each computer's VNC password: the hub signs in to the screen and passes it on to your browser.

## Reaching your devices

Agents never remote into a person's computer; for that, run an agent on it. Nobody can watch or use a computer's own screen from somewhere else through Bubble AI either. To reach your own devices from anywhere, use a remote desktop app you set up yourself, such as [RustDesk](https://rustdesk.com) (free and open source). Bubble AI keeps its ID or address and opens it.

On the device's page, under **Use this Mac from somewhere else** (or **PC**), pick the app and paste what identifies the device in it:

| App | What you paste | Open |
| --- | --- | --- |
| RustDesk | its ID | opens RustDesk |
| TeamViewer | its ID | opens TeamViewer (`teamviewer10://`, which some TeamViewer versions ignore; Copy always works) |
| AnyDesk | its ID or alias | opens AnyDesk (`anydesk:`) |
| Chrome Remote Desktop | a link (remotedesktop.google.com/access) | opens the page |
| Windows Remote Desktop | the computer's name or address | opens Microsoft's Remote Desktop app on a Mac, iPhone or Android (`rdp://`); on Windows, copy it into Remote Desktop Connection |
| Screen Sharing (Mac), VNC | the computer's name or address | opens Screen Sharing or your VNC viewer (`vnc://`) |
| Another app | its name and an https link | opens the link |

The device notices which of these are installed (or, for VNC and Remote Desktop, answering on it) and lists them first; `bubble-ai doctor` shows them too. What you paste is shown to you only, and Bubble AI never asks for the app's password: keep it in your password manager. Set RustDesk up with `bubble-ai node rustdesk` on an earlier version? `bubble-ai node rustdesk off` stops showing its ID.

## Watching and taking control

Open **Computers** to see every screen, which agents use it, and whether one is **Working**. A computer an agent is using also shows up live in the conversation, with one bar under it: what the agent is doing and whose computer it is, **Point**, **Teach a task**, float, full screen, and **Take control**. In the desktop app it can float: a small window above your other apps, one per computer, that stays where you put it. "…" has the rest: send a file, its files, the clipboard, a screenshot, pause the agent and carry on, and call it while you watch.

**Take control** sends your mouse and keyboard to the computer. While you have it there's a frame around the screen, and agents' clicks and typing are refused (they're told who has it); they can still take screenshots. Their browser tools wait too; reading a page goes on. On the shared computer, taking over one agent's screen holds only that agent; taking over the computer itself (from its own page, the shared screen, or an older app) holds every agent on it, and you can use each one's screen. Signing an agent's app in there opens on the shared screen and holds no agent that has a screen of its own.

**Hand back** (or Ctrl+Alt+Backspace) gives it back, and so does closing the view you took it in or leaving the screen's page, unless you have that screen open in another window: then it goes back when that closes. If you go idle for as long as **Give control back after** says (10 minutes unless changed), control returns to the agents. With no live view open (the window closed, the page lost, or you never opened one), it returns 2 minutes after you last took it, used it or watched it. Removing someone from the workspace ends their control at once. An agent that was refused goes on by itself when control ends, unless you stopped it, said never mind or asked it for something else there since. The chat it was working in says in one line that the computer is free.

Watching is only watching: the hub reads what a viewer's browser sends to a screen and passes keys, clicks, pasted text and screen size only from the person who has control, whatever the page says. Keys still held down when control ends are let go.

Take control is for coordinating with agents on shared computers: anyone in the workspace can watch and control a VM or cloud computer. Your own screen is only ever yours.

## Who can reach your computer

- **Devices belong to whoever connected them.** Only you put agents and VMs on your device, bring in agents from it, or change agents that run on it. Under **Devices** you can let others add agents and VMs there (for a shared server, say).
- **Agents that run directly on your device only work for you.** Their harness can reach that device's files, so requests from anyone else (or from agents working for someone else) are turned away. You can open one up to everyone on its **Permissions** tab; it still can't use your own screen for them.
- **Harnesses don't get the device's token.** Each agent's harness gets a token for that agent only.
- **What each agent may do is set per computer.** On a computer's page, **What agents may do** gives every agent a level: Nothing, Look only, Change files (deleting asks first) or, for an agent that runs on that computer, Full access. Lowering one works from anywhere, at once, and stops what it's doing with full access.
- **Full access is a yes at that computer.** An agent can ask for it (a card in the chat); no can be said anywhere, yes only in the desktop app's own question on that computer: **Just This Job** (the one run that answers the card, two hours at most), **Until I Turn It Off**, or **Don't Allow**. Without the desktop app: `bubble-ai node allow @agent` and `bubble-ai node disallow @agent`. The yes is kept in that computer's `node.json`; the hub is told of it and can only take it back, so a stolen sign-in, a web page or an agent can't give it. (A cloud server runs Bubble AI in a container of its own, with none of your files and nobody at it, so on one set up with 0.1.24 or later its owner says yes from anywhere. One set up before that has it off until its owner runs `cd /opt/wisp && docker compose exec device bubble-ai node full-access on` on the server.) An agent that has full access can do anything you can on that computer, that file included: give it for a job you'd do yourself, to an agent you'd trust with it.
- **Every app is held to its folder without it.** Claude Code and Codex have their own sandbox. The others (Hermes, Gemini CLI, Kimi CLI, OpenCode…) don't, so the device holds them: on a Mac with the system's own `sandbox-exec`, on Linux with [bubblewrap](https://github.com/containers/bubblewrap) (`bwrap`) where it's installed and allowed (`sudo apt install bubblewrap socat`; the .deb recommends both, the AppImage can't). The app and what it starts read files and reach the network, but change only the agent's working folder, scratch space, and what the app saves in its own folder as it works: its conversations, memory, logs and sign-in. Its settings, skills, scheduled jobs and programs there stay as they are, and so do the shared caches (`~/.cache`, `~/Library/Caches`), since a later run with full access would load or start those (`apps/node/src/own-folder.ts`; on Linux, one that isn't there yet can still be made). They can't drive other apps, start background jobs or reach Docker. On Linux they get a temp folder of their own as `/tmp` and `/var/tmp`, so they don't see what other programs keep there, and what they put there goes when the work ends. One way out is left on Linux: with an X11 desktop (not Wayland), an app that is let in there can type into your other windows, and that can't be closed without taking its network away too. Its connectors and the VM's browser tools run outside, as they do for Claude Code. Where that can't be done (Windows, or Linux without `bwrap`), those apps don't start on the computer itself until someone there gives them full access; inside a VM nothing changes. Bubble AI's own container on a cloud server has no `bwrap`, and none of your files: there they work without being held.
- **Bubble AI's own folder is closed to agents' device tools.** They can't list, search, read, change or delete `~/.bubble-ai` (the device's settings, its token and the hub's data) or the desktop app's folder; only the agents' own working folders in it stay open. So an agent that may change files on a device can't use that to give itself full access there.
- **Pause everything at the device:** `bubble-ai node pause` stops running agents, computer use and live views within a second or two, and the hub holds new requests until `bubble-ai node resume`.

## When an agent needs you

Agents call `computer_ask_human` when they need a person: to sign in, type a 2FA code, solve a captcha. The request appears in the conversation with the screen, and under **Waiting on you** in the sidebar. Take control, do it, press **Hand back**, and the agent is woken to carry on. Agents are told never to ask for passwords in chat.

## Teaching a task

**Teach a task** (on a computer, or on your own Mac): do it once while the agent watches. What's kept is what each step was on ("the New expense button on expenses.example.com"), what a box said, and a picture before each click, so it still works when a page moves things around. What goes into a password, code or card box is never kept, whoever recorded it, and neither is anything that reads like a password where the box can't be told. So it's never something that changes each time either: that step uses a sign-in from the Vault, or asks you to type it into the box yourself. You can add notes, and mark the part that matters.

The agent writes the steps up as a plan in your chat with it: what each step is for, what changes from one time to the next, how to tell it worked, and which steps can't be undone (it asks before those). Read it, change it, leave steps out, try all of it or one step, and save it. Saving makes it the agent's skill; what you left out is deleted for good, pictures and all, and earlier versions can be brought back. Only you (and the workspace's owners) see a task you showed; the agent reads its own.

A task runs on its own only after you've looked it over: a schedule made by the agent, or by anyone before you have, waits for your yes. It keeps running the version you looked over until you look again. A task that works in your own computer's apps can't be scheduled: it needs you there.

Routines run when someone presses **Run now**, when you ask the agent, or on a schedule (every day, weekdays, a weekly day, hourly, or any cron expression), in your time zone. The steps are an ordinary note you can edit.

## The tools agents get

With a computer, an agent's `bubble-ai-mcp` tools include `computer_screenshot`, `computer_click`, `computer_type`, `computer_key`, `computer_scroll`, `computer_drag`, `computer_move`, `computer_open`, `computer_wait`, `computer_run` (VMs and cloud computers), `computer_show` (point at or draw on its own screen, for the person watching it live) and `computer_ask_human`. Coordinates are pixels in the latest screenshot (scaled to fit 1280×800), and every action returns a fresh screenshot. Every agent also has `approval_request`, `routine_save`, `routine_list` and `file_view`.

**Browser tools.** With a VM, an agent also gets [Playwright MCP](https://github.com/microsoft/playwright-mcp) on the VM's own Chrome, the one you watch, with its sign-ins: `browser_navigate`, `browser_snapshot` (the page as text, with a ref for each element), `browser_click`, `browser_type`, `browser_fill_form`, `browser_select_option`, `browser_tabs`, `browser_wait_for` and more. Working with page elements instead of pixels is faster, cheaper and much more reliable on websites; agents use the screenshot tools for everything else. The browser tools run inside the VM whichever way the agent runs. What's typed in a private box (a password, a code, a card) is never in an answer: the agent hears that the box is filled in (`private-boxes.ts`, `private-values.ts`).
