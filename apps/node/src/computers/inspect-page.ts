/**
 * "What's under this point?" on an agent's computer, for Point and Chat and for recordings: a VM's
 * Chrome and an agent's own window alike. It runs in the page, in a world of its own that the page's
 * scripts can't touch, and is written as source text so no build step (tsx keeps function names with
 * a helper the page doesn't have) can change it. A private box (core's private-boxes.ts) only says
 * that it is one, and an answer holds nothing a person couldn't read on the screen: not what a
 * hidden or see-through box holds, nor what's scrolled out of one.
 *
 * The same script answers for a dragged place (`area`): the things and words in it, and where its
 * private boxes are.
 */
import { NAMES_SECRET_SOURCE, PRIVATE_AUTOCOMPLETE } from "@bubble-ai/core";

/**
 * `(x, y, up, past, area)` → PageElement or null. `x`, `y` are the page's viewport pixels; `up` goes
 * that many steps to what holds the thing, and with `past` there's nothing past the outermost (else
 * it stays there). With `area` (viewport pixels) → { things, words, secrets } in it instead:
 * words as [x, y, width, height, word] in reading order. No backticks in here, and dollar-braces only for core's lists.
 */
export const PAGE_INSPECT = String.raw`(x, y, up, past, area) => {
  // controls win over the decoration inside them (the icon in a button, the picture in a link)
  const CONTROL = "a[href],button,input,select,textarea,label,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=switch],[role=tab],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[role=combobox],[role=slider],[role=spinbutton],[role=textbox],[role=searchbox]";
  const THING = "td,th,tr,img,video,canvas,svg,h1,h2,h3,h4,h5,h6,li,p,table,[contenteditable]:not([contenteditable=false]),[role]:not([role=presentation]):not([role=none]):not([role=generic]):not([role=main]):not([role=application]):not([role=document]):not([role=region]):not([role=group])";
  const FIELDS = "input,textarea,select,[contenteditable]:not([contenteditable=false]),[role=textbox],[role=searchbox],[role=combobox]";
  const SILENT = "script,style,noscript,template," + FIELDS;
  const one = (s) => String(s || "").replace(/\s+/g, " ").trim();
  const attr = (e, n) => (e.getAttribute(n) || "").toLowerCase();
  const styleOf = (e) => e.ownerDocument.defaultView.getComputedStyle(e);
  const isPage = (e) => e === document.body || e === document.documentElement;

  // what holds it, through shadow roots and frames
  const parentOf = (e) => {
    if (e.assignedSlot) return e.assignedSlot;
    if (e.parentElement) return e.parentElement;
    const root = e.getRootNode();
    if (root.nodeType === 11 && root.host) return root.host;
    return e.ownerDocument !== document && e.ownerDocument.defaultView ? e.ownerDocument.defaultView.frameElement : null;
  };
  // where a frame's own page starts, inside its box
  const inset = (f) => {
    const s = styleOf(f);
    return { x: parseFloat(s.borderLeftWidth || "0") + parseFloat(s.paddingLeft || "0"), y: parseFloat(s.borderTopWidth || "0") + parseFloat(s.paddingTop || "0") };
  };
  // how far a document's own pixels are from the top page's
  const shift = (doc) => {
    let dx = 0, dy = 0, w = doc.defaultView;
    while (w && w !== window && w.frameElement) {
      const f = w.frameElement, b = f.getBoundingClientRect(), i = inset(f);
      dx += b.left + i.x;
      dy += b.top + i.y;
      w = w.parent;
    }
    return [dx, dy];
  };
  // its box in the top page's viewport
  const rectOf = (e) => {
    const r = e.getBoundingClientRect(), d = shift(e.ownerDocument);
    return { x: r.left + d[0], y: r.top + d[1], width: r.width, height: r.height };
  };
  // drawn at all: not hidden, not see-through (something with no box of its own shows its children)
  const shown = (e) => !e.checkVisibility || styleOf(e).display === "contents" || e.checkVisibility({ opacityProperty: true, visibilityProperty: true, checkOpacity: true, checkVisibilityCSS: true });
  const offScreen = (e) => {
    const r = rectOf(e);
    return (r.width > 0 || r.height > 0) && (r.x + r.width <= 0 || r.y + r.height <= 0 || r.x >= innerWidth || r.y >= innerHeight);
  };
  // drawn as dots, whatever kind of box it is
  const masked = (e) => { const m = styleOf(e).webkitTextSecurity; return !!m && m !== "none"; };

  // what's on top at a point, through shadow roots and frames
  const topAt = (px, py) => {
    let hit = document.elementFromPoint(px, py);
    for (let i = 0; hit && i < 32; i++) {
      if (hit.shadowRoot) {
        const inner = hit.shadowRoot.elementFromPoint(px, py);
        if (inner && inner !== hit && inner.getRootNode() === hit.shadowRoot) { hit = inner; continue; }
      }
      if (hit.localName === "iframe" || hit.localName === "frame") {
        let doc = null;
        try { doc = hit.contentDocument; } catch {}
        if (doc) {
          const b = hit.getBoundingClientRect(), edge = inset(hit);
          const inner = doc.elementFromPoint(px - b.left - edge.x, py - b.top - edge.y);
          if (inner) { px -= b.left + edge.x; py -= b.top + edge.y; hit = inner; continue; }
        }
      }
      break;
    }
    return hit;
  };

  const editing = (e) => e.hasAttribute("contenteditable") && attr(e, "contenteditable") !== "false";
  const isField = (e) => /^(input|textarea|select)$/.test(e.localName) || editing(e) || /^(textbox|searchbox|combobox)$/.test(attr(e, "role"));
  // the one list of what a private box is called, core's private-boxes.ts
  const says = ${NAMES_SECRET_SOURCE};
  const secretBox = (e) => {
    if (attr(e, "type") === "password" || ${PRIVATE_AUTOCOMPLETE}.test(attr(e, "autocomplete"))) return true;
    if (!isField(e) && !e.isContentEditable) return false;
    if (masked(e) || Array.from(e.querySelectorAll("*")).slice(0, 200).some(masked)) return true;
    // a private box the page shows as plain text
    if (/^(button|submit|reset|image|checkbox|radio|file|hidden|range|color)$/.test(attr(e, "type"))) return false;
    return [e.getAttribute("name"), e.id, attr(e, "autocomplete"), e.getAttribute("placeholder"), e.getAttribute("aria-label"), e.getAttribute("title"), labelOf(e), ...Array.from(e.labels || [], (l) => textOf(l, true))].some(says);
  };

  // the words a person reads in it, leaving out what fields hold; a label is read whole, since one
  // kept for screen readers still says what a box is
  const textOf = (e, label) => {
    if (!e || e.matches(SILENT) || masked(e) || (!label && (!shown(e) || offScreen(e)))) return "";
    let out = "";
    const walk = (n) => {
      const kids = n.shadowRoot ? n.shadowRoot.childNodes : n.localName === "slot" && n.assignedNodes().length ? n.assignedNodes() : n.childNodes;
      for (const c of kids) {
        if (out.length > 4000) return;
        if (c.nodeType === 3) out += c.data;
        else if (c.nodeType === 1 && !c.matches(SILENT) && !masked(c) && (label || (shown(c) && !offScreen(c)))) {
          const block = c.localName === "br" || !/^(inline|contents)/.test(styleOf(c).display);
          if (block) out += " ";
          walk(c);
          if (block) out += " ";
        }
      }
    };
    walk(e);
    return out;
  };
  const byId = (e, id) => (e.getRootNode().getElementById ? e.getRootNode().getElementById(id) : null) || e.ownerDocument.getElementById(id);
  const labelOf = (e) => {
    const aria = one(e.getAttribute("aria-label"));
    if (aria) return aria;
    const by = one(e.getAttribute("aria-labelledby"));
    if (by) {
      const t = one(by.split(" ").map((id) => textOf(byId(e, id), true)).join(" "));
      if (t) return t;
    }
    return e.labels && e.labels.length ? one(textOf(e.labels[0], true)) : "";
  };
  // what a person would call it; never what's typed or picked in it
  const nameOf = (e) => {
    let n = labelOf(e);
    const type = attr(e, "type");
    const title = e.localName === "table" ? e.caption : e.localName === "fieldset" ? e.querySelector(":scope > legend") : e.localName === "figure" ? e.querySelector(":scope > figcaption") : null;
    if (!n && title) n = one(textOf(title));
    if (!n && e.localName === "input" && (type === "button" || type === "submit" || type === "reset")) n = one(e.value) || (type === "submit" ? "Submit" : type === "reset" ? "Reset" : "");
    if (!n && !isField(e)) n = one(textOf(e));
    if (!n) n = one(e.getAttribute("placeholder") || e.getAttribute("title") || e.getAttribute("alt") || (e.querySelector("img[alt]") || {}).alt);
    return n.slice(0, 100);
  };

  const INPUTS = { button: "button", submit: "button", reset: "button", image: "button", checkbox: "checkbox", radio: "radio", range: "slider", number: "spinbutton", search: "searchbox" };
  const TAGS = { button: "button", summary: "button", textarea: "textbox", select: "combobox", label: "label", img: "image", picture: "image", svg: "image", canvas: "canvas", video: "video", iframe: "frame", frame: "frame", table: "table", tr: "row", td: "cell", th: "columnheader", li: "listitem", ul: "list", ol: "list", p: "paragraph", h1: "heading", h2: "heading", h3: "heading", h4: "heading", h5: "heading", h6: "heading", nav: "navigation", dialog: "dialog", form: "form" };
  const roleOf = (e) => {
    const r = one(e.getAttribute("role")).split(" ")[0];
    if (r) return r;
    const tag = e.localName;
    if (tag === "a") return e.hasAttribute("href") ? "link" : "generic";
    if (tag === "input") return INPUTS[attr(e, "type")] || "textbox";
    if (tag === "select" && (e.multiple || e.size > 1)) return "listbox";
    return editing(e) ? "textbox" : TAGS[tag] || tag;
  };
  const valueOf = (e) => {
    const type = attr(e, "type"), role = e.getAttribute("role");
    if (e.localName === "input") {
      if (/^(button|submit|reset|image|hidden|password)$/.test(type)) return "";
      if (type === "checkbox" || type === "radio") return e.checked ? "checked" : "not checked";
      if (type === "file") return Array.from(e.files || []).map((f) => f.name).join(", ");
      return e.value;
    }
    if (e.localName === "textarea") return e.value;
    if (e.localName === "select") return Array.from(e.selectedOptions).map((o) => o.label || o.text).join(", ");
    if (editing(e) || role === "textbox" || role === "searchbox" || role === "combobox") return e.innerText || "";
    if (role === "checkbox" || role === "switch" || role === "radio") return { true: "checked", false: "not checked" }[e.getAttribute("aria-checked")] || "";
    if (role === "slider" || role === "spinbutton") return e.getAttribute("aria-valuetext") || e.getAttribute("aria-valuenow") || "";
    return "";
  };
  const within = (a, b) => a.x >= b.x - 1 && a.y >= b.y - 1 && a.x + a.width <= b.x + b.width + 1 && a.y + a.height <= b.y + b.height + 1;
  // whether all a box holds can be read on the screen: not see-through, tiny, off the screen, cut off
  // by what it sits in, or more than it shows
  const readable = (e) => {
    const s = styleOf(e), r = rectOf(e);
    if (!shown(e) || parseFloat(s.fontSize) === 0 || /^(transparent|rgba\(.*, 0\))$/.test(s.color)) return false;
    if (r.width < 4 || r.height < 4 || !within(r, { x: 0, y: 0, width: innerWidth, height: innerHeight })) return false;
    for (let p = parentOf(e); p && !isPage(p); p = parentOf(p)) {
      if ((/^i?frame$/.test(p.localName) || !/^(visible|)$/.test(styleOf(p).overflow)) && styleOf(p).display !== "contents" && !within(r, rectOf(p))) return false;
    }
    return e.scrollWidth <= e.clientWidth + 1 && e.scrollHeight <= e.clientHeight + 1;
  };
  // ticked or slid, which shows however the page draws it
  const state = (e) => /^(checkbox|radio|range)$/.test(attr(e, "type")) || /^(checkbox|switch|radio|slider)$/.test(attr(e, "role"));
  const canOf = (e, role) => {
    if (e.disabled || e.getAttribute("aria-disabled") === "true") return [];
    if (role === "link") return ["open"];
    if (/^(textbox|searchbox|combobox|listbox|slider|spinbutton)$/.test(role)) return e.readOnly ? [] : ["edit"];
    const can = /^(button|checkbox|radio|switch|tab|menuitem|menuitemcheckbox|menuitemradio|option)$/.test(role) ? ["press"] : [];
    if (e.localName === "summary" || (e.getAttribute("aria-haspopup") || "false") !== "false") can.push("open");
    return can;
  };

  // a private box's label, never anything it holds
  const privateName = (e) => {
    const name = one(labelOf(e) || e.getAttribute("placeholder")).slice(0, 100);
    const typed = one(e.value || e.textContent);
    return typed && name.indexOf(typed) >= 0 ? "" : name;
  };
  const selectorOf = (e) => {
    const tag = e.localName, named = e.getAttribute("name"), testid = e.getAttribute("data-testid");
    return e.id ? "#" + CSS.escape(e.id) : named ? tag + '[name="' + named + '"]' : testid ? '[data-testid="' + testid + '"]' : undefined;
  };

  const screenful = () => ({ x: 0, y: 0, width: innerWidth, height: innerHeight });
  const covers = (r, px, py) => px >= r.x && py >= r.y && px <= r.x + r.width && py <= r.y + r.height;
  const holds = (e, hit) => { for (let n = hit; n; n = parentOf(n)) if (n === e) return true; return false; };
  // the words a person can see under root whose middle is in a place, as they come in the page
  const range = document.createRange();
  const wordsOf = (root, place, hides) => {
    const words = [];
    let chars = 0;
    const read = (node) => {
      const kids = node.shadowRoot ? node.shadowRoot.childNodes : node.localName === "slot" && node.assignedNodes().length ? node.assignedNodes() : node.childNodes;
      for (const c of kids) {
        if (chars > 8000 || words.length >= 2000) return;
        if (c.nodeType === 3) {
          const parent = c.parentElement || node.host;
          if (!c.data.trim() || !parent || !shown(parent)) continue;
          const s = styleOf(parent);
          if (parseFloat(s.fontSize) === 0 || /^(transparent|rgba\(.*, 0\))$/.test(s.color)) continue;
          const d = shift(c.ownerDocument);
          for (const m of c.data.matchAll(/\S+/g)) {
            if (chars > 8000 || words.length >= 2000) return;
            range.setStart(c, m.index);
            range.setEnd(c, m.index + m[0].length);
            const b = range.getClientRects()[0];
            if (!b) continue;
            const px = b.left + d[0] + b.width / 2, py = b.top + d[1] + b.height / 2;
            if (!covers(place, px, py) || !covers(screenful(), px, py) || !holds(parent, topAt(px, py))) continue;
            words.push([b.left + d[0], b.top + d[1], b.width, b.height, m[0].slice(0, 200)]);
            chars += m[0].length + 1;
          }
        } else if (c.nodeType === 1 && !hides(c) && !masked(c) && !/^(script|style|noscript|template)$/.test(c.localName)) {
          if (/^(input|textarea|select)$/.test(c.localName)) {
            // what a field holds has no words of its own to place: all of it, when all of it is there
            const r = rectOf(c);
            if (!shown(c) || !within(r, place) || !readable(c) || !holds(c, topAt(r.x + r.width / 2, r.y + r.height / 2))) continue;
            const v = String((/^(button|submit|reset)$/.test(attr(c, "type")) ? c.value : state(c) ? "" : valueOf(c)) || "").trim().slice(0, 1000);
            if (v) { words.push([r.x, r.y, r.width, r.height, v]); chars += v.length + 1; }
          } else if (/^i?frame$/.test(c.localName)) {
            let doc = null;
            try { doc = c.contentDocument; } catch {}
            if (doc && doc.body) read(doc.body);
          } else read(c);
        }
      }
    };
    read(root);
    return words;
  };
  // cut off or scrolled, its own text would name more than can be read: then only what shows does
  const seenName = (e) => readable(e) ? nameOf(e) : (one(labelOf(e)) || one(wordsOf(e, screenful(), secretBox).map((w) => w[4]).join(" ")) || one(e.getAttribute("title") || e.getAttribute("alt"))).slice(0, 100);

  // --- a dragged place: what's in it ---
  const inPlace = () => {
    const page = screenful();
    const inter = (a, b) => {
      const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
      const width = Math.min(a.x + a.width, b.x + b.width) - x, height = Math.min(a.y + a.height, b.y + b.height) - y;
      return width > 0 && height > 0 ? { x, y, width, height } : null;
    };
    // another site's page can't be looked into from here, and many card forms are one: all of it counts as private.
    // One still on its way does too, wherever it comes from: what it will be isn't known yet
    const shut = (e) => {
      if (!/^(iframe|frame|fencedframe|object|embed)$/.test(e.localName)) return false;
      if (e.localName === "embed") return !/^(image|audio|video)\//.test(attr(e, "type"));
      let doc = null, inside = true;
      try { doc = e.contentDocument; } catch {}
      if (doc) return doc.URL === "about:blank" && !e.hasAttribute("srcdoc") && /^https?:/.test(e.src || e.data || "");
      // an object that's only a picture has no page in it
      if (e.localName === "object") try { inside = !!e.contentWindow; } catch {}
      return inside;
    };
    // nor can a part that keeps to itself: one of the page's own kinds of element that shows something and has nothing in it
    const keeps = (e) => e.localName.includes("-") && e.matches(":defined") && !e.shadowRoot && !e.firstElementChild && !one(e.textContent);
    // on a very long page only the first ones are named, but every box and frame is looked at: many a card form comes last
    const BOXES = "iframe,frame,fencedframe,object,embed," + FIELDS;
    const all = [], late = [];
    const collect = (root) => {
      for (const e of root.querySelectorAll("*")) {
        if (all.length < 20000) all.push(e);
        else if (e.matches(BOXES) || keeps(e)) late.push(e);
        if (e.shadowRoot) collect(e.shadowRoot);
        if (e.localName === "iframe" || e.localName === "frame" || e.localName === "object") {
          let doc = null;
          try { doc = e.contentDocument; } catch {}
          if (doc && doc.documentElement) collect(doc);
        }
      }
    };
    collect(document);

    // the part of a box that's on screen: what a frame or a scrolling box cuts off isn't (but
    // something placed out of its box can show all the same)
    const seen = (e) => {
      let r = inter(rectOf(e), page), loose = false;
      for (let c = e, p = parentOf(e); r && p && !isPage(p); c = p, p = parentOf(p)) {
        loose = loose || /^(absolute|fixed)$/.test(styleOf(c).position);
        if (/^(i?frame|object)$/.test(p.localName)) { r = inter(r, rectOf(p)); loose = false; }
        else if (!loose && !/^(visible|)$/.test(styleOf(p).overflow) && styleOf(p).display !== "contents") r = inter(r, rectOf(p));
      }
      return r;
    };

    // a code asked for one character at a time: four to eight boxes that take one each
    const boxes = all.concat(late), single = boxes.filter((e) => e.localName === "input" && e.maxLength === 1 && shown(e));
    const code = single.length >= 4 && single.length <= 8 ? single : [];
    const hidden = new Set(), secrets = [];
    for (const e of boxes) {
      if (!secretBox(e) && !code.includes(e) && !shut(e) && !keeps(e)) continue;
      hidden.add(e);
      const r = shown(e) && seen(e);
      if (r && inter(r, area)) secrets.push(r);
    }

    const LEAF = "td,th,img,video,canvas,svg,h1,h2,h3,h4,h5,h6,li,p,[contenteditable]:not([contenteditable=false]),[role=cell],[role=gridcell],[role=columnheader],[role=rowheader],[role=heading],[role=img],[role=listitem],[role=progressbar],[role=meter],[role=alert],[role=status]";
    const ownWords = (e) => Array.from(e.childNodes).some((c) => c.nodeType === 3 && c.data.trim());
    const counted = new Set(), things = [];
    for (const e of all) {
      if (things.length >= 300 || isPage(e) || e.ownerSVGElement || /^(iframe|frame|script|style|noscript|template)$/.test(e.localName)) continue;
      const control = e.matches(CONTROL), own = ownWords(e);
      if (!control && !own && !e.matches(LEAF)) continue;
      if (!shown(e)) continue;
      const r = seen(e);
      if (!r) continue;
      let held = null, inPrivate = false;
      for (let p = parentOf(e); p && !isPage(p); p = parentOf(p)) {
        if (hidden.has(p)) inPrivate = true;
        if (!held && counted.has(p)) held = p;
      }
      if (inPrivate) continue;
      // what's inside a control is the control; a word inside a sentence is the sentence
      if (held && held.matches(CONTROL) && (held.localName !== "label" || !control)) continue;
      if (held && !control && !e.matches("img,video,canvas") && (!own || /^(inline|contents)/.test(styleOf(e).display))) continue;
      // what only wraps other things isn't one
      if (!control && !own && !hidden.has(e) && e.querySelector(CONTROL + "," + LEAF)) continue;
      counted.add(e);
      const o = inter(r, area);
      if (!o) continue;
      const middle = covers(area, r.x + r.width / 2, r.y + r.height / 2);
      if (!middle && o.width * o.height < 0.6 * area.width * area.height) continue;
      const at = middle ? r : o;
      if (!holds(e, topAt(at.x + at.width / 2, at.y + at.height / 2))) continue;
      const secret = hidden.has(e);
      const role = roleOf(e).slice(0, 40);
      const name = secret ? privateName(e) : seenName(e);
      const value = !secret && (state(e) || readable(e)) ? String(valueOf(e) || "").slice(0, 1000) : "";
      if (!name && !value && !secret && role !== "image" && role !== "img") continue;
      things.push(value ? { role, name, value, rect: r } : { role, name, rect: r });
    }

    return { things, words: wordsOf(document.body || document.documentElement, area, (e) => hidden.has(e)), secrets };
  };
  if (area) return inPlace();

  const hit = topAt(x, y);
  if (!hit) return null;

  // the thing a person would point at
  let t = null;
  for (let e = hit; e; e = parentOf(e)) if (secretBox(e)) { t = e; break; }
  if (!t) {
    let thing = null;
    for (let e = hit; e && !isPage(e); e = parentOf(e)) {
      if (!thing && e.matches(THING)) thing = e;
      if (e.matches(CONTROL)) { thing = e; break; }
    }
    t = thing;
  }
  if (!t) {
    t = hit;
    // a bold word belongs to its sentence
    while (/^(b|strong|em|i|u|s|small|mark|code|sup|sub|span|font)$/.test(t.localName) && styleOf(t).display === "inline" && parentOf(t) && !isPage(parentOf(t))) t = parentOf(t);
    if (t.localName === "body" || t.localName === "html") return null;
    // an empty stretch of the page, or a wrapper around most of it, isn't a thing
    const r = rectOf(t);
    const own = Array.from(t.childNodes).some((c) => c.nodeType === 3 && c.data.trim());
    if (!own && (r.width * r.height > (innerWidth * innerHeight) / 2 || !one(textOf(t)))) return null;
  }

  // wider: the next thing out that looks or means something different
  const same = (a, b) => Math.abs(a.x - b.x) <= 4 && Math.abs(a.y - b.y) <= 4 && Math.abs(a.width - b.width) <= 4 && Math.abs(a.height - b.height) <= 4;
  for (let k = 0; k < up; k++) {
    const now = rectOf(t), role = roleOf(t);
    let next = parentOf(t);
    while (next && !isPage(next)) {
      const r = rectOf(next);
      // a frame's own body and a table's halves aren't things
      if (!/^(body|html|thead|tbody|tfoot)$/.test(next.localName) && r.width > 0 && r.height > 0 && (!same(r, now) || ((next.matches(CONTROL) || next.matches(THING)) && roleOf(next) !== role))) break;
      next = parentOf(next);
    }
    if (!next || isPage(next)) {
      if (past) return null;
      break;
    }
    t = next;
  }

  const secret = secretBox(t);
  // asked about windows (past), a name too holds only what can be read
  const name = secret ? privateName(t) : past ? seenName(t) : nameOf(t);

  // what it sits in, by its labels, outermost first
  const WORDS = { nav: "navigation", navigation: "navigation", toolbar: "toolbar", menu: "menu", menubar: "menu bar", dialog: "dialog", alertdialog: "dialog", tablist: "tabs", form: "form", search: "search" };
  const titleOf = (e) => {
    const label = labelOf(e);
    if (label) return label;
    const tag = e.localName;
    const head = tag === "fieldset" ? e.querySelector(":scope > legend")
      : tag === "table" ? e.caption
      : tag === "figure" ? e.querySelector(":scope > figcaption")
      : /^(div|section|article|aside|form|nav|main|dialog)$/.test(tag) ? e.querySelector(":scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > header > h1, :scope > header > h2, :scope > header > h3")
      : null;
    return head ? textOf(head) : WORDS[attr(e, "role")] || WORDS[tag] || "";
  };
  const path = [];
  for (let e = parentOf(t); e && !isPage(e) && path.length < 4; e = parentOf(e)) {
    const title = one(titleOf(e)).slice(0, 80);
    if (title && title !== name && title !== path[0]) path.unshift(title);
  }

  let r = rectOf(t);
  // a link around a floated picture can be smaller than what's seen of it
  if (!up && !(x >= r.x && y >= r.y && x <= r.x + r.width && y <= r.y + r.height)) r = rectOf(hit);
  const left = Math.round(Math.max(0, r.x)), top = Math.round(Math.max(0, r.y));
  const rect = { x: left, y: top, width: Math.max(0, Math.round(Math.min(innerWidth, r.x + r.width)) - left), height: Math.max(0, Math.round(Math.min(innerHeight, r.y + r.height)) - top) };
  const selector = selectorOf(t);
  const role = roleOf(t).slice(0, 40);
  // never what comes after "?" or "#": it can hold sign-in codes and keys
  const url = /^https?:$/.test(location.protocol) ? (location.origin + location.pathname).slice(0, 2000) : location.protocol;
  const found = { url, title: document.title.slice(0, 300), role, name, rect };
  if (selector) found.selector = selector.slice(0, 300);
  if (secret) return Object.assign(found, { secret: true });
  const value = state(t) || readable(t) ? String(valueOf(t) || "").slice(0, 1000) : "";
  if (value) found.value = value;
  return Object.assign(found, { path, can: canOf(t, role) });
}`;

