import { BOX_RULE } from "./focused.ts";
import type { PrivateBox } from "./private-values.ts";

/**
 * Asks the pages an agent's browser tools have open which boxes are private, and what's in them, so that
 * can be taken out of the tools' answers (private-values.ts). It's a call of the stand-in's own to the
 * same tools (browser-proxy.ts), so it reaches the same browser and every frame, other sites' too.
 */

/** `(cover)` → the private boxes of one frame. Plain source: it's evaluated in pages. */
export const PRIVATE_IN_PAGE = String.raw`(cover) => {
  const rule = ${BOX_RULE};
  const NOT_TYPED = ["hidden", "button", "submit", "reset", "image", "checkbox", "radio", "file", "range", "color"];
  const all = [];
  const walk = (root) => {
    for (const el of root.querySelectorAll("*")) {
      if (el.shadowRoot) walk(el.shadowRoot);
      if (el.localName === "input" ? !NOT_TYPED.includes(el.type) : el.localName === "textarea" || el.localName === "select" || (el.hasAttribute("contenteditable") && el.isContentEditable)) all.push(el);
    }
  };
  walk(document);
  // a code asked for one character at a time: four to eight boxes in a row that take one each
  const single = all.filter((el) => el.localName === "input" && el.maxLength === 1);
  const code = single.length >= 4 && single.length <= 8 ? single : [];
  const boxes = [];
  for (const el of all) {
    const { names, secret } = rule(el);
    if (!secret && !code.includes(el)) continue;
    // for a picture: as dots, like a password box, then as it was
    if (cover === "on" && el.bubbleShown === undefined) {
      el.bubbleShown = el.style.getPropertyValue("-webkit-text-security");
      el.style.setProperty("-webkit-text-security", "disc", "important");
    } else if (cover === "off" && el.bubbleShown !== undefined) {
      el.style.setProperty("-webkit-text-security", el.bubbleShown);
      delete el.bubbleShown;
    }
    const v = el.localName === "select" ? (el.selectedOptions[0] || {}).text || "" : el.isContentEditable ? el.innerText : el.value;
    // a card's month or year, or a choice from a list, is an ordinary word anywhere else
    const common = el.localName === "select" || /(^|\s)cc-exp/.test((el.getAttribute("autocomplete") || "").toLowerCase());
    boxes.push({ v: String(v || "").slice(0, 5000).replace(/\p{Cs}/gu, "\ufffd"), names: names.filter(Boolean).map((n) => n.slice(0, 900)), ...(common ? { common } : {}) });
  }
  if (code.length) boxes.push({ v: code.map((el) => el.value).join(""), names: [] });
  return boxes.slice(0, 300);
}`;

const MARK = "BUBBLE-BOXES ";

/** What a look at the pages found; null when they couldn't be asked at all. */
export interface Look {
  boxes: PrivateBox[];
  /** every frame of the page the agent is on answered */
  sure: boolean;
}

/**
 * The call. Its answer is thrown rather than returned: the tool waits half a second for the page to
 * settle after code that returns, and would hand this call what's new since the agent's last one.
 * `cover`: show what's in private boxes as dots ("on"), or as it was ("off").
 */
export const lookCall = (cover: "" | "on" | "off" = "") => ({
  name: "browser_run_code_unsafe",
  arguments: {
    code: `async (page) => {
  const inPage = ${PRIVATE_IN_PAGE};
  const after = (ms) => new Promise((_, no) => AbortSignal.timeout(ms).addEventListener("abort", () => no(new Error("slow"))));
  let sure = true;
  const boxes = [];
  const ask = async (p, f, waited) => {
    for (let again = false; ; again = true) {
      // an embed far down the page, or one whose site hasn't answered, has no page in it yet: no address, and no answer ever
      const blank = f !== p.mainFrame() && !f.url();
      try { return void boxes.push(...(await Promise.race([f.evaluate(inPage, ${JSON.stringify(cover)}), blank && waited && !again ? waited : after(p === page ? 1500 : 400)]))); }
      catch (e) {
        if (f.isDetached()) return;
        // still nothing in it; a frame a script filled, or a sandboxed one, has no address either but does answer
        if (blank && e.message === "slow") { if (!f.url()) return; }
        // a page that's just loading another loses what it was asked: once more
        else if (!again && e.message !== "slow") continue;
        if (again || !blank) { if (p === page) sure = false; return; }
      }
    }
  };
  const frames = page.context().pages().flatMap((p) => p.frames().map((f) => [p, f]));
  const blank = ([p, f]) => f !== p.mainFrame() && !f.url();
  // those get as long as the rest took, and a little more
  const rest = Promise.all(frames.filter((x) => !blank(x)).map(([p, f]) => ask(p, f)));
  const waited = rest.then(() => after(300));
  waited.catch(() => {});
  await Promise.all([rest, ...frames.filter(blank).map(([p, f]) => ask(p, f, waited))]);
  throw new Error(${JSON.stringify(MARK)} + JSON.stringify({ sure, boxes }));
}`,
  },
});

/** The answer to that call. */
export function readLook(result: unknown): Look | null {
  const text = ((result as { content?: { text?: string }[] } | undefined)?.content ?? []).map((c) => c.text ?? "").join("\n");
  const at = text.indexOf(MARK);
  if (at < 0) return null;
  try {
    return JSON.parse(text.slice(at + MARK.length).split("\n")[0]) as Look;
  } catch {
    return null;
  }
}
