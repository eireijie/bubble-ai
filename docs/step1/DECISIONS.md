# Step 1 product decisions

Branch `feat/step1-core-and-visuals`, based on `qa/full-audit` at `fdd5e81b`. The owner delegated product
authority for this step. Each product/UX choice is a `decision:` commit. Plumbing, fixes and styling are
separate `feat:` / `fix:` / `style:` commits. No decision deletes stored data, routes or capabilities, so
reverting one leaves every agent, device, computer, note and setting in place.

A decision is reverted by undoing the **`apps/web` part** of each commit in its set, newest first (see Revert
procedure). The hub and core are additive and stay, so every hub rule keeps enforcing after a UI revert: the
device owner's consent for shared computers, Thin placement, and grants. The sets below were recomputed and
checked at code commit `b841ab9b` (later commits change only docs and screenshots). Results are under Revert procedure.

## Decisions

| # | Decision | Why | Rejected alternatives | Commit · revert |
|---|---|---|---|---|
| S1 | **Devices have a visible role.** Server, Compute, Personal or Thin, set on the device. Lists show "Mac mini · Compute" with a line icon. The old "runs VMs / headless" choice becomes a "Hosts agent computers" switch, hidden for Thin. | The brief asks for explicit roles. A role label tells you what a machine is for at a glance, where a capability select did not. | Reusing the existing `role` column (`vms/screen/headless`) for the new meaning. That would silently re-interpret stored data. | `52cd8afc` · revert `674ee187` `169812da` `1c4a7c4c` `0f1e5157` `f8904e17` `503ea39a` `87ed13ef` `686eda68` `b4c8d32f` `15e9cde4` `96b8f970` `cc7d11f7` `6261c023` `427103ed` `26131a38` `16c758a1` `52cd8afc` (the workspace glance, the shared-computer list, role-picker fixes and the grant rows build on its role labels and files) |
| S2 | **A device's role is on its first screen; shorter control notice.** | Two taps deep hid the concept S1 introduces. The notice keeps the "no personal host control" guarantee and drops a sentence that duplicated More → Remote desktop. | Moving the whole role editor onto the first screen, which crowds the sheet. | `6261c023` · revert alone (web part). |
| S3 | **Several shared computers per workspace.** A "Shared computers" list on Computers marks the default, owners get "Make default", and a "New" action opens a sheet. That sheet only lists devices that can host computers (Thin and VM-less devices are shown disabled with the reason). | A business workspace may want a front-office desktop and a back-office desktop, or desktops on different machines. Agents keep their own device's sign-ins, so a computer per host is the natural unit. | A single global computer with more displays, which can't place work on a second machine. A per-agent VM for everyone, which costs too much memory. | `16c758a1` · revert `686eda68` `96b8f970` `cc7d11f7` `427103ed` `16c758a1` (the label, the owner-consent picker reasons and the 44px controls build on it; the hub keeps refusing unshared devices) |
| S4 | **Workspaces show whether they're personal or business.** The switcher caption reads "Personal · Owner" with a `User` or `Building2` icon. The New workspace form gets a Personal/Business control (default Business). Settings → Workspace gets a Kind control and an "At a glance" list (agents, devices by role, shared computers). | Keeps "Personal" and "Meadows" apart in people's heads. The overview answers "what's in this workspace?" without opening three pages. | Separate apps or accounts per workspace. Hiding workspaces entirely in Simple mode. | `26131a38` · revert `674ee187` `169812da` `1c4a7c4c` `0f1e5157` `f8904e17` `87ed13ef` `b4c8d32f` `26131a38` (the grant controls and their follow-ups sit in the same Settings → Workspace file) |
| S5 | **An agent's AI reads as app, model and place.** Agent settings show three rows (AI app, Model, Runs on) and one collapsed **Advanced** row. Advanced holds the account, model ID, effort, fast mode, "Can make sub-agents" (Workspace default / On / Off) and "Bring in an external agent". | People confused harness and model (owner feedback 2026-11-26). The three nouns map onto how Bubble actually works: program, model, machine. Nothing was removed. | One combined "AI" picker that hides which program runs. Separate tabs for each knob, as before. | `9e02e3cd` · revert `becf6909` `dad3cc23` `e45fd414` `53caed75` `1c1d2547` `a4e277e9` `e198aaec` `84a619db` `b360f06d` `9e02e3cd` (the creation form, picker, S12 and the 2026-12-19 New agent fixes build on its helpers) |
| S6 | **Creating an agent asks for name, AI and model; the rest is under More options.** The surface shows name/look, AI app, model and a one-line "Runs on …". Templates, role, effort, placement (including choosing among several shared computers), instructions, apps, skills and who-can-ask sit under one "More options". Thin devices are never offered. | The default path is three decisions. Power users are one click from every existing control. | Removing the advanced creation screen. Asking for placement up front. | `b360f06d` · revert `becf6909` `dad3cc23` `e45fd414` `53caed75` `1c1d2547` `a4e277e9` `e198aaec` `b360f06d` (S12 and the 2026-12-19 New agent fixes build on it) |
| S7 | **Advanced onboarding's controls screen is "Fine-tune your setup".** It was "Make room for bigger things", with nine long rows that scrolled off a 1440×900 screen. The same nine destinations are now grouped (AI · Devices · Memory and tools), each with a line icon and a caption of five words or fewer, laid out as two columns on desktop. | The old title didn't say what the screen does. The grouped list scans in one look and fits without scrolling. | Dropping rarely used rows such as 1Password and the remote desktop app. That would remove capability. | `60f5e053` · revert `becf6909` `16ca97e2` `708910eb` `60f5e053` (the copy commit's test covers the grouped screen; the 44px Back follows the copy commit in `Stage.tsx`) |
| S8 | **Shorter onboarding copy.** Simple/Advanced get one caption that follows the choice, and the AI step subtitles shrink to under eight words. The jargon links "Choose execution device" and "Keep current workspace" become "Pick a device" and "Keep current setup". The AI step keeps "Bubble never controls your personal desktop." | Owner feedback: people don't read. Every removed sentence was either a repeat or a "you can change this later". | Removing the personal-desktop guarantee from the AI step. | `708910eb` · revert `becf6909` `16ca97e2` `708910eb` (the 44px Back follows it in `Stage.tsx`) |
| S9 | **Explore menu with icons and plain labels.** Line icons, "Agent desktops" → "Computers" (the page's own title), no "(optional)" or "(advanced)" suffixes. | The menu now matches the destination titles and scans by shape. | Promoting these items into the sidebar, which brings back clutter. | `204b7ea0` · revert alone (web part). |
| S10 | **Memory home leads with your notes.** The intro and footnote paragraphs move behind a "Who can see notes?" info button. Rows say "Updated 2m" and show a folder only when it isn't the default Shared folder. | The page opened with two paragraphs and a column of identical "Shared" captions. | Removing the access explanation, which is still one click away. | `a4570081` · revert `efe5ce32` `79153d4d` `a4570081` (test and accessible-name follow-ups) |
| S11 | **Warm neutrals.** Neutral greys move from cool violet (hue 285) to warm stone (hue 60–85, chroma ≤ 0.010) in light and dark. Violet accent, status colours, agent colours and memory colours are unchanged. Contrast: muted text 9.1:1 (light) and 8.3:1 (dark) on content; faint text ≥ 3.8:1. | The brief asks for Grok Bot's calm with Bubble's own warmth, not a sterile clone. Warm neutrals make the violet and the bubble mascot read as the personality. | Recolouring the accent. A full theme rewrite. | `8caea199` · revert alone (web part). |
| S12 | **The + menu's New agent shows AI app and model up front.** S6 was applied only to the detailed builder; the sheet people actually open from + showed a name, a placement row and twelve colours, then created with hidden defaults. Now it is the compact form of the same New agent dialog: bubble and name, **AI app**, **Model**, a one-line **Runs on**, and one **More options** holding look, templates, role, effort, instructions, computer (shared computers offered to everyone, not only in Advanced), apps, skills, who can ask, Make it a team and Bring one in. Creation sends the visible AI app and model. With no default AI it reads "Choose an AI app…" and Create waits. | The review's V1: three decisions the person can see, not one plus hidden defaults. One form means choices carry into More options. | Keeping the colour chooser first. A separate "Advanced" dialog behind a second disclosure. | `1c1d2547` · revert `becf6909` `dad3cc23` `e45fd414` `53caed75` `1c1d2547` (the offline-model fix and the 2026-12-19 fixes edit the same form; see the note below) |
| S13 | **Owners let an agent into another workspace from its profile.** Agent → Who can message → **Other workspaces** lists each workspace it was let into, with **Can read** / **Can read and write** (the caption adds "public chats and shared notes", so writing shared notes is visible) and a remove button, plus "Let into another workspace" for workspaces the person also owns. The caption names the agent and its own workspace. The other workspace lists it under Settings → Workspace → **Agents from other workspaces** (from where, how far, what it reaches), where its owners can take it back. Its messages there read "Scout · Personal", also after the grant is taken back. | Grants did nothing and had no controls. The controls sit where people already decide who an agent talks to. | A separate Grants page. Letting a visitor into private channels or the whole vault. | `b4c8d32f` · revert `674ee187` `169812da` `1c4a7c4c` `0f1e5157` `f8904e17` `87ed13ef` `b4c8d32f` (the grant-row style, visitor names that survive revocation, the access wording and its test; the hub keeps enforcing and keeps the name snapshots) |

## Engineering choices (not product decisions, recorded for review)

- **Device role is a new column (`nodes.kind`), not a reuse of `nodes.role`.** A NULL kind is inferred: the home device reads as Server and everything else as Personal. Old hubs keep working unchanged.
- **Workspace kind (`workspaces.kind`) is migrated once.** The oldest workspace becomes `personal` and the rest `business`. A NULL kind is inferred the same way.
- **Shared computers are VMs with `config.shared`.** The existing `computers.shared` setting stays as the default pointer, so old clients still see one shared computer. Deleting the default moves the pointer to the next one.
- **Thin devices are enforced on the hub.** Thin devices never receive agents or computers, with a 409 at every placement path: create, PATCH, spawn (including its own-VM branch), import (checked before the device is asked and again after its answer), shared computers and saved defaults. A thin device can't be saved as the new-agent default; one saved earlier is skipped for the same eligible fallback every time. Making a device thin is refused while agents or computers are on it, and it clears chat placements on that device.
- **One device rule for every VM.** `vmHostProblem()` decides whether a person may put a VM on a device (in the workspace, not thin, theirs or shared by its owner, able to run VMs), for an ordinary VM and a shared computer alike. The New shared computer picker shows refused devices disabled, with the reason.
- **Automatic shared computers ask the same rule.** `sharedHostFor()` picks where a new shared computer goes (compute, then the home device, then the oldest) only among devices `vmHostProblem()` allows for the person asking: the caller on `/api/computers/shared` and `/shared/new`, the person a new or spawned agent is made for, or the agent's maker for a task that needs a screen and for adopting older agents. Agents with no recorded maker count as the workspace's only owner's; with several owners, only shared devices qualify for them. Marking a device Server is not consent. With nothing allowed the hub answers 403 naming the owner to ask (409 when nothing can run one) and makes no record.
- **Visitor names outlive grants.** The receiving workspace keeps a name snapshot per visiting agent (`visitor_names`: name, handle, look, home workspace name), saved when it's let in and whenever it posts, and kept after revocation or deletion. `GET /api/workspace/visitor-names` serves it to people only; it grants nothing. Granting or revoking broadcasts `grants_changed` to both workspaces so open lists reload.
- **The Model shown is the model saved.** New agent sends `model: null` for Auto (left out, the hub would fill in a saved model) and starts each AI app on its saved model.
- **Cross-workspace agent grants are enforced per request.** An agent names the other workspace with `x-bubble-workspace`; the hub looks the grant up on every request, so taking it back stops the same token at once, and no token carries the authority. Read covers the workspace's public channels and messages and its `shared/` notes (list, read, search). Edit adds posting in those channels and writing `shared/` notes. Everything else answers 403 (one list, `VISITOR_ROUTES`), and memory access caps a visitor at `shared/` and its grant (`Viewer.visiting`). A visitor's post doesn't join the chat or wake that workspace's agents; the visitor is never started from there and works from its own runs. People's sessions can't use the header. Agents with a grant get `workspaces_list` and `workspace_chat_*` / `workspace_memory_*` tools.
- **Role picker = hub policy.** `roleChangeDenial()` in core decides which role changes a person may make; the hub and the picker both call it, and disabled options say why.
- **Back navigation is a fix, not a decision.** Back goes to the previous in-app page, falls back to the old fixed target when there is none, and closing a pop-up pops its entries.

## Revert procedure

Work on a review branch. For a decision `Sx` with set `c1 c2 …` (newest first, as in the table):

```sh
for c in c1 c2 …; do git diff "$c^" "$c" -- apps/web | git apply -R --3way --index || break; done
git commit -m "Revert decision Sx (web)"
npm ci && npm run typecheck && npm run build && npm test
```

Only `apps/web` is undone. The hub, core and their tests stay, so hub-side protections remain whatever the UI shows.
A plain `git revert` of a mixed commit would also undo hub fixes (the shared-computer consent fix `1a3a88c2`,
Thin enforcement `7c570a3c`), which is why the sets are web-only.

**S5, S6 and S12** include the web side of three 2026-12-19 fixes to the same form: `e45fd414` (Auto sends
`model: null`), `dad3cc23` (Describe a look in New agent) and `becf6909` (44px shuffle). Reverting S12 brings back
the old sheet, which has its own "describe a look" and no model control. The detailed builder then has its
pre-fix Auto behaviour again (Auto can save the remembered model). The hub still honours an explicit `null`.
Re-applying `e45fd414` on top conflicts, so that would be a hand edit.

### Checked 2026-12-19 at `b841ab9b`

Each set was applied (web part, newest first) in a throwaway clone of `b841ab9b`. Then `npm run typecheck`, `npm run build` and
the full suite (`vitest run --maxWorkers=4`) ran in an empty environment with a throwaway HOME. Test counts drop where a set removes
the web tests its commits added.

| Decision | Applies at `b841ab9b` | Typecheck | Build | Full suite (files · tests passed · skipped) | Failed-file rerun |
|---|---|---|---|---|---|
| S1 | clean | pass | pass | 360 files · 3,280 passed · 2 skipped · 0 failed | — |
| S2 | clean | pass | pass | 365 files · 3,312 passed · 2 skipped · 0 failed | — |
| S3 | clean | pass | pass | 364 files · 3,305 passed · 2 skipped · 0 failed | — |
| S4 | clean | pass | pass | 362 files · 3,293 passed · 2 skipped · **4 timed out** | 19 passed (connectors, device-apps) |
| S5 | clean | pass | pass | 364 files · 3,290 passed · 2 skipped · **3 timed out** | 19 passed (connectors, device-apps) |
| S6 | clean | pass | pass | 364 files · 3,293 passed · 2 skipped · 0 failed | — |
| S7 | clean | pass | pass | 365 files · 3,310 passed · 2 skipped · 0 failed | — |
| S8 | clean | pass | pass | 365 files · 3,309 passed · 2 skipped · **1 timed out** | 7 passed (connectors) |
| S9 | clean | pass | pass | 365 files · 3,304 passed · 2 skipped · **8 timed out** | 48 passed (cloud-init, connectors, device-apps, greeting) |
| S10 | clean | pass | pass | 365 files · 3,310 passed · 2 skipped · **2 timed out** | 19 passed (connectors, device-apps) |
| S11 | clean | pass | pass | 365 files · 3,312 passed · 2 skipped · 0 failed | — |
| S12 | clean | pass | pass | 365 files · 3,299 passed · 2 skipped · 0 failed | — |
| S13 | clean | pass | pass | 363 files · 3,300 passed · 2 skipped · **3 timed out** | 19 passed (connectors, device-apps) |

Every failure in these runs was a timeout in hub or desktop tests that reach public hosts (`connectors`, `device-apps`, `greeting`,
`cloud-init`). The web-only sets don't change those tests or the code they run. Each such recipe was applied again and only its
failed files rerun; all of them passed (last column). Scripts: `/tmp/step1-revert-tools/` (not committed).

Review status: implemented under delegated authority. The owner has not yet accepted or rejected these decisions.
Visual changes were not mocked up in Claude Design first, because this run was autonomous. Before/after screenshots are in
`docs/step1/screens/` for that review.
