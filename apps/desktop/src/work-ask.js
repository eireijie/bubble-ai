// The names come from outside (an agent's name, an app's name): shown as text, never as markup.
const asked = new URLSearchParams(location.search);
document.getElementById("q").textContent = `Let ${asked.get("agent") || "your agent"} use ${asked.get("app") || "this app"}?`;
for (const [id, yes] of [["yes", true], ["no", false]]) document.getElementById(id).addEventListener("click", (e) => { if (e.isTrusted) window.wispWorkAsk.answer(yes); });
