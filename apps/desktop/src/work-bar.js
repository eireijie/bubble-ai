// The bar over this Mac while an agent sees or works here. Its words come from the Mac app (which had
// them from Bubble AI's page) and are shown as text only. Stop, pause and the ways of working are the Mac
// app's own, and only a real click or key counts.
"use strict";

(() => {
  const $ = (id) => document.getElementById(id);
  const desk = window.wispWorkBar;
  const { el, icon, setIcon, bubble } = window.Look;
  let now = { places: [] };
  let listed = "";
  let asked;

  const big = bubble(40), small = bubble(30);
  $("open").append(big.el);
  $("mini-open").append(small.el);
  setIcon($("point"), "mouse-pointer-click", 16);
  setIcon($("stop"), "square", 12, { fill: true, weight: 2 });
  setIcon($("mini-play"), "play", 14, { fill: true });
  setIcon($("smaller"), "chevron-up", 16, { weight: 2 });
  setIcon($("sees").querySelector(".ear"), "ear", 15, { weight: 2 });
  setIcon($("ear"), "ear", 17, { weight: 2 });

  const text = (node, words) => { if (node.textContent !== words) node.textContent = words; };
  const named = (node, words) => { node.setAttribute("aria-label", words); node.title = words; };
  const press = (node, fn) => node.addEventListener("click", (e) => { if (e.isTrusted) fn(e); });
  const command = (type, more) => desk.command({ type, ...more });

  press($("open"), () => command("open"));
  press($("mini-open"), () => command("open"));
  press($("mute"), () => command("mute"));
  press($("speaker"), () => command("speaker"));
  press($("point"), () => command("point"));
  press($("pause"), () => command(now.paused ? "resume" : "pause"));
  press($("mini-play"), () => command("resume"));
  press($("stop"), () => command("stop"));
  press($("mini-stop"), () => command("stop"));
  press($("next"), () => command("next"));
  press($("yes"), () => now.ask && command("answer", { id: now.ask.id, yes: true }));
  press($("no"), () => now.ask && command("answer", { id: now.ask.id, yes: false }));
  press($("see"), () => command("open"));
  press($("smaller"), () => desk.small(true));
  // a press that turned into a drag isn't a click (a key's click has no detail, and always counts)
  press($("mini-line"), (e) => { if (!(dragged && e.detail)) desk.small(false); });

  // --- the four ways: one Tab stop, arrows move between them, Space or Return chooses ----------
  const ways = [...$("ways").querySelectorAll("button")];
  for (const way of ways) press(way, () => command("mode", { mode: way.dataset.mode }));
  $("ways").addEventListener("keydown", (e) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    const at = ways.indexOf(e.target);
    if (!step || at < 0) return;
    e.preventDefault();
    const next = ways[(at + step + ways.length) % ways.length];
    for (const way of ways) way.tabIndex = way === next ? 0 : -1;
    next.focus();
  });

  // --- typing: the two lines become one field --------------------------------------------------
  const say = $("say"), field = $("text");
  const canType = () => now.types === true && !now.offline;
  function typing(on) {
    const open = on && canType();
    say.hidden = open;
    field.hidden = !open;
    if (open) field.focus();
    else field.value = "";
  }
  press(say, () => { if (!dragged) typing(true); });
  say.addEventListener("keydown", (e) => {
    if (!e.isTrusted || (e.key !== "Enter" && e.key !== " ") || !canType()) return;
    e.preventDefault();
    typing(true);
  });
  field.addEventListener("keydown", (e) => {
    if (!e.isTrusted || (e.key !== "Escape" && e.key !== "Enter")) return;
    e.preventDefault();
    e.stopPropagation();
    const words = field.value.trim();
    if (e.key === "Enter" && words && canType()) command("say", { text: words });
    typing(false);
    say.focus();
  });
  field.addEventListener("blur", () => { if (!field.value.trim()) typing(false); });

  // --- what it sees, and the menu under it -----------------------------------------------------
  const sees = $("sees"), menu = $("menu");
  const placeIcon = (p) => {
    if (p.kind === "app" && typeof p.icon === "string" && p.icon.startsWith("data:image/png;base64,")) {
      const img = el("img");
      img.alt = "";
      img.src = p.icon;
      return img;
    }
    return icon({ mac: "laptop", app: "app-window", other: "monitor-smartphone", own: "monitor" }[p.kind] ?? "monitor", 16);
  };
  /** Under a line, apart from what it sees: whether it hears the Mac's own sound too. */
  function soundRows() {
    const row = now.sound;
    if (!row) return [];
    const words = el("span", "words", el("span", "name", "Share sound"), ...(row.why ? [el("span", "why", String(row.why))] : []));
    const item = el("button", row.blocked ? "sound blocked" : "sound", el("span", "slot", icon("ear", 16)), words, ...(row.on ? [icon("check", 15, { weight: 2 })] : []));
    item.type = "button";
    item.setAttribute("role", "menuitemcheckbox");
    item.setAttribute("aria-checked", String(row.on === true));
    // never disabled: it can still be reached and read; with a setting to turn on, a click leads there
    if (row.blocked && !row.fix) item.setAttribute("aria-disabled", "true");
    press(item, () => {
      if (row.fix) command("sound-fix");
      else if (!row.blocked) command("sound", { on: !row.on });
      else return;
      showMenu(false);
      sees.focus();
    });
    const rule = el("div", "rule");
    rule.setAttribute("role", "separator");
    return [rule, item];
  }
  function fillMenu() {
    // icons are long: their length tells them apart well enough
    const key = JSON.stringify([now.places.map((p) => [p.key, p.label, p.kind, p.on, p.icon?.length]), now.sound]);
    if (key === listed) return;
    listed = key;
    menu.replaceChildren(...now.places.map((p) => {
      const item = el("button", "", el("span", "slot", placeIcon(p)), el("span", "name", String(p.label ?? "")), ...(p.on ? [icon("check", 15, { weight: 2 })] : []));
      item.type = "button";
      item.setAttribute("role", "menuitemradio");
      item.setAttribute("aria-checked", String(p.on === true));
      press(item, () => { command("place", { key: p.key }); showMenu(false); sees.focus(); });
      return item;
    }), ...soundRows());
  }
  /** Under the pill, its right edge just past the pill's; over the whole bar when the bar is low, so Stop stays in reach. */
  function placeMenu() {
    const r = sees.getBoundingClientRect();
    const up = document.body.classList.contains("up");
    const over = $("bar").getBoundingClientRect().top;
    const width = menu.offsetWidth || 226;
    menu.style.left = `${Math.max(8, Math.min(r.right + 4 - width, innerWidth - width - 8))}px`;
    menu.style.top = up ? "auto" : `${r.bottom + 8}px`;
    menu.style.bottom = up ? `${innerHeight - over + 8}px` : "auto";
    menu.style.maxHeight = `${(up ? over : innerHeight - r.bottom) - 20}px`;
  }
  function showMenu(open) {
    menu.hidden = !open;
    sees.setAttribute("aria-expanded", String(open));
    if (!open) return;
    placeMenu();
    (menu.querySelector('[aria-checked="true"]') ?? menu.querySelector("button"))?.focus();
  }
  press(sees, () => showMenu(menu.hidden));
  menu.addEventListener("keydown", (e) => {
    const items = [...menu.querySelectorAll("button")];
    const at = items.indexOf(e.target);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 }[e.key];
    if (to !== undefined) {
      e.preventDefault();
      items[(to + items.length) % items.length]?.focus();
    } else if (e.key === "Escape" || e.key === "Tab") {
      showMenu(false);
      if (e.key === "Escape") sees.focus();
    }
  });
  document.addEventListener("pointerdown", (e) => { if (!menu.hidden && !e.target.closest("#menu, #sees")) showMenu(false); });
  window.addEventListener("blur", () => showMenu(false));

  // --- dragging it anywhere that isn't a control, and by its words ----------------------------------
  let drag = null, dragged = false;
  for (const surface of [$("bar"), $("mini")]) {
    surface.addEventListener("pointerdown", (e) => {
      dragged = false;
      if (!e.isTrusted || e.button !== 0 || e.target.closest("button:not(#mini-line), input")) return;
      drag = { surface, id: e.pointerId, x: e.screenX, y: e.screenY, moving: false };
    });
  }
  function drop() {
    if (drag?.moving) desk.drag("end");
    drag = null;
  }
  window.addEventListener("pointermove", (e) => {
    if (!drag) return;
    if (!(e.buttons & 1)) return drop();
    if (!drag.moving) {
      if (Math.hypot(e.screenX - drag.x, e.screenY - drag.y) <= 3) return;
      drag.moving = dragged = true;
      drag.surface.setPointerCapture?.(drag.id);
      desk.drag("start");
    }
    desk.drag("move");
  });
  window.addEventListener("pointerup", drop);
  window.addEventListener("pointercancel", drop);

  // --- clicks around it go to whatever is underneath ----------------------------------------------
  let ignoring = true;
  const pass = (ignore) => { if (ignore !== ignoring && !drag?.moving) desk.ignoreMouse((ignoring = ignore)); };
  window.addEventListener("mousemove", (e) => pass(!e.target.closest?.(".hit")));
  document.documentElement.addEventListener("mouseleave", () => pass(true));

  // --- what it shows --------------------------------------------------------------------------------
  function words(s, name) {
    if (s.over) return s.line || `${name} is done here`;
    if (s.paused) return "Paused";
    if (s.line) return s.line;
    if (s.mode === "own") return `${name} is on its own computer`;
    return s.sees ? `${name} can see ${s.hears ? "and hear " : ""}${s.sees}` : `${name} is here`;
  }

  /** The pill, and the small bar's sign: what it sees or acts in right now. */
  function view(s, name) {
    const place = now.places.find((p) => p.on);
    if (s.mode === "own") return { kind: "own", label: `${name}’s computer`, icon: ["monitor", 15], says: `On ${name}’s computer` };
    if (!s.paused && s.using) return { kind: "acting", label: s.using, icon: ["mouse-pointer-2", 13, { fill: true }], says: `Working in ${s.using}` };
    if (!s.paused && s.sees) return { kind: "sees", label: s.sees, icon: ["scan-eye", 15, { weight: 2 }], says: `Seeing ${s.sees}` };
    const label = s.paused ? (place?.label ?? "This Mac") : "Nothing shared";
    return { kind: "off", label, icon: ["laptop", 15], says: label };
  }

  function render(s) {
    now = { ...s, places: Array.isArray(s.places) ? s.places.slice(0, 40) : [] };
    const name = String(s.name || "Your agent");
    // once it's over there's only why, in the small bar, and closing it
    const over = s.over === true;
    const mini = s.small === true || over;
    document.body.classList.toggle("up", s.up === true);
    document.body.classList.toggle("over", over);
    $("bar").hidden = mini;
    $("mini").hidden = !mini;
    if (mini) {
      showMenu(false);
      typing(false);
    }
    for (const bar of [$("bar"), $("mini")]) bar.setAttribute("aria-label", `Working with ${name}`);
    for (const open of [$("open"), $("mini-open")]) named(open, `Open chat with ${name}`);
    for (const who of [big, small]) who.update({ state: s.face, color: s.color, level: s.level });

    const line = words(s, name);
    // what the Mac app has to say itself comes before what was said on the call
    const note = String(s.note || "");
    const said = note || (s.step ? `Step ${s.step.n} of ${s.step.of}` : s.said ? `“${s.said}”` : "");
    text($("said"), said);
    $("said").hidden = !said;
    text($("line"), line);
    text($("mini-line"), note || line);
    $("mini-line").disabled = over;
    $("mini-line").title = over ? line : "";
    $("mini-line").setAttribute("aria-label", over ? line : `${note || line}. Show the full bar`);
    setIcon($("mini-stop"), over ? "x" : "square", over ? 15 : 12, { fill: !over, weight: 2 });
    named($("mini-stop"), over ? "Close" : "Stop");
    $("mini-stop").classList.toggle("stop", !over);

    if (canType()) { say.setAttribute("role", "button"); say.tabIndex = 0; say.title = `Message ${name}`; }
    else { say.removeAttribute("role"); say.removeAttribute("tabindex"); say.title = ""; typing(false); }
    field.placeholder = `Message ${name}`;
    field.setAttribute("aria-label", `Message ${name}`);

    // with no call, the microphone is off and pressing it starts one
    const voice = s.voice === true;
    const off = !voice || s.muted === true;
    setIcon($("mute"), off ? "mic-off" : "mic", 16);
    $("mute").classList.toggle("off", off);
    named($("mute"), !voice ? "Start voice" : s.muted ? "Unmute microphone" : "Mute microphone");
    $("mute").disabled = s.offline === true || (voice && !s.ready && !s.muted);
    $("speaker").hidden = !voice;
    setIcon($("speaker"), s.quiet ? "volume-x" : "volume-2", 16);
    $("speaker").classList.toggle("off", s.quiet === true);
    named($("speaker"), s.quiet ? "Turn voice on" : "Turn voice off");
    $("speaker").disabled = $("point").disabled = s.offline === true;
    setIcon($("pause"), s.paused ? "play" : "pause", s.paused ? 14 : 15, { fill: true });
    named($("pause"), s.paused ? "Carry on" : "Pause");

    const inGroup = ways.includes(document.activeElement);
    for (const way of ways) {
      const chosen = way.dataset.mode === s.mode;
      way.setAttribute("aria-checked", String(chosen));
      if (!inGroup) way.tabIndex = chosen ? 0 : -1;
    }
    if (!ways.some((way) => way.tabIndex === 0)) ways[0].tabIndex = 0;

    $("next").hidden = !(s.next === true && !s.paused);

    const v = view(s, name);
    sees.dataset.kind = v.kind;
    setIcon(sees.querySelector(".mark"), ...v.icon);
    text(sees.querySelector(".name"), v.label);
    sees.disabled = !now.places.length;
    if (now.places.length) setIcon(sees.querySelector(".more"), "chevron-down", 13, { weight: 2 });
    sees.querySelector(".more").hidden = !now.places.length;
    const hearing = !over && s.ear === true;
    sees.querySelector(".ear").hidden = !hearing;
    const says = hearing ? `${v.says}. Sharing sound` : v.says;
    sees.setAttribute("aria-label", now.places.length ? `${says}. Change` : says);
    $("ear").hidden = !hearing;
    $("ear").setAttribute("aria-label", "Sharing sound");

    const sign = $("sign");
    const shown = !over && !s.paused && v.kind !== "off";
    sign.hidden = !shown;
    sign.dataset.kind = v.kind;
    if (shown) setIcon(sign, v.icon[0], v.kind === "acting" ? 12 : 17, { fill: v.kind === "acting", weight: 2 });
    sign.setAttribute("aria-label", v.says);
    $("mini-play").hidden = over || !s.paused;

    const ask = s.ask;
    // a question that just arrived is never left under an open menu
    if (ask && ask.id !== asked) showMenu(false);
    asked = ask?.id;
    $("ask").hidden = !ask;
    if (ask) {
      text($("summary"), String(ask.summary ?? ""));
      $("hint").hidden = !(ask.plain && ask.spoken);
      $("yes").hidden = $("no").hidden = !ask.plain;
      $("see").hidden = ask.plain === true;
    }

    menu.setAttribute("aria-label", `What ${name} sees`);
    fillMenu();
    if (!now.places.length) showMenu(false);
    else if (!menu.hidden) placeMenu();
  }

  desk.onState(render);
})();
