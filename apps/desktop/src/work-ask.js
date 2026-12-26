// The names come from outside (an agent's name, an app's name, a button's): shown as text, never as markup.
const asked = new URLSearchParams(location.search);
const bold = (text) => { const b = document.createElement("b"); b.textContent = text; return b; };
const app = asked.get("app") || "this app", what = asked.get("what");
document.getElementById("q").append(`Let ${asked.get("agent") || "your agent"} `, ...(asked.has("start") ? ["work on ", bold("this Mac")] : what ? [bold(what), " in ", bold(app)] : ["use ", bold(app)]), "?");
if (asked.get("detail")) {
  document.getElementById("detail").textContent = `“${asked.get("detail")}”`;
  document.getElementById("detail").hidden = false;
}
for (const [id, yes] of [["yes", true], ["no", false]]) document.getElementById(id).addEventListener("click", (e) => { if (e.isTrusted) window.wispWorkAsk.answer(yes); });
