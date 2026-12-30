/**
 * What's in a VM's other apps (Thunar, Mousepad, Terminal…), through the accessibility tree AT-SPI.
 * Three pieces of source text, all run in the VM:
 *
 *   AT_SPI_PY      a small Python child that asks AT-SPI. It answers two questions, in this order:
 *                  `list`, the things in some windows with no text in them, and `read`, the text of
 *                  the ones named. So what's private is decided before any text is read.
 *   AT_SPI_CHOOSE  in the VM's Node: which things are private (core's private-boxes.ts), which one is
 *                  meant, and what to say about it.
 *   AT_SPI_INSTALL puts the pieces AT-SPI needs into a VM that lacks them.
 */

import { WORD_LINES } from "./inspect-page.ts";

/** Reads one JSON question a line on stdin, answers one line each. */
export const AT_SPI_PY = String.raw`
import json, re, sys, time

import gi
gi.require_version("Atspi", "2.0")
from gi.repository import Atspi

SCREEN = Atspi.CoordType.SCREEN
STATES = {"editable": Atspi.StateType.EDITABLE, "checked": Atspi.StateType.CHECKED, "enabled": Atspi.StateType.ENABLED, "sensitive": Atspi.StateType.SENSITIVE}
found = []


def extents(obj):
    part = obj.get_component_iface()
    if part is None:
        return None
    r = Atspi.Component.get_extents(part, SCREEN)
    return [r.x, r.y, r.width, r.height]


def overlaps(a, b):
    return a is not None and a[2] > 0 and a[3] > 0 and a[0] < b[0] + b[2] and a[0] + a[2] > b[0] and a[1] < b[1] + b[3] and a[1] + a[3] > b[1]


def labels(obj):
    names = []
    for relation in obj.get_relation_set() or []:
        if relation.get_relation_type() == Atspi.RelationType.LABELLED_BY:
            for i in range(relation.get_n_targets()):
                names.append(relation.get_target(i).get_name() or "")
    return names


def toplevels(window):
    "The program's own windows that could be this one on screen"
    desktop = Atspi.get_desktop(0)
    tops = []
    for i in range(desktop.get_child_count()):
        app = desktop.get_child_at_index(i)
        try:
            if app is None or app.get_process_id() != window["pid"]:
                continue
            for j in range(app.get_child_count()):
                top = app.get_child_at_index(j)
                if top is not None and top.get_state_set().contains(Atspi.StateType.SHOWING):
                    tops.append(top)
        except Exception:
            continue
    # a menu or pop-up can hang anywhere in the program's tree
    if window.get("popup"):
        return tops
    x, y, w, h = window["rect"]

    def distance(top):
        r = extents(top) or [1e9, 1e9, 0, 0]
        return max(abs(r[0] - x), abs(r[1] - y), abs(r[0] + r[2] - x - w), abs(r[1] + r[3] - y - h))

    ranked = sorted(((0 if t.get_name() == window["title"] else 1, distance(t), n, t) for n, t in enumerate(tops)), key=lambda r: r[:3])
    best = [t for other, d, n, t in ranked if d <= 60 or other == 0]
    # the only one it lists is this one, unless the program has another window: then it may be that one
    return best[:1] or (tops if len(tops) == 1 and window.get("alone", True) else [])


# a sheet or a folder can have thousands of cells, and hardly ever a box: they may use up only part of a
# window's share, so the boxes beside them are still reached, and stopping short in them loses none
CELLS = {"table", "tree table", "tree", "list", "list box", "icon view", "layered pane"}


def walk(obj, parent, depth, key, region, out, limit, top, cells=False, paged=False):
    if cells and (limit["nodes"] >= 1000 or time.monotonic() > limit["cells"]):
        return False
    if limit["nodes"] >= 1500 or depth > 40 or time.monotonic() > limit["until"]:
        limit["complete"] = False
        return False
    limit["nodes"] += 1
    states = obj.get_state_set()
    # what isn't showing (a closed menu, another tab) holds nothing that is
    if not top and not states.contains(Atspi.StateType.SHOWING):
        return False
    if not top:
        limit["shown"] += 1
    rect = extents(obj)
    number, place = len(found), len(out)
    found.append(obj)
    # what it is comes before what's in it: a thing that can't say takes its contents with it,
    # so nothing is ever listed without whatever might make it private
    role = obj.get_role_name()
    out.append({
        "i": number, "p": parent, "w": key, "role": role, "name": (obj.get_name() or "")[:1000],
        "desc": (obj.get_description() or "")[:300], "ph": (obj.get_attributes() or {}).get("placeholder-text", ""),
        "by": labels(obj), "states": [n for n, s in STATES.items() if states.contains(s)], "rect": rect,
        "text": obj.get_text_iface() is not None,
    })
    keep = overlaps(rect, region)
    count = obj.get_child_count()
    cells = cells or role in CELLS
    # a page that says nothing of itself: a scan, or an Electron app's before it's awake, which has no size then
    # either. In a page that does, one too small to hold a box is nothing (pages are full of them)
    page = role.startswith("document")
    small = rect is None or rect[2] < 20 or rect[3] < 20
    if page and count == 0 and (keep and not small if paged else keep or small) and (obj.get_text_iface() is None or Atspi.Text.get_character_count(obj.get_text_iface()) == 0):
        limit["bare"] = True
    if count < 0 or (count > 1000 and not cells):
        limit["complete"] = False
    for i in range(min(count, 1000)):
        try:
            child = obj.get_child_at_index(i)
            if child is None:
                limit["complete"] = False
            elif walk(child, number, depth + 1, key, region, out, limit, False, cells, paged or page):
                keep = True
        except Exception:
            limit["complete"] = False
    if not keep and not top:
        del out[place:]
        return False
    return True


def listing(ask):
    # bare: it's there, and says nothing of what a person sees in it
    out, missing, partial, bare = {}, set(), set(), set()
    end = time.monotonic() + 1.2

    def look(windows):
        "The ones that ran out of time"
        late = []
        for n, window in enumerate(windows):
            # each window its own share, so a big one in front takes nothing from the dialog beside it
            key, now, nodes = window["key"], time.monotonic(), []
            share = max(0, end - now) / (len(windows) - n)
            limit = {"nodes": 0, "shown": 0, "bare": False, "cells": now + share * 0.6, "until": now + share, "complete": True}
            try:
                tops = toplevels(window)
                if not tops:
                    missing.add(key)
                for top in tops:
                    walk(top, None, 0, key, ask["region"], nodes, limit, True)
            except Exception:
                missing.add(key)
            if len(nodes) >= len(out.get(key, [])):
                out[key] = nodes
            partial.discard(key)
            bare.discard(key)
            if limit["bare"] or not limit["shown"]:
                bare.add(key)
            if not limit["complete"]:
                partial.add(key)
                if time.monotonic() >= limit["until"]:
                    late.append(window)
        return late

    # what the quick ones left over goes to the ones that weren't done
    late = look(ask["windows"])
    if late and end - time.monotonic() > 0.05:
        look(late)
    return {"nodes": [n for w in ask["windows"] for n in out.get(w["key"], [])], "missing": list(missing), "partial": list(partial), "bare": list(bare)}


def box_of(t, start, end):
    try:
        r = Atspi.Text.get_range_extents(t, start, end, SCREEN)
    except Exception:
        r = None
    if r is None or r.width <= 0 or r.height <= 0:
        a, b = Atspi.Text.get_character_extents(t, start, SCREEN), Atspi.Text.get_character_extents(t, end - 1, SCREEN)
        x, y = min(a.x, b.x), min(a.y, b.y)
        return [x, y, max(a.x + a.width, b.x + b.width) - x, max(a.y + a.height, b.y + b.height) - y]
    return [r.x, r.y, r.width, r.height]


def read_one(item, until):
    obj, answer = found[item["i"]], {}
    if item.get("number"):
        value = obj.get_value_iface()
        if value is not None:
            answer["number"] = Atspi.Value.get_current_value(value)
    t = obj.get_text_iface()
    if t is None:
        return answer
    length = Atspi.Text.get_character_count(t)
    # the whole value, only when a person could read all of it
    if item.get("whole") and length <= 4000:
        x, y, w, h = item["clip"]
        text = Atspi.Text.get_text(t, 0, length)
        whole = True
        for m in re.finditer(r"\S+", text):
            bx, by, bw, bh = box_of(t, m.start(), m.end())
            if time.monotonic() > until or bx < x - 2 or by < y - 2 or bx + bw > x + w + 2 or by + bh > y + h + 2:
                whole = False
                break
        if whole:
            answer["value"] = text
    # the words whose middle is in the place asked about
    if item.get("words"):
        x, y, w, h = item["words"]
        start = Atspi.Text.get_offset_at_point(t, x + 1, y + 1, SCREEN)
        end = Atspi.Text.get_offset_at_point(t, x + w - 2, y + h - 2, SCREEN)
        start = 0 if start < 0 else start
        end = length if end < 0 or end < start else end
        low = max(0, start - 200)
        high = min(length, end + 200, low + 20000)
        words = []
        for m in re.finditer("[^\\s\ufffc]+", Atspi.Text.get_text(t, low, high)):
            if time.monotonic() > until or len(words) >= 2000:
                break
            bx, by, bw, bh = box_of(t, low + m.start(), low + m.end())
            if x <= bx + bw / 2 <= x + w and y <= by + bh / 2 <= y + h:
                words.append([bx, by, bw, bh, m.group()[:200]])
        answer["words"] = words
    return answer


def reading(ask):
    until, out = time.monotonic() + 0.5, {}
    for item in ask["items"]:
        if time.monotonic() > until:
            break
        try:
            out[str(item["i"])] = read_one(item, until)
        except Exception:
            pass
    return {"read": out}


Atspi.set_timeout(300, 600)
Atspi.init()
for line in sys.stdin:
    ask = json.loads(line)
    sys.stdout.write(json.dumps(listing(ask) if ask["op"] == "list" else reading(ask)) + "\n")
    sys.stdout.flush()
`;

