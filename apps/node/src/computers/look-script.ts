/**
 * "What's there?" on a VM's screen (`inspect`), answered in the VM's own Node with one exec: which
 * window is in front (x11-windows.ts), what's in it (the page through the browser's debugging port,
 * inspect-page.ts; any other app through AT-SPI, at-spi.ts), and for a dragged place where the
 * private boxes are. It's source text, like the other scripts run in there.
 *
 * It comes in on stdin (too long for a command line on Windows), with the question as its argument, in
 * screen pixels: { x, y, up, any?, rect?, window? }. It prints an Inspected and always ends by itself;
 * what couldn't be found out in time is left out or null.
 */
import { NAMES_SECRET_SOURCE } from "@bubble-ai/core";
import { AT_SPI_CHOOSE, AT_SPI_PY } from "./at-spi.ts";
import { VM_PAGE } from "./inspect-page.ts";
import { X11_WINDOWS } from "./x11-windows.ts";

export const LOOK_SCRIPT = `
import { execFile, spawn } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
const X = ${X11_WINDOWS};
const APPS = (${AT_SPI_CHOOSE})(${NAMES_SECRET_SOURCE});
const IN_PAGE = ${JSON.stringify(VM_PAGE)};
const PY = ${JSON.stringify(AT_SPI_PY)};
` + String.raw`
const Q = JSON.parse(process.argv.at(-1));
// a place: until all of it has been looked at, a private box there could have been missed
let out = Q.rect ? { element: null, unsure: true } : { element: null }, told = false, child = null;
const done = () => {
  if (told) return;
  told = true;
  child?.end();
  process.stdout.write(JSON.stringify(out) + "\n", () => process.exit(0));
};
// a recording's question can wait: its page may be busy with the very click that was recorded
const PATIENT = !(Q.any || Q.rect || Q.window !== undefined);
setTimeout(done, PATIENT ? 11_000 : 2800);
const late = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// --- the windows ---
// null: it failed or isn't here; undefined: it took too long
const run = (command, args) => new Promise((resolve) => execFile(command, args, { timeout: 500, killSignal: "SIGKILL" }, (error, stdout) => resolve(error ? (error.killed ? undefined : null) : stdout)));
// null: there's no window list to be had here
const readWindows = async () => {
  const root = await run("xprop", ["-root", "_NET_CLIENT_LIST_STACKING", "_NET_CURRENT_DESKTOP"]);
  // a busy screen has a window list all the same: that isn't the same as having none
  if (root === undefined) throw new Error("the screen didn't answer in time");
  const list = root && X.parseRoot(root);
  if (!list) return null;
  // null: it's gone; undefined: it took too long. pids: it doesn't say its app, so it's only looked at when it's one of theirs
  const read = async (id, pids) => {
    const hex = "0x" + id.toString(16);
    const whose = pids ? await run("xprop", ["-id", hex, "_NET_WM_PID"]) : "";
    if (whose == null) return whose;
    if (pids && !pids.has(X.pidOf(whose))) return null;
    const [props, info] = await Promise.all([run("xprop", ["-id", hex, ...X.PROPS]), run("xwininfo", ["-id", hex])]);
    if (props === undefined || info === undefined) return undefined;
    return props === null || info === null ? null : X.parseWindow(id, props, info);
  };
  const [children, managed] = await Promise.all([run("xwininfo", ["-root", "-children"]), Promise.all(list.ids.map((id) => read(id)))]);
  // one that can't be read could be the one on top
  if (children == null || managed.some((w) => !w)) throw new Error("a window didn't answer");
  const others = X.parseChildren(children).filter((c) => !list.ids.includes(c.id) && c.width >= 20 && c.height >= 20);
  const few = new Set([...others.filter((c) => c.named), ...others.filter((c) => !c.named)].slice(0, 60));
  const pids = new Set(managed.map((w) => w.pid).filter(Boolean));
  const loose = await Promise.all(others.filter((c) => few.has(c)).map((c) => read(c.id, c.named ? null : pids)));
  // a recording goes by the windows that did answer: without any, it would name what's behind the one that was clicked
  if (loose.includes(undefined) && !PATIENT) throw new Error("a window didn't answer");
  return X.stack(managed, loose.filter(Boolean), list.desktop);
};
const windowSaid = (w, url) => (w ? { id: w.id, title: X.saidTitle(w.title), app: w.app, rect: w.rect, ...(url ? { url } : {}) } : null);

// --- the browser's pages ---
const session = (url) => new Promise((resolve) => {
  const ws = new WebSocket(url);
  const waiting = new Map();
  let n = 0;
  const slow = setTimeout(() => resolve(null), PATIENT ? 3000 : 800);
  ws.onmessage = (m) => { const r = JSON.parse(m.data); const w = waiting.get(r.id); if (w) { waiting.delete(r.id); w(r.result ?? null); } };
  ws.onerror = () => resolve(null);
  ws.onopen = () => {
    clearTimeout(slow);
    resolve({
      send: (method, params = {}) => new Promise((res) => {
        const id = ++n;
        waiting.set(id, res);
        ws.send(JSON.stringify({ id, method, params }));
        setTimeout(() => { if (waiting.delete(id)) res(null); }, PATIENT ? 3000 : 1000);
      }),
      close: () => { try { ws.close(); } catch {} },
    });
  };
});
const askPage = async (page, job) => {
  const s = await session(page.webSocketDebuggerUrl);
  if (!s) return undefined;
  const zoom = (await s.send("Page.getLayoutMetrics"))?.cssVisualViewport?.zoom || 0;
  const frameId = (await s.send("Page.getFrameTree"))?.frameTree?.frame?.id;
  const world = frameId && (await s.send("Page.createIsolatedWorld", { frameId, worldName: "bubble-inspect" }))?.executionContextId;
  const answer = world ? (await s.send("Runtime.evaluate", { contextId: world, returnByValue: true, expression: "(" + IN_PAGE + ")(" + zoom + "," + JSON.stringify(job) + ")" }))?.result?.value : undefined;
  s.close();
  return answer;
};
// the pages in front of their windows; null when the browser can't be asked. pagesLate: one took too long to say
let pagesLate = false;
// enough: that page's answer is all that's needed, so a busy tab behind it isn't waited for
const askPages = async (job, enough) => {
  const targets = await fetch("http://127.0.0.1:" + (process.env.CDP_PORT || "9222") + "/json/list", { signal: AbortSignal.timeout(PATIENT ? 3000 : 500) }).then((r) => r.json()).catch((error) => { if (error?.name === "TimeoutError") pagesLate = true; return null; });
  if (!targets) return null;
  let first;
  const found = new Promise((resolve) => { first = resolve; });
  const all = Promise.all(targets.filter((t) => t.type === "page" && t.webSocketDebuggerUrl).map(async (t) => {
    const answer = await Promise.race([askPage(t, job), late(PATIENT ? 10_000 : 1400)]);
    if (answer && answer !== "hidden" && enough && enough(answer)) first([answer]);
    return answer;
  }));
  const answers = await Promise.race([found, all]);
  if (answers.some((a) => !a)) pagesLate = true;
  return answers.filter((a) => a && a !== "hidden");
};

// --- other apps, through AT-SPI ---
const environ = (pid) => { try { return readFileSync("/proc/" + pid + "/environ", "utf8"); } catch { return ""; } };
// the session bus of the window's program, else of this screen's desktop session
const busOf = (pid) => {
  const own = APPS.busFrom(environ(pid));
  if (own) return own;
  const screen = (e) => (e.split("\0").find((v) => v.startsWith("DISPLAY=")) || "").slice(8).replace(/\.0$/, "");
  const mine = (process.env.DISPLAY || "").replace(/\.0$/, "");
  try {
    for (const p of readdirSync("/proc")) {
      if (!/^\d+$/.test(p)) continue;
      let name = "";
      try { name = readFileSync("/proc/" + p + "/comm", "utf8").trim(); } catch { continue; }
      const e = name === "xfce4-session" ? environ(p) : "";
      if (e && screen(e) === mine) return APPS.busFrom(e);
    }
  } catch {}
  return "";
};
// the Python child: one question a line, null once it's dead or too slow
const python = (pid) => {
  const bus = busOf(pid);
  const py = spawn("python3", ["-c", PY], { env: { ...process.env, ...(bus ? { DBUS_SESSION_BUS_ADDRESS: bus } : {}) }, stdio: ["pipe", "pipe", "ignore"] });
  let buffer = "", waiting = null, gone = false;
  const answer = (value) => { const w = waiting; waiting = null; w?.(value); };
  let slow = false;
  const end = () => { gone = true; py.kill("SIGKILL"); answer(null); };
  py.on("error", end);
  py.on("close", () => { gone = true; answer(null); });
  py.stdin.on("error", () => {});
  py.stdout.setEncoding("utf8");
  py.stdout.on("data", (data) => {
    buffer += data;
    const at = buffer.indexOf("\n");
    if (at < 0) return;
    const line = buffer.slice(0, at);
    buffer = buffer.slice(at + 1);
    let value = null;
    try { value = JSON.parse(line); } catch {}
    answer(value);
  });
  const ask = (question, ms) => (gone ? Promise.resolve(null) : new Promise((resolve) => {
    const timer = setTimeout(() => { slow = true; end(); }, ms);
    waiting = (value) => { clearTimeout(timer); resolve(value); };
    py.stdin.write(JSON.stringify(question) + "\n");
  }));
  return { ask, end, late: () => slow };
};
const listing = (w) => ({ key: w.id, pid: w.pid, title: w.title, rect: [w.client.x, w.client.y, w.client.width, w.client.height], popup: w.kind === "popup" });
// a window's own things; in a menu or pop-up, only what lies inside it
const nodesOf = (tree, w) => tree.filter((n) => n.w === w.id && (w.kind !== "popup" || !n.up || (n.rect && n.rect.x >= w.rect.x - 4 && n.rect.y >= w.rect.y - 4 && n.rect.x + n.rect.width <= w.rect.x + w.rect.width + 4 && n.rect.y + n.rect.height <= w.rect.y + w.rect.height + 4)));
// whether it's a thing of this very pop-up: the outermost thing it's in is where the pop-up is
const isIn = (n, w) => {
  while (n.up) n = n.up;
  const a = n.rect, b = w.client;
  return !!a && Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.x + a.width - b.x - b.width), Math.abs(a.y + a.height - b.y - b.height)) <= 40;
};
// whether nothing lies over a box, so all of it can be read
const uncovered = (windows, w, r) => X.visibleParts(windows, w, r).reduce((sum, p) => sum + X.area(p), 0) >= X.area(r);
const onScreen = (r) => X.inter(r, { x: 0, y: 0, width: 100000, height: 100000 });

const appElement = async (windows, front, owner) => {
  child = python(front.pid);
  const listed = await child.ask({ op: "list", windows: [listing(front)], region: [Q.x, Q.y, 1, 1] }, 1600);
  if (!listed) return null;
  let node = APPS.pick(nodesOf(APPS.tree(listed.nodes), front), Q.x, Q.y, front.client);
  node = node && APPS.wider(node, Q.up || 0, front.client);
  const rect = node && onScreen(APPS.seen(node, front.client) || { x: 0, y: 0, width: 0, height: 0 });
  if (!rect) return null;
  const item = APPS.readFor(node, front.client);
  const read = item ? (await child.ask({ op: "read", items: [item] }, 700))?.read : null;
  const title = X.saidTitle((owner || front).title);
  return { url: "", app: front.app, ...(title && (owner || front.kind === "popup") ? { title } : {}), ...APPS.element(node, read, uncovered(windows, front, rect)), rect };
};

// --- the three questions ---
const point = async (windows) => {
  const job = { point: [Q.x, Q.y], up: Q.up || 0, past: !!Q.any };
  if (!windows) {
    // no window list to go by: the first page that has the point
    out = { element: (await askPages(job, PATIENT && ((p) => p.onPoint)))?.find((p) => p.onPoint)?.found ?? null };
    return;
  }
  // a recorded right-click has opened the page's menu under the pointer by now: what was clicked is behind it
  const front = X.frontAt(Q.any ? windows : windows.filter((w) => !(w.browser && w.kind === "popup" && w.boxless)), Q.x, Q.y), owner = X.ownerOf(windows, front);
  if (Q.any) out.window = windowSaid(owner);
  if (!front) return;
  if (!front.browser) {
    if (Q.any) out.element = await appElement(windows, front, owner);
    return;
  }
  // a menu or pop-up of the browser is in no page, so nothing behind it answers for it
  if (!owner || (front !== owner && !Q.any)) return;
  const pages = await askPages(job, PATIENT && ((p) => p.onPoint && X.matchPage(owner, [p], windows)));
  // a recording asks without "any" and only wants the page: when none matches the window, the first that has the point
  const page = pages && (X.matchPage(owner, pages, windows) || (Q.any ? null : pages.find((p) => p.onPoint)));
  if (!page) return;
  if (Q.any) out.window = windowSaid(owner, page.url);
  if (front === owner) out.element = page.found ?? null;
};

const oneWindow = async (windows) => {
  if (!windows) return;
  const w = windows.find((o) => o.id === Q.window);
  out.window = windowSaid(w);
  if (!w?.browser || !w.shown) return;
  const pages = await askPages({});
  const page = pages && X.matchPage(w, pages, windows);
  if (page) out.window = windowSaid(w, page.url);
};

const place = async (windows) => {
  // no window list to be had here at all: nothing is known, and asking again won't change that
  if (!windows) return void delete out.unsure;
  const rect = Q.rect;
  const asked = Q.window === undefined ? null : windows.find((w) => w.id === Q.window) || null;
  const named = Q.window === undefined ? X.holding(windows, rect) : asked;
  out.window = windowSaid(named);
  const inSight = windows.filter((w) => X.visibleParts(windows, w, rect).length);
  const browsers = inSight.filter((w) => w.browser && w.kind === "window");
  const apps = inSight.filter((w) => !w.browser);
  const got = new Map();
  let words = true, unsure = false;
  // a window that can't be looked into, now or later: what's private in it isn't known.
  // A browser's own pop-up (what it offers to fill in) is in no page, and it says nothing of it
  let blind = inSight.some((w) => w.browser && w.kind === "popup" && !w.boxless);

  const fromPages = async () => {
    if (!browsers.length) return;
    const pages = await askPages({ rect });
    for (const w of browsers) {
      const page = pages && X.matchPage(w, pages, windows);
      if (!page?.area) {
        if (pages || pagesLate) unsure = true;
        else blind = true;
        continue;
      }
      if (w === named) out.window = windowSaid(w, page.url);
      got.set(w, page.area);
    }
  };
  const fromApps = async () => {
    if (!apps.length) return;
    child = python(apps[0].pid);
    const answer = await child.ask({ op: "list", windows: apps.map((w) => ({ ...listing(w), alone: !windows.some((o) => o !== w && o.kind === "window" && o.pid === w.pid) })), region: [rect.x, rect.y, rect.width, rect.height] }, 1600);
    if (child.late() || answer?.partial.length) unsure = true;
    if (apps.some((w) => !w.boxless && (!answer || answer.missing.includes(w.id) || answer.bare.includes(w.id)))) blind = true;
    // no AT-SPI for any of them: nothing is known of what's there
    if (!answer || apps.every((w) => answer.missing.includes(w.id))) return;
    const tree = APPS.tree(answer.nodes);
    const items = new Map(), want = (item) => items.set(item.i, { ...items.get(item.i), ...item });
    const parts = apps.map((w) => {
      const nodes = nodesOf(tree, w);
      // its program answers with all of its windows: this one has to be among them, not only what lies behind it
      if (w.kind === "popup" && !w.boxless && !nodes.some((n) => n.up && isIn(n, w))) blind = true;
      const things = APPS.things(nodes, w.client, rect), text = APPS.wordsIn(nodes, w.client, rect);
      for (const [n] of things) { const item = APPS.readFor(n, w.client); if (item) want(item); }
      text.reads.forEach(want);
      return { w, nodes, things, text };
    });
    const read = items.size ? (await child.ask({ op: "read", items: [...items.values()] }, 700))?.read : {};
    if (!read) words = false;
    for (const { w, nodes, things, text } of parts) {
      got.set(w, {
        secrets: APPS.secrets(nodes, w.client, rect),
        things: things.map(([n, r]) => {
          const value = APPS.valueOf(n, read, uncovered(windows, w, r));
          return { role: n.role.slice(0, 40), name: APPS.nameOf(n), ...(value ? { value } : {}), rect: r };
        }),
        words: APPS.inRows([...text.reads.flatMap((item) => read?.[item.i]?.words || []), ...text.names]),
      });
    }
  };
  await Promise.all([fromPages(), fromApps()]);

  // only what's in front where it is
  const inFront = (w, r) => X.frontAt(windows, r.x + r.width / 2, r.y + r.height / 2) === w;
  const things = [], texts = [], secrets = [];
  for (const w of [...got.keys()].sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x)) {
    const g = got.get(w);
    // a private box counts while any of it shows
    for (const s of g.secrets) {
      const o = X.inter(s, rect);
      if (o && X.visibleParts(windows, w, o).length) secrets.push(s);
    }
    if (Q.window !== undefined && (!asked || X.ownerOf(windows, w) !== asked)) continue;
    things.push(...g.things.filter((t) => inFront(w, t.rect)));
    const seen = g.words.filter(([x, y, width, height]) => inFront(w, { x, y, width, height }));
    if (seen.length) texts.push(APPS.lines(seen));
  }
  // windows there and none could be asked: left out, not said to be empty
  if (!unsure) delete out.unsure;
  if (got.size || !(browsers.length || apps.length)) {
    // every box that's known, even where another window couldn't be asked: each one there is is blacked out
    out.secrets = secrets;
    if (blind) out.blind = true;
    out.things = things.sort((a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x).slice(0, 60);
    if (words) out.text = texts.join("\n").slice(0, 8000);
  }
};

try {
  // a recording's question is answered from the browser alone when the windows can't be read
  const windows = await readWindows().catch((error) => { if (Q.any || Q.rect || Q.window !== undefined) throw error; return null; });
  await (Q.rect ? place : Q.window !== undefined ? oneWindow : point)(windows);
} catch {}
done();
`;
