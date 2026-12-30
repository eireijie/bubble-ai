// What an agent draws on this screen: shapes round things, its pointer going to what it means, and a few
// words beside the pointer, never over the thing and never off the screen. Nothing here takes a click.
"use strict";

(() => {
  const { el, make, pointer, tint } = window.Look;
  const shapes = document.getElementById("shapes");
  const agent = pointer();
  const said = el("b"), count = el("span");
  const tag = el("span", "tag", said, count);
  agent.el.append(tag);
  agent.el.hidden = true;
  document.body.append(agent.el);
  /** where the tip is, or is on its way to */
  let at = null;
  let leaving = 0;

  const centre = (r) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
  const grow = (r, x, y = x) => ({ x: r.x - x, y: r.y - y, width: r.width + 2 * x, height: r.height + 2 * y });
  const within = (n, min, max) => Math.max(min, Math.min(n, max));
  const lay = (node, r) => {
    Object.assign(node.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.width}px`, height: `${r.height}px` });
    return node;
  };

  /** The box a shape takes: its 2.5 px line 5 px outside the thing, looser for a circle. */
  function around(m) {
    if (m.kind === "circle") return grow(m.rect, Math.max(10, m.rect.width * 0.18) + 2.5, Math.max(10, m.rect.height * 0.45) + 2.5);
    if (m.kind === "underline") return { x: m.rect.x - 2, y: m.rect.y + m.rect.height + 4, width: m.rect.width + 4, height: 2.5 };
    return grow(m.rect, 7.5);
  }

  /** Where the line from `r`'s middle towards `to` leaves `r`, `gap` px further out. */
  function edge(r, to, gap) {
    const c = centre(r), dx = to.x - c.x, dy = to.y - c.y;
    const k = Math.min(dx ? (r.width / 2 + gap) / Math.abs(dx) : Infinity, dy ? (r.height / 2 + gap) / Math.abs(dy) : Infinity, 1);
    return Number.isFinite(k) ? { x: c.x + dx * k, y: c.y + dy * k } : c;
  }

  function arrow(m) {
    let start = m.from && centre(m.from);
    if (!start) {
      // with nowhere to start from, it comes in from the middle of the screen
      const middle = { x: innerWidth / 2, y: innerHeight / 2 }, c = centre(m.rect);
      const d = Math.hypot(middle.x - c.x, middle.y - c.y);
      const [ux, uy] = d > 1 ? [(middle.x - c.x) / d, (middle.y - c.y) / d] : [-0.7, -0.7];
      const end = edge(m.rect, middle, 8);
      start = { x: end.x + ux * 70, y: end.y + uy * 70 };
    }
    const b = edge(m.rect, start, 8);
    const a = m.from ? edge(m.from, b, 6) : start;
    const angle = Math.atan2(b.y - a.y, b.x - a.x);
    const barb = (turn) => `${b.x - 11 * Math.cos(angle + turn)} ${b.y - 11 * Math.sin(angle + turn)}`;
    return make("svg", { class: "arrow" }, make("path", { d: `M${a.x} ${a.y}L${b.x} ${b.y}M${barb(0.55)}L${b.x} ${b.y}L${barb(-0.55)}` }));
  }

  /** Two things as a pair: the same ring round each, and a line between their near sides. */
  function pair(m) {
    const both = [m.rect, m.from].filter(Boolean).map((rect) => around({ kind: "box", rect }));
    const rings = both.map((r) => lay(el("div", "ring"), r));
    if (both.length < 2) return rings;
    const [a, b] = both;
    // side by side or one above the other, straight where they share a line; one inside the other has none
    const over = (from, size) => { const lo = Math.max(a[from], b[from]), hi = Math.min(a[from] + a[size], b[from] + b[size]); return lo <= hi ? (lo + hi) / 2 : null; };
    const x = over("x", "width"), y = over("y", "height");
    if (x !== null && y !== null) return rings;
    const p = x === null && y === null ? edge(a, centre(b), 0) : x !== null ? { x, y: a.y < b.y ? a.y + a.height : a.y } : { x: a.x < b.x ? a.x + a.width : a.x, y };
    const q = x === null && y === null ? edge(b, centre(a), 0) : x !== null ? { x, y: a.y < b.y ? b.y : b.y + b.height } : { x: a.x < b.x ? b.x : b.x + b.width, y };
    return [make("svg", { class: "arrow" }, make("path", { d: `M${p.x} ${p.y}L${q.x} ${q.y}` })), ...rings];
  }

  const shape = (m) => (m.kind === "differ" ? pair(m) : m.kind === "arrow" ? arrow(m) : lay(el("div", m.kind === "underline" ? "line" : `ring ${m.kind}`), around(m)));

  /** A labelled mark the pointer isn't at says its words just under it (over it at the bottom of the screen). */
  function note(m) {
    const words = el("span", "tag", el("b", "", m.label));
    shapes.append(words);
    const box = around(m), under = box.y + box.height + 8;
    words.style.left = `${within(box.x, 4, innerWidth - words.offsetWidth - 4)}px`;
    words.style.top = `${within(under + 30 <= innerHeight - 4 ? under : box.y - 38, 4, innerHeight - 34)}px`;
  }

  /**
   * Where the tip goes, and the side for the bubble and words: the first where neither leaves the screen nor
   * covers the thing. `width`: the words' width, 0 with none.
   */
  function place(p, width) {
    const drawn = p.kind === "box" || p.kind === "circle" || p.kind === "underline" || p.kind === "differ";
    const line = drawn ? around(p) : p.rect;
    const x0 = Math.min(line.x, p.rect.x), y0 = Math.min(line.y, p.rect.y);
    const thing = { x: x0, y: y0, width: Math.max(line.x + line.width, p.rect.x + p.rect.width) - x0, height: Math.max(line.y + line.height, p.rect.y + p.rect.height) - y0 };
    // just past a drawn line's corner; on the thing itself, near its corner, when there is no line
    const inset = (size) => (drawn ? -2 : Math.min(6, size / 2));
    const left = thing.x + inset(thing.width), right = thing.x + thing.width - inset(thing.width);
    const top = thing.y + inset(thing.height), bottom = thing.y + thing.height - inset(thing.height);
    const tips = { br: { x: right, y: bottom }, bl: { x: left, y: bottom }, tr: { x: right, y: top }, tl: { x: left, y: top } };
    const fits = (r, m = 4) => r.x >= m && r.y >= m && r.x + r.width <= innerWidth - m && r.y + r.height <= innerHeight - m;
    const on = (r, t) => r.x < t.x + t.width && t.x < r.x + r.width && r.y < t.y + t.height && t.y < r.y + r.height;
    // of a pair, neither
    const other = p.and && around({ kind: "box", rect: p.and });
    const covers = (r) => on(r, thing) || (!!other && on(r, other));
    const layout = (side, tip, under) => {
      const below = side[0] === "b", after = side[1] === "r";
      const bubble = { x: after ? tip.x + 18 : tip.x - 34, y: below ? tip.y + 20 : tip.y - 32, width: 30, height: 30 };
      const words = !width ? null : under
        ? { x: within(bubble.x + 15 - width / 2, 4, innerWidth - width - 4), y: below ? bubble.y + 34 : bubble.y - 34, width, height: 30 }
        : { x: after ? bubble.x + 38 : bubble.x - 8 - width, y: bubble.y, width, height: 30 };
      return { side, tip, bubble, words };
    };
    const choices = ["br", "bl", "tr", "tl"].flatMap((side) => [layout(side, tips[side], false), layout(side, tips[side], true)]);
    // the pointer itself may touch the thing; its bubble and words may not
    const clear = choices.find((c) => fits({ x: c.tip.x - 2, y: c.tip.y - 2, width: 28, height: 32 }, 0) && [c.bubble, c.words].every((r) => !r || (fits(r) && !covers(r))));
    if (clear) return clear;
    // nowhere clear of it (a thing that fills the screen, or half off it): all of it stays on the screen
    const tip = { x: within(tips.br.x, 2, innerWidth - 28), y: within(tips.br.y, 2, innerHeight - 32) };
    const spot = layout(`${tip.y + 52 > innerHeight ? "t" : "b"}${tip.x + 50 > innerWidth ? "l" : "r"}`, tip, true);
    return { ...spot, words: spot.words && { ...spot.words, y: within(spot.words.y, 4, innerHeight - 34) } };
  }

  function move(to, ms) {
    agent.el.classList.toggle("glide", ms > 0);
    agent.el.style.setProperty("--glide", `${ms}ms`);
    agent.el.style.transform = `translate(${to.x}px, ${to.y}px)`;
    at = to;
  }

  function away() {
    agent.el.hidden = true;
    at = null;
  }

  window.wispWorkMarks.onDraw(({ color, step, marks, pointer: p }) => {
    clearTimeout(leaving);
    document.body.style.setProperty("--c", tint(color));
    shapes.replaceChildren(...marks.filter((m) => m.kind !== "point").flatMap(shape));
    for (const m of marks) if (m.label && m.id !== p?.id) note(m);
    if (!p) return away();
    if (p.leaving) {
      move(p.to, p.glide);
      leaving = setTimeout(away, p.glide);
      return;
    }
    said.textContent = p.label;
    said.hidden = !p.label;
    count.textContent = step ? `${step.n} of ${step.of}` : "";
    count.hidden = !step;
    tag.hidden = !p.label && !step;
    agent.el.hidden = false;
    const spot = place(p, tag.hidden ? 0 : tag.offsetWidth);
    agent.update({ color, side: spot.side });
    if (spot.words) Object.assign(tag.style, { left: `${spot.words.x - spot.tip.x}px`, top: `${spot.words.y - spot.tip.y}px` });
    if (at && at.x === spot.tip.x && at.y === spot.tip.y) return;
    // coming from another screen: it starts where it was, off this one
    if (!at && p.from && p.glide) {
      move(p.from, 0);
      agent.el.getBoundingClientRect();
    }
    move(spot.tip, at ? p.glide : 0);
  });
})();
