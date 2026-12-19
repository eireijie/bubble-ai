// Seeds hub B (the "in-app" hub) with a small, neutral demo workspace: a bakery called Meadows.
// Run from inside the snapshot so it can import the app's own packages and better-sqlite3:
//   cd <snapshot> && node --import tsx <tools>/seed.mjs --base http://127.0.0.1:4872 --data <dataDir> --src <snapshot> --out ctx.json
// Uses the HTTP API wherever possible. Two things have no API without a real device or model, so they are
// written straight into the hub's SQLite file (which is a throwaway, in the temp dir): what the two
// offline devices report they can do, and the shared computer record.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { api, assertIsolatedEnv } from "./lib.mjs";

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const base = arg("base"), dataDir = arg("data"), src = arg("src"), out = arg("out");
if (!base || !dataDir || !src || !out) throw new Error("usage: seed.mjs --base URL --data DIR --src SNAPSHOT --out ctx.json [--tmp RUNDIR]");
const tmp = arg("tmp");
if (tmp) assertIsolatedEnv(process.env, tmp, "seed.mjs"); // names only if it fails
const require = createRequire(path.join(src, "package.json"));

const OWNER = { email: "maya@meadows.test", name: "Maya Fields", password: "meadows-demo-1" };
const WORKSPACE = "Meadows Bakery";

// --- 1. the account ---------------------------------------------------------
const code = fs.readFileSync(path.join(dataDir, "setup-code"), "utf8").trim();
const setup = await api(base, "POST", "/api/setup", { body: { ...OWNER, workspaceName: WORKSPACE, features: "simple", setupCode: code } });
let token = setup.token;
const workspaceId = setup.workspace.id;
const A = (m, r, body) => api(base, m, r, { token, body });

// a second workspace so the switcher has something to show; then back to Meadows
let sideId = null;
await A("POST", "/api/orgs", { name: "Maya's Side Projects", features: "simple" }).then((r) => { token = r.token; sideId = r.org?.id ?? null; });
token = (await A("POST", `/api/orgs/${workspaceId}/switch`)).token;

// --- 2. memory notes (the shared vault) ---------------------------------------
const notes = {
  "shared/Meadows Bakery.md": `---\ntitle: Meadows Bakery\n---\n# Meadows Bakery\n\nA neighbourhood bakery with one shop, a small team of five, and a Saturday farmers market stall.\n\n- Open Tuesday to Sunday, 7am to 3pm\n- Ovens start at 4am; the first loaves are out by 6:15\n- See [[Menu and Prices]], [[Suppliers]] and [[Weekly Schedule]]\n`,
  "shared/Menu and Prices.md": `---\ntitle: Menu and Prices\n---\n# Menu and Prices\n\n| Item | Price |\n| --- | --- |\n| Country sourdough | $7.50 |\n| Seeded rye | $8.00 |\n| Butter croissant | $3.75 |\n| Cardamom bun | $4.25 |\n| Oat cookie | $2.50 |\n\nSeasonal specials change on the first of each month. Starter care is in [[Sourdough Starter Care]].\n`,
  "shared/Suppliers.md": `---\ntitle: Suppliers\n---\n# Suppliers\n\n- **Hollis Mill**: flour, delivered Monday and Thursday\n- **Green Gate Dairy**: butter and milk, delivered daily before 5am\n- **Birchwood Farm**: eggs and seasonal fruit\n\nOrder cut-off for Hollis Mill is Sunday 6pm. Back to [[Meadows Bakery]].\n`,
  "shared/Weekly Schedule.md": `---\ntitle: Weekly Schedule\n---\n# Weekly Schedule\n\n- Monday: closed, deep clean and flour delivery\n- Tuesday to Friday: regular baking, two bakers on\n- Saturday: farmers market stall opens at 8am\n- Sunday: short day, close at 1pm\n\nStaff holidays are tracked in [[Customer Preferences]] notes only when they affect orders.\n`,
  "shared/Customer Preferences.md": `---\ntitle: Customer Preferences\n---\n# Customer Preferences\n\n- The corner cafe takes 12 croissants every weekday morning\n- Mrs. Alder prefers her rye sliced thin\n- The school fair order (60 cookies) comes in the first week of June\n- Nut allergies: always label the cardamom buns, they share a tray with the almond twists\n`,
  "shared/Sourdough Starter Care.md": `---\ntitle: Sourdough Starter Care\n---\n# Sourdough Starter Care\n\nFeed the house starter at 9pm and again at 4am. Equal parts flour and water by weight. If it smells sharp, feed twice before using.\n\nUsed for every loaf on the [[Menu and Prices]] list.\n`,
};
for (const [p, content] of Object.entries(notes)) await A("PUT", "/api/vault/note", { path: p, content, message: "Add demo note" });

