# Personal-device control security audit

## Continuation fixes

QA-009 now encrypts provider connection JSON consistently and transactionally seals legacy rows. QA-010 binds VM/terminal tickets to the issuing login and disconnects revoked viewers. Memory context and mods enforce note ACLs; launched ACP tasks cannot silently drop Bubble tools. Sandboxed community code has no host filesystem/network/process API and must receive approved capabilities and agent assignment. Tests use synthetic secrets and disposable profiles; owner credentials and keychain were never inspected. See [BUG_REPORT.md](BUG_REPORT.md) and [RETEST.md](RETEST.md) for current status. The remaining text preserves the baseline investigation.


Baseline `31fbf5b2`. Requirement: Bubble access must not itself grant control of personally owned devices. Personal remote desktop must be an optional integration with the user's own remote-desktop system and its own authentication. Dedicated agent VM desktops remain part of the core product.

## Confirmed finding

**P0 / QA-001: built-in host control is independent of external remote-desktop authentication.** The `remoteDesktop` Marketplace flag controls the RustDesk-oriented UI; it does not guard native screen capture/input, computer actions, JPEG WebSockets, VNC relay or host PTYs. Desktop onboarding can turn on screen sharing from existing OS permission grants. A screen code is optional for preexisting/headless setups, and agents currently running on that host bypass the code by design. Host terminal opening does not require `shareScreen` or `allowFullAccess` at the node.

This is **not** evidence that an unauthenticated internet visitor or an arbitrary member can operate every device. Existing authentication and ownership checks reject that simpler attack. The confirmed breach of the requested boundary is that a compromised/merely authenticated **device-owner Bubble account** has core host-control authority without signing into a separate RD system. Shared VMs expose a different boundary and must not be conflated with the owner's real OS.

## Safe reproduction

Ran a separate temporary hub and a fake WebSocket node. The node reported capabilities and recorded requests; it never captured a real screen, typed a real key or executed a shell. Evidence: [SECURITY_BASELINE.json](SECURITY_BASELINE.json).

1. Create an owner and synthetic device. Set `remoteDesktop: false`, leave Code on.
2. Fake node reports `screen.ok: true`, no screen code, `files: true`.
3. Owner creates `kind: device` computer: **200**.
4. Owner takes control, captures a screenshot, sends input, requests viewer ticket: **200** each. Fake node received `screenshot` and `type` operations.
5. Owner requests terminal ticket: **200**. Set the fake node's screen to off; terminal ticket still returns **200**.
6. Unauthenticated screen/control/list requests: **401**. Other member's access to this screen: **404**. Guest: **403**. Viewer/terminal WebSockets without tickets: **4401**.
7. Anonymous local join request returns a **pending request (201)**, not a control credential. Approval still requires an owner.
8. An already-issued viewer ticket can still redeem after its issuing Bubble session is revoked: the ticket stores a user ID, not the issuing token. This is a separate, bounded ticket-revocation gap (QA-010); existing sockets similarly do not bind to the issuing session hash.

## Authority matrix at baseline

| Party | Can do | Cannot do / conditions |
|---|---|---|
| Unauthenticated remote party | Read public setup/health/artwork/install resources; public OAuth initiation/callback/limited token flows; start a device join with valid invite; phone pairing claim/status with a high-entropy QR secret | Direct computer/terminal APIs reject; viewer/terminal sockets need one-time tickets; node socket requires bearer node token. No unauthenticated host-control path was demonstrated. |
| Unauthenticated LAN/loopback party | Ask to join (rate-limited); see a pending approval code | Cannot approve or obtain the node credential without owner approval; request secret protects one-time collection. |
| Holder of phone QR secret | Claim that pairing and poll status; see matching code | Does not receive a session until the pairing's person confirms. After approval it gets that person's Bubble session authority. |
| Guest Bubble session | Read permitted chats/memory, use its own pairing/session functions | Computer APIs reject with member check; no terminal/device management authority. |
| Other member | Create/manage own devices; inspect workspace device metadata and VM lists | Owner's personal screen is hidden; cannot shape an agent executing directly on someone else's unshared host; cannot add arbitrary stdio commands. |
| Workspace owner who does not own a particular device | Workspace configuration, some node token/recovery/removal functions, own/shared VM operations under ownership rules | Not automatically allowed to view another person's own screen. Shared/unowned-device cases and owner privileges still need care. |
| Device-owner Bubble session | Built-in view/input/control, optional-code unlock, host PTY tickets, per-agent settings and own-device connectors, full device file operations through allowed tools | OS permissions or node-local switches can stop some paths. There is no separate required external RD login. This is the P0 boundary failure. |
| Agent token | Its allowed memory/chats/tasks; its assigned guest computer; allowed device-use tools for the current requester | Device-use routes check requester ownership, agent access, grants and files/screen state. A running host agent may use native screen tools without entering the screen code. |
| Node token | Register/reconnect as that node, obtain per-agent tokens for hosted/placed agents, execute hub requests | Must be kept secret. The node trusts its connected hub as a control authority, including PTY and connector launch. A malicious hub can send privileged protocol requests unless the node itself refuses them. |
| Compromised hub/process user | Read database and delivered secrets; issue arbitrary hub-to-node protocol messages | OS account/filesystem permissions are the effective boundary. Bubble authentication is not a sandbox for a compromised hub. |

