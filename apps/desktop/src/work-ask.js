// The names come from outside (an agent's name, an app's name, a button's): shown as text, never as markup.
"use strict";

(() => {
  const asked = new URLSearchParams(location.search);
  const $ = (id) => document.getElementById(id);
  const bold = (words) => {
    const b = document.createElement("b");
    b.textContent = words;
    return b;
  };
  const app = asked.get("app") || "this app", what = asked.get("what"), start = asked.has("start");
  // the app's own, about this computer: its words are the whole question
  const plain = asked.get("plain");
  if (plain) {
    $("q").textContent = plain;
    $("yes").textContent = asked.get("yes") || "Yes";
    $("no").textContent = "Cancel";
  } else $("q").append(`Let ${asked.get("agent") || "your agent"} `, ...(start ? ["work on ", bold("this Mac")] : what ? [bold(what), " in ", bold(app)] : ["use ", bold(app)]), "?");
  // a yes about an app holds until Stop; a yes about one step is for that step alone
  const detail = asked.get("detail") ? `“${asked.get("detail")}”` : !what && !start && !plain ? "Until you press Stop" : "";
  $("detail").textContent = detail;
  $("detail").hidden = !detail;
  const icon = asked.get("icon");
  if (icon?.startsWith("data:image/png;base64,")) {
    $("icon").src = icon;
    $("icon").hidden = false;
  } else document.querySelector(".ask").classList.add("bare");
  const press = (id, fn) => $(id).addEventListener("click", (e) => { if (e.isTrusted) fn(); });
  const answer = (yes) => window.wispWorkAsk.answer(yes);
  // the plain Allow lasts until Stop; the menu on it has the shorter and the longer yes
  const timed = asked.has("lasts");
  press("yes", () => answer(timed ? "stop" : true));
  press("no", () => answer(false));
  if (!timed) return;
  const menu = $("lasts"), how = $("how");
  document.querySelector(".yes").classList.add("timed");
  how.hidden = false;
  window.Look.setIcon(how, "chevron-down", 13, { weight: 2 });
  $("always").textContent = `Always for ${asked.get("agent") || "your agent"}`;
  function show(open) {
    menu.hidden = !open;
    how.setAttribute("aria-expanded", String(open));
    if (open) $("once").focus();
  }
  press("how", () => show(menu.hidden));
  press("once", () => answer("once"));
  press("always", () => answer("always"));
  menu.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      (document.activeElement === $("once") ? $("always") : $("once")).focus();
    } else if (e.key === "Escape" || e.key === "Tab") {
      show(false);
      how.focus();
    }
  });
  document.addEventListener("pointerdown", (e) => { if (!e.target.closest(".yes")) show(false); });
  window.addEventListener("blur", () => show(false));
})();