// --- 3. devices (offline records; nothing connects) ---------------------------
const mac = (await A("POST", "/api/nodes", { name: "Maya's MacBook Air" })).node;
const pc = (await A("POST", "/api/nodes", { name: "Bakery Back-office PC" })).node;

// --- 4. what those devices report + the shared computer (direct DB, throwaway file) ------
const Database = require("better-sqlite3");
const db = new Database(path.join(dataDir, "wisp.db"));
db.pragma("busy_timeout = 5000");
const iso = new Date().toISOString();
const caps = (platform, arch, vmOk) => JSON.stringify({ platform, arch, memoryGb: 16, screen: { ok: true, detail: "Screen sharing is available", off: true }, vm: vmOk ? { ok: true, detail: "Ready", engine: "docker", image: "ready" } : { ok: false, detail: "Install Docker to run a shared computer here." } });
db.prepare("UPDATE nodes SET capabilities_json = ?, last_seen = ? WHERE id = ?").run(caps("darwin", "arm64", true), iso, mac.id);
db.prepare("UPDATE nodes SET capabilities_json = ?, last_seen = ? WHERE id = ?").run(caps("win32", "x64", false), iso, pc.id);
const computerId = "cmp_demo_shared";
db.prepare("INSERT INTO computers (id, workspace_id, name, kind, node_id, config_json, status, status_text, created_at) VALUES (?, ?, ?, 'vm', ?, ?, 'stopped', 'Stopped', ?)")
  .run(computerId, workspaceId, "Shared bakery desktop", mac.id, JSON.stringify({ resolution: "1280x800", cpus: 2, memoryGb: 4 }), iso);
db.close();

// --- 5. three agents on different harnesses -----------------------------------
const look = (color, eyes, hat, accessory) => ({ shape: "classic", color, eyes, mouth: "smile", cheeks: false, hat, accessory, motion: "still", bubble: "round" });
const make = (body) => A("POST", "/api/agents", { greet: "later", ...body });
const scout = await make({ handle: "scout", name: "Scout", harness: "claude-code", model: "claude-sonnet-5-5", nodeId: mac.id, instructions: "You watch the order inbox and keep the prep list up to date for the bakery.", settings: { role: "Orders and prep", appearance: look("#6cc4ff", "dots", "none", "none") } });
const atlas = await make({ handle: "atlas", name: "Atlas", harness: "codex", model: "gpt-6-luna", nodeId: pc.id, instructions: "You keep the bakery's books tidy: supplier invoices, weekly totals, and reminders.", settings: { role: "Books and suppliers", appearance: look("#ffc04d", "happy", "none", "glasses") } });
const fern = await make({ handle: "fern", name: "Fern", harness: "hermes", nodeId: mac.id, computerId, instructions: "You research new recipes and write the weekly newsletter for customers.", settings: { role: "Newsletter and recipes", appearance: look("#74dba6", "sparkle", "none", "none") } });

