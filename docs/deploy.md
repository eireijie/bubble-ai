# Deploying Bubble AI

Bubble AI is one process (the hub) plus any number of devices that run agents. The hub is light: well under 1 GB of RAM. Agents are heavier, because each run starts a harness like Claude Code or Codex.

## Coming from Warren?

Bubble AI was called Warren. Updating automatically moves `~/.warren` to `~/.bubble-ai` on first start (if the new folder doesn't exist), leaves a compatibility symlink at the old path, and replaces the old services with Bubble AI services while keeping their settings. Run `bubble-ai migrate` to do the move and service migration by hand; it is safe to run again.

Existing `WARREN_*` environment variables still work when the matching `BUBBLE_*` variable is unset, and `warren://` pairing links still open. New pairing links use `wisp://`. The iPhone and Android apps have new app IDs, so they install as new apps and need pairing again.

In Docker, switch the image to `ghcr.io/eireijie/bubble-ai` and keep your existing data volume (for example `-v warren-data:/data`); the database inside it is picked up as is. The bundled `docker-compose.yml` keeps its service name `warren`, so `docker compose up -d` replaces the old container instead of starting a second hub.

## The installer

For installer commands and options, see the [installation guide](../INSTALL.md). The hub serves the same scripts at `/install.sh` and `/install.ps1` for **Settings → Devices → Add a device**.

## Docker

Use the [Docker command in the README](../README.md#run-it-on-a-server) for a container with a persistent data volume.

Or, in a checkout, `docker compose up -d` (add `--build` to build the image from source).

Data is stored in `/data` in the container (`./data` with the compose file):

| Path | Contents |
| --- | --- |
| `data/wisp.db` | SQLite: users, teams, messages, agents, tasks |
| `data/vault/` | The memory vault: a git repository of markdown files (unless you [chose another folder](#memory-and-obsidian)) |
| `data/files/` | Uploaded files, stored by content hash |

Back up the whole folder, and the memory folder too if you moved it. The vault is a normal git repo, so you can also back it up with `git`, or use it from another computer with [Obsidian](#memory-and-obsidian).

### Going back to 0.1.23

0.1.24 encrypts saved AI sign-ins, which 0.1.23 can't read. So before it first changes an older database, it keeps a copy beside it, `wisp.db.before-0.1.24`, for two weeks. There's no copy if the disk was short of room, the database is over 2 GB, or copying took too long.

The data folder is `~/.bubble-ai/data` for a server the app runs, `~/bubble-ai/data` for one from the installer, `/opt/wisp/data` on a cloud server the app made, and `./data` with Docker Compose.

1. **Look for `wisp.db.before-0.1.24` in the data folder first.** If it isn't there, stop here: you can't go back this way.
2. Turn off automatic updates in **Settings → About**, or 0.1.23 updates itself again. Then quit Bubble AI, or stop the server.
3. Move `wisp.db`, and `wisp.db-wal` and `wisp.db-shm` if they're there, to a folder of your own. Don't delete them.
4. Rename `wisp.db.before-0.1.24` to `wisp.db`.
5. Install 0.1.23 from the [Releases page](https://github.com/eireijie/bubble-ai/releases) and start it. With Docker, use the image `ghcr.io/eireijie/bubble-ai:server-0.1.23`. On a cloud server the app made, set that image in both places in `/opt/wisp/compose.yaml`, then run `docker compose up -d` in `/opt/wisp`; otherwise it gets the newest version again that night. For a copy from the installer, run `git checkout desktop-v0.1.23 && npm ci && npm ci --prefix bin && npm run build` in `~/bubble-ai`.

Messages, tasks, settings, passwords and files from after the update are gone then. Notes stay, but who may open them goes back to what it was before the update. If you closed a note to somebody since, close it again first.

The copy holds AI sign-ins and keys unencrypted, as 0.1.23 kept them. Only the account Bubble AI runs under can read it. Delete it as soon as you're happy with the update; after two weeks Bubble AI does.

## Run Bubble AI in the cloud

To keep Bubble AI and your agents running when your computers are off, put it on a server you rent. Agents you make in setup live on that server. You sign in to their harnesses from Bubble AI, and those sign-ins stay on the server. The Bubble AI project doesn't host anything or take payment for it. The server is in **your own** cloud account, and the provider bills you directly.

### From the desktop app

On first run (or **Create or Join Another Server…** in the menu bar), Bubble AI asks two questions: is this computer on all day, and should agents use its apps too. A computer that sleeps or travels gets **Cloud** as the recommendation. Then:

1. **Connect a cloud account.** DigitalOcean is the default: **Sign in with DigitalOcean** opens your browser, you sign in (or sign up), and you come back. There's no token to copy. Hetzner (cheapest in Europe) and Vultr are under **Change**, and both ask for an API token: Hetzner's from **Security → API tokens** with **Read & Write** in a project, Vultr's from **Account → API** with all addresses allowed. If you copy the token while Bubble AI is open, it offers to use it.
2. **Choose a size.** Bubble AI picks the region nearest your time zone and offers 2, 4 and 8 GB, priced live from the provider's API per month (with Hetzner's IPv4 address). **4 GB is recommended**: Bubble AI takes about 1 GB, and an agent's computer is capped at 4 GB but idles near 1.5 GB, so 4 GB runs Bubble AI and a first agent with a computer. Move to 8 GB when a second agent gets its own computer. 2 GB only fits agents without computers. All three providers bill by the hour up to that monthly price.
3. Enter your name, email and password for the new Bubble AI, then **Start Bubble AI**.

The app creates an Ubuntu 24.04 server named `wisp-xxxxxx` with [`docker/cloud-init.yaml`](../docker/cloud-init.yaml) as its first-boot script, and shows each step with its own time: creating, starting, installing Bubble AI, making your account (usually 3–5 minutes). When a step fails, it says what to do: add a payment method, finish the provider's account check, pick another size, or keep waiting or delete a server that didn't finish. If you said agents should use this computer, it joins the new Bubble AI too. Then your Bubble AI opens, signed in.

**Where the token goes:** only to the provider's API (`api.digitalocean.com`, `api.hetzner.cloud` or `api.vultr.com`). It's held in the setup window's memory while the server is created and is never written to disk. A DigitalOcean sign-in only allows creating, reading and deleting servers, lasts an hour, and is revoked as soon as the server is ready. The app keeps only which server it made (provider, id, name, IP) in its `desktop.json`.

**To stop paying,** delete the server in your provider's console. Back up `/opt/wisp/data` and `/opt/wisp/device` first if you want to keep anything.

**Adding a provider** (a future Bubble AI Cloud included) is one module in [`apps/desktop/src/cloud-providers/`](../apps/desktop/src/cloud-providers/) with the same calls: list sizes with prices, create a server with the start script, check on it, delete it. Waiting for HTTPS, the first account and resuming a server that didn't finish are shared.

### Watch your computer from anywhere (RustDesk)

Your own computer's screen can't be watched or used from somewhere else through Bubble AI. To reach it from your phone, install a remote desktop app on it yourself, such as [RustDesk](https://rustdesk.com) (free and open source, AGPL-3.0), and put its ID on the computer's page in Bubble AI, which then opens it for you. The password is yours: set it in RustDesk and keep it in your password manager. More in [Reaching your devices](computers.md#reaching-your-devices).

RustDesk's public relays are meant for testing and now ask the person connecting to sign in with Google or GitHub. Over Tailscale, connect to the computer's Tailscale address directly instead, with no relay. Running RustDesk's own relay (`hbbs`/`hbbr`, TCP 21115–21117 and UDP 21116) on your Bubble AI server is possible but not set up by Bubble AI yet.

### What the server runs

[`docker/cloud-init.yaml`](../docker/cloud-init.yaml) installs Docker and runs three containers from `/opt/wisp/compose.yaml`: the hub (`ghcr.io/eireijie/bubble-ai`, data in `/opt/wisp/data`), a device from the same image where agents run (their harnesses, sign-ins and files in `/opt/wisp/device`), and [Caddy](https://caddyserver.com) on ports 80 and 443.

The device can use the server's Docker to start agents' computers, which gives agents running directly on it control of the server. Only you can put agents on it unless you share it. Some harnesses (Gemini CLI, Qwen Code and others) only sign in on their own screen: over SSH, run `cd /opt/wisp && docker compose exec device gemini`. To also run agents on your own computer, add it from **Settings → Devices**. HTTPS works without a domain:

- `https://<server IP>`, with a Let's Encrypt certificate for the IP address itself. These come only on Let's Encrypt's six-day "shortlived" profile, and Caddy renews them automatically.
- `https://<ip-with-dashes>.sslip.io` as a second address, for example `https://203-0-113-7.sslip.io`. [sslip.io](https://sslip.io) answers any such name with the IP inside it. All sslip.io names share Let's Encrypt's weekly limit, so it's only the fallback.

The address is in `/opt/wisp/url` and in the login message. The hub image is pulled again every night (`/etc/cron.daily/wisp-update`), so the server keeps itself up to date. To use your own domain, point it at the server and add it as another site in `/opt/wisp/Caddyfile`, then run `docker compose restart caddy`.

**Nobody else can claim it.** A brand-new hub lets the first visitor make the owner account, and a public IP is found by scanners within minutes. So the app puts a random setup key in the script. Until the first account exists, Caddy refuses `POST /api/setup` without the header `X-Bubble-Setup-Key`, and the hub checks that same header. Older apps may still send `X-Wisp-Setup-Key` or `X-Warren-Setup-Key`; the hub accepts those too. Only the app has the key. If the app is closed before it finishes, the key is in `/opt/wisp/setup-key` on the server:

```bash
curl -X POST https://<server IP>/api/setup -H "X-Bubble-Setup-Key: $(cat /opt/wisp/setup-key)" \
  -H "content-type: application/json" -d '{"name":"You","email":"you@example.com","password":"at least 8 characters"}'
```

### By hand, at any provider

Paste [`docker/cloud-init.yaml`](../docker/cloud-init.yaml) into the "user data" or "cloud config" box when you create an Ubuntu 24.04 or Debian server: Hetzner, DigitalOcean, Vultr, Linode, OVH and so on. Left as it is, with the placeholder key, the script sets no key. The hub still writes its own setup code to `/opt/wisp/data/setup-code`. Open `https://<server IP>` and enter that code. Don't leave a new server sitting there unclaimed.

### Why these providers and not others

Checked on 2 November 2026, for 4 GB, per month, IPv4 included:

| | DigitalOcean (default) | Hetzner | Vultr |
| --- | --- | --- | --- |
| Price | $24, the same everywhere | €5.99 in Europe; €32.49 in the US | $20, the same everywhere |
| Connecting | Sign in: Bubble AI registers itself as a desktop app (OAuth with PKCE, no client secret) | Paste a project token | Paste an API key (it can't be limited to servers) |
| Sign-up | Card or PayPal; $5 credit for new accounts | Card; may ask for ID and a selfie | Card |
| Catch | About 4× Hetzner's European price | Raised prices twice in 2026; cheap sizes often sold out | No sign-in |

Linode costs the same as DigitalOcean but its OAuth needs an app the project registers. Hostinger, Contabo and OVH are only cheap on 12–24 month prepaid terms, without hourly billing or cloud-init, which doesn't suit servers an app creates and deletes.

Both give you a whole virtual machine, so Docker runs normally. That's all agent computers need: on a Linux device they're Docker containers from `docker/computer`, with no nested virtualization. To run agents on the cloud server itself, [connect it as a device](../INSTALL.md#4-install-a-device) using the hub URL and token from **Settings → Devices → Add a device**, then sign in to your agent CLIs.

Platforms like Railway or Render run *your container* but not Docker *inside* it, so the hub would run there but agent computers couldn't. They also need a paid volume for the database and vault. A plain VPS is simpler and cheaper.

## Memory and Obsidian

See [Memory](memory.md) for vault storage, access rules, startup context and Obsidian sync on the same computer or over git.

## Proxmox (LXC)

A good split for a home lab:

- **Hub:** a small Debian 12 LXC (1 vCPU, 1 GB RAM, 8 GB disk). Put `data/` on fast storage and back it up to a bigger disk.
- **Agent devices:** one or more LXCs or VMs on your strongest node, with Node 22, git, and the harness CLIs (`claude`, `codex`) installed and logged in. Give them RAM; each running agent can use 0.5–2 GB.

Hub LXC, either with Docker (enable `nesting=1` on the container) or directly with Node:

```bash
apt-get update && apt-get install -y git curl
curl -fsSL https://deb.nodesource.com/setup_22.x | bash - && apt-get install -y nodejs
git clone https://github.com/eireijie/bubble-ai /opt/wisp && cd /opt/wisp
npm ci && npm run build
BUBBLE_DATA_DIR=/var/lib/wisp npm start
```

For a dedicated Linux hub, follow [Get the code](../INSTALL.md#2-get-the-code) to create the `wisp` user, make `/opt/wisp` writable by it and create `/var/lib/wisp` owned by it before starting. Use this hub unit at `/etc/systemd/system/wisp.service`:

```ini
[Unit]
Description=Bubble AI hub
After=network-online.target
Wants=network-online.target

[Service]
User=wisp
WorkingDirectory=/opt/wisp
Environment=BUBBLE_DATA_DIR=/var/lib/wisp PORT=4747
ExecStart=/usr/bin/node bin/bubble-ai-hub.mjs
Restart=always

[Install]
WantedBy=multi-user.target
```

```bash
systemctl daemon-reload && systemctl enable --now wisp
```

## Keeping a device connected

`bubble-ai node start` stays connected and reconnects by itself when the hub restarts or the network drops, but it stops when you close its terminal or restart the computer. To have the system start it from then on, run this from a terminal where your agent CLIs work, as the person who signed in to them (not root):

```bash
bubble-ai service install node --hub <hub URL> --token <token> --name <name>   # later runs: bubble-ai service install node
bubble-ai service status
bubble-ai service uninstall node
```

It writes and starts the service described below for your system, with that terminal's `PATH`, and waits until the device connects. `bubble-ai service install hub` does the same for a hub. The rest of this section is what it does, if you'd rather set it up yourself.

### macOS (LaunchAgent)

Run this inside the Bubble AI repo, from a terminal where your agent CLIs work. It saves that terminal's `PATH` into the LaunchAgent, because launchd otherwise starts programs with a minimal `PATH` and `bubble-ai node` wouldn't find `claude`, `codex` or the others.

```bash
mkdir -p ~/.bubble-ai
cat > ~/Library/LaunchAgents/ai.wisp.node.plist <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>ai.wisp.node</string>
  <key>ProgramArguments</key><array>
    <string>$(command -v node)</string><string>$(pwd)/bin/bubble-ai.mjs</string><string>node</string><string>start</string>
  </array>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>$PATH</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$HOME/.bubble-ai/node.log</string>
  <key>StandardErrorPath</key><string>$HOME/.bubble-ai/node.log</string>
</dict></plist>
EOF
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/ai.wisp.node.plist
tail ~/.bubble-ai/node.log
```

Restart it with `launchctl kickstart -k gui/$(id -u)/ai.wisp.node`, and remove it with `launchctl bootout gui/$(id -u)/ai.wisp.node`. If you install a new harness later, run the snippet again so its folder is on the saved `PATH`.

### Linux (systemd)

A server or container, with no screen for agents to use:

```ini
# /etc/systemd/system/wisp-node.service
[Unit]
Description=Bubble AI device
After=network-online.target
Wants=network-online.target

[Service]
User=you
WorkingDirectory=/home/you/wisp
ExecStart=/usr/bin/node bin/bubble-ai.mjs node start
Restart=always

[Install]
WantedBy=multi-user.target
```

```bash
systemctl enable --now wisp-node
```

On a desktop where agents should use your screen, make it a user service instead (`~/.config/systemd/user/wisp-node.service`, without `User=`, and with `Environment=DISPLAY=:0`), and start it with `systemctl --user enable --now wisp-node`. A system service can't reach your desktop session.

### Windows (Task Scheduler)

Use a task that starts when you sign in, not a Windows service: services run outside your desktop session, so agents couldn't see or use your screen. In PowerShell:

```powershell
$wisp = (Get-Command wisp.cmd).Source
$log = "$env:USERPROFILE\.bubble-ai\node.log"
$action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -WindowStyle Hidden -Command & '$wisp' node start *>> '$log'"
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit 0 -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName "Wisp node" -Action $action -Trigger $trigger -Settings $settings
Start-ScheduledTask -TaskName "Wisp node"
```

Stop it with `Stop-ScheduledTask -TaskName "Wisp node"`, and remove it with `Unregister-ScheduledTask -TaskName "Wisp node"`.

## Updating

For source installs, the hub and devices run from a git checkout of Bubble AI, so updating means getting the latest commits. Built desktop apps carry a staged runtime and update through the desktop app's **Check for Updates…** menu. Use **Settings → About** and the **Update** button on each device in **Settings → Devices**, or run `bubble-ai update` (or `node bin/bubble-ai.mjs update`) inside the checkout. It fast-forwards to what's on GitHub, runs `npm install` only if dependencies changed, rebuilds the web app if the checkout serves one, and then the hub and devices running from that folder restart themselves. Devices wait until no agent is running.

The restart works the same under systemd, launchd, Task Scheduler or a plain terminal: `wisp-hub` and `bubble-ai node start` run the real process as a child and start it again after an update, so the services above need no changes. The user that runs Bubble AI needs to be able to write to the checkout and to `git pull` from where it was cloned (for a private repository, a read-only deploy key works).

A hub in Docker can't update itself: pull the new image and recreate the container (`docker compose pull && docker compose up -d`, or `docker pull ghcr.io/eireijie/bubble-ai` and `docker run` again with the same volume).

## Forgot your password

Press **Forgot password?** on the sign-in page. What it asks for depends on where you are:

- **In the desktop app, on the computer Bubble AI runs on:** Touch ID or your Mac's password (on Windows, Linux and Macs without Touch ID, the app asks you itself).
- **Anywhere else:** scan the code with a phone that's signed in. Changing the password needs a passkey on that phone. Without one, the phone can only sign the other computer in.
- **On a server without a screen:** run the command for your server, then press **No signed-in phone?** and type the code. It works once, for 15 minutes.

| Server | Command |
| --- | --- |
| Installed with `install.sh` | `bubble-ai reset-password` |
| Made by the desktop app, or with `cloud-init.yaml` | `cd /opt/wisp && docker compose exec wisp bubble-ai reset-password` (newer ones: `bubble-ai reset-password`) |
| `docker compose` in a checkout | `docker compose exec warren bubble-ai reset-password` |
| `docker run` | `docker exec -it <container> bubble-ai reset-password` |

Someone you invited: Settings → Privacy → People → **Reset password** makes a link to send them. It works once, for an hour.

A new password ends every other sign-in, removes your passkeys, and cancels the invites and reset links you made. If someone else was in your account, also check People, Computers and your connected apps for anything they added.

Making someone an owner, resetting an owner, and adding or changing an app that runs a command ask for your password again. The iPhone app can't ask, so do those on a computer. Whoever can write to Bubble AI's data folder can make a code, so keep that folder to yourself.

## Reaching it from your phone

**Tailscale is built in.** First-run setup has a step right after the agent's AI is picked, **Use Bubble AI away from home**, and **Settings → Devices → Away from home** has the same: install Tailscale on the computer running Bubble AI, sign in on Tailscale's own page, and the address turns on by itself (each part ticks off as it finishes). **Only at home for now** skips it. A cloud server, or a hub already opened at a public or Tailscale address, skips the step, since it already has an address. Turning the address on runs `tailscale serve` for the hub and gives it `https://<computer>.<tailnet>.ts.net`. From then on every link Bubble AI hands out (invites, devices joining, install commands, phone pairing) uses that address. **Let people without Tailscale in** turns on Tailscale Funnel for the same address, for a friend who isn't on your tailnet. On Linux, if Tailscale refuses Bubble AI's changes, run `sudo tailscale set --operator=$USER` once. A hub in Docker can't see Tailscale on its host; use one of the other ways below.

The Bubble AI apps for iPhone and Android pair with your hub by QR code: in Bubble AI on a computer, open **Settings → Devices → Phone → Start pairing** and scan the code with the app. The code carries Bubble AI's Tailscale address when it's on, then the address you opened Bubble AI at plus the hub machine's Wi-Fi and Tailscale addresses, and the phone uses the first one it can reach.

The PWA needs HTTPS to install on iPhone and to use notifications. Pick one:

- **Tailscale (private, easiest):** use Settings → Devices → Away from home (above), or by hand: install Tailscale on the hub, then run `tailscale serve --bg 4747`. Open `https://<hub>.<tailnet>.ts.net` on any device in your tailnet.
- **Your own domain:** put Caddy or nginx in front of port 4747. Caddy example: `wisp.example.com { reverse_proxy localhost:4747 }`. WebSockets (`/ws`, `/ws/node`) must be proxied too; Caddy does that automatically.
- **Cloudflare Tunnel:** `cloudflared tunnel --url http://localhost:4747`.

On iPhone: open the URL in Safari → Share → **Add to Home Screen**.

## Push notifications for the iOS app

Bubble AI's iPhone app can tell you about agent replies, @mentions, approval requests and agents that need you on their computer while it's closed. **With the app from TestFlight or the App Store there's nothing to set up**: they go through [Bubble AI's push relay](../docs/push-relay.md), which passes them to Apple's push service (APNs). `BUBBLE_PUSH_RELAY=off` turns the relay off; the app then doesn't notify while closed.

If you build the app yourself, **you bring your own Apple developer account**: Apple only takes notifications for an app from the team that signed it. A hub with its own key sends straight to Apple and doesn't use the relay.

1. In [Apple Developer → Certificates, IDs & Profiles → Keys](https://developer.apple.com/account/resources/authkeys/list), click **+**, tick **Apple Push Notifications service (APNs)**, and download the `.p8` file (Apple lets you download it once). Note its **Key ID** and your **Team ID** (top right of the page).
2. Build the app with that team (see [apps/ios/README.md](../apps/ios/README.md)). If you change the bundle ID from `ai.bubbleai.ios`, the app tells the hub its own, so nothing else changes.
3. Give the hub the key, either way:
   - **Environment variables** (they win if set): `BUBBLE_APNS_KEY_ID`, `BUBBLE_APNS_TEAM_ID`, and `BUBBLE_APNS_KEY_FILE=/path/to/AuthKey_XXXXXXXXXX.p8` (or the file's contents in `BUBBLE_APNS_KEY`, with `\n` for newlines, handy in Docker). Restart the hub.
   - **Or as an owner, from the API:** `PUT /api/settings/push` with `{"keyId": "...", "teamId": "...", "key": "<contents of the .p8>"}`. `GET` shows what's set (never the key) and `DELETE` removes it.
4. On the phone, the app asks for permission the first time you send a message (or tap **You → Notifications → Turn on**). Send yourself a test with `POST /api/me/push/test`.

One key covers both of Apple's push servers: builds run from Xcode get development tokens and builds from TestFlight or the App Store get production ones, and the app tells the hub which it has. The hub keeps an HTTP/2 connection open to `api.push.apple.com` (or `api.sandbox.push.apple.com`), so it needs outbound HTTPS to Apple; nothing has to reach the hub from outside.

A phone stops getting pushes when you sign out of the app (or end that sign-in in Settings), or when Apple says the app was deleted. The app's badge is your unread count.

## Push notifications for the Android app

Bubble AI's Android app gets the same notifications as the iPhone app (agent replies, @mentions, approvals, agents that need you on their computer) through Google's Firebase Cloud Messaging (FCM). Like APNs it's **your own Firebase project**, and it's optional: without it the app works and just doesn't notify while closed. The Android app has no Firebase settings baked in; your hub hands them to the app after it signs in, so the same APK works with any hub.

1. In the [Firebase console](https://console.firebase.google.com/), create a project (Analytics isn't needed). **Project settings → General → Your apps → Add app → Android**, with package name `ai.bubbleai.android` (or your own if you rebuilt the app). Skip the `google-services.json` it offers. Note the **App ID** (`1:1234567890:android:abc123…`), the **Project number** (the sender ID) and the **Web API key**, all on that page.
2. **Project settings → Service accounts → Generate new private key** downloads a JSON file. Keep it private: it lets anyone who has it send pushes as your project.
3. Give the hub the file and the three values, either way:
   - **Environment variables** (they win if set): `BUBBLE_FCM_SERVICE_ACCOUNT_FILE=/path/to/service-account.json` (or the JSON itself in `BUBBLE_FCM_SERVICE_ACCOUNT`), `BUBBLE_FCM_APP_ID`, `BUBBLE_FCM_API_KEY` and `BUBBLE_FCM_SENDER_ID`. Restart the hub.
   - **Or as an owner, from the API:** `PUT /api/settings/push/android` with `{"serviceAccount": "<contents of the JSON file>", "applicationId": "...", "apiKey": "...", "senderId": "..."}`. `GET` shows what's set (never the private key) and `DELETE` removes it.
4. Open the app. After it loads it asks to allow notifications (Android 13 and newer), once. Check it under **Settings → Notifications**, which has a test button (or `POST /api/me/push/test`).

The hub talks to `oauth2.googleapis.com` and `fcm.googleapis.com` over HTTPS, so it needs outbound internet; nothing has to reach the hub from outside. The phone needs Google Play services. A phone stops getting pushes when you sign out of the app (or end that sign-in in Settings), or when Google says the app was removed. If you change the Firebase settings later, restart the app on the phone once so it picks them up.

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `4747` | HTTP port |
| `HOST` | `0.0.0.0` | Bind address |
| `BUBBLE_DATA_DIR` | `./data` | Database, vault and files |
| `BUBBLE_VAULT_DIR` | `<data>/vault` | Folder for the memory vault, e.g. an existing Obsidian vault. Overrides the choice in Settings → Memory. In Docker it must be inside a mounted volume |
| `BUBBLE_WEB_DIR` | `apps/web/dist` | Built web app to serve |
| `BUBBLE_PUSH_RELAY` | `https://bubble-ai.pages.dev` | iOS push without an APNs key of your own: the relay it goes through, or `off` |
| `BUBBLE_VOICE_DOWNLOAD` | on | `off`: the hub doesn't fetch the voice agents speak with (76 MB, once, from Hugging Face) by itself a minute after it starts. The first call that wants it still does |
| `BUBBLE_APNS_KEY_ID` | | iOS push: your APNs key's 10-character Key ID |
| `BUBBLE_APNS_TEAM_ID` | | iOS push: your Apple developer Team ID |
| `BUBBLE_APNS_KEY_FILE` | | iOS push: path to the `.p8` key file (or put its contents in `BUBBLE_APNS_KEY`) |
| `BUBBLE_APNS_TOPIC` | `ai.bubbleai.ios` | iOS push: the app's bundle ID, if you changed it |
| `BUBBLE_APNS_ENV` | `production` | iOS push: `sandbox` for builds run from Xcode |
| `BUBBLE_FCM_SERVICE_ACCOUNT_FILE` | | Android push: path to your Firebase service-account JSON (or put its contents in `BUBBLE_FCM_SERVICE_ACCOUNT`) |
| `BUBBLE_FCM_APP_ID` | | Android push: the Firebase Android app's App ID |
| `BUBBLE_FCM_API_KEY` | | Android push: the Firebase project's Web API key |
| `BUBBLE_FCM_SENDER_ID` | | Android push: the Firebase project number |

Device daemon (`bubble-ai node start`): `--hub`, `--token`, `--name`, `--dir` (default `~/.bubble-ai`), `--allow-full-access`. Settings are saved to `~/.bubble-ai/node.json`. The file keeps a sign-in for each workspace the computer joined (the current one at the top, the others under `servers`), so one that joins another Bubble AI and comes back is the same computer there; what you allowed on it takes a new yes, and forgetting the computer drops its sign-in. At the device: `bubble-ai node full-access on|off` lets agents set to full access run any command there (off by default), `bubble-ai node commands on|off` lets you start commands there from Bubble AI (off by default), and `bubble-ai node pause` / `bubble-ai node resume` stop and restart everything Bubble AI does there. A device's own screen can't be watched or used from somewhere else through Bubble AI any more, so `bubble-ai node screen on` is gone; to reach it from elsewhere, [use a remote desktop app](computers.md#reaching-your-devices).

Each agent's model, reasoning effort and access level are set in Bubble AI (agent → **Model**). The device reports which models its harnesses offer, so the list always matches what's installed. Access levels map to each harness's own controls:

| Access | Claude Code | Codex |
| --- | --- | --- |
| Read only | `--permission-mode plan` | `sandbox_mode = "read-only"` |
| Can edit files (default) | `--permission-mode acceptEdits` | `sandbox_mode = "workspace-write"` |
| Full access | `--permission-mode bypassPermissions` | `sandbox_mode = "danger-full-access"` |

**For harnesses running directly on a device, full access takes a yes at that device**, not on the hub; an agent's level in Bubble AI isn't enough by itself. For one agent, it's given in the desktop app's own question or with `bubble-ai node allow @agent` (`disallow` takes it back). For every agent set to it, it's the app's menu there (**Allow Full Access on This Computer**), `bubble-ai node full-access on`, or a start with `--allow-full-access`. Without it, agents set to full access run with edit access and say so in the chat. Turning it off stops what was working with it, and takes back what single agents were given. A device that joins another server, or is added again, takes a new yes. See [Who can reach your computer](computers.md#who-can-reach-your-computer).

**Commands you start from Bubble AI take a yes there too.** An AI app's own setup screen, command apps you add yourself and a project's checks stay closed on a device until someone there picks **Let Me Run Commands from Bubble AI** in its menu, or runs `bubble-ai node commands on`, so a sign-in alone runs nothing on it. Where a screen code (a PIN or password) was picked before 0.1.24, those setup screens ask for it too, every time; forgot it? `bubble-ai node screen code off` at that device takes it away. Until then, saved keys reach agents only under names keys have (`STRIPE_KEY`, `GITHUB_TOKEN`), since other variables can make a program run something. Bubble AI never opens a shell on a device itself. Bubble AI's own apps that only talk to their service (Stripe, Notion, Slack and the like), VMs and Bubble AI's own container on a cloud server need neither; its apps for files, Git or a browser do.

**Files that run by themselves aren't changed from Bubble AI**: hidden files and folders in the home folder (`.zshrc`, `.ssh`, `.config`), `Library`, `AppData`, programs, and the settings of Git and AI apps. iCloud Drive and other cloud folders work as usual.

**Bubble AI doesn't run Git where an agent could change it meanwhile.** An agent inside a VM has its own copy of a team's repo, and Git runs there in the VM; its commits come back as data. A repo in Bubble AI's own folder, or in one shared with agents (`bubble-ai node folders`), can't be a team's repo: keep it elsewhere, or use its address.

**A repo's own AI settings count only when they can't run anything.** Below full access, Claude Code leaves out what a repo's `.claude` folder brings when any of it could: settings beyond the harmless ones, or a command, skill or agent that pre-approves edits or starts hooks (its `CLAUDE.md` and rules still count), and Codex leaves out a repo's `.codex` settings (`AGENTS.md` still counts).

**On Windows, Claude Code runs commands only with full access.** It keeps commands to the agent's folder on a Mac, and on Linux with `bubblewrap` and `socat` installed; its sandbox doesn't run on Windows, so at "Can edit files" it refuses them there ("Strict sandbox mode is on"). Editing files still works. Harnesses running inside a VM have full access there unless set to read only.

Agents work in `~/.bubble-ai/agents/<handle>/` on their device, the folder shared with their VM, or a task's checkout when working on a repository task.
