# Screenshots: after

- Source ref: `b841ab9b` (b841ab9b78eea70dacf3d4e778a1203ecfcd7894)
- Captured: 2026-12-19T04:17:44.505Z

Desktop 1440x900 at 1x; phone 390x844 at 2x (mobile emulation, touch). Animations are off; random names and looks use a fixed seed.
Onboarding shots come from fresh hubs (no account, nothing seeded). Everything else comes from one seeded throwaway hub, a small bakery called Meadows:

- 5 devices, all offline records (Bakery Back-office PC (role: unset), Front counter tablet (role: thin), Kitchen Mac mini (role: compute), Maya's MacBook Air (role: personal), Sam's laptop (role: unset)); Step 1 device roles set through the API; 2 shared computers created through the API on the Kitchen Mac mini ("Shared computer", "Front office desktop"), plus 1 older stopped VM record ("Shared bakery desktop", used by the agent Fern) written directly into the throwaway database; 3 agents (Scout on claude-code, Atlas on codex, Fern on hermes); 1 channel + 1 direct chat with agent-authored messages; 6 memory notes; 2 workspaces; 1 member (Sam Baker) who owns the device Sam's laptop; cross-workspace grants: Pip (an agent of Maya's Side Projects) can read and post in Meadows and posted one message in bakery-ops through that grant; Scout can read in Maya's Side Projects
- No live hardware, VM or model was involved: devices are offline records (their capabilities are written into the throwaway database), shared computers are stopped records in that database, and agents never ran. Nothing here validates a real device, VM or AI model.

Clock-dependent text (message times, 'last seen') differs between runs.