// --- 6. a channel with people and agent messages --------------------------------
const chan = await A("POST", "/api/channels", { name: "bakery-ops", topic: "Orders, prep and supplier chatter", members: [scout, atlas, fern].map((a) => ({ kind: "agent", id: a.id })) });
const say = (t, channelId, body) => api(base, "POST", `/api/channels/${channelId}/messages`, { token: t, body: { body } });
const agentToken = async (a) => (await A("POST", `/api/agents/${a.id}/token`)).token;
const [ts, ta, tf] = await Promise.all([scout, atlas, fern].map(agentToken));
const conversation = [
  ["me", "Morning! Saturday market is coming up, so let's plan the bake."],
  [ts, "Morning Maya. Here is the draft prep list for Saturday:\n\n- 40 country sourdough\n- 24 seeded rye\n- 60 butter croissants\n- 36 cardamom buns\n\nThe corner cafe standing order of 12 croissants is already included."],
  ["me", "Looks right. Can we bump the cardamom buns, they sold out last week?"],
  [ts, "Done: cardamom buns are now 48. That adds about 2 kg of flour to the Hollis Mill order."],
  [ta, "I checked the supplier sheet. The Hollis Mill cut-off is Sunday 6pm, so the order can go out tomorrow. Estimated cost is $412.80, about $20 more than last week."],
  ["me", "Fine, go ahead and queue it for my review."],
  [tf, "While you two sort the order, I drafted this week's newsletter: a short note about the new cardamom bun, plus the market hours. It's saved in the memory vault for you to read."],
];
for (const [who, text] of conversation) await say(who === "me" ? token : who, chan.id, text);

// a direct message with Scout, so the chat list has more than one row
const dm = await A("POST", `/api/dm/${scout.id}`);
await say(token, dm.id, "Can you remind me which supplier delivers on Thursdays?");
await say(ts, dm.id, "Hollis Mill delivers flour on Monday and Thursday. Green Gate Dairy comes every morning before 5am.");

// --- 7. Step 1 foundation (only on hubs that have it; the BEFORE commit skips this) -------------
// device roles and several shared computers: an always-on Mac mini for compute, a thin front-counter tablet
const hasStep1 = await A("GET", "/api/computers/shared").then(() => true, () => false);
if (hasStep1) {
  const mini = (await A("POST", "/api/nodes", { name: "Kitchen Mac mini" })).node;
  const till = (await A("POST", "/api/nodes", { name: "Front counter tablet" })).node;
  const db2 = new Database(path.join(dataDir, "wisp.db"));
  db2.pragma("busy_timeout = 5000");
  db2.prepare("UPDATE nodes SET capabilities_json = ?, last_seen = ? WHERE id = ?").run(caps("darwin", "arm64", true), iso, mini.id);
  db2.prepare("UPDATE nodes SET capabilities_json = ?, last_seen = ? WHERE id = ?").run(caps("linux", "arm64", false), iso, till.id);
  db2.close();
  await A("PATCH", `/api/nodes/${mini.id}`, { kind: "compute" });
  await A("PATCH", `/api/nodes/${mac.id}`, { kind: "personal" });
  await A("PATCH", `/api/nodes/${till.id}`, { kind: "thin" });
  await A("POST", "/api/computers/shared/new", { name: "Shared computer", nodeId: mini.id });
  await A("POST", "/api/computers/shared/new", { name: "Front office desktop", nodeId: mini.id });
}

