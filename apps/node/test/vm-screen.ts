/**
 * A VM's screen for tests, with no VM: `xprop` and `xwininfo` programs that print what the real ones
 * would about the windows given, and a `gi.repository.Atspi` that serves a given accessibility tree and
 * writes down every text call made of each thing. LOOK_SCRIPT runs against them as it does in a VM.
 */
import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { Inspected } from "@bubble-ai/core";
import { LOOK_SCRIPT } from "../src/computers/look-script.ts";
import type { Look } from "../src/computers/driver.ts";

export interface FakeWindow {
  id: number;
  /** WM_CLASS; none for one that doesn't say its app */
  names?: [string, string];
  title: string;
  pid: number;
  /** its own contents, without the window manager's frame */
  rect: [number, number, number, number];
  frame?: [number, number, number, number];
  type?: "DESKTOP" | "DOCK" | "DIALOG" | "NORMAL" | "POPUP_MENU" | "COMBO" | "NOTIFICATION" | "TOOLTIP";
  hidden?: boolean;
  /** a menu or pop-up the window manager doesn't list */
  popup?: boolean;
}

const hex = (id: number) => "0x" + id.toString(16);
const quoted = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

export const xprop = (w: FakeWindow) =>
  [
    w.names ? `WM_CLASS(STRING) = ${quoted(w.names[0])}, ${quoted(w.names[1])}` : "WM_CLASS:  not found.",
    `_NET_WM_NAME(UTF8_STRING) = ${quoted(w.title)}`,
    `WM_NAME(STRING) = ${quoted(w.title)}`,
    w.pid ? `_NET_WM_PID(CARDINAL) = ${w.pid}` : "_NET_WM_PID:  not found.",
    w.hidden ? "_NET_WM_STATE(ATOM) = _NET_WM_STATE_HIDDEN" : "_NET_WM_STATE(ATOM) = ",
    `_NET_WM_WINDOW_TYPE(ATOM) = _NET_WM_WINDOW_TYPE_${w.type ?? "NORMAL"}`,
    w.frame ? `_NET_FRAME_EXTENTS(CARDINAL) = ${w.frame.join(", ")}` : "_NET_FRAME_EXTENTS:  not found.",
    "_GTK_FRAME_EXTENTS:  not found.",
    "_NET_WM_DESKTOP(CARDINAL) = 0",
  ].join("\n") + "\n";

export const xwininfo = (w: FakeWindow) => `
xwininfo: Window id: ${hex(w.id)} ${quoted(w.title)}

  Absolute upper-left X:  ${w.rect[0]}
  Absolute upper-left Y:  ${w.rect[1]}
  Relative upper-left X:  0
  Relative upper-left Y:  0
  Width: ${w.rect[2]}
  Height: ${w.rect[3]}
  Depth: 24
  Border width: 0
  Class: InputOutput
  Map State: ${w.hidden ? "IsUnMapped" : "IsViewable"}
  Override Redirect State: ${w.popup ? "yes" : "no"}
`;

/** `windows` bottom first, as the window manager stacks them. */
export const rootProps = (windows: FakeWindow[]) => `_NET_CLIENT_LIST_STACKING(WINDOW): window id # ${windows.filter((w) => !w.popup).map((w) => hex(w.id)).join(", ")}\n_NET_CURRENT_DESKTOP(CARDINAL) = 0\n`;

/** The root's children as xwininfo lists them, top first. */
export const rootChildren = (windows: FakeWindow[]) => `
xwininfo: Window id: 0x50d (the root window) (has no name)

  Root window id: 0x50d (the root window) (has no name)
  Parent window id: 0x0 (none)
     ${windows.length + 1} children:
     0x600007 (has no name): ()  10x10+10+10  +10+10
${[...windows].reverse().map((w) => `     ${hex(w.id)} ${w.title ? quoted(w.title) : "(has no name)"}: (${w.names ? `${quoted(w.names[0])} ${quoted(w.names[1])}` : ""})  ${w.rect[2]}x${w.rect[3]}+${w.rect[0]}+${w.rect[1]}  +${w.rect[0]}+${w.rect[1]}`).join("\n")}
`;

