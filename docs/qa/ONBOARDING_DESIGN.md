# Onboarding decision and evidence

2026-12-17. Research used public documentation, not paid accounts or a claimed hands-on test of competitors. Google browser search encountered a CAPTCHA; the available web-search tool supplied the primary pages below. Bubble's existing Simple and Advanced paths were both walked in a disposable hub before this decision: account → name → mode → desktop placement → AI → networking; Advanced then added goals/style/check-ins. Neither reached a working AI when setup was skipped. Back was disabled after the AI step opened a chat. Simple still exposed infrastructure, and Advanced mostly meant picking goals, rather than controlling execution.

## Research

| Product / primary source | Documented behavior | Lesson for Bubble |
|---|---|---|
| [Grok Bot onboarding](https://grok.com/help/grok-bot/onboarding) | Name a bot, define its role and approval boundaries, begin with a small checkable task. Plugins and routines are added when needed. | Identity and first useful task should precede integrations. The public guide does not prove the exact conversational first-run animation described by the owner. |
| [OpenClaw onboarding](https://docs.openclaw.ai/start/onboarding-overview), [CLI wizard](https://docs.openclaw.ai/wizard) | Establish and verify inference first; existing CLI authentication can be reused. Classic/manual configuration remains available; optional channel setup follows inference. | A sign-in indicator alone is insufficient. Keep a real-answer readiness gate and defer network/channel choices. Do not copy its CLI-first presentation into Simple. |
| [OpenMausBot installation](https://docs.openmausbot.com/docs/getting-started/installation), [first bot](https://docs.openmausbot.com/docs/getting-started/first-bot) | Reuse available AI; otherwise foreground Claude, ChatGPT and OpenCode. One initial helper opens chat, with settings and specialist bots added later. | One named helper should get the person started. AI, personality and working-folder settings should remain editable afterward. |
| [T3 Code welcome](https://t3.codes/docs/welcome-page) | One verified agent suffices; provider installation/sign-in has explicit numbered progress. Imports and phone setup are optional; setup can be reopened. | Show progress, cancel/retry and an honest enter-without-AI escape. Avoid importing other app data automatically. |
| [Muse getting started](https://www.meta.com/help/superintelligence/1331373868832401/) | Account sign-in leads to Chat. Requests and follow-ups shape tasks; side chats organize topics and preserve context. | A continuing conversation is the product's center. Configuration should help that conversation rather than become the destination. |
| [Claude Duet getting started](https://support.claude.com/en/articles/17631495-get-started-with-claude-duet) | Existing Claude memory/skills/connectors carry over. Connect apps, then describe work; its cloud computer can continue while the client is closed. | Preserve context when changing modes. Explain that always-on work needs an awake execution device; do not imply a sleeping local server works. |
| [ChatGPT dots](https://learn.chatgpt.com/docs/dots), [official setup walkthrough](https://developers.openai.com/training/walkthroughs/dots/get-started) | Name/customize a persistent assistant, connect tools, give a small checkable task, continue across devices. Cloud computer and browser support ongoing work. | Keep identity and shared memory stable across desktop/mobile and harness changes. Connect only the capabilities the task needs. |

All owner-named products above had identifiable primary documentation. “Openbot” is ambiguous; no separate product-specific flow is asserted. Research supports the patterns above, not a claim that Bubble can inherit another product's cloud infrastructure or subscription.

## Final design

Both paths configure the same agent, provider connections, device records, vault and permissions. Mode is a personal display preference, never a command to disable installed features or reset existing defaults. Existing agents and data remain intact. All steps save their place; Back returns to the previous displayed step, including after AI verification and after returning from a settings panel.

### Shared entry

Desktop welcome leads with **On this computer · no Bubble hosting fee**, with Cloud and Join retained as explicit alternatives. Running an AI program is described separately from controlling a person's desktop. Cloud pricing is an estimate, never a free local feature. The local account page explains where the account lives and that Bubble does not send recovery email.

### Simple (default)

1. **Meet your agent.** Suggested editable name and named color choices. A compact Simple/Advanced choice defaults to Simple; no separate mode page. Explain that setup uses workspace files and shared memory, and that a model provider may charge for inference.
2. **Connect AI.** Prefer an already usable route, foreground Claude/ChatGPT, with other engines folded under “More AI options.” A connected desktop supplies its execution device; a web install without an executor has a direct connect action. Installation, provider sign-in and first real greeting share the existing setup implementation. No personal screen control, network setup, app scan, permissions prompt or automatic cloud purchase.
3. **Chat.** Open only after verified greeting, or an explicitly labeled **Explore without AI** escape with persistent repair actions. Ask one useful question at a time; do the requested work before collecting optional preferences. Apps, phone, routines, password manager and private desktops are introduced in context. No mandatory tour.

### Advanced

1. **Meet your agent.** Same durable identity, choose Advanced.
2. **AI and model.** All supported harnesses are visible: Claude Code, Codex, Hermes, OpenCode and installable/custom device engines. Use the same verification, account scopes and retry behavior. Model/effort/options open the existing agent AI editor; no duplicate configuration store.
3. **Workspace.** Choose chat/workspace files, or a private shared Linux desktop with a separate display/browser profile per agent. Select the execution device in the existing device editor. Explain the VM-engine prerequisite; never offer a person's real desktop as a Bubble computer. Skip keeps the current placement.
4. **Access and extensions.** Actionable entries for server/execution devices, private desktops, memory folder/import/access, 1Password, skills/apps/community mods, permissions and external remote desktop. Each opens the same later settings panel, then returns here. Optional permissions are requested only by the feature that needs them. Skip changes nothing.
5. **Introduce yourself (optional).** Existing goals/style form; no unsolicited check-in by default. The preview is exactly the message sent; Skip opens chat without sending. Errors remain visible and retryable.

The AI step cannot manufacture credentials or install an untrusted engine silently. Without an authorized provider account or ready executor, the truthful outcome is “needs setup,” never a simulated AI answer presented as readiness.

## Verification

New-step screenshots and back/refresh/mode-switch checks are recorded in [RETEST.md](RETEST.md). Provider OAuth, actual cloud provisioning, physical phones and OS permission prompts require disposable accounts/devices and are not claimed from a rendered page. Research is a design input; final implementation evidence is listed separately in the retest ledger.
