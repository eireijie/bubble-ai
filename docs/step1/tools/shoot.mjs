// Drives a separate headless Chrome over CDP and takes the before/after screenshot set.
//   node shoot.mjs --ctx <ctx.json> [--only <substring>] [--views desktop,phone]
// ctx.json (written by capture.sh + seed.mjs): { label, ref, outDir, tmpDir, chromeDebugPort, debugDir, A: {base, dataDir}, P: {base, dataDir}, B: {base, token, ids...} }
//   A = fresh hub for the desktop onboarding run, P = fresh hub for the phone onboarding run, B = seeded hub for in-app screens.
// The shot list is the ONE array SHOTS below: the AFTER run uses the same names so files line up one to one.
import fs from "node:fs";
import path from "node:path";
import { CDP, api, sleep, launchChrome, assertIsolatedEnv } from "./lib.mjs";

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const ctx = JSON.parse(fs.readFileSync(arg("ctx"), "utf8"));
const only = arg("only");
// self-check before anything else: this process (and so Chrome, which gets its own explicit env) must be isolated
assertIsolatedEnv(process.env, ctx.tmpDir, "shoot.mjs");
console.log(`[env-check] shoot.mjs environment ok: ${Object.keys(process.env).sort().join(" ")}`);
const VIEWS = { desktop: { width: 1440, height: 900, dpr: 1, mobile: false }, phone: { width: 390, height: 844, dpr: 2, mobile: true } };
const viewNames = (arg("views") ?? "desktop,phone").split(",");