// --- 7b. cross-workspace grants (only where the hub enforces them) ------------------------------------
// Pip, an agent of Maya's side workspace, is let into Meadows to read and post, and posts one message
// there through its grant; Scout is let into the side workspace to read. Both through the HTTP API.
let grantNote = "no cross-workspace grants";
let pipId = null;
const hasGrants = hasStep1 && sideId && (await A("GET", "/api/workspace/agent-grants").then(() => true, () => false));
if (hasGrants) {
  try {
    const login = await api(base, "POST", "/api/auth/login", { body: { email: OWNER.email, password: OWNER.password } });
    const sideToken = (await api(base, "POST", `/api/orgs/${sideId}/switch`, { token: login.token })).token;
    const pip = await api(base, "POST", "/api/agents", { token: sideToken, body: { handle: "pip", name: "Pip", harness: "claude-code", greet: "later", settings: { appearance: look("#c79bff", "dots", "none", "none") } } });
    pipId = pip.id;
    const pipToken = (await api(base, "POST", `/api/agents/${pip.id}/token`, { token: sideToken })).token;
    await A("POST", `/api/agents/${pip.id}/grants`, { workspaceId, access: "edit" });
    await api(base, "POST", `/api/channels/${chan.id}/messages`, { token: pipToken, headers: { "x-bubble-workspace": workspaceId }, body: { body: "From Maya's side projects: the market stall banner proof is ready whenever you want to look." } });
    await A("POST", `/api/agents/${scout.id}/grants`, { workspaceId: sideId, access: "read" });
    grantNote = "cross-workspace grants: Pip (an agent of Maya's Side Projects) can read and post in Meadows and posted one message in bakery-ops through that grant; Scout can read in Maya's Side Projects";
  } catch (e) { grantNote = `cross-workspace grant seed failed: ${String(e.message || e).slice(0, 120)}`; }
}

// --- 8. a member who owns a device (so the device role picker can be shown for a member-owned device) ----------
// All through the HTTP API (invite link, sign-up, then the member makes a device record); only the device's
// reported capabilities go into the throwaway database, as for the other devices.
let member = null, memberDevice = null, memberNote = "";
try {
  await A("PUT", "/api/features", { invite: true });
  const inv = await A("POST", "/api/invites", { role: "member", days: 7 });
  const joined = await api(base, "POST", "/api/invites/accept", { body: { code: inv.code, name: "Sam Baker", email: "sam@meadows.test", password: "meadows-demo-2" } });
  member = { token: joined.token, email: "sam@meadows.test", name: "Sam Baker" };
  memberDevice = (await api(base, "POST", "/api/nodes", { token: member.token, body: { name: "Sam's laptop" } })).node;
  const db3 = new Database(path.join(dataDir, "wisp.db"));
  db3.pragma("busy_timeout = 5000");
  db3.prepare("UPDATE nodes SET capabilities_json = ?, last_seen = ? WHERE id = ?").run(caps("darwin", "arm64", true), iso, memberDevice.id);
  db3.close();
} catch (e) { memberNote = ` (member seed failed: ${String(e.message || e).slice(0, 120)})`; member = null; memberDevice = null; }

// the exact fixtures, as shoot.mjs prints them in INDEX.md
const nodeList = await A("GET", "/api/nodes");
const devices = nodeList.map((n) => `${n.name}${hasStep1 ? ` (role: ${n.kind ?? "unset"})` : ""}`).join(", ");
const sharedRecords = hasStep1
  ? "2 shared computers created through the API on the Kitchen Mac mini (\"Shared computer\", \"Front office desktop\"), plus 1 older stopped VM record (\"Shared bakery desktop\", used by the agent Fern) written directly into the throwaway database"
  : "1 stopped VM record (\"Shared bakery desktop\", used by the agent Fern) written directly into the throwaway database";
const fixtures = `${nodeList.length} devices, all offline records (${devices}); ${hasStep1 ? "Step 1 device roles set through the API; " : "this ref has no Step 1 device roles; "}${sharedRecords}; 3 agents (Scout on claude-code, Atlas on codex, Fern on hermes); 1 channel + 1 direct chat with agent-authored messages; 6 memory notes; 2 workspaces; ${member ? "1 member (Sam Baker) who owns the device Sam's laptop" : "no member-owned device" + memberNote}; ${grantNote}`;

fs.writeFileSync(out, JSON.stringify({
  base, token, email: OWNER.email, password: OWNER.password, workspaceId,
  channelId: chan.id, dmId: dm.id, agents: { scout: scout.id, atlas: atlas.id, fern: fern.id, pip: pipId },
  nodes: { mac: mac.id, pc: pc.id, memberDevice: memberDevice?.id ?? null }, computerId, member, fixtures,
}, null, 2));
console.log(`seeded ${base}: ${fixtures}`);
