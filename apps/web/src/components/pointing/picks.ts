/**
 * A pick made in an agent's computer (Point and Chat), and the few words shown while pointing:
 * "Button · Export CSV". Pure.
 */
import { pickName, screenUrl, ScreenPick, type InspectedWindow, type PageElement } from "@bubble-ai/core";
import { partOf, type Rect, type Size } from "./geometry.ts";

const KINDS: Record<string, string> = {
  button: "Button", link: "Link", textbox: "Text box", searchbox: "Search box", checkbox: "Checkbox", radio: "Option", switch: "Switch", combobox: "Drop-down", listbox: "List", option: "Option",
  tab: "Tab", menuitem: "Menu item", menuitemcheckbox: "Menu item", menuitemradio: "Menu item", menu: "Menu", image: "Picture", img: "Picture", figure: "Picture", video: "Video", canvas: "Picture",
  table: "Table", grid: "Table", row: "Row", cell: "Cell", gridcell: "Cell", columnheader: "Column", rowheader: "Row", heading: "Heading", listitem: "Item", list: "List", slider: "Slider",
  spinbutton: "Number box", dialog: "Dialog", alertdialog: "Dialog", toolbar: "Toolbar", navigation: "Menu", tablist: "Tabs", form: "Form", frame: "Frame", label: "Label", paragraph: "Text",
};

/** What kind of thing it is, in a word. */
const kindWord = (el: Pick<PageElement, "role" | "name">) => KINDS[el.role] ?? (el.name ? "Text" : "Area");

/** The tag over what's under the pointer; "Private" for a password box, "Area" when nothing says what's there. */
export function tagText(el: PageElement | null): string {
  if (!el) return "Area";
  if (el.secret) return "Private";
  const kind = kindWord(el), name = el.name.trim();
  return name && name !== kind ? `${kind} · ${name}` : kind;
}

export interface PickInput {
  id: string;
  n: number;
  /** the computer whose view this is, never one an answer names */
  computer: { id: string; name: string };
  /** on a computer with a screen for each agent, whose screen the view shows */
  agentId?: string;
  screen: Size;
  /** in the screen's own pixels */
  rect: Rect;
  /** left out: the thing when there is one, else a region */
  kind?: "element" | "region" | "window" | "display";
  /** what's there; null for anything that isn't one thing */
  element: PageElement | null;
  /** the window it's in, when the computer says */
  window?: InspectedWindow | null;
  /** the words in it, for anything that isn't one thing */
  text?: string;
  drawn?: "circle" | "underline";
  pictureOnly?: boolean;
  /** something private in it was blacked out of its pictures */
  hidden?: boolean;
  /** it has no picture: what's there couldn't be checked for private boxes */
  unchecked?: boolean;
  /** its picture is from a moment later, when that place looked different */
  changed?: boolean;
  /** how sure it is about what this is */
  sure: number;
  at: string;
}

/** The pick itself: what the computer said, where it was, and whose screen. A password box's words are never in one. */
export function makePick(o: PickInput): ScreenPick {
  const el = o.element && !o.element.secret ? o.element : null;
  const kind: ScreenPick["kind"] = o.kind && o.kind !== "element" ? o.kind : el ? "element" : "region";
  const win = kind === "display" ? null : (o.window ?? null);
  // in a browser what's there is the page's; in any other app, that app's
  const app = el ? el.app : win?.app;
  const url = screenUrl((el ? el.url : win?.url) ?? "");
  const title = el && !el.app ? el.title || win?.title : (win?.title ?? el?.title);
  const pick = {
    id: o.id,
    n: o.n,
    kind,
    on: { kind: "computer" as const, computerId: o.computer.id, device: o.computer.name, ...(o.agentId ? { agentId: o.agentId } : {}) },
    ...(app ? { app: { name: app } } : {}),
    ...(title || win ? { window: { title: title ?? "", ...(win ? { id: win.id } : {}) } } : {}),
    ...(url ? { url } : {}),
    ...(el ? { element: { role: el.role, name: el.name, ...(el.value ? { value: el.value } : {}), path: (el.path ?? []).slice(-12), can: (el.can ?? []).slice(0, 8) }, readBy: el.app ? ("app" as const) : ("page" as const) } : {}),
    ...(!el && o.text ? { text: o.text, readBy: win?.url ? ("page" as const) : ("app" as const) } : {}),
    rect: o.rect,
    part: partOf(o.rect, o.screen),
    sure: o.sure,
    ...(o.drawn ? { drawn: o.drawn } : {}),
    ...(o.pictureOnly ? { pictureOnly: true } : {}),
    ...(o.hidden ? { hidden: true } : {}),
    ...(o.unchecked ? { unchecked: true } : {}),
    ...(o.changed ? { changed: true } : {}),
    at: o.at,
  };
  return ScreenPick.parse({ ...pick, name: pickName(pick) });
}

/** An id no other pick has (crypto.randomUUID is missing on a page served over plain http). */
export const pickId = () => `pick-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