/** The page part ready to evaluate, for a browser whose screenshot pixels are its viewport's. */
export const inspectExpression = (x: number, y: number, up: number, past = false) => `(${PAGE_INSPECT})(${Number(x)}, ${Number(y)}, ${Number(up)}, ${past})`;

/**
 * `(words)` → text: words as [x, y, width, height, word], already in reading order, with a new line
 * wherever the next one isn't beside the last.
 */
export const WORD_LINES = String.raw`(words) => {
  let out = "", last = null;
  for (const w of words) {
    if (last) out += Math.abs(w[1] + w[3] / 2 - last[1] - last[3] / 2) > Math.min(w[3], last[3]) / 2 ? "\n" : " ";
    out += w[4];
    last = w;
  }
  return out;
}`;

/** A dragged place, ready to evaluate the same way: { things, words, secrets, text }. */
export const areaExpression = (r: { x: number; y: number; width: number; height: number }) => `(() => { const found = (${PAGE_INSPECT})(0, 0, 0, false, ${JSON.stringify({ x: Number(r.x), y: Number(r.y), width: Number(r.width), height: Number(r.height) })}); return Object.assign(found, { text: (${WORD_LINES})(found.words).slice(0, 8000) }); })()`;

/**
 * A VM's screen pixels and its Chrome's page pixels. The window's frame and toolbar are what's left
 * of its outer size once the page (inner size times zoom) is taken out, sides split evenly; browser
 * zoom makes page pixels bigger than screen pixels. `zoom` 0: not known, so the device ratio is it.
 */
