// Choosing what to share. Names and pictures come from outside: shown as text and pictures, never as markup.
// Nothing is shared without a real click or key here.
"use strict";

(() => {
  const { el, icon } = window.Look;
  const $ = (id) => document.getElementById(id);
  const desk = window.wispSharePicker;
  const COLUMNS = 3;
  const pictures = new Map();
  let tiles = [];
  let chosen = null;
  /** where the arrows begin while nothing is chosen */
  let start = 0;
  /** when the list showed: a click or key right then was meant for what was there before */
  let shownAt = 0;
  const READ_MS = 500;

  const isPicture = (s) => typeof s === "string" && /^data:image\/(png|jpeg);base64,/.test(s);
  const image = (src) => {
    const img = el("img");
    img.alt = "";
    img.src = src;
    return img;
  };
  /** The app's own icon from the Mac, or a plain window where there is none. */
  const appIcon = (src, size) => (isPicture(src) ? image(src) : icon("app-window", size));

  /** The picture once it comes; the app's icon on a plain well when there's none. */
  function draw(t) {
    if (!pictures.has(t.key)) return;
    const shot = pictures.get(t.key);
    t.shot.replaceChildren(isPicture(shot) ? image(shot) : el("span", "stand", t.stand()));
  }

  function choose(key) {
    chosen = key;
    for (const t of tiles) {
      const on = t.key === key;
      t.el.setAttribute("aria-checked", String(on));
      t.el.tabIndex = on ? 0 : -1;
    }
    $("share").disabled = false;
  }
  function share() {
    if (chosen !== null && performance.now() - shownAt >= READ_MS) desk.choose(chosen);
  }

  function tile(key, kind, name, mark, stand, spoken) {
    const shot = el("span", "shot");
    const button = el("button", `tile ${kind}`, shot, el("span", "cap", mark, el("span", "name", name)));
    button.type = "button";
    button.setAttribute("role", "radio");
    button.setAttribute("aria-checked", "false");
    button.setAttribute("aria-label", spoken);
    button.tabIndex = -1;
    button.addEventListener("click", (e) => { if (e.isTrusted) choose(key); });
    button.addEventListener("dblclick", (e) => {
      if (!e.isTrusted) return;
      choose(key);
      share();
    });
    const made = { key, el: button, shot, stand };
    draw(made);
    return made;
  }

  function show(data) {
    if (!data) return;
    // whose eyes it's for, before anything is chosen
    const heading = data.title || (data.agentName ? `Share my screen with ${data.agentName}` : "");
    if (heading) {
      $("title").textContent = $("title").title = heading;
      $("dialog").setAttribute("aria-label", heading);
    }
    if (data.action) $("share").textContent = data.action;
    if (data.failed) {
      $("grid").hidden = $("share").hidden = true;
      $("failed").hidden = false;
      return;
    }
    const screens = data.displays.map((d, i) => {
      const name = data.displays.length === 1 ? "This whole screen" : d.name || `Screen ${i + 1}`;
      return tile(d.key, "screen", name, icon("monitor", 15), () => icon("monitor", 40, { weight: 1.2 }), name);
    });
    const windows = data.windows.map((w) => tile(w.key, "window", w.title || w.app, appIcon(w.icon, 16), () => appIcon(w.icon, 40), w.title && w.app ? `${w.title}, ${w.app}` : w.title || w.app));
    tiles = [...screens, ...windows];
    $("grid").replaceChildren(...tiles.map((t) => t.el));
    // Tab and the arrows start at last time's choice. It isn't chosen, nor given the keyboard: a sentence still
    // being typed when this opens has spaces and a Return in it, and those must not share anything
    start = Math.max(0, tiles.findIndex((t) => t.key === data.selected));
    if (tiles.length) tiles[start].el.tabIndex = 0;
    shownAt = performance.now();
    $("never").hidden = !data.never.length;
    $("never").querySelector("ul").replaceChildren(...data.never.map((n) => el("li", "", ...(isPicture(n.icon) ? [image(n.icon)] : []), n.name, icon("lock", 13))));
  }

  desk.onPicture(({ key, picture }) => {
    pictures.set(key, picture);
    const found = tiles.find((t) => t.key === key);
    if (found) draw(found);
  });
  void desk.init().then(show);

  $("cancel").addEventListener("click", (e) => { if (e.isTrusted) desk.cancel(); });
  $("share").addEventListener("click", (e) => { if (e.isTrusted) share(); });
  // arrows move and choose; Return shares what's chosen (never one only focused); Esc cancels
  document.addEventListener("keydown", (e) => {
    if (!e.isTrusted) return;
    if (e.key === "Escape") {
      e.preventDefault();
      return desk.cancel();
    }
    if (e.target === $("cancel") || e.target === $("share")) return;
    if (e.key === "Enter") {
      e.preventDefault();
      return share();
    }
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: COLUMNS, ArrowUp: -COLUMNS }[e.key];
    if (!step || !tiles.length) return;
    e.preventDefault();
    const focused = tiles.findIndex((t) => t.el === e.target);
    const at = focused >= 0 ? focused : tiles.findIndex((t) => t.key === chosen);
    const to = at < 0 ? start : at + step < 0 || at + step >= tiles.length ? at : at + step;
    choose(tiles[to].key);
    tiles[to].el.focus();
  });
})();
