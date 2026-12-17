/**
 * Optional features an organization adds from the Marketplace (each is an ordinary item there, in
 * its section). Everything that needs setup or adds screens lives here, so a new organization starts small.
 */

export const FEATURE_KEYS = ["background", "routines", "teach", "tasks", "buddy", "invite", "remoteDesktop", "storage", "code", "apple"] as const;
export type FeatureKey = (typeof FEATURE_KEYS)[number];
export type Features = Record<FeatureKey, boolean>;

/** The Marketplace section an item sits in. */
export type FeatureSection = "apple" | "computer" | "files" | "own" | "people";
export const FEATURE_SECTIONS: readonly FeatureSection[] = ["apple", "computer", "files", "own", "people"];
export const FEATURE_SECTION_TITLE: Record<FeatureSection, string> = { apple: "Apple", computer: "This computer", files: "Files", own: "Working on their own", people: "People and work" };

export const FEATURE_INFO: Record<FeatureKey, { name: string; description: string; /** a few words for its Marketplace row */ words: string; section: FeatureSection; group: "own" | "many" | "extras" }> = {
  background: { name: "Background agents", description: "Agents check your apps on their own and message you first.", words: "They check in first", section: "own", group: "own" },
  routines: { name: "Routines", description: "Run a task on a schedule, like a morning summary.", words: "Work on a timer", section: "own", group: "own" },
  teach: { name: "Teach a task", description: "Do something once while an agent watches, and it becomes a skill.", words: "Show it once", section: "computer", group: "own" },
  tasks: { name: "Tasks board", description: "Give out work and track it from start to done.", words: "Hand out work", section: "people", group: "many" },
  buddy: { name: "Desk buddy", description: "A small bubble on your desktop that shows what your agents are up to.", words: "Bubble on your desktop", section: "computer", group: "extras" },
  invite: { name: "Invite people", description: "Let other people into this workspace. Adds a People page and lets agents answer more than just you.", words: "Bring people in", section: "people", group: "extras" },
  remoteDesktop: { name: "Remote desktop", description: "Open your own remote-desktop app. Configure it and sign in there first; Bubble AI supplies no screen control.", words: "Reach your computers", section: "computer", group: "extras" },
  storage: { name: "Storage", description: "Let agents use files on your Nextcloud, NAS, Google Drive or Dropbox.", words: "Nextcloud, NAS, Google Drive, Dropbox", section: "files", group: "extras" },
  apple: { name: "Apple", description: "Let agents use Messages (iMessage and SMS), Contacts, Calendar, Reminders and Location through your Mac and iPhone.", words: "iMessage, Contacts, Calendar, Reminders, Location", section: "apple", group: "extras" },
  code: { name: "Code", description: "A terminal view where agents code side by side and you can jump in.", words: "Terminals, side by side", section: "computer", group: "extras" },
};

/**
 * What makes agents work on their own: checks, schedules and taught skills. On by default, in
 * Simple too; an agent with nothing to watch still costs nothing (the hub skips its checks).
 */
export const CORE_MODS: readonly FeatureKey[] = ["background", "routines", "teach"];

/** Items that are on unless someone turns them off, even in Simple and for organizations from before they existed. */
const ON_UNLESS_REMOVED: readonly FeatureKey[] = ["code", ...CORE_MODS];

/** Version of the stored defaults; a stored set without it is from before CORE_MODS were on by default. */
export const FEATURES_VERSION = 2;

/**
 * A stored set from before CORE_MODS were on by default: Simple stored them all off, so an
 * organization that has all three off never chose that and gets them on. One that has any of them
 * on chose for itself and is kept as it is. Returns the set to store (with its version), or null
 * when nothing needs changing.
 */
export function upgradeStoredFeatures(stored: (Partial<Features> & { v?: number }) | null | undefined): (Partial<Features> & { v: number }) | null {
  if (!stored || (stored.v ?? 0) >= FEATURES_VERSION) return null;
  const untouched = CORE_MODS.every((k) => stored[k] !== true);
  return { ...stored, ...(untouched ? on(CORE_MODS) : {}), v: FEATURES_VERSION };
}

/** Items kept out of the Marketplace (and agents' list) until their screens are built: none now. */
export const UNLISTED_FEATURES: readonly FeatureKey[] = [];

/**
 * Items that widen what agents can reach (personal data, other people, the network, a shell, the
 * screen). An agent can ask to turn one on, but it only turns on once the person approves the card;
 * the rest (and removing any) an agent may change directly, with an Undo.
 */
export const MODS_NEED_OK: readonly FeatureKey[] = ["background", "teach", "invite", "remoteDesktop", "storage", "code", "apple"];

/** Items that stay out until someone adds them, even for organizations from before Features. */
const OFF_UNTIL_ADDED: readonly FeatureKey[] = ["storage", "apple", "remoteDesktop"];

const all = (on: boolean) => Object.fromEntries(FEATURE_KEYS.map((k) => [k, on])) as Features;
const on = (keys: readonly FeatureKey[]) => Object.fromEntries(keys.map((k) => [k, true])) as Partial<Features>;

/** Simple turns everything off but the items that are on unless removed (agents working on their own, and Code); Everything turns it all on, apart from items that need setting up first. */
export const FEATURE_PRESETS = { simple: { ...all(false), ...on(ON_UNLESS_REMOVED) } as Features, everything: { ...all(true), ...Object.fromEntries(OFF_UNTIL_ADDED.map((k) => [k, false])) } as Features } as const;

/**
 * Organizations made before Features existed keep everything on, so nothing they use disappears;
 * new ones store an explicit set (Simple unless the person picks otherwise).
 */
export function resolveFeatures(stored: Partial<Features> | null | undefined): Features {
  if (!stored) return { ...FEATURE_PRESETS.everything };
  return { ...all(false), ...on(ON_UNLESS_REMOVED), ...Object.fromEntries(Object.entries(stored).filter(([k, v]) => (FEATURE_KEYS as readonly string[]).includes(k) && typeof v === "boolean")) };
}
