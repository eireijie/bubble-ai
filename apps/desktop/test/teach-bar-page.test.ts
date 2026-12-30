import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const src = (name: string) => readFileSync(new URL(`../src/${name}`, import.meta.url), "utf8");
const html = src("teach-bar.html");
const script = src("teach-bar.js");

/** The few DOM pieces the page uses; nothing here parses markup, so injected words can only ever be text. */
class Node {
  hidden = false;
  disabled = false;
  value = "";
  title = "";
  textContent = "";
  dataset: Record<string, string> = {};
  attrs: Record<string, string> = {};
  classes = new Set<string>();
  listeners: Record<string, ((e: any) => void)[]> = {};
  classList = { toggle: (name: string, on: boolean) => void (on ? this.classes.add(name) : this.classes.delete(name)) };
  focus = vi.fn();
  setPointerCapture = vi.fn();
  constructor(readonly id: string) {}
  addEventListener(type: string, fn: (e: any) => void) { (this.listeners[type] ??= []).push(fn); }
  setAttribute(name: string, value: string) { this.attrs[name] = String(value); }
  fire(type: string, event: object = {}) {
    const e = { isTrusted: true, preventDefault: vi.fn(), stopPropagation: vi.fn(), ...event };
    for (const fn of this.listeners[type] ?? []) fn(e);
    return e;
  }
}

interface State { [key: string]: unknown }
const STATE: State = { mode: "recording", name: "Scout", count: 7, line: "Click Export CSV", speaking: false, important: false, canImportant: true, noting: false, asking: false, mic: "on", listen: false };

function track() {
  return { stop: vi.fn(), addEventListener: vi.fn() };
}