// ---------------------------------------------------------------------------------------------
// The shot list. `hub`: "onboard" (fresh hub: A for desktop, P for phone) or "app" (seeded hub B).
//   route:  hash route to open fresh (a full reload, so no pop-up from the last shot is left open)
//   cont:   true = no navigation, carry on from the previous shot's page (onboarding is one walk-through)
//   act:    async (p, ids) => {} clicks/typing before the picture; prefer p.clickAny([...]) with alternative texts
//   as:     "member" = open the page signed in as the seeded member (Sam) instead of the owner (Maya)
//   desc:   a string, or (label) => string when BEFORE and AFTER show different things
//   views:  limit to some viewports (default both)
//   scrollEnd: also take "<name>-end" with the page's main scroller at the bottom
//   after:  async (p, ids) => {} run once the picture is taken (put back anything the shot changed on the hub)
//   measure: CSS selectors whose real clickable rectangles are recorded (phone only) into HIT-AREAS.json
// ---------------------------------------------------------------------------------------------
const openNewAgent = async (p) => {
  await p.clickAny(["aria:New agent, team or chat", "aria:New agent", "aria:New", "aria:Add"]);
  await p.clickAny(["New agent", "aria:New agent"]);
  await p.waitAny(["Runs on", "AI app", "Model", "Name"]);
};
const SHOTS = [
  // ---- onboarding, Simple path (fresh hub) ----
  { name: "01-onboard-account", hub: "onboard", anon: true, route: (c) => `#/setup/${c.setupCode}`, desc: "First screen on a fresh hub, before an account exists (#/setup/<code>)" },
  { name: "02-onboard-simple-agent", hub: "onboard", route: "#/welcome", desc: "Onboarding step 1 'Meet your agent', Simple selected (#/welcome)" },
  { name: "03-onboard-simple-ai", hub: "onboard", cont: true, act: (p) => p.click("Continue"), measure: ['[aria-label="Back"]'], desc: "Simple step 2 'Connect AI' (click Continue)" },
  { name: "04-onboard-simple-ai-more", hub: "onboard", cont: true, act: (p) => p.click("More AI options"), desc: "Simple step 2 with 'More AI options' expanded" },
  // ---- onboarding, Advanced path ----
  { name: "05-onboard-advanced-agent", hub: "onboard", cont: true, act: async (p) => { await p.click("aria:Back"); await p.click("Advanced"); }, desc: "Back to step 1, Advanced selected" },
  { name: "06-onboard-advanced-ai", hub: "onboard", cont: true, act: (p) => p.click("Continue"), desc: "Advanced 'Choose AI' harness list" },
  { name: "07-onboard-advanced-ai-picked", hub: "onboard", cont: true, act: (p) => p.click("Claude Code"), desc: "Advanced AI step with a harness picked (Claude Code), showing what it needs" },
  { name: "08-onboard-advanced-where", hub: "onboard", cont: true, act: (p) => p.click("Connect AI later"), desc: "Advanced 'Where should it work?' (click Connect AI later)" },
  { name: "09-onboard-advanced-controls", hub: "onboard", cont: true, act: (p) => p.click("Continue"), scrollEnd: true, desc: (l) => l === "before" ? "Advanced 'controls' screen (AdvancedStep: Make room for bigger things)" : "Advanced 'Fine-tune your setup' screen" },
  { name: "10-onboard-advanced-goals", hub: "onboard", cont: true, act: (p) => p.click("Continue"), scrollEnd: true, desc: "Advanced 'Introduce yourself' screen" },
  { name: "11-onboard-first-chat", hub: "onboard", cont: true, act: (p) => p.click("Skip and open chat"), desc: "Finishing onboarding opens the first chat (click Skip and open chat)" },

  // ---- sidebar + chat ----
  { name: "20-chat-channel", hub: "app", route: (c) => `#/c/${c.channelId}`, desc: "A channel with people and agent messages; sidebar visible on desktop" },
  { name: "21-chat-direct", hub: "app", route: (c) => `#/c/${c.dmId}`, desc: "A direct chat with an agent" },
  { name: "22-chat-list", hub: "app", views: ["phone"], route: "#/chats", desc: "Phone chat list (#/chats)" },
  { name: "23-chat-info", hub: "app", route: (c) => `#/c/${c.channelId}`, act: (p) => p.click("aria:bakery-ops. Group chat info"), desc: "Chat header opened (group chat info)" },

  // ---- explore + marketplace ----
  { name: "30-explore-menu", hub: "app", views: ["desktop"], phoneNote: "phones have no Explore button: the Marketplace tab (31) is the equivalent", route: (c) => `#/c/${c.channelId}`, act: (p) => p.click("aria:Explore Bubble"), desc: "The Explore menu opened from the rail" },
  { name: "31-marketplace", hub: "app", route: "#/marketplace", desc: "Marketplace page (#/marketplace)" },
  { name: "32-marketplace-skills", hub: "app", route: "#/marketplace/skills", desc: "Marketplace, Skills section" },

  // ---- agent creation + settings ----
  { name: "40-agents-list", hub: "app", route: "#/agents", desc: "Agents list (#/agents)" },
  { name: "41-new-agent", hub: "app", route: (c, v) => v === "phone" ? "#/chats" : `#/c/${c.channelId}`, act: openNewAgent, measure: ['[aria-label="Shuffle its look"]', '[aria-label="Change its look"]', '[aria-label="Close"]'], desc: "The primary New agent flow, opened from the + menu (New agent)" },
  { name: "42-new-agent-more", hub: "app", scrollEnd: true, route: (c, v) => v === "phone" ? "#/chats" : `#/c/${c.channelId}`, act: async (p) => { await openNewAgent(p); await p.clickAny(["aria:More options", "More options", "more options", "Advanced options", "aria:More"]); }, desc: "New agent flow with its 'More options' disclosure expanded" },
  { name: "42-new-agent-describe", hub: "app", route: (c, v) => v === "phone" ? "#/chats" : `#/c/${c.channelId}`, act: async (p) => { await openNewAgent(p); await p.clickAny(["aria:More options", "More options"]); await p.cdp.eval(`(() => { const i = document.querySelector('[aria-label="Describe its look"]'); if (!i) throw new Error("no Describe its look field"); i.scrollIntoView({ block: "center" }); i.focus(); return true; })()`); await p.type("a green bubble with a beanie"); await p.click("Show"); await p.cdp.eval(`document.querySelector('[aria-label="Pick one"]')?.scrollIntoView({ block: "center" }); true`); await sleep(300); }, measure: ['[aria-label="Describe its look"]', '[aria-label="Pick one"] [role="radio"]'], desc: "New agent > More options > Look: 'a green bubble with a beanie' described, four looks to pick from (name, AI and model unchanged above)" },
  { name: "43-agent-overview", hub: "app", route: (c) => `#/agents/${c.agents.scout}/overview`, desc: "Agent profile overview (Scout, Claude Code)" },
  { name: "44-agent-ai", hub: "app", route: (c) => `#/agents/${c.agents.scout}/model`, desc: "Agent > AI settings tab while the agent's device is offline" },
  { name: "45-agent-device", hub: "app", route: (c) => `#/agents/${c.agents.scout}/device`, desc: "Agent device / computer tab" },
  { name: "46-agent-overview-codex", hub: "app", route: (c) => `#/agents/${c.agents.atlas}/overview`, desc: "Agent profile overview (Atlas, Codex)" },
  { name: "47-agent-other-workspaces", hub: "app", route: (c) => `#/agents/${c.agents.scout}/access`, desc: "Agent > Who can message, with Other workspaces: Scout let into Maya's Side Projects (Can read), the reach (public chats and shared notes), and Let into another workspace" },

  // ---- workspaces ----
  { name: "50-workspace-settings", hub: "app", route: "#/settings/general", scrollEnd: true, desc: "Workspace settings page (#/settings/general): kind, at a glance, and Agents from other workspaces (Pip, from Maya's Side Projects)" },
  { name: "51-workspace-switcher", hub: "app", views: ["desktop"], phoneNote: "the command palette (Cmd+K) is a keyboard shortcut; on phones the workspace list is on the workspace settings page (50)", route: (c) => `#/c/${c.channelId}`, act: async (p) => { await p.key("k", { meta: true }); await sleep(500); await p.type("Switch workspace"); await sleep(400); await p.key("Enter"); await p.waitText("Maya's Side Projects"); }, desc: "Switch-workspace list (command palette, Switch workspace)" },
  { name: "52-profile", hub: "app", route: "#/settings", desc: "Profile / settings home (#/settings)" },

  // ---- devices + computers ----
  { name: "60-devices", hub: "app", route: "#/settings/devices", desc: "Settings > Devices list (#/settings/devices)" },
  { name: "61-computers", hub: "app", route: "#/computers", desc: "Computers grid (#/computers)" },
  { name: "62-device-page", hub: "app", route: (c) => `#/computers/d/${c.nodes.mac}`, desc: "One device's page (MacBook, offline)" },
  { name: "63-computer-page", hub: "app", route: (c) => `#/computers/${c.computerId}`, desc: "The shared computer's page (record only, stopped)" },
  { name: "64-shared-computer-new", hub: "app", route: "#/computers", act: async (p) => { await p.clickAny(["aria:New shared computer", "New shared computer", "aria:New", "New"]); await p.waitAny(["New shared computer", "Shared computer"]); }, desc: "Computers > the 'New shared computer' picker sheet" },
  { name: "65-device-role-member", hub: "app", as: "member", route: (c) => c.nodes.memberDevice ? `#/computers/d/${c.nodes.memberDevice}` : (() => { throw new Error("no member-owned device was seeded"); })(), desc: "A member's own device page (Sam's laptop, offline) signed in as that member (the role picker as the owner of the device sees it)" },
  { name: "66-device-role-owner-view", hub: "app", route: (c) => c.nodes.memberDevice ? `#/computers/d/${c.nodes.memberDevice}` : (() => { throw new Error("no member-owned device was seeded"); })(), desc: "The same member-owned device page, signed in as the workspace owner (Maya)" },
  { name: "68-device-role-picker", hub: "app", route: (c) => c.nodes.memberDevice ? `#/computers/d/${c.nodes.memberDevice}` : (() => { throw new Error("no member-owned device was seeded"); })(), act: async (p) => { await p.clickAny(["Role", "aria:Role"]); await sleep(400); }, desc: "Sam's laptop (a member's Personal device) > More, as the workspace owner: the Role row says 'Only Sam Baker can change this.' (the native select's options: Server enabled; Compute, Personal and Thin disabled with that reason; recorded by hit-areas.mjs in HIT-AREAS.json)" },
  { name: "67-nav-back-refresh", hub: "app", route: (c) => `#/computers/d/${c.nodes.mac}`, act: async (p, c) => { await p.nav(`#/computers/${c.computerId}`); await p.back(); await p.reload(); }, desc: "Navigation sequence: device page, then the shared computer page, then browser Back, then a page refresh. Shows the device page it lands on" },

  // a visitor's grant taken back: its earlier message in bakery-ops still says who wrote it; the grant is put back afterwards
  { name: "69-chat-visitor-revoked", hub: "app", route: (c) => `#/c/${c.channelId}`, act: async (p, c) => { if (!c.agents.pip) throw new Error("no visiting agent was seeded"); await api(c.base, "DELETE", `/api/agents/${c.agents.pip}/grants/${c.workspaceId}`, { token: c.token }); await p.reload(); }, after: async (p, c) => { await api(c.base, "POST", `/api/agents/${c.agents.pip}/grants`, { token: c.token, body: { workspaceId: c.workspaceId, access: "edit" } }); }, desc: "bakery-ops after Pip's grant into Meadows was taken back: Pip's earlier message still reads 'Pip · Maya's Side Projects' (the grant is restored after the picture)" },

  // ---- memory ----
  { name: "70-memory-home", hub: "app", route: "#/vault", desc: "Memory home (#/vault)" },
  { name: "71-memory-note", hub: "app", route: "#/vault/shared/Menu%20and%20Prices.md", desc: "One memory note open" },
];