/** `(namesSecret)` → the choosing, over what `list` answered. No backticks in here. */
export const AT_SPI_CHOOSE = String.raw`(says) => {
  const ROLES = { "push button": "button", "toggle button": "button", "check box": "checkbox", "radio button": "radio", entry: "textbox", text: "textbox", "password text": "textbox", editbar: "textbox", autocomplete: "combobox", "spin button": "spinbutton", "combo box": "combobox", "menu item": "menuitem", "check menu item": "menuitemcheckbox", "radio menu item": "menuitemradio", "menu bar": "menubar", "page tab": "tab", "page tab list": "tablist", "table cell": "cell", "table column header": "columnheader", "column header": "columnheader", "table row header": "rowheader", "row header": "rowheader", "table row": "row", "tree table": "table", "list item": "listitem", "list box": "listbox", "tree item": "treeitem", icon: "image", "desktop icon": "image", "scroll bar": "scrollbar", "status bar": "status", statusbar: "status", "tool bar": "toolbar", "tool tip": "tooltip", "progress bar": "progressbar", "document frame": "document", "document text": "document", "drawing area": "canvas", alert: "dialog", "file chooser": "dialog", frame: "window", panel: "group", filler: "group", "scroll pane": "scrollpane", "split pane": "group", "layered pane": "group", "root pane": "group", "redundant object": "group", section: "group", grouping: "group", "desktop frame": "window" };
  const roleOf = (n) => ROLES[n.role] || n.role.replace(/\s+/g, "");
  // a control wins over the decoration inside it
  const CONTROL = /^(button|link|checkbox|radio|switch|tab|menuitem|menuitemcheckbox|menuitemradio|option|combobox|slider|spinbutton|textbox|searchbox|terminal)$/;
  const THING = /^(cell|columnheader|rowheader|heading|image|listitem|treeitem|label|paragraph|document|status|progressbar|canvas|menu|menubar|toolbar|tablist|row|table|list|listbox|tree|dialog|tooltip)$/;
  // what a dragged place lists: never what only holds other things
  const LISTED = /^(cell|columnheader|rowheader|heading|image|listitem|treeitem|label|paragraph|document|status|canvas)$/;
  // roles whose name is what's written on them, for those with no text of their own to read
  const WRITTEN = /^(label|cell|columnheader|rowheader|menuitem|menuitemcheckbox|menuitemradio|tab|listitem|treeitem|heading|link|image|button|checkbox|radio)$/;
  // GTK 3 calls its entries "text", so that's a field too, editable or not
  const FIELD = /^(entry|text|password text|spin button|combo box|editbar|autocomplete|date editor)$/;
  const PLACES = { toolbar: "toolbar", menu: "menu", menubar: "menu bar", dialog: "dialog", tablist: "tabs" };
  const one = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const rectOf = (a) => (a ? { x: a[0], y: a[1], width: a[2], height: a[3] } : null);
  const inter = (a, b) => {
    if (!a || !b) return null;
    const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
    const width = Math.min(a.x + a.width, b.x + b.width) - x, height = Math.min(a.y + a.height, b.y + b.height) - y;
    return width > 0 && height > 0 ? { x, y, width, height } : null;
  };
  const size = (r) => r.width * r.height;
  const has = (r, x, y) => !!r && x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height;
  const same = (a, b) => Math.abs(a.x - b.x) <= 4 && Math.abs(a.y - b.y) <= 4 && Math.abs(a.width - b.width) <= 4 && Math.abs(a.height - b.height) <= 4;
  const meaningful = (n) => CONTROL.test(n.role) || THING.test(n.role);
  const chain = function* (n) { for (let e = n; e; e = e.up) yield e; };

  // the listed nodes, each knowing what holds it and whether it's private; parents come before children
  const tree = (nodes) => {
    const byId = new Map();
    return nodes.map((raw, order) => {
      const up = raw.p === null ? null : byId.get(raw.p) || null;
      const field = FIELD.test(raw.role) || (raw.states.includes("editable") && raw.text);
      const box = raw.role === "password text" || (field && [raw.name, raw.desc, raw.ph, ...raw.by].some((words) => words && says(words)));
      const n = { ...raw, role: roleOf(raw), rect: rectOf(raw.rect), up, kids: [], order, depth: up ? up.depth + 1 : 0, box, secret: box || !!(up && up.secret) };
      if (up) up.kids.push(n);
      byId.set(raw.i, n);
      return n;
    });
  };
  // what a person would call it; a private box only ever by its label, never by anything it might hold
  const nameOf = (n) => {
    const labelled = one(n.by.join(" "));
    if (n.secret) return (labelled || one(n.ph) || (says(n.name) ? one(n.name) : "")).slice(0, 100);
    let name = one(n.name) || labelled;
    if (!name && CONTROL.test(n.role)) name = one((n.kids.find((k) => (k.role === "label" || k.role === "image") && !k.secret && one(k.name)) || {}).name);
    return (name || one(n.desc) || one(n.ph)).slice(0, 100);
  };
  // the part of it that's on screen: inside its window and whatever scrolls it
  const seen = (n, window) => {
    let r = inter(n.rect, window);
    for (let p = n.up; r && p; p = p.up) if (p.role === "scrollpane" || p.role === "viewport") r = inter(r, p.rect);
    return r;
  };
  // the thing a person would point at
  const pick = (nodes, x, y, window) => {
    const hits = nodes.filter((n) => n.up && has(seen(n, window), x, y)).sort((a, b) => b.depth - a.depth || size(a.rect) - size(b.rect) || b.order - a.order);
    if (!hits.length) return null;
    for (const n of chain(hits[0])) if (n.box) return n;
    let thing = null;
    for (const n of chain(hits[0])) {
      if (!n.up) break;
      if (!thing && meaningful(n)) thing = n;
      if (CONTROL.test(n.role)) return n;
    }
    // an empty stretch of a window isn't a thing
    return thing || (one(hits[0].name) && size(hits[0].rect) <= size(window) / 2 ? hits[0] : null);
  };
  // wider: the next thing out that looks or means something different; null past the outermost
  const wider = (n, up, window) => {
    let t = n;
    for (let k = 0; k < up; k++) {
      let next = t.up;
      while (next && next.up) {
        const r = next.rect;
        // what only fills the window is the window
        if (r && r.width > 0 && r.height > 0 && (meaningful(next) || !same(r, window)) && (!same(r, t.rect) || (meaningful(next) && next.role !== t.role))) break;
        next = next.up;
      }
      if (!next || !next.up) return null;
      t = next;
    }
    return t;
  };

  const TYPED = /^(textbox|searchbox|terminal|document|paragraph)$/;
  // what to read of one thing for its value; nothing of a private one
  const readFor = (n, window) => {
    const clip = seen(n, window);
    if (n.secret || !clip) return null;
    const item = { i: n.i, clip: [clip.x, clip.y, clip.width, clip.height] };
    if (TYPED.test(n.role) && n.text) item.whole = true;
    if (n.role === "slider" || n.role === "spinbutton") item.number = true;
    return item.whole || item.number ? item : null;
  };
  // readable: a person can see all of it now, so what was read may be said
  const valueOf = (n, read, readable) => {
    if (n.secret) return "";
    if (/^(checkbox|radio|switch|menuitemcheckbox|menuitemradio)$/.test(n.role)) return n.states.includes("checked") ? "checked" : "not checked";
    const got = (read || {})[n.i];
    if (!got || !readable) return "";
    return String(got.number ?? got.value ?? "").trim().slice(0, 1000);
  };
  const canOf = (n) => {
    if (!n.states.includes("enabled") && !n.states.includes("sensitive")) return [];
    if (n.role === "link") return ["open"];
    if (/^(textbox|searchbox)$/.test(n.role)) return n.states.includes("editable") ? ["edit"] : [];
    if (/^(combobox|slider|spinbutton)$/.test(n.role)) return ["edit"];
    return /^(button|checkbox|radio|switch|tab|menuitem|menuitemcheckbox|menuitemradio|option)$/.test(n.role) ? ["press"] : [];
  };
  const element = (n, read, readable) => {
    const name = nameOf(n);
    const path = [];
    for (let p = n.up; p && path.length < 4; p = p.up) {
      const title = p.secret || (!p.up && p.role !== "dialog") ? "" : (one(p.name) || PLACES[p.role] || "").slice(0, 80);
      if (title && title !== name && title !== path[0]) path.unshift(title);
    }
    const found = { role: n.role.slice(0, 40), name };
    if (n.secret) return Object.assign(found, { secret: true });
    const value = valueOf(n, read, readable);
    if (value) found.value = value;
    return Object.assign(found, { path, can: canOf(n) });
  };

  const inside = (n, of) => { for (const p of chain(n.up)) if (of(p)) return true; return false; };
  // the things of a dragged place: [node, its visible rect]
  const things = (nodes, window, place) =>
    nodes.flatMap((n) => {
      if (!n.up || !(CONTROL.test(n.role) || LISTED.test(n.role))) return [];
      if (inside(n, (p) => p.secret || CONTROL.test(p.role))) return [];
      const r = seen(n, window), o = inter(r, place);
      if (!o || (!has(place, r.x + r.width / 2, r.y + r.height / 2) && size(o) < 0.6 * size(place))) return [];
      return n.secret || nameOf(n) || /^(textbox|terminal|image)$/.test(n.role) ? [[n, r]] : [];
    });
  // the words of a dragged place: what to read, and the names that are written on things with no text to read
  const wordsIn = (nodes, window, place) => {
    const reads = [], names = [];
    const worded = new Set();
    for (const n of [...nodes].reverse()) {
      const r = !n.secret && inter(seen(n, window), place);
      if (r && n.text) reads.push({ i: n.i, words: [r.x, r.y, r.width, r.height] });
      else if (r && !worded.has(n) && WRITTEN.test(n.role) && one(n.name)) {
        const whole = seen(n, window);
        // a toolbar's buttons show only their icons
        if (has(place, whole.x + whole.width / 2, whole.y + whole.height / 2) && !(n.role === "button" && inside(n, (p) => p.role === "toolbar"))) names.push([whole.x, whole.y, whole.width, whole.height, one(n.name)]);
        else continue;
      } else if (!worded.has(n)) continue;
      // what holds words says them no second time
      for (const p of chain(n.up)) worded.add(p);
    }
    return { reads: reads.reverse(), names: names.reverse() };
  };
  const secrets = (nodes, window, place) => nodes.filter((n) => n.box).map((n) => seen(n, window)).filter((r) => inter(r, place));

  // top to bottom, then left to right along each line
  const inRows = (words) => {
    const mid = (w) => w[1] + w[3] / 2;
    const rows = [];
    for (const w of [...words].sort((a, b) => mid(a) - mid(b))) {
      const row = rows[rows.length - 1];
      if (row && Math.abs(mid(w) - mid(row[0])) <= Math.max(w[3], row[0][3]) / 2) row.push(w);
      else rows.push([w]);
    }
    return rows.flatMap((row) => row.sort((a, b) => a[0] - b[0]));
  };
  const lines = ${WORD_LINES};
  // the session bus a process was started with, from its /proc environ
  const busFrom = (environ) => (String(environ).split("\0").find((v) => v.startsWith("DBUS_SESSION_BUS_ADDRESS=")) || "").slice("DBUS_SESSION_BUS_ADDRESS=".length);

  return { roleOf, tree, nameOf, seen, pick, wider, readFor, valueOf, element, things, wordsIn, secrets, inRows, lines, busFrom };
}`;

/**
 * Run as root in a VM once its desktop is up: what AT-SPI needs, when it's missing. Under 1 MB, so it
 * isn't worth every device downloading the image again. Its package lists go in a folder of its own,
 * so it holds none of the locks an agent's apt may want; offline or without apt it just gives up.
 */
export const AT_SPI_INSTALL = String.raw`
wanted="at-spi2-core gir1.2-atspi-2.0 python3-gi"
have=$(dpkg-query -W -f='${"$"}{Status}\n' $wanted 2>/dev/null | grep -c '^install ok installed')
[ "$have" = 3 ] && exit 0
command -v apt-get >/dev/null 2>&1 || exit 0
lists=$(mktemp -d) || exit 0
trap 'rm -rf "$lists"' EXIT
chmod 755 "$lists" && mkdir "$lists/partial" || exit 0
export DEBIAN_FRONTEND=noninteractive
apt() { apt-get -q -y -o Dir::State::Lists="$lists" -o DPkg::Lock::Timeout=60 "$@" >/dev/null 2>&1 </dev/null; }
apt update && apt install --no-install-recommends $wanted
exit 0
`;