function load(o: { microphone?: "works" | "refused" | "no worklet" } = {}) {
  const nodes = new Map([...html.matchAll(/ id="([^"]+)"/g)].map((m) => [m[1]!, new Node(m[1]!)]));
  const byId = (id: string) => {
    const node = nodes.get(id);
    if (!node) throw new Error(`no #${id} in the page`);
    return node;
  };
  const doc = new Node("document");
  const root = new Node("html");
  const win = new Node("window");
  const commands: any[] = [];
  const bridge = {
    onState: vi.fn(),
    command: (c: object) => commands.push(c),
    ignoreMouse: vi.fn(),
    drag: vi.fn(),
    audio: vi.fn(async () => true),
  };
  const tracks = [track()];
  const stream = { getTracks: () => tracks, getAudioTracks: () => tracks };
  const getUserMedia = vi.fn(async () => {
    if (o.microphone === "refused") throw new Error("NotAllowedError");
    return stream;
  });
  const worklets: any[] = [];
  const processors: any[] = [];
  const contexts: any[] = [];
  class AudioContext {
    destination = {};
    audioWorklet = { addModule: vi.fn(async () => { if (o.microphone === "no worklet") throw new Error("can't load"); }) };
    close = vi.fn(async () => {});
    resume = vi.fn(async () => {});
    constructor(readonly options: object) { contexts.push(this); }
    createMediaStreamSource() { return { connect: vi.fn() }; }
    createScriptProcessor(size: number) {
      const node = { size, connect: vi.fn(), onaudioprocess: null as null | ((e: any) => void) };
      processors.push(node);
      return node;
    }
  }
  class AudioWorkletNode {
    port = { onmessage: null as null | ((e: any) => void) };
    connect = vi.fn();
    constructor(_context: unknown, readonly name: string) { worklets.push(this); }
  }
  runInNewContext(script, {
    window: Object.assign(win, { wispTeachBar: bridge, Look: { setIcon: vi.fn() } }),
    document: Object.assign(doc, { getElementById: byId, documentElement: root }),
    navigator: { mediaDevices: { getUserMedia } },
    AudioContext, AudioWorkletNode, Int16Array, Math, String, Promise,
  });
  const render = bridge.onState.mock.calls[0]![0] as (s: State) => void;
  const show = (more: State = {}) => render({ ...STATE, ...more });
  const $ = byId;
  const click = (id: string) => $(id).fire("click");
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  return { show, $, click, commands, bridge, doc, win, root, getUserMedia, tracks, contexts, worklets, processors, flush, nodes };
}

describe("the recording bar's page", () => {
  it("has a strict policy, loads only its own files, and never reads words as markup", () => {
    expect(html).toContain(`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src data:" />`);
    expect([...html.matchAll(/<script src="([^"]+)"/g)].map((m) => m[1])).toEqual(["work-look.js", "teach-bar.js"]);
    expect(html).not.toMatch(/<script>/);
    for (const code of [script, src("teach-pcm.js")]) expect(code).not.toMatch(/innerHTML|insertAdjacent|outerHTML|document\.write|eval\(/);
    // one place listens for clicks, and it asks whether the click was real
    expect(script.match(/addEventListener\("click"/g)).toHaveLength(1);
    expect(script).toContain('node.addEventListener("click", (e) => { if (e.isTrusted) fn(); });');
  });

  it("says what was pressed, only for a real click or key", () => {
    const page = load();
    page.show();
    for (const id of ["pause", "mic", "undo", "important", "note", "done", "x"]) page.click(id);
    expect(page.commands).toEqual([{ type: "pause" }, { type: "mic" }, { type: "undo" }, { type: "important" }, { type: "note-open" }, { type: "done" }, { type: "close" }]);
    page.commands.length = 0;
    for (const id of ["pause", "done", "yes", "drop"]) page.$(id).fire("click", { isTrusted: false });
    page.doc.fire("keydown", { key: "Escape", isTrusted: false });
    page.$("text").fire("keydown", { key: "Enter", isTrusted: false });
    expect(page.commands).toEqual([]);
    page.show({ mode: "paused" });
    page.click("pause");
    page.show({ noting: true });
    page.click("note");
    page.show({ asking: true });
    page.click("yes");
    page.click("no");
    page.show({ mode: "offer" });
    page.click("use");
    page.click("drop");
    expect(page.commands).toEqual([{ type: "resume" }, { type: "note-close" }, { type: "discard" }, { type: "keep" }, { type: "use" }, { type: "discard" }]);
  });

  it("adds a note on Return, closes it on Esc, and Done takes what's still being typed", () => {
    const page = load();
    page.show({ noting: true });
    const field = page.$("text");
    expect(field.focus).toHaveBeenCalled();
    field.value = "  Always use last month  ";
    const enter = field.fire("keydown", { key: "Enter" });
    expect(enter.preventDefault).toHaveBeenCalled();
    expect(enter.stopPropagation).toHaveBeenCalled();
    expect(field.value).toBe("");
    field.value = "half typed";
    field.fire("keydown", { key: "Escape" });
    field.fire("keydown", { key: "Enter" });
    // a word still being composed (an input method) isn't sent
    field.value = "compos";
    field.fire("keydown", { key: "Enter", isComposing: true });
    field.fire("keydown", { key: "a" });
    expect(page.commands).toEqual([{ type: "note", text: "Always use last month" }, { type: "note-close" }, { type: "note-close" }]);
    page.commands.length = 0;
    field.value = "for the reports";
    page.click("done");
    page.show({ noting: false });
    page.click("done");
    expect(page.commands).toEqual([{ type: "done", text: "for the reports" }, { type: "done" }]);
  });

  it("answers Esc with what's open: the question, the note, or whether to close", () => {
    const page = load();
    page.show({ asking: true });
    page.doc.fire("keydown", { key: "Escape" });
    page.show({ noting: true });
    page.doc.fire("keydown", { key: "Escape" });
    page.show();
    page.doc.fire("keydown", { key: "Escape" });
    page.show({ mode: "offer" });
    page.doc.fire("keydown", { key: "Escape" });
    page.show({ mode: "paused" });
    page.doc.fire("keydown", { key: "Enter" });
    expect(page.commands).toEqual([{ type: "keep" }, { type: "note-close" }, { type: "close" }]);
  });

  it("shows the steps, the line as text, and what's off", () => {
    const page = load();
    page.show({ count: 1, line: "Click <img src=x onerror=alert(1)>" });
    expect(page.$("line").textContent).toBe("Click <img src=x onerror=alert(1)>");
    expect(page.$("count").textContent).toBe("1 step");
    expect(page.$("count").hidden).toBe(false);
    page.show({ count: 0, canImportant: false, line: "Do the task as you always do", mic: null });
    expect(page.$("count").hidden).toBe(true);
    expect([page.$("undo"), page.$("important"), page.$("note")].map((n) => n.disabled)).toEqual([true, true, true]);
    expect(page.$("mic").hidden).toBe(true);
    page.show({ mic: "blocked", important: true });
    expect(page.$("mic").hidden).toBe(false);
    expect(page.$("mic").classes.has("off")).toBe(true);
    expect(page.$("mic").attrs["aria-label"]).toBe("Allow the microphone");
    expect(page.$("important").attrs["aria-pressed"]).toBe("true");
    expect(page.$("important").classes.has("on")).toBe(true);
    page.show({ mode: "paused" });
    expect(page.$("dot").classes.has("hollow")).toBe(true);
    expect(page.$("pause").attrs["aria-label"]).toBe("Carry on");
    page.show({ mode: "offer", line: "Stopped when this Mac locked" });
    for (const id of ["pause", "mic", "sep", "undo", "important", "note", "done", "x", "count"]) expect(page.$(id).hidden, id).toBe(true);
    expect(page.$("use").hidden).toBe(false);
    expect(page.$("use").textContent).toBe("Use 7 steps");
    page.show({ asking: true });
    expect(page.$("question").textContent).toBe("Throw away 7 steps?");
    expect(page.$("ask").hidden).toBe(false);
    expect(page.$("no").focus).toHaveBeenCalled();
    page.show({ mode: "ending" });
    expect([page.$("done"), page.$("pause"), page.$("undo")].map((n) => n.disabled)).toEqual([true, true, true]);
  });

  it("listens only while told to, hands the app one piece at a time, and lets the microphone go", async () => {
    const page = load();
    page.show({ listen: true });
    await page.flush();
    expect(page.getUserMedia).toHaveBeenCalledWith({ audio: expect.objectContaining({ echoCancellation: true, channelCount: 1 }) });
    expect(page.contexts[0].options).toEqual({ sampleRate: 16_000 });
    expect(page.worklets[0].name).toBe("teach-pcm");
    let taken: () => void = () => {};
    page.bridge.audio.mockImplementationOnce(() => new Promise<boolean>((resolve) => (taken = () => resolve(true))));
    const piece = new ArrayBuffer(3200);
    page.worklets[0].port.onmessage({ data: piece });
    page.worklets[0].port.onmessage({ data: piece });
    expect(page.bridge.audio).toHaveBeenCalledTimes(1);
    taken();
    await page.flush();
    expect(page.bridge.audio).toHaveBeenCalledTimes(2);
    page.show({ listen: false });
    expect(page.tracks[0]!.stop).toHaveBeenCalled();
    expect(page.contexts[0].close).toHaveBeenCalled();
    page.worklets[0].port.onmessage({ data: piece });
    await page.flush();
    expect(page.bridge.audio).toHaveBeenCalledTimes(2);
  });

  it("uses the older processor where its worklet won't load, as PCM", async () => {
    const page = load({ microphone: "no worklet" });
    page.show({ listen: true });
    await page.flush();
    expect(page.processors[0].size).toBe(2048);
    page.processors[0].onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array([0, 0.5, -2, 2]) } });
    await page.flush();
    const sent = page.bridge.audio.mock.calls[0]!.at(0) as unknown as ArrayBuffer;
    expect([...new Int16Array(sent)]).toEqual([0, 16383, -32767, 32767]);
  });

  it("says so when the microphone can't be opened, and lets go of one that opens too late", async () => {
    const refused = load({ microphone: "refused" });
    refused.show({ listen: true });
    await refused.flush();
    expect(refused.commands).toEqual([{ type: "mic-failed" }]);
    const late = load();
    late.show({ listen: true });
    late.show({ listen: false });
    await late.flush();
    expect(late.tracks[0]!.stop).toHaveBeenCalled();
    expect(late.commands).toEqual([]);
  });

  it("makes 100 ms pieces of 16-bit sound on the audio thread", () => {
    const posted: ArrayBuffer[] = [];
    let Processor: any;
    class AudioWorkletProcessor { port = { postMessage: (b: ArrayBuffer) => posted.push(b.slice(0)) }; }
    runInNewContext(src("teach-pcm.js"), { AudioWorkletProcessor, Int16Array, Math, registerProcessor: (name: string, p: unknown) => { expect(name).toBe("teach-pcm"); Processor = p; } });
    const processor = new Processor();
    for (let i = 0; i < 25; i++) expect(processor.process([[new Float32Array(128).fill(1.5)]])).toBe(true);
    expect(posted).toHaveLength(2);
    expect(posted[0]!.byteLength).toBe(3200);
    expect(new Int16Array(posted[0]!)[0]).toBe(32767);
    expect(processor.process([])).toBe(true);
  });
});