// ---------------------------------------------------------------------------------------------
const INIT = (tokens) => `(() => {
  const tokens = ${JSON.stringify(tokens)};
  const t = tokens[location.origin];
  try { if (t) { localStorage.setItem("wisp.token", t); localStorage.setItem("wisp.onboarding.dismissed", "1"); } } catch {}
  // a fixed random sequence so random names and looks come out the same on every run
  let s = 1234567; Math.random = () => { s |= 0; s = (s + 0x6D2B79F5) | 0; let x = Math.imul(s ^ (s >>> 15), 1 | s); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
  const css = "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}";
  const add = () => { const el = document.createElement("style"); el.textContent = css; (document.head || document.documentElement).appendChild(el); };
  if (document.head) add(); else document.addEventListener("DOMContentLoaded", add);
})();`;

class Page {
  constructor(cdp, view) { this.cdp = cdp; this.view = view; this.inflight = new Set(); this.script = null; this.tokens = {}; this.base = null;
    cdp.on((m) => {
      if (m.method === "Network.requestWillBeSent" && ["XHR", "Fetch", "Document", "Script", "Stylesheet", "Image", "Font"].includes(m.params.type)) this.inflight.add(m.params.requestId);
      else if (m.method === "Network.loadingFinished" || m.method === "Network.loadingFailed") this.inflight.delete(m.params.requestId);
    });
  }
  async init() {
    const c = this.cdp, v = VIEWS[this.view];
    await c.send("Page.enable"); await c.send("Runtime.enable"); await c.send("Network.enable");
    await c.send("Emulation.setDeviceMetricsOverride", { width: v.width, height: v.height, deviceScaleFactor: v.dpr, mobile: v.mobile, screenWidth: v.width, screenHeight: v.height });
    await c.send("Emulation.setTouchEmulationEnabled", { enabled: v.mobile });
    if (v.mobile) await c.send("Emulation.setUserAgentOverride", { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1" });
    await this.setTokens({});
  }
  async setTokens(tokens) {
    Object.assign(this.tokens, tokens);
    if (this.script) await this.cdp.send("Page.removeScriptToEvaluateOnNewDocument", { identifier: this.script });
    this.script = (await this.cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: INIT(this.tokens) })).identifier;
  }
  async goto(base, hash) {
    this.base = base;
    // a clean document each time: nothing left open from the last shot
    await this.cdp.send("Page.navigate", { url: "about:blank" }); await sleep(150);
    await this.cdp.send("Page.navigate", { url: `${base}/${hash}` });
    await this.ready();
  }
  async ready() {
    for (let i = 0; i < 100; i++) { if (await this.cdp.eval("document.readyState").catch(() => "") === "complete") break; await sleep(100); }
    await this.settle();
  }
  /** wait for the page's requests to go quiet, then a little more for React to paint */
  async settle(quiet = 500, max = 9000) {
    const t0 = Date.now(); let since = Date.now();
    while (Date.now() - t0 < max) {
      if (this.inflight.size) since = Date.now();
      else if (Date.now() - since >= quiet) break;
      await sleep(100);
    }
    await sleep(600);
  }
  async visibleFind(text, timeoutMs = 6000) {
    const expr = `(() => {
      const t = ${JSON.stringify(text)}.toLowerCase();
      const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== "hidden"; };
      const els = [...document.querySelectorAll('button,a,[role=button],[role=tab],[role=radio],[role=menuitem],[role=option],summary,label')].filter(vis);
      const label = t.startsWith("aria:") ? t.slice(5) : null;
      let found = label !== null
        ? els.find((e) => (e.getAttribute("aria-label") || "").toLowerCase() === label) || els.find((e) => (e.getAttribute("aria-label") || "").toLowerCase().startsWith(label))
        : els.find((e) => e.textContent.trim().toLowerCase() === t) || els.find((e) => e.textContent.trim().toLowerCase().startsWith(t));
      if (!found) return null;
      found.scrollIntoView({ block: "nearest" });
      const r = found.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    })()`;
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) { const r = await this.cdp.eval(expr); if (r) return r; await sleep(200); }
    return null;
  }
  async click(text) {
    const at = await this.visibleFind(text);
    if (!at) throw new Error(`nothing to click: "${text}"`);
    // a real mouse (or touch) click at the element's centre, so the page sees what a person would do
    const c = this.cdp;
    await c.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y });
    await c.send("Input.dispatchMouseEvent", { type: "mousePressed", x: at.x, y: at.y, button: "left", clickCount: 1 });
    await c.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: at.x, y: at.y, button: "left", clickCount: 1 });
    await this.settle(300, 4000);
  }
  /** click the first of several alternative texts that exists (so renamed labels do not break a shot) */
  async clickAny(texts, perTryMs = 2500) {
    for (const t of texts) { if (await this.visibleFind(t, perTryMs)) return this.click(t); }
    throw new Error(`nothing to click, tried: ${texts.map((t) => `"${t}"`).join(", ")}`);
  }
  async waitAny(texts, timeoutMs = 8000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) { for (const t of texts) if (await this.cdp.eval(`document.body.innerText.includes(${JSON.stringify(t)})`)) return; await sleep(200); }
    throw new Error(`none of these texts appeared: ${texts.map((t) => `"${t}"`).join(", ")}`);
  }
  async nav(hash) { await this.cdp.eval(`location.hash = ${JSON.stringify(hash)}`); await this.settle(300, 4000); }
  async back() { await this.cdp.eval("history.back()"); await this.settle(300, 4000); }
  async reload() { await this.cdp.send("Page.reload"); await this.ready(); }
  async waitText(text, timeoutMs = 8000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) { if (await this.cdp.eval(`document.body.innerText.includes(${JSON.stringify(text)})`)) return; await sleep(200); }
    throw new Error(`text never appeared: "${text}"`);
  }
  async waitSel(sel, timeoutMs = 8000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) { if (await this.cdp.eval(`!!document.querySelector(${JSON.stringify(sel)})`)) return; await sleep(200); }
    throw new Error(`nothing matched: ${sel}`);
  }
  async type(text) { await this.cdp.send("Input.insertText", { text }); }
  async key(key, { meta = false } = {}) {
    const mods = meta ? 4 : 0; // Meta
    const info = key === "Enter" ? { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" } : { key, code: `Key${key.toUpperCase()}`, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0), text: meta ? undefined : key };
    await this.cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", modifiers: mods, ...info });
    await this.cdp.send("Input.dispatchKeyEvent", { type: "keyUp", modifiers: mods, ...info });
  }
  async scrollEnd() {
    await this.cdp.eval(`(() => { const all = [...document.querySelectorAll("*")].filter((e) => e.scrollHeight > e.clientHeight + 20 && ["auto", "scroll"].includes(getComputedStyle(e).overflowY)); all.forEach((e) => (e.scrollTop = e.scrollHeight)); return all.length; })()`);
    await sleep(500);
  }
  async assertViewport() {
    const w = await this.cdp.eval("window.innerWidth");
    if (w !== VIEWS[this.view].width) throw new Error(`viewport is ${w} wide, expected ${VIEWS[this.view].width}`);
  }
  /** Page.captureScreenshot can stall on a phone-sized compositor: time out, nudge, retry. */
  async capture(file) {
    let last;
    for (let i = 0; i < 4; i++) {
      try {
        const r = await this.cdp.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false, ...(i >= 2 ? { fromSurface: false } : {}) }, 15000);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, Buffer.from(r.data, "base64"));
        return;
      } catch (e) { last = e; await this.cdp.send("Page.bringToFront").catch(() => {}); await sleep(1000 * (i + 1)); }
    }
    throw last;
  }
}

