# Step 1 design guide

The rules every Step 1 UI change follows. They come from the owner's standing feedback (calm, sharp,
uncluttered, Grok Bot's spacing and structure, Bubble's own warmth) and from this step's brief.

## Simplicity without losing abilities

- **Surface = the default path.** Each screen shows what most people need. Everything else sits behind
  one quiet disclosure ("More options" / "Advanced", a chevron row, collapsed by default). Never delete
  a capability to reduce clutter; move it one click away.
- **Words.** A title (2–4 words), an optional one-line subtitle, row captions of six words or fewer.
  No explanatory paragraphs, no "You can change this later", no repeated labels (a section title and
  a row saying the same thing). Plain adult wording, no exclamation marks.
- **One primary action per screen.** Secondary actions are ghost/secondary buttons or menu items.
- **Show state, don't explain it.** A muted label after a name ("Mac mini · Compute") beats a sentence.

## Visual craft

- **Spacing.** Use the tokens in `apps/web/src/tokens.css` (4 8 12 16 20 24 32 40 48 64). 24 between
  groups, 12 between related items, 16 minimum to any window/panel edge (20 on phones). Let screens
  breathe: when in doubt, more space around groups, less chrome around items.
- **Type hierarchy.** Page/dialog title 20 semibold; section label 12 medium muted (sentence case, not
  uppercase shouting); row 14 (15 on phones); caption 12 muted, one line. Chat keeps its own sizes.
- **Card restraint.** No cards inside cards. Group rows in one bordered list (`--r-card` 12, hairline
  dividers) instead of one card per row. Surfaces are flat; shadows only on floating things (menus,
  pop-ups).
- **Shapes.** Cards 12, rows 10, buttons 8. Circles only for avatars and the back / + / voice
  controls; pills for the composer, search, chips and primary onboarding buttons.
- **Icons.** Plain lucide line icons at 16px (rows) / 18px (headers), `text-muted`. No coloured
  letter tiles or AI-looking glyph badges.
- **Colour and personality.** Ink on calm neutrals; Bubble violet (`--wisp`) marks app-level actions,
  the selected state and your own messages; each agent keeps its own colour. The bubble mascot and
  onboarding keep their motion; working UI (menus, tabs, pop-ups, settings) is instant.
- **Phones (390px).** Same hierarchy, 20px gutters, 44px minimum touch rows, no horizontal overflow.

## Device roles, workspaces and AI (vocabulary)

- **Workspace**: Personal (one person's own) or Business. Icons: `User` / `Building2`.
- **Device role**: Server (runs Bubble + memory vault, `Server`), Compute (always-on power, `Cpu`),
  Personal (your laptop/desktop, `Laptop`), Thin (light device, no heavy agents, `TabletSmartphone`).
  Labels and captions come from `DEVICE_KINDS` in `packages/core/src/devices.ts`.
- **Shared computers**: a workspace can have several; one is the default.
- **An agent's AI** reads as one line: *AI app · Model · Runs on* (e.g. "Claude Code · Sonnet 5.5 ·
  Mac mini"). Account, effort, fast mode, sub-agents, model ID and external-agent import live under
  Advanced.
