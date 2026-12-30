import { describe, expect, it } from "vitest";
import { NAMES_SECRET_SOURCE } from "@bubble-ai/core";
import { AT_SPI_CHOOSE } from "../src/computers/at-spi.ts";

/** Choosing among what AT-SPI lists: which things are private, which one is meant, what's said of it. */

type Place = { x: number; y: number; width: number; height: number };
type Node = { i: number; role: string; secret: boolean; box: boolean; rect: Place | null };
type Item = { i: number; clip?: number[]; whole?: boolean; number?: boolean; words?: number[] };
const APPS = new Function(`return (${AT_SPI_CHOOSE})(${NAMES_SECRET_SOURCE})`)() as {
  tree(listed: unknown[]): Node[];
  nameOf(n: Node): string;
  pick(nodes: Node[], x: number, y: number, window: Place): Node | null;
  wider(n: Node, up: number, window: Place): Node | null;
  readFor(n: Node, window: Place): Item | null;
  element(n: Node, read: unknown, readable: boolean): Record<string, unknown>;
  things(nodes: Node[], window: Place, place: Place): [Node, Place][];
  wordsIn(nodes: Node[], window: Place, place: Place): { reads: Item[]; names: [number, number, number, number, string][] };
  secrets(nodes: Node[], window: Place, place: Place): Place[];
  inRows(words: unknown[][]): unknown[][];
  lines(words: unknown[][]): string;
  busFrom(environ: string): string;
};

const window = { x: 0, y: 0, width: 800, height: 600 };
/** Listed nodes: [role, parent, rect, extra]; each one's id is its place in the list. */
const listed = (...rows: [string, number | null, number[], object?][]) => APPS.tree(rows.map(([role, p, rect, extra], i) => ({ i, p, role, rect, name: "", desc: "", ph: "", by: [], states: ["enabled", "sensitive"], text: false, ...extra })));

const FORM = () =>
  listed(
    ["frame", null, [0, 0, 800, 600], { name: "Sign in" }],
    ["filler", 0, [0, 0, 800, 600]],
    ["panel", 1, [10, 10, 400, 200], { name: "Account" }],
    ["push button", 2, [20, 20, 100, 30]],
    ["label", 3, [30, 25, 60, 20], { name: "Save" }],
    ["table cell", 2, [20, 60, 100, 30], { name: "412" }],
    ["password text", 2, [20, 100, 200, 30], { by: ["Password:"], text: true }],
    ["text", 2, [20, 140, 200, 30], { by: ["Card number"], name: "4242 4242", states: ["editable"], text: true }],
    ["combo box", 2, [20, 180, 200, 30], { by: ["PIN"], name: "9999" }],
    ["menu", 8, [20, 180, 200, 30], { name: "9999" }],
    ["scroll pane", 1, [500, 0, 200, 100]],
    ["viewport", 10, [500, 0, 200, 100]],
    ["list item", 11, [500, 300, 200, 30], { name: "Scrolled away" }],
  );

describe("which boxes are private", () => {
  it("goes by the role and by core's words, and takes what's inside with it", () => {
    const nodes = FORM();
    expect(nodes.filter((n) => n.box).map((n) => n.i)).toEqual([6, 7, 8]);
    expect(nodes[9]).toMatchObject({ box: false, secret: true });
    // never by what it might hold: a private box is called by its label
    expect([6, 7, 8].map((i) => APPS.nameOf(nodes[i]!))).toEqual(["Password:", "Card number", "PIN"]);
    for (const i of [6, 7, 8]) {
      expect(APPS.readFor(nodes[i]!, window)).toBeNull();
      expect(APPS.element(nodes[i]!, { [i]: { value: "leaked" } }, true)).toEqual({ role: nodes[i]!.role, name: APPS.nameOf(nodes[i]!), secret: true });
    }
    expect(APPS.wordsIn(nodes, window, window).reads).toEqual([]);
    expect(APPS.things(nodes, window, window).map(([n]) => n.i)).toEqual([3, 5, 6, 7, 8]);
    expect(APPS.secrets(nodes, window, { x: 0, y: 90, width: 800, height: 60 })).toEqual([{ x: 20, y: 100, width: 200, height: 30 }, { x: 20, y: 140, width: 200, height: 30 }]);
  });

  it("takes a password box by its role alone, when nothing names it", () => {
    const nodes = listed(["dialog", null, [0, 0, 800, 600]], ["password text", 0, [20, 20, 200, 30], { text: true }]);
    expect(nodes[1]).toMatchObject({ box: true, secret: true });
    expect(APPS.readFor(nodes[1]!, window)).toBeNull();
    expect(APPS.wordsIn(nodes, window, window).reads).toEqual([]);
  });
});