const results = []; // { view, name, file, status, note }
const measured = {}; // shot name -> selector -> [{ label, w, h }] (phone, real getBoundingClientRect, CSS px)
const rects = (p, sel) => p.cdp.eval(`[...document.querySelectorAll(${JSON.stringify(sel)})].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; }).map((e) => { const r = e.getBoundingClientRect(); return { label: e.getAttribute("aria-label") || e.textContent.trim().slice(0, 30), w: Math.round(r.width), h: Math.round(r.height) }; })`);
// our own throwaway Chrome (separate profile in the temp dir); its pid is written down so capture.sh can stop it if this dies
const chrome = ctx.chromePort ? null : await launchChrome(ctx.tmpDir, ctx.chromeDebugPort);
if (chrome) { ctx.chromePort = chrome.port; fs.writeFileSync(path.join(ctx.tmpDir, "chrome.pid"), String(chrome.pid)); }
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { chrome?.stop(); process.exit(1); });
const outRoot = path.join(ctx.outDir, ctx.label);

for (const view of viewNames) {
  const hubOnboard = view === "phone" ? ctx.P : ctx.A;
  const targets = await (await fetch(`http://127.0.0.1:${ctx.chromePort}/json/new?about:blank`, { method: "PUT" })).json();
  const cdp = await CDP.open(ctx.chromePort, targets.id);
  const p = new Page(cdp, view);
  await p.init();
  await p.setTokens({ [new URL(ctx.B.base).origin]: ctx.B.token });
  let onboardToken = null;
  let broken = false; // a failed step in the onboarding walk-through spoils the ones that continue from it
  for (const shot of SHOTS) {
    if (shot.views && !shot.views.includes(view)) continue;
    if (only && !shot.name.includes(only)) continue;
    const file = path.join(outRoot, view, `${shot.name}.png`);
    const desc = typeof shot.desc === "function" ? shot.desc(ctx.label) : shot.desc;
    shot.afterDone = false;
    const rec = { view, name: shot.name, file: path.relative(ctx.outDir, file), desc, status: "ok", note: "" };
    const hub = shot.hub === "onboard" ? hubOnboard : ctx.B;
    try {
      if (shot.hub === "onboard" && shot.cont && broken) throw new Error("skipped: an earlier onboarding step failed");
      if (shot.hub === "onboard" && !shot.anon && !onboardToken) {
        // the account on the fresh hub is made through the API right after the account screen was shot
        const code = fs.readFileSync(path.join(hubOnboard.dataDir, "setup-code"), "utf8").trim();
        const r = await api(hubOnboard.base, "POST", "/api/setup", { body: { email: "maya@meadows.test", name: "Maya Fields", password: "meadows-demo-1", workspaceName: "Meadows Bakery", features: "simple", setupCode: code } });
        onboardToken = r.token;
        await p.setTokens({ [new URL(hubOnboard.base).origin]: onboardToken });
      }
      if (shot.hub === "app") {
        // owner by default; "member" shots open the same hub signed in as the seeded member
        const tok = shot.as === "member" ? ctx.B.member?.token : ctx.B.token;
        if (!tok) throw new Error(`no ${shot.as ?? "owner"} session was seeded`);
        await p.setTokens({ [new URL(ctx.B.base).origin]: tok });
      }
      if (!shot.cont) {
        const route = typeof shot.route === "function" ? shot.route({ ...hub, setupCode: shot.anon ? fs.readFileSync(path.join(hubOnboard.dataDir, "setup-code"), "utf8").trim() : undefined }, view) : shot.route;
        await p.goto(hub.base, route);
      }
      if (shot.act) { await shot.act(p, hub); await p.settle(300, 4000); }
      await p.assertViewport();
      if (shot.measure && view === "phone") for (const sel of shot.measure) (measured[shot.name] ??= {})[sel] = await rects(p, sel);
      await p.capture(file);
      if (shot.after) { const undo = shot.after; shot.afterDone = true; await undo(p, hub); }
      if (shot.scrollEnd) {
        await p.scrollEnd();
        const f2 = file.replace(/\.png$/, "-end.png");
        await p.capture(f2);
        results.push({ ...rec, name: `${shot.name}-end`, file: path.relative(ctx.outDir, f2), desc: `${desc} (scrolled to the bottom)` });
      }
      const errs = cdp.consoleErrors.splice(0);
      if (errs.length) rec.note = `page errors: ${errs.slice(0, 2).join(" | ").slice(0, 200)}`;
      console.log(`ok   ${view} ${shot.name}`);
    } catch (e) {
      rec.status = "FAILED"; rec.note = String(e.message || e).replace(/\n/g, " ").slice(0, 300);
      // what the shot changed on the hub is put back even when it failed, so later shots see the seeded state
      if (shot.after && !shot.afterDone) await shot.after(p, hub).catch(() => {});
      if (shot.hub === "onboard") broken = true;
      // a picture of where it went wrong goes to the temp dir (never into the screenshot set)
      if (ctx.debugDir) { fs.mkdirSync(ctx.debugDir, { recursive: true }); await p.capture(path.join(ctx.debugDir, `${view}-${shot.name}.png`)).catch(() => {}); }
      console.log(`FAIL ${view} ${shot.name}: ${rec.note}`);
    }
    results.push(rec);
  }
  await fetch(`http://127.0.0.1:${ctx.chromePort}/json/close/${targets.id}`).catch(() => {});
  cdp.close();
}

