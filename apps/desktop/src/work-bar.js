// The strip over this Mac while an agent works in its apps. Its words come from Bubble AI's page and
// are shown as text only; who it is, which app it's in, and Stop are the Mac app's own.
const $ = (id) => document.getElementById(id);
const desk = window.wispWorkBar;
let now = null;

for (const [i, h] of [10, 18, 28, 20, 34, 24, 14, 26, 18, 10].entries()) {
  const bar = document.createElement("span");
  bar.style.height = `${h}px`;
  bar.style.animationDelay = `-${((i * 0.13) % 0.9).toFixed(2)}s`;
  $("wave").append(bar);
}

/** Only a real click or key counts. */
const press = (id, fn) => $(id).addEventListener("click", (e) => { if (e.isTrusted) fn(); });
const menu = (open) => { $("places").hidden = !open; $("place").setAttribute("aria-expanded", String(open)); };
const typing = (open) => {
  $("type").hidden = !open;
  $("keys").setAttribute("aria-expanded", String(open));
  $("keys").classList.toggle("on", open);
  if (open) $("text").focus();
};
press("open", () => desk.command({ type: "open" }));
press("place", () => menu($("places").hidden));
press("own", () => desk.command({ type: "own" }));
press("here", () => menu(false));
press("mute", () => desk.command({ type: "mute" }));
press("keys", () => typing($("type").hidden));
press("stop", () => desk.command({ type: "stop" }));
press("yes", () => now?.ask && desk.command({ type: "answer", id: now.ask.id, yes: true }));
press("no", () => now?.ask && desk.command({ type: "answer", id: now.ask.id, yes: false }));
press("see", () => desk.command({ type: "open" }));
$("text").addEventListener("input", () => { $("send").disabled = !$("text").value.trim(); });
$("text").addEventListener("keydown", (e) => { if (e.key === "Escape") typing(false); });
$("type").addEventListener("submit", (e) => {
  e.preventDefault();
  const text = $("text").value.trim();
  if (!text || !now?.types) return;
  desk.command({ type: "say", text });
  $("text").value = "";
  $("send").disabled = true;
});
document.addEventListener("click", (e) => { if (!e.target.closest?.("#place, #places")) menu(false); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") menu(false); });

desk.onState((s) => {
  now = s;
  $("bar").setAttribute("aria-label", `Working with ${s.name}`);
  $("said").textContent = `“${s.said}”`;
  $("said").hidden = !s.said;
  $("line").textContent = s.line || `${s.name} is working on this Mac`;
  $("where").textContent = s.using ? `This Mac · ${s.using}` : "This Mac";
  $("place").setAttribute("aria-label", `Working on this Mac${s.using ? `, in ${s.using}` : ""}. Change`);
  $("own-name").textContent = `${s.name}’s computer`;
  $("open").style.setProperty("--c", s.color || "#8fc7f5");
  $("open").classList.toggle("asleep", s.offline);
  $("wave").classList.toggle("still", s.offline || s.muted || !s.ready);
  $("wave").style.transform = `scaleY(${(0.35 + s.level * 0.65).toFixed(2)})`;
  $("mute").disabled = s.offline || (!s.ready && !s.muted);
  $("mute").setAttribute("aria-label", s.muted ? "Voice is off. Turn it on" : "Voice is on. Turn it off");
  $("mute").title = s.muted ? "Turn voice on" : "Turn voice off";
  $("mute").classList.toggle("off", s.muted);
  $("mic").toggleAttribute("hidden", s.muted);
  $("mic-off").toggleAttribute("hidden", !s.muted);
  $("keys").disabled = s.offline || !s.types;
  if ($("keys").disabled) typing(false);
  $("text").placeholder = `Message ${s.name}`;
  $("text").setAttribute("aria-label", `Message ${s.name}`);
  $("stop").setAttribute("aria-label", `Stop ${s.name} and hang up`);
  $("ask").hidden = !s.ask;
  if (s.ask) {
    $("summary").textContent = s.ask.summary;
    $("hint").hidden = !(s.ask.plain && s.ask.spoken);
    $("yes").hidden = $("no").hidden = !s.ask.plain;
    $("see").hidden = s.ask.plain;
  }
});

// clicks around the strip go to whatever is underneath
let ignoring = true;
const pass = (ignore) => { if (ignore !== ignoring) desk.ignoreMouse((ignoring = ignore)); };
window.addEventListener("mousemove", (e) => pass(!e.target.closest?.(".hit")));
document.documentElement.addEventListener("mouseleave", () => pass(true));