describe("the thing at a point", () => {
  it("takes the control over what decorates it, and nothing for an empty stretch", () => {
    const nodes = FORM();
    expect(APPS.pick(nodes, 40, 30, window)).toBe(nodes[3]);
    expect(APPS.nameOf(nodes[3]!)).toBe("Save");
    expect(APPS.pick(nodes, 50, 70, window)).toBe(nodes[5]);
    expect(APPS.pick(nodes, 700, 500, window)).toBeNull();
    // a private box answers for everything in it
    expect(APPS.pick(nodes, 50, 190, window)).toBe(nodes[8]);
    // scrolled out of what holds it
    expect(APPS.pick(nodes, 550, 310, window)).toBeNull();
  });

  it("goes wider to what looks different, and past the outermost to nothing", () => {
    const nodes = FORM();
    expect(APPS.wider(nodes[5]!, 1, window)).toBe(nodes[2]);
    expect(APPS.wider(nodes[5]!, 2, window)).toBeNull();
  });

  it("says a value only when all of it can be read", () => {
    const nodes = listed(["frame", null, [0, 0, 800, 600]], ["text", 0, [0, 0, 400, 300], { text: true, states: ["editable", "enabled"] }], ["slider", 0, [0, 400, 200, 20]], ["check box", 0, [0, 500, 100, 20], { name: "Wrap", states: ["checked", "enabled"] }]);
    expect(APPS.readFor(nodes[1]!, window)).toEqual({ i: 1, clip: [0, 0, 400, 300], whole: true });
    expect(APPS.element(nodes[1]!, { 1: { value: "all of it" } }, true)).toMatchObject({ role: "textbox", value: "all of it", can: ["edit"] });
    expect(APPS.element(nodes[1]!, { 1: { value: "all of it" } }, false)).not.toHaveProperty("value");
    expect(APPS.element(nodes[2]!, { 2: { number: 40 } }, true)).toMatchObject({ role: "slider", value: "40" });
    expect(APPS.element(nodes[3]!, null, false)).toMatchObject({ role: "checkbox", name: "Wrap", value: "checked", can: ["press"] });
  });
});

describe("the words of a place", () => {
  it("reads text where there is some, else what's written on a thing, once", () => {
    const nodes = listed(
      ["frame", null, [0, 0, 800, 600]],
      ["tool bar", 0, [0, 0, 800, 30]],
      ["push button", 1, [0, 0, 30, 30], { name: "New" }],
      ["table cell", 0, [0, 40, 200, 20], { name: "report.pdf" }],
      ["push button", 0, [0, 70, 100, 30], { name: "Open" }],
      ["label", 4, [10, 75, 80, 20], { name: "Open", text: true }],
    );
    const found = APPS.wordsIn(nodes, window, window);
    expect(found.reads).toEqual([{ i: 5, words: [10, 75, 80, 20] }]);
    // not the toolbar's picture-only button, nor a button whose label says it already
    expect(found.names).toEqual([[0, 40, 200, 20, "report.pdf"]]);
  });

  it("puts words in rows, a new line for each", () => {
    const words = [[60, 2, 30, 16, "brown"], [10, 0, 40, 16, "quick"], [10, 20, 30, 16, "fox"]];
    expect(APPS.lines(APPS.inRows(words))).toBe("quick brown\nfox");
  });

  it("finds a program's session bus in its environment", () => {
    expect(APPS.busFrom("HOME=/home/wisp\0DBUS_SESSION_BUS_ADDRESS=unix:abstract=/tmp/dbus-1,guid=2\0DISPLAY=:1\0")).toBe("unix:abstract=/tmp/dbus-1,guid=2");
    expect(APPS.busFrom("DISPLAY=:1\0")).toBe("");
  });
});