export const VM_GEOMETRY = String.raw`(() => {
  const area = (m) => {
    const z = m.zoom > 0 ? m.zoom : m.dpr > 0 ? m.dpr : 1;
    const s = m.dpr > 0 ? m.dpr / z : 1;
    const side = Math.max(0, (m.outerWidth - m.innerWidth * z) / 2);
    const top = Math.max(0, m.outerHeight - m.innerHeight * z - side);
    return { x: (m.screenX + side) * s, y: (m.screenY + top) * s, width: m.innerWidth * z * s, height: m.innerHeight * z * s, scale: z * s };
  };
  return {
    area,
    toPage: (X, Y, m) => {
      const a = area(m), x = (X - a.x) / a.scale, y = (Y - a.y) / a.scale;
      return x < 0 || y < 0 || x > m.innerWidth || y > m.innerHeight ? null : { x, y };
    },
    toScreen: (r, m) => {
      const a = area(m);
      const x = Math.round(Math.max(a.x, a.x + r.x * a.scale)), y = Math.round(Math.max(a.y, a.y + r.y * a.scale));
      return { x, y, width: Math.max(0, Math.round(Math.min(a.x + a.width, a.x + (r.x + r.width) * a.scale)) - x), height: Math.max(0, Math.round(Math.min(a.y + a.height, a.y + (r.y + r.height) * a.scale)) - y) };
    },
  };
})()`;