| File | What it shows | Status |
| --- | --- | --- |
| `desktop/01-onboard-account.png` | First screen on a fresh hub, before an account exists (#/setup/<code>) | ok |
| `desktop/02-onboard-simple-agent.png` | Onboarding step 1 'Meet your agent', Simple selected (#/welcome) | ok |
| `desktop/03-onboard-simple-ai.png` | Simple step 2 'Connect AI' (click Continue) | ok |
| `desktop/04-onboard-simple-ai-more.png` | Simple step 2 with 'More AI options' expanded | ok |
| `desktop/05-onboard-advanced-agent.png` | Back to step 1, Advanced selected | ok |
| `desktop/06-onboard-advanced-ai.png` | Advanced 'Choose AI' harness list | ok |
| `desktop/07-onboard-advanced-ai-picked.png` | Advanced AI step with a harness picked (Claude Code), showing what it needs | ok |
| `desktop/08-onboard-advanced-where.png` | Advanced 'Where should it work?' (click Connect AI later) | ok |
| `desktop/09-onboard-advanced-controls.png` | Advanced 'Fine-tune your setup' screen | ok |
| `desktop/09-onboard-advanced-controls-end.png` | Advanced 'Fine-tune your setup' screen (scrolled to the bottom) | ok |
| `desktop/10-onboard-advanced-goals.png` | Advanced 'Introduce yourself' screen | ok |
| `desktop/10-onboard-advanced-goals-end.png` | Advanced 'Introduce yourself' screen (scrolled to the bottom) | ok |
| `desktop/11-onboard-first-chat.png` | Finishing onboarding opens the first chat (click Skip and open chat) | ok |
| `desktop/20-chat-channel.png` | A channel with people and agent messages; sidebar visible on desktop | ok |
| `desktop/21-chat-direct.png` | A direct chat with an agent | ok |
| `desktop/23-chat-info.png` | Chat header opened (group chat info) | ok |
| `desktop/30-explore-menu.png` | The Explore menu opened from the rail | ok |
| `desktop/31-marketplace.png` | Marketplace page (#/marketplace) | ok |
| `desktop/32-marketplace-skills.png` | Marketplace, Skills section | ok |
| `desktop/40-agents-list.png` | Agents list (#/agents) | ok |
| `desktop/41-new-agent.png` | The primary New agent flow, opened from the + menu (New agent) | ok |
| `desktop/42-new-agent-describe.png` | New agent > More options > Look: 'a green bubble with a beanie' described, four looks to pick from (name, AI and model unchanged above) | ok |
| `desktop/42-new-agent-more.png` | New agent flow with its 'More options' disclosure expanded | ok |
| `desktop/42-new-agent-more-end.png` | New agent flow with its 'More options' disclosure expanded (scrolled to the bottom) | ok |
| `desktop/43-agent-overview.png` | Agent profile overview (Scout, Claude Code) | ok |
| `desktop/44-agent-ai.png` | Agent > AI settings tab while the agent's device is offline | ok |
| `desktop/45-agent-device.png` | Agent device / computer tab | ok |
| `desktop/46-agent-overview-codex.png` | Agent profile overview (Atlas, Codex) | ok |
| `desktop/47-agent-other-workspaces.png` | Agent > Who can message, with Other workspaces: Scout let into Maya's Side Projects (Can read), the reach (public chats and shared notes), and Let into another workspace | ok |
| `desktop/50-workspace-settings.png` | Workspace settings page (#/settings/general): kind, at a glance, and Agents from other workspaces (Pip, from Maya's Side Projects) | ok |
| `desktop/50-workspace-settings-end.png` | Workspace settings page (#/settings/general): kind, at a glance, and Agents from other workspaces (Pip, from Maya's Side Projects) (scrolled to the bottom) | ok |
| `desktop/51-workspace-switcher.png` | Switch-workspace list (command palette, Switch workspace) | ok |
| `desktop/52-profile.png` | Profile / settings home (#/settings) | ok |
| `desktop/60-devices.png` | Settings > Devices list (#/settings/devices) | ok |
| `desktop/61-computers.png` | Computers grid (#/computers) | ok |
| `desktop/62-device-page.png` | One device's page (MacBook, offline) | ok |
| `desktop/63-computer-page.png` | The shared computer's page (record only, stopped) | ok |
| `desktop/64-shared-computer-new.png` | Computers > the 'New shared computer' picker sheet | ok |
| `desktop/65-device-role-member.png` | A member's own device page (Sam's laptop, offline) signed in as that member (the role picker as the owner of the device sees it) | ok |
| `desktop/66-device-role-owner-view.png` | The same member-owned device page, signed in as the workspace owner (Maya) | ok |
| `desktop/67-nav-back-refresh.png` | Navigation sequence: device page, then the shared computer page, then browser Back, then a page refresh. Shows the device page it lands on | ok |
| `desktop/68-device-role-picker.png` | Sam's laptop (a member's Personal device) > More, as the workspace owner: the Role row says 'Only Sam Baker can change this.' (the native select's options: Server enabled; Compute, Personal and Thin disabled with that reason; recorded by hit-areas.mjs in HIT-AREAS.json) | ok |
| `desktop/69-chat-visitor-revoked.png` | bakery-ops after Pip's grant into Meadows was taken back: Pip's earlier message still reads 'Pip · Maya's Side Projects' (the grant is restored after the picture) | ok |
| `desktop/70-memory-home.png` | Memory home (#/vault) | ok |
| `desktop/71-memory-note.png` | One memory note open | ok |
| `phone/01-onboard-account.png` | First screen on a fresh hub, before an account exists (#/setup/<code>) | ok |
| `phone/02-onboard-simple-agent.png` | Onboarding step 1 'Meet your agent', Simple selected (#/welcome) | ok |
| `phone/03-onboard-simple-ai.png` | Simple step 2 'Connect AI' (click Continue) | ok |
| `phone/04-onboard-simple-ai-more.png` | Simple step 2 with 'More AI options' expanded | ok |
| `phone/05-onboard-advanced-agent.png` | Back to step 1, Advanced selected | ok |
| `phone/06-onboard-advanced-ai.png` | Advanced 'Choose AI' harness list | ok |
| `phone/07-onboard-advanced-ai-picked.png` | Advanced AI step with a harness picked (Claude Code), showing what it needs | ok |
| `phone/08-onboard-advanced-where.png` | Advanced 'Where should it work?' (click Connect AI later) | ok |
| `phone/09-onboard-advanced-controls.png` | Advanced 'Fine-tune your setup' screen | ok |
| `phone/09-onboard-advanced-controls-end.png` | Advanced 'Fine-tune your setup' screen (scrolled to the bottom) | ok |
| `phone/10-onboard-advanced-goals.png` | Advanced 'Introduce yourself' screen | ok |
| `phone/10-onboard-advanced-goals-end.png` | Advanced 'Introduce yourself' screen (scrolled to the bottom) | ok |
| `phone/11-onboard-first-chat.png` | Finishing onboarding opens the first chat (click Skip and open chat) | ok |
| `phone/20-chat-channel.png` | A channel with people and agent messages; sidebar visible on desktop | ok |
| `phone/21-chat-direct.png` | A direct chat with an agent | ok |
| `phone/22-chat-list.png` | Phone chat list (#/chats) | ok |
| `phone/23-chat-info.png` | Chat header opened (group chat info) | ok |
| `phone/31-marketplace.png` | Marketplace page (#/marketplace) | ok |
| `phone/32-marketplace-skills.png` | Marketplace, Skills section | ok |
| `phone/40-agents-list.png` | Agents list (#/agents) | ok |
| `phone/41-new-agent.png` | The primary New agent flow, opened from the + menu (New agent) | ok |
| `phone/42-new-agent-describe.png` | New agent > More options > Look: 'a green bubble with a beanie' described, four looks to pick from (name, AI and model unchanged above) | ok |
| `phone/42-new-agent-more.png` | New agent flow with its 'More options' disclosure expanded | ok |
| `phone/42-new-agent-more-end.png` | New agent flow with its 'More options' disclosure expanded (scrolled to the bottom) | ok |
| `phone/43-agent-overview.png` | Agent profile overview (Scout, Claude Code) | ok |
| `phone/44-agent-ai.png` | Agent > AI settings tab while the agent's device is offline | ok |
| `phone/45-agent-device.png` | Agent device / computer tab | ok |
| `phone/46-agent-overview-codex.png` | Agent profile overview (Atlas, Codex) | ok |
| `phone/47-agent-other-workspaces.png` | Agent > Who can message, with Other workspaces: Scout let into Maya's Side Projects (Can read), the reach (public chats and shared notes), and Let into another workspace | ok |
| `phone/50-workspace-settings.png` | Workspace settings page (#/settings/general): kind, at a glance, and Agents from other workspaces (Pip, from Maya's Side Projects) | ok |
| `phone/50-workspace-settings-end.png` | Workspace settings page (#/settings/general): kind, at a glance, and Agents from other workspaces (Pip, from Maya's Side Projects) (scrolled to the bottom) | ok |
| `phone/52-profile.png` | Profile / settings home (#/settings) | ok |
| `phone/60-devices.png` | Settings > Devices list (#/settings/devices) | ok |
| `phone/61-computers.png` | Computers grid (#/computers) | ok |
| `phone/62-device-page.png` | One device's page (MacBook, offline) | ok |
| `phone/63-computer-page.png` | The shared computer's page (record only, stopped) | ok |
| `phone/64-shared-computer-new.png` | Computers > the 'New shared computer' picker sheet | ok |
| `phone/65-device-role-member.png` | A member's own device page (Sam's laptop, offline) signed in as that member (the role picker as the owner of the device sees it) | ok |
| `phone/66-device-role-owner-view.png` | The same member-owned device page, signed in as the workspace owner (Maya) | ok |
| `phone/67-nav-back-refresh.png` | Navigation sequence: device page, then the shared computer page, then browser Back, then a page refresh. Shows the device page it lands on | ok |
| `phone/68-device-role-picker.png` | Sam's laptop (a member's Personal device) > More, as the workspace owner: the Role row says 'Only Sam Baker can change this.' (the native select's options: Server enabled; Compute, Personal and Thin disabled with that reason; recorded by hit-areas.mjs in HIT-AREAS.json) | ok |
| `phone/69-chat-visitor-revoked.png` | bakery-ops after Pip's grant into Meadows was taken back: Pip's earlier message still reads 'Pip · Maya's Side Projects' (the grant is restored after the picture) | ok |
| `phone/70-memory-home.png` | Memory home (#/vault) | ok |
| `phone/71-memory-note.png` | One memory note open | ok |

Phone only (no desktop equivalent): 22-chat-list.

Not captured on the phone, by design:
- 30-explore-menu: phones have no Explore button: the Marketplace tab (31) is the equivalent
- 51-workspace-switcher: the command palette (Cmd+K) is a keyboard shortcut; on phones the workspace list is on the workspace settings page (50)
