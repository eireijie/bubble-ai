// What Bubble saw and did (seen.html): the app keeps the list (privacy.cjs); this draws it, as words only.
(() => {
  const bridge = window.wispSeen;
  const list = document.getElementById("list");
  const clear = document.getElementById("clear");
  // lucide's scan-eye and mouse-pointer-2
  const ICONS = {
    saw: [
      ["path", { d: "M3 7V5a2 2 0 0 1 2-2h2" }],
      ["path", { d: "M17 3h2a2 2 0 0 1 2 2v2" }],
      ["path", { d: "M21 17v2a2 2 0 0 1-2 2h-2" }],
      ["path", { d: "M7 21H5a2 2 0 0 1-2-2v-2" }],
      ["circle", { cx: "12", cy: "12", r: "1" }],
      ["path", { d: "M18.944 12.33a1 1 0 0 0 0-.66 7.5 7.5 0 0 0-13.888 0 1 1 0 0 0 0 .66 7.5 7.5 0 0 0 13.888 0" }],
    ],
    did: [["path", { d: "M4.037 4.688a.495.495 0 0 1 .651-.651l16 6.5a.5.5 0 0 1-.063.947l-6.124 1.58a2 2 0 0 0-1.438 1.435l-1.579 6.126a.5.5 0 0 1-.947.063z" }]],
  };
  // the computer's own way of writing times (12 or 24 hours) and dates
  const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
  const date = new Intl.DateTimeFormat(undefined, { month: "long", day: "numeric" });

  function el(tag, className, text) {
    const e = document.createElement(tag);
    if (className) e.className = className;
    if (text !== undefined) e.textContent = text;
    return e;
  }
  function icon(what) {
    const make = (name, attributes) => {
      const e = document.createElementNS("http://www.w3.org/2000/svg", name);
      for (const [k, v] of Object.entries(attributes)) e.setAttribute(k, v);
      return e;
    };
    const svg = make("svg", { width: "16", height: "16", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "1.8", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" });
    for (const [name, attributes] of ICONS[what]) svg.append(make(name, attributes));
    return svg;
  }
  function dayOf(at) {
    const day = new Date(at).toDateString();
    const near = new Date();
    if (day === near.toDateString()) return "Today";
    near.setDate(near.getDate() - 1);
    return day === near.toDateString() ? "Yesterday" : date.format(at);
  }
  function row(entry) {
    const item = el("li");
    // who did it and how it started: on hover, and read out
    const who = [entry.agent, entry.how].filter(Boolean).join(" · ");
    item.title = who;
    const time = el("time", "", clock.format(entry.at));
    time.dateTime = new Date(entry.at).toISOString();
    item.append(time, icon(entry.what), el("span", "text", entry.text), el("span", "who", who));
    return item;
  }

  function draw(entries) {
    clear.disabled = !entries.length;
    if (!entries.length) return list.replaceChildren(el("p", "empty", "Nothing yet"));
    const card = el("div", "card");
    let day = "";
    let rows = null;
    for (const entry of entries) {
      if (dayOf(entry.at) !== day) {
        day = dayOf(entry.at);
        rows = el("ol");
        card.append(el("h2", "", day), rows);
      }
      rows.append(row(entry));
    }
    list.replaceChildren(card);
  }

  async function read() {
    const entries = await bridge.entries();
    if (entries) draw(entries);
  }
  clear.addEventListener("click", async () => {
    const entries = await bridge.clear();
    if (entries) draw(entries);
  });
  bridge.onChange(() => void read());
  // "Today" turns into "Yesterday" while the window stays open
  window.addEventListener("focus", () => void read());
  void read();
})();