/**
 * `(zoom, job)` in a VM page, `job` in screen pixels: `point` [x, y] with `up` and `past`, or `rect`.
 * "hidden" for a page that isn't in front of its window; else its window's measures, title and
 * address, with `onPoint` and `found` (the element) for a point on the page, or `area` for a place.
 */
export const VM_PAGE = `(zoom, job) => {
  if (document.visibilityState !== "visible") return "hidden";
  const geometry = ${VM_GEOMETRY};
  const inspect = ${PAGE_INSPECT};
  const m = { screenX, screenY, outerWidth, outerHeight, innerWidth, innerHeight, dpr: devicePixelRatio, zoom };
  // never what comes after "?" or "#": it can hold sign-in codes and keys
  const url = /^https?:$/.test(location.protocol) ? (location.origin + location.pathname).slice(0, 2000) : "";
  const out = { m, title: document.title.slice(0, 300), url };
  if (job.point) {
    const at = geometry.toPage(job.point[0], job.point[1], m);
    out.onPoint = !!at;
    out.found = at ? inspect(at.x, at.y, job.up, job.past) : null;
    if (out.found && out.found.rect) out.found.rect = geometry.toScreen(out.found.rect, m);
  }
  if (job.rect) {
    const a = geometry.area(m), r = job.rect;
    const got = inspect(0, 0, 0, false, { x: (r.x - a.x) / a.scale, y: (r.y - a.y) / a.scale, width: r.width / a.scale, height: r.height / a.scale });
    const screen = (b) => geometry.toScreen(b, m);
    out.area = {
      secrets: got.secrets.map(screen),
      things: got.things.map((t) => Object.assign(t, { rect: screen(t.rect) })),
      words: got.words.map((w) => { const b = screen({ x: w[0], y: w[1], width: w[2], height: w[3] }); return [b.x, b.y, b.width, b.height, w[4]]; }),
    };
  }
  return out;
}`;