export interface FakeNode {
  role: string;
  name?: string;
  /** names of what labels it */
  by?: string[];
  rect?: [number, number, number, number];
  /** what its Text interface holds: 8×16 pixels a character, from `at` or just inside its box */
  text?: string;
  at?: [number, number];
  value?: number;
  states?: string[];
  /** it's there but not on screen: another tab, a closed menu */
  hidden?: boolean;
  description?: string;
  /** an app: its process */
  pid?: number;
  /** null: a child that doesn't answer */
  children?: (FakeNode | null)[];
  /** this name in the log of text calls */
  id?: string;
}

const FAKE_ATSPI = String.raw`
import json, os, time

TREE = json.load(open(os.environ["FAKE_TREE"]))
MODE = os.environ.get("FAKE_MODE", "")


def log(node, call):
    with open(os.environ["FAKE_LOG"], "a") as f:
        f.write("%s %s\n" % (node.spec.get("id", node.spec["role"]), call))


class CoordType:
    SCREEN = 0


class StateType:
    SHOWING, EDITABLE, CHECKED, ENABLED, SENSITIVE = "showing", "editable", "checked", "enabled", "sensitive"


class RelationType:
    LABELLED_BY = 1


class Rect:
    def __init__(self, x, y, width, height):
        self.x, self.y, self.width, self.height = x, y, width, height


class Relation:
    def __init__(self, names):
        self.names = names

    def get_relation_type(self):
        return RelationType.LABELLED_BY

    def get_n_targets(self):
        return len(self.names)

    def get_target(self, i):
        return Node({"role": "label", "name": self.names[i]})


class States:
    def __init__(self, spec):
        self.has = set(spec.get("states", ["enabled", "sensitive"])) | {"showing"}
        if spec.get("hidden"):
            self.has.discard("showing")

    def contains(self, state):
        return state in self.has


class Node:
    def __init__(self, spec):
        self.spec = spec

    def get_child_count(self):
        return len(self.spec.get("children", []))

    def get_child_at_index(self, i):
        child = self.spec["children"][i]
        return None if child is None else Node(child)

    def get_process_id(self):
        return self.spec.get("pid", 0)

    def get_role_name(self):
        return self.spec["role"]

    def get_name(self):
        return self.spec.get("name", "")

    def get_description(self):
        return self.spec.get("description", "")

    def get_attributes(self):
        return {}

    def get_state_set(self):
        time.sleep(float(os.environ.get("FAKE_DELAY", "0")))
        return States(self.spec)

    def get_relation_set(self):
        return [Relation(self.spec["by"])] if self.spec.get("by") else []

    def get_component_iface(self):
        return self if "rect" in self.spec else None

    def get_text_iface(self):
        return self if "text" in self.spec else None

    def get_value_iface(self):
        return self if "value" in self.spec else None


def origin(n):
    return n.spec.get("at") or [n.spec["rect"][0] + 4, n.spec["rect"][1] + 4]


def place(n, offset):
    before = n.spec["text"][:offset]
    return offset - (before.rfind("\n") + 1), before.count("\n")


class Component:
    @staticmethod
    def get_extents(n, coord):
        return Rect(*n.spec["rect"])


class Text:
    @staticmethod
    def get_character_count(n):
        log(n, "count")
        return len(n.spec["text"])

    @staticmethod
    def get_text(n, start, end):
        log(n, "text")
        return n.spec["text"][start:end]

    @staticmethod
    def get_offset_at_point(n, x, y, coord):
        log(n, "offset")
        x0, y0 = origin(n)
        lines = n.spec["text"].split("\n")
        line = (y - y0) // 16
        if line >= len(lines):
            return len(n.spec["text"])
        line = max(0, line)
        col = min(max(0, (x - x0) // 8), len(lines[line]))
        return sum(len(l) + 1 for l in lines[:line]) + col

    @staticmethod
    def get_character_extents(n, offset, coord):
        x0, y0 = origin(n)
        col, line = place(n, offset)
        return Rect(x0 + col * 8, y0 + line * 16, 8, 16)

    @staticmethod
    def get_range_extents(n, start, end, coord):
        log(n, "extents")
        x0, y0 = origin(n)
        col, line = place(n, start)
        return Rect(x0 + col * 8, y0 + line * 16, (end - start) * 8, 16)


class Value:
    @staticmethod
    def get_current_value(n):
        return n.spec["value"]


def set_timeout(timeout, startup):
    pass


def init():
    if MODE == "slow":
        time.sleep(20)


def get_desktop(i):
    if MODE == "die":
        os._exit(3)
    return Node({"role": "desktop frame", "children": TREE})
`;

