// A recorded step in plain words for the recording bar: "Click Export CSV". The page says the same ones
// (apps/web/src/taught/stepWords.ts); teach-words.test.ts holds both to one table.

const KEYS = {
  cmd: "⌘", ctrl: "⌃", alt: "⌥", shift: "⇧", enter: "Return", tab: "Tab", escape: "Esc", space: "Space", backspace: "⌫", delete: "⌦",
  up: "↑", down: "↓", left: "←", right: "→", home: "Home", end: "End", pageup: "Page Up", pagedown: "Page Down",
};

/** "cmd+shift+s" as macOS writes it: ⇧⌘S. */
function keyWords(keys) {
  const parts = String(keys ?? "").toLowerCase().split("+").filter(Boolean);
  const key = parts.pop() ?? "";
  const word = (k) => (Object.hasOwn(KEYS, k) ? KEYS[k] : k.slice(0, 1).toUpperCase() + k.slice(1));
  return [...["ctrl", "alt", "shift", "cmd"].filter((m) => parts.includes(m)).map(word), key ? word(key) : "+"].join("");
}

const cut = (s, max) => ([...s].length > max ? `${[...s].slice(0, max - 1).join("").trimEnd()}…` : s);
const line = (s, max) => cut(String(s ?? "").replace(/\s+/g, " ").trim(), max);
const an = (word) => `${/^[aeiou]/i.test(word) ? "an" : "a"} ${word}`;

/** What it was done to: its name, else what kind of thing it is. */
function thing(t) {
  const name = line(t?.name, 60);
  if (name) return name;
  const role = line(t?.role, 40).toLowerCase();
  return role ? an(role) : "";
}

const site = (url) => line(url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, ""), 60);

function stepWords(s) {
  const on = thing(s.on);
  const text = line(s.text, 80);
  if (s.secret) return on ? `Fill in ${on}, not recorded` : "Something private, not recorded";
  switch (s.kind) {
    case "click": return on ? `Click ${on}` : "Click here";
    case "double_click": return on ? `Double-click ${on}` : "Double-click here";
    case "right_click": return on ? `Right-click ${on}` : "Right-click here";
    case "drag": {
      const to = thing(s.to);
      return `Drag ${on || "something"}${to ? ` to ${to}` : ""}`;
    }
    case "scroll": return `Scroll ${s.direction ?? "down"}`;
    case "fill": return !text ? `Clear ${on || "the box"}` : on ? `Type “${text}” in ${on}` : `Type “${text}”`;
    case "key": return `Press ${keyWords(s.keys)}`;
    case "open": return `Open ${/^https?:/i.test(text) ? site(s.text ?? "") : text || on || line(s.on?.app, 60) || "it"}`;
    case "switch": return `Go to ${line(s.on?.app, 60) || on || "another app"}`;
    case "file": return `Use the file ${text || on}`.trimEnd();
    case "say": return text ? `“${text}”` : "You said something";
    case "note": return `Note: ${text}`;
    default: return "";
  }
}

module.exports = { stepWords, keyWords };
