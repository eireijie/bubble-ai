/** The PDF screen's parts: the fields over a page, the marks, the signature and who can be asked. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const world = vi.hoisted(() => ({
  role: "owner",
  agents: [{ id: "agt_atlas", name: "Atlas", handle: "atlas" }] as { id: string; name: string; handle: string; settings?: { access?: string } }[],
}));
vi.mock("../src/api.ts", () => ({ api: vi.fn(() => new Promise(() => {})), getToken: () => null, observeEvents: () => () => {}, ApiError: class extends Error {} }));
vi.mock("../src/store.ts", () => {
  const state = () => ({ me: { user: { id: "me" }, role: world.role }, agents: world.agents, members: [], channels: [], computers: [], approvals: {}, live: {}, connected: true });
  return { useStore: Object.assign((select: (s: unknown) => unknown) => select(state()), { getState: state, setState: () => {} }), useTeams: () => [], usePrefs: () => ({ clock: "12h" }) };
});
vi.mock("../src/theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false }));
vi.mock("../src/views/ChannelView.tsx", () => ({ useDictation: () => ({ supported: true, on: false, toggle: () => {} }), attachToDraft: () => {} }));

const { Fields, radioOption } = await import("../src/views/files/pdf/Fields.tsx");
const { Draft, Marks, around, moved, resized } = await import("../src/views/files/pdf/Marks.tsx");
const { widgetsOf, holds } = await import("../src/views/files/pdf/pagedata.ts");
const { reordered } = await import("../src/views/files/pdf/Thumbs.tsx");
const { inked, clearPaper, remember, remembered, signatureKey } = await import("../src/views/files/pdf/signature.ts");
const { AskAgent, askable, askMessage } = await import("../src/views/files/AskAgent.tsx");
const Editor = (await import("../src/views/files/pdf/Editor.tsx")).default;
const { atLeast } = await import("../src/views/files/pdf/Editor.tsx");

beforeEach(() => {
  const kept = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
  vi.stubGlobal("location", new URL("https://wisp.test/"));
  vi.stubGlobal("window", { addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
  world.role = "owner";
});
afterEach(() => vi.unstubAllGlobals());

const VIEW = [0, 0, 612, 792] as [number, number, number, number];
const box = (x: number, top: number, w = 200, h = 30) => [x, 792 - top - h, x + w, 792 - top];
const annotation = (fieldName: string, rect: number[], extra: object = {}) => ({ id: `${fieldName}${rect[0]}`, subtype: "Widget", fieldType: "Tx", fieldName, rect, ...extra });
const ANNOTATIONS = [
  annotation("Contact", box(300, 100)),
  annotation("Business", box(50, 100), { alternativeText: "Business name" }),
  annotation("Signature", box(50, 500, 500, 70), { fieldType: "Sig" }),
  annotation("Pay by", box(50, 200, 16, 16), { fieldType: "Btn", radioButton: true, buttonValue: "0" }),
  annotation("Pay by", box(120, 200, 16, 16), { fieldType: "Btn", radioButton: true, buttonValue: "1" }),
  annotation("Route", box(50, 300), { fieldType: "Ch", combo: true, options: [{ exportValue: "n", displayValue: "North" }] }),
  annotation("Secret", box(50, 400), { annotationFlags: 2 }),
  annotation("Print", box(50, 450), { fieldType: "Btn", pushButton: true }),
  { id: "link", subtype: "Link", rect: box(0, 0) },
];

describe("form fields over a page", () => {
  const widgets = widgetsOf(ANNOTATIONS as never, VIEW);
  const known = new Map(
    [
      { name: "Contact", type: "text", value: "Maya", readOnly: false },
      { name: "Business", type: "text", value: "", readOnly: false },
      { name: "Signature", type: "signature", value: null, readOnly: false },
      { name: "Pay by", type: "radio", value: "Card", options: ["Invoice", "Card"], readOnly: false },
      { name: "Route", type: "dropdown", value: ["North"], options: ["North"], readOnly: false },
    ].map((f) => [f.name, f as never]),
  );
  const draw = (extra: object = {}) =>
    renderToStaticMarkup(
      createElement(Fields, {
        data: { widgets, view: VIEW, signed: new Set<string>() },
        sheet: { key: "a", src: 1, turn: 0, width: 612, height: 792 },
        scale: 1,
        values: { Contact: "Maya", Business: "", "Pay by": "Card", Route: ["North"] },
        known,
        signatures: [],
        readOnly: false,
        flash: null,
        onFill: () => {},
        onSign: () => {},
        onLeave: () => false,
        ...extra,
      }),
    );

  it("leaves out hidden fields, push buttons and links", () => {
    expect(widgets.map((w) => `${w.name}:${w.kind}:${w.index}`)).toEqual(["Contact:text:0", "Business:text:0", "Signature:signature:0", "Pay by:radio:0", "Pay by:radio:1", "Route:dropdown:0"]);
  });

  it("puts them in the order they're read, for Tab, with names a screen reader can say", () => {
    const html = draw();
    expect([...html.matchAll(/data-field="([^"]+)"/g)].map((m) => m[1])).toEqual(["Business", "Contact", "Pay by", "Pay by", "Route", "Signature"]);
    expect(html).toContain('aria-label="Business name"');
    expect(html).toContain('aria-label="Pay by: Card"');
    expect(html).toMatch(/aria-label="Pay by: Card"[^>]*checked=""/);
    expect(html).toMatch(/<option value="North" selected="">North<\/option>/);
    expect(html).toContain("Sign here");
  });

  it("doesn't ask for a signature that's there, or one on a file that can't be changed", () => {
    expect(draw({ signatures: [{ x: 100, y: 510, width: 200, height: 50 }] })).not.toContain("Sign here");
    const html = draw({ readOnly: true });
    expect(html).not.toContain("Sign here");
    expect(html).toMatch(/readOnly=""/i);
    expect(html).toContain('disabled=""');
  });

  it("says who just filled a field in", () => {
    expect(draw({ flash: { names: new Set(["Contact"]), by: "Atlas" } })).toContain("<span>Atlas</span>");
  });

  it("matches numbered radio buttons to the choices", () => {
    const [first, second] = widgets.filter((w) => w.kind === "radio");
    expect([radioOption(first!, ["Invoice", "Card"]), radioOption(second!, ["Invoice", "Card"])]).toEqual(["Invoice", "Card"]);
    expect(radioOption({ ...first!, value: "Card" }, ["Invoice", "Card"])).toBe("Card");
  });

  it("knows a signature field already has a picture in it", () => {
    expect(holds([50, 100, 250, 180], [[60, 110, 240, 170]])).toBe(true);
    expect(holds([50, 100, 250, 180], [[300, 110, 400, 170]])).toBe(false);
  });
});

describe("marks", () => {
  const sheet = { key: "a", src: 1, turn: 0 as const, width: 612, height: 792 };
  const text = { id: "m1", type: "text" as const, page: "a", turn: 0 as const, x: 10, y: 20, width: 100, height: 15, text: "Hello", size: 12 };

  it("can be picked up again only while they're unsent", () => {
    const html = renderToStaticMarkup(createElement(Marks, { marks: [{ mark: text, step: "s1" }, { mark: { ...text, id: "m2" }, step: null }], sheet, scale: 1, pick: () => {} }));
    expect(html.match(/<button/g)).toHaveLength(1);
    expect(html).toContain("Change the text “Hello”");
  });

  it("has size, move, delete and done on the one being written", () => {
    const html = renderToStaticMarkup(createElement(Draft, { marks: [text], sheet, scale: 1, onChange: () => {}, onDone: () => {}, onDelete: () => {} }));
    for (const label of ["Text to add", "Drag to move", "Smaller text", "Larger text", "Delete", "Done"]) expect(html).toContain(`aria-label="${label}"`);
  });

  it("stay on the page when moved or resized", () => {
    expect(moved([text], sheet, -100, 2000)).toEqual([{ ...text, x: 0, y: 777 }]);
    expect(around([text, { ...text, y: 40 }])).toEqual({ x: 10, y: 20, width: 100, height: 35 });
    const picture = { ...text, type: "image" as const, width: 100, height: 40 };
    expect(resized(picture, sheet, 200, 5)).toMatchObject({ width: 200, height: 80 });
    expect(resized({ ...text, type: "check", width: 14, height: 14 }, sheet, 30, 20)).toMatchObject({ width: 30, height: 30 });
  });

  it("give a drag along a line a line's height", () => {
    expect(atLeast({ x: 5, y: 100, width: 80, height: 0 })).toEqual({ x: 5, y: 94, width: 80, height: 12 });
  });
});

describe("pages", () => {
  it("moves one before another", () => {
    expect(reordered([1, 2, 3, 4], 2, 0)).toEqual([3, 1, 2, 4]);
    expect(reordered([1, 2, 3, 4], 0, 4)).toEqual([2, 3, 4, 1]);
  });
});

describe("the signature", () => {
  it("is cut to what's drawn, and a picture's paper is cleared", () => {
    const rgba = new Uint8ClampedArray(4 * 4 * 4);
    rgba.set([0, 0, 0, 255], (1 * 4 + 2) * 4);
    expect(inked(rgba, 4, 4)).toEqual([2, 1, 1, 1]);
    const paper = new Uint8ClampedArray([255, 255, 255, 255, 10, 10, 10, 255]);
    clearPaper(paper);
    expect([paper[3], paper[7]]).toEqual([0, 255]);
  });

  it("is remembered per person on this device only, and can be forgotten", () => {
    const signature = { data: "data:image/png;base64,AAAA", width: 10, height: 4 };
    remember("me", signature);
    expect(remembered("me")).toEqual(signature);
    expect(remembered("someone-else")).toBeNull();
    remember("me", null);
    expect(localStorage.getItem(signatureKey("me"))).toBeNull();
  });
});

describe("asking an agent", () => {
  const who = { meId: "me", members: [], agents: world.agents, teams: [] } as never;

  it("offers only agents that can change the folder", () => {
    const agents = [{ id: "a" }, { id: "b" }, { id: "c", settings: { access: "read-only" } }];
    // nobody until the server has said who can
    expect(askable(agents, "shared/x.pdf", "me", null)).toEqual([]);
    expect(askable(agents, "shared/x.pdf", "me", { agents: [{ id: "a", level: "read" }, { id: "b", level: "edit" }] }).map((a) => a.id)).toEqual(["b"]);
    expect(askable(agents, "people/them/x.pdf", "me", null)).toEqual([]);
  });

  it("sends the words with the file's path as the agent's tools take it", () => {
    expect(askMessage(" Fill it in ", "PDF", "shared/Suppliers/Order.pdf", "a", who)).toBe("Fill it in\n\nThe PDF: `shared/Suppliers/Order.pdf`");
    expect(askMessage("Sign", "PDF", "people/me/Order.pdf", "a", who)).toContain("`person/Order.pdf`");
  });

  it("names the agent in the box, with a picker and dictation", () => {
    // your own folder: every agent working for you can be asked, so there is nothing to wait for
    const entry = { id: "drv_1", path: "people/me/Order.pdf", name: "Order.pdf", updatedBy: null } as never;
    const html = renderToStaticMarkup(createElement(AskAgent, { entry, who, thing: "PDF", before: async () => {} }));
    expect(html).toContain('placeholder="Ask Atlas to change this PDF"');
    expect(html).toContain('aria-label="Asking Atlas. Choose another agent"');
    expect(html).toContain('aria-label="Dictate"');
  });
});

describe("the screen", () => {
  const entry = { id: "drv_1", path: "shared/Suppliers/Hollis Mill order form.pdf", name: "Hollis Mill order form.pdf", access: "edit", size: 10, version: 1 } as never;
  const draw = () => renderToStaticMarkup(createElement(Editor, { entry, onBack: () => {} }));

  it("has the header's buttons while the file loads, and Send only for members", () => {
    const html = draw();
    for (const label of ["Back", "Earlier versions", "Download", "Send to a chat"]) expect(html).toContain(`aria-label="${label}"`);
    expect(html).toContain("Loading…");
    world.role = "guest";
    expect(draw()).not.toContain('aria-label="Send to a chat"');
  });
});