export const hasPython = (() => {
  // the script only ever runs in a VM's Linux, and what stands in for its tools here is shell
  if (process.platform === "win32") return false;
  try {
    execFileSync("python3", ["-c", "pass"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

export class VmScreen {
  private dir = fs.mkdtempSync(path.join(os.tmpdir(), "bubble-screen-"));
  private env: Record<string, string>;

  constructor() {
    const bin = path.join(this.dir, "bin"), gi = path.join(this.dir, "py", "gi", "repository");
    fs.mkdirSync(bin);
    fs.mkdirSync(gi, { recursive: true });
    const program = (name: string, body: string) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    program("xprop", '[ -n "$X_SLOW" ] && { [ -z "$X_SLOW_ID" ] || [ "$2" = "$X_SLOW_ID" ]; } && exec sleep "$X_SLOW"; case "$1" in -root) cat "$X_FIXTURE/root.xprop";; -id) cat "$X_FIXTURE/$2.xprop";; esac');
    program("xwininfo", 'case "$1" in -root) cat "$X_FIXTURE/root.children";; -id) cat "$X_FIXTURE/$2.xwininfo";; esac');
    fs.writeFileSync(path.join(this.dir, "py", "gi", "__init__.py"), "def require_version(name, version):\n    pass\n");
    fs.writeFileSync(path.join(gi, "__init__.py"), "");
    fs.writeFileSync(path.join(gi, "Atspi.py"), FAKE_ATSPI);
    this.env = {
      PATH: `${bin}:${process.env.PATH}`,
      X_FIXTURE: this.dir,
      PYTHONPATH: path.join(this.dir, "py"),
      PYTHONDONTWRITEBYTECODE: "1",
      FAKE_TREE: path.join(this.dir, "tree.json"),
      FAKE_LOG: path.join(this.dir, "calls.log"),
      DISPLAY: ":1",
      // nothing answers here unless a test says where its browser is
      CDP_PORT: "9",
    };
    this.tree([]);
  }

  /** The windows on the screen, bottom first. */
  windows(windows: FakeWindow[]) {
    fs.writeFileSync(path.join(this.dir, "root.xprop"), rootProps(windows));
    fs.writeFileSync(path.join(this.dir, "root.children"), rootChildren(windows));
    for (const w of windows) {
      fs.writeFileSync(path.join(this.dir, `${hex(w.id)}.xprop`), xprop(w));
      fs.writeFileSync(path.join(this.dir, `${hex(w.id)}.xwininfo`), xwininfo(w));
    }
  }

  /** The programs AT-SPI knows. */
  tree(apps: FakeNode[]) {
    fs.writeFileSync(path.join(this.dir, "tree.json"), JSON.stringify(apps));
  }

  /** The text calls made since the last look, as "<thing> <call>". */
  calls(): string[] {
    const file = path.join(this.dir, "calls.log");
    const lines = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
    fs.rmSync(file, { force: true });
    return lines;
  }

  /** `inspect`, as the VM runs it: the script on stdin, the question as its argument. */
  async look(look: Partial<Look>, env: Record<string, string> = {}): Promise<Inspected> {
    const run = promisify(execFile)(process.execPath, ["--input-type=module", "-", JSON.stringify({ x: 0, y: 0, up: 0, ...look })], { env: { ...this.env, ...env }, timeout: 20_000 });
    run.child.stdin!.end(LOOK_SCRIPT);
    return JSON.parse((await run).stdout.trim()) as Inspected;
  }

  remove() {
    fs.rmSync(this.dir, { recursive: true, force: true });
  }
}