// ---- INDEX.md ----
const lines = [
  `# Screenshots: ${ctx.label}`, "",
  `- Source ref: \`${(ctx.refFull ?? ctx.ref).slice(0, 8)}\` (${ctx.refFull ?? ctx.ref})`,
  `- Captured: ${new Date().toISOString()}`, "",
  "Desktop 1440x900 at 1x; phone 390x844 at 2x (mobile emulation, touch). Animations are off; random names and looks use a fixed seed.",
  "Onboarding shots come from fresh hubs (no account, nothing seeded). Everything else comes from one seeded throwaway hub, a small bakery called Meadows:", "",
  `- ${ctx.B.fixtures ?? "(fixture summary missing from the seed output)"}`,
  "- No live hardware, VM or model was involved: devices are offline records (their capabilities are written into the throwaway database), shared computers are stopped records in that database, and agents never ran. Nothing here validates a real device, VM or AI model.", "",
  "Clock-dependent text (message times, 'last seen') differs between runs.", "",
  "| File | What it shows | Status |", "| --- | --- | --- |",
  ...results.sort((a, b) => a.view.localeCompare(b.view) || a.name.localeCompare(b.name)).map((r) => `| \`${r.file.replace(`${ctx.label}/`, "")}\` | ${r.desc} | ${r.status === "ok" ? "ok" + (r.note ? ` (${r.note})` : "") : `NOT CAPTURED: ${r.note}`} |`),
];
const phoneOnly = SHOTS.filter((s) => s.views && !s.views.includes("desktop")).map((s) => s.name);
if (phoneOnly.length) lines.push("", `Phone only (no desktop equivalent): ${phoneOnly.join(", ")}.`);
const deskOnly = SHOTS.filter((s) => s.views && !s.views.includes("phone"));
if (deskOnly.length) lines.push("", "Not captured on the phone, by design:", ...deskOnly.map((s) => `- ${s.name}: ${s.phoneNote ?? "desktop only"}`));
fs.mkdirSync(outRoot, { recursive: true });
fs.writeFileSync(path.join(outRoot, "INDEX.md"), lines.join("\n") + "\n");
// hit areas measured during the shots; hit-areas.mjs adds its own (computers, grants, role picker) to the same file
if (Object.keys(measured).length) fs.writeFileSync(path.join(outRoot, "HIT-AREAS.json"), JSON.stringify({ ref: (ctx.refFull ?? ctx.ref).slice(0, 8), viewport: "390x844 phone", shots: measured }, null, 1) + "\n");
chrome?.stop();
const failed = results.filter((r) => r.status !== "ok");
console.log(`\n${results.length - failed.length} captured, ${failed.length} failed`);
process.exit(0);
