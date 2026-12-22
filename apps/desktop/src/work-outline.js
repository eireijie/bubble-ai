window.wispWorkOutline.onDraw(({ name, at }) => {
  const el = document.getElementById("at");
  el.style.display = at ? "flex" : "none";
  if (!at) return;
  document.getElementById("name").textContent = name;
  // kept inside the window's own outline
  el.style.left = `${Math.max(0, Math.min(at.x, innerWidth - 60))}px`;
  el.style.top = `${Math.max(0, Math.min(at.y, innerHeight - 44))}px`;
});