## Every relevant core path

| Entry / source | Baseline grants and checks | Required disposition |
|---|---|---|
| Desktop setup `use-here`, `startDevice`, `screenOnByDefault` (`apps/desktop/src/main.cjs`, `permissions.cjs`) | Device option connects host on login; existing macOS Screen Recording+Accessibility can enable `shareScreen`; Windows/Linux consent path exists | Stop enabling/exposing personal screen in core. Keep explicit execution-device enrollment separate. |
| Desktop permission IPC `desktop:permissions` / permission request | Hub-origin validation exists; powerful OS permission request available to renderer | Core onboarding should ask only permissions it still needs (voice/notifications), not screen/input. |
| Desktop tray “Let Me Use This Screen,” screen code window | Writes `node.json`/screen code locally; optional code flow can be canceled | Remove core control entry points; do not mutate existing real config during this audit. |
| CLI `node screen on/code/remote`, `node rustdesk` | Built-in enable/setup and external RD installation paths; Windows TightVNC service/Linux x11vnc | Do not install/start a built-in host RD server. External app integration must be user-configured and externally authenticated. |
| `POST /api/computers {kind:device}` | Member session, own node, screen switch; accepts VNC port | Reject new host-control computers. Old records must not retain control authority. |
| `GET /api/computers/:id/screen` / `latest` | Member+ownership; optional device code checked through node; cached frames avoid code-enabled cache reuse | Reject host screenshots before caches; retain VM screenshots. |
| `POST .../view` → `/ws/computers/:id/frames` | Member+ownership; short-lived one-use ticket; optional screen code; JSON input after control taken | No core host viewer, including legacy tickets/old clients. |
| `POST .../view` → `/ws/computers/:id/vnc` | Same ownership/ticket; raw VNC carries input; relay signs into VNC and removes need for viewer's server password | Do not relay personal-device VNC in core; retain dedicated VM VNC. |
| `POST .../control`, `.../act` | Controller lease, requester ownership, permission mapping; input requires takeover | Refuse host screen/input/shell even if a caller/old client knows the ID. |
| `GET /api/terminals`, `POST .../terminal`, `/ws/terminals/:id` | Code is default-on. Listing can silently create a host-computer record. Owner checks and optional screen code; node opens host shell | Remove host PTY and implicit computer creation; retain terminals inside dedicated VMs. |
| `POST /api/agents/:id/keyboard` | Task/session ownership and device ownership; resumes native CLI in host terminal | Must not offer a host shell takeover through a hidden alternate path. |
| Agent `GET /api/computers/mine`, `POST .../mine/act` | Agent's assigned computer; own-device screen checks and requester; on-demand shared guest available | Reject assigned/borrowed host screen/shell; preserve agent VM tools. |
| Agent device tools (`devices_list`, `device_*`, computer tool `on`) | `DeviceUse.use`: owner/requester check; ask→tell grant; read/edit/full access; deletion always asks | Keep separately scoped file access if intended; never let file sharing imply screen/shell permission. No `device_run` host execution. |
| Hub device defaults and `keepDeviceScreens` | Files/screen availability gives new owner agents `ask`; legacy screen assignment becomes `tell` | No silent personal-screen grant or preservation; report legacy assignment needing an agent desktop. |
| Node `computer`, `screen_watch`, `tunnel_open`, `screen_unlock`, `term_open` | Local pause, screen/files/code checks vary; `term_open` does not check screen/full access | Device-side denial is necessary, even when an older/malicious hub asks. |
| `ComputerHost` → MacDesktop/WindowsDesktop/X11Driver/deviceShell | Direct OS capture/input/clipboard/open/shell; VNC/password handling | Core runtime must not construct host-control drivers; VM X11 remains valid. |
| Node local VNC `RemoteDesktopServer` | Automatically starts configured x11vnc while screen on; TightVNC service persists separately | Do not start it. Do not uninstall/stop a user's external service as part of the audit. |
| Mobile/desktop web views (`DevicePage`, ComputerView, iOS ComputerLive) | Same API/ticket authority as browser; hiding desktop buttons alone does not fix API/mobile clients | Server and node must reject old clients consistently. UI should offer only dedicated desktops or user-configured external links. |
| `POST /api/nodes` / token rotation / `/ws/node` | Authenticated member creates own node; recovery checks ownership/owner and offline state; node auth distinct | Preserve execution enrollment and auth. Do not equate pairing/enrollment with RD permission. |
| `harness_settings`, install, config open and model login | Device-owner routes; node runs known CLI/install commands and can open a settings file in the OS editor | These are explicit execution management, not arbitrary UI control. Flag that owner Bubble compromise still has execution-management privileges. |
| stdio MCP connector on device (`DeviceMcp`) | Workspace owner can add commands; target node must be own/shared; allowed tools can run code | A deliberate custom connector is executable code. It needs an explicit trust/permissions story; do not represent it as sandboxed. |
| Native harness tools / ownPlugins / `allowFullAccess` | Harness may run commands locally. Edit sandbox limits writes; read scope/network and ACP semantics vary. Personal plugins explicitly bypass some Bubble-tool restrictions | Removing RD does not make arbitrary native harness code safe. Preserve user-authorized harness execution, describe its boundary, keep plugin opt-in off. |
| Apple mod / password fill / external deep links | OS/connector grants, owner checks, allowed sites | Not alternate host-RD authentication. Keep separate from screen/input capability. |

## Related risks and practical boundary

- Hub binds `0.0.0.0` by default and uses HTTP locally; bearer tokens should traverse HTTPS/private trusted networks when remote. A Bubble account is powerful, especially a device owner.
- Model connections are JSON secrets in `model_connections.secret_json`. SecretBox protects password-manager/storage/connector tokens, but the ModelConnections class does not use it. Filesystem 0700/0600 is present; “all credentials encrypted at rest” would be inaccurate (QA-009).
- Host file tools are a separate broad authority: reading secrets or writing startup/config files can be consequential. They are on unless disabled locally and can transition from “ask once” to “tell.” Their permissions deserve a subsequent least-privilege redesign.
- A user-added remote-desktop URL/peer ID is not proof of login. Bubble can hand off to the user's own app, but the remote app must authenticate each connection. Core must not cache credentials, inject input, or silently set up that app.
- Dedicated agent VM desktops share files/OS identity/harness credentials. Per-agent display/browser isolation provides UX separation, not security separation.

Fix and re-test results are appended after implementation. No owner device or actual credential was used in these reproductions.

## Fix and re-test

Core now refuses creation of personal screen computers, screen roles, host screenshots/input/control/view tickets, host PTYs and native keyboard takeover with an actionable 410 response. Legacy records cannot serve cached frames or redeem old viewer tickets. Merely changing a feature flag, a screen code, `shareScreen`, `allowFullAccess`, or a legacy VNC port does not restore that authority.

The node independently refuses host computer actions except separately authorized `fs_*` file operations, host streaming/tunnels, screen unlock and PTYs. Spoofing a VM terminal with a native takeover request is refused too. Core no longer constructs native Mac/Windows/X11 host-control drivers or starts the built-in remote-desktop server. Dedicated VM drivers, screens, VNC and guest terminals remain. No installed third-party service, owner config or stored credential was deleted, changed or stopped.

Desktop screen/input permission prompts, auto-enable logic, tray screen/code controls, automatic RustDesk installation and CLI screen/RD setup entry points are removed or made inert. Web device sheets no longer offer Watch/Take over or screen switches; legacy personal thumbnails are suppressed. MCP no longer registers `device_run` or offers personal screen tools just because file access exists. Native harness execution in explicitly assigned working folders remains an intentional execution feature, with the trust limits described above.

The optional external RD feature is off by default, including legacy feature presets. It allows the user to add a link to their own already configured app and explicitly explains that sign-in happens there. Bubble does not relay that connection, supply its password, install a server or claim to verify external authentication. A general downloadable code-mod system remains missing; this is the existing declarative opt-in external-app feature, not a new mod loader.

[Re-test JSON](SECURITY_RETEST.json): fake node, `remoteDesktop: false`, owner and legacy personal screen record. Creation, control, screenshot, input, view and terminal requests all return **410**; unauthenticated attempts still fail; **zero control requests dispatched to the fake node**. No host viewer ticket can be minted. [Native device sheet](screens/59-fixed-device-no-host-control.png), [More without screen role](screens/60-fixed-device-more.png).

Automated regression coverage includes legacy caches/tickets, direct malicious hub protocol calls, spoofed VM takeover, inert legacy local switches, preserved VM terminal relay, file approvals/ownership and source desktop permission/menu checks. The separate VM ticket revocation issue (QA-010) remains; host removal does not fix its issuing-session binding. Owner OAuth, real personal screens and mobile hardware were not used.

A follow-up sweep removed the remaining personal-screen choices from Add Computer, both advanced agent creation pickers, Runs on, and device agent placement. A saved obsolete `screen` draft now fails locally before making a request; old device roles never make a personal screen the default. Six focused UI suites (56 tests) and typecheck pass. Existing legacy records remain intact; they do not confer control.

The final source sweep also removed obsolete `device_run` recommendations from the dedicated-VM shell tool description and oversized personal-file error. Existing MCP/device-file suites (22 tests) and typecheck pass; runtime host-control refusal is unchanged.
