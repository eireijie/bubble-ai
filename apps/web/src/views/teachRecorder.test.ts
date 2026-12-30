import type { FocusedBox, PageElement } from "@bubble-ai/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScreenInput } from "../components/Screen.tsx";
import { teachRecorder, type TeachRecorder } from "./teachRecorder.ts";

const LOGIN = "https://shop.example/login";
const box = (name: string | undefined, extra: Partial<FocusedBox> = {}): FocusedBox => ({ secret: false, role: "textbox", url: LOGIN, ...(name ? { name } : {}), ...extra });
const element = (role: string, name: string, extra: Partial<PageElement> = {}): PageElement => ({ role, name, url: LOGIN, ...extra });

/** A computer that answers after a moment with whatever has the focus then. */
function computer() {
  const c = {
    /** what has the focus on it now */
    focus: null as FocusedBox | null,
    /** what's at any point of it */
    at: null as PageElement | null,
    delay: 100,
    /** "never": no answer; "old": an error after 10 s, as an older device gives */
    mode: "answers" as "answers" | "never" | "old",
    shots: 0,
    asked: 0,
    focused: vi.fn(() => {
      c.asked++;
      return new Promise<FocusedBox | null>((resolve, reject) => {
        if (c.mode === "never") return;
        if (c.mode === "old") return void setTimeout(() => reject(new Error("the device didn't answer in time")), 10_000);
        setTimeout(() => resolve(c.focus), c.delay);
      });
    }),
    inspect: vi.fn((_x: number, _y: number) => new Promise<PageElement | null>((resolve) => setTimeout(() => resolve(c.at), c.delay))),
    picture: () => `data:image/jpeg;base64,${++c.shots}`,
    size: () => ({ width: 1280, height: 800 }),
  };
  return c;
}

let rec: TeachRecorder;
let pc: ReturnType<typeof computer>;
const counts: number[] = [];
beforeEach(() => {
  vi.useFakeTimers();
  counts.length = 0;
  pc = computer();
  rec = teachRecorder(pc, (n) => counts.push(n));
});
afterEach(() => {
  rec.stop();
  vi.useRealTimers();
});

const wait = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
/** Typing as the live screen reports it: that it began, then the characters in one piece. */
async function type(text: string, after = 120) {
  rec.typing();
  await wait(after);
  rec.input({ kind: "type", text });
}
/** A click as the live screen reports it: the button goes down, then up. */
async function click(x = 10, y = 10) {
  rec.press();
  rec.input({ kind: "click", x, y });
  await wait();
}
const key = (keys: string) => rec.input({ kind: "key", keys } as ScreenInput);
/** Finish the recording, letting whatever it waits on arrive. */
async function finish() {
  const done = rec.finish();
  await wait(30_000);
  return done;
}
const typed = async () => (await finish()).steps.filter((s) => s.kind === "type");
const all = async () => JSON.stringify(await finish());

describe("which box typing went to", () => {
  it("keeps what went into a named box that isn't private, with the box", async () => {
    pc.focus = box("Search orders", { title: "Orders" });
    await type("red lamp");
    await wait(1000);
    expect(await typed()).toEqual([{ kind: "type", at: expect.any(Number), text: "red lamp", element: { url: LOGIN, title: "Orders", role: "textbox", name: "Search orders" } }]);
  });

  it("keeps only the box for what went into a password box reached by a click", async () => {
    pc.at = element("textbox", "Password", { selector: "#password" });
    await click();
    pc.focus = box("Password", { secret: true });
    await type("hunter2!x");
    await wait(1000);
    const out = await finish();
    expect(JSON.stringify(out)).not.toContain("hunter2");
    expect(out.steps.map((s) => s.kind)).toEqual(["click", "type"]);
    expect(out.steps[1]).toEqual({ kind: "type", at: expect.any(Number), secret: true, element: { url: LOGIN, role: "textbox", name: "Password" } });
  });

  it("keeps the email and not the password reached by Tab from it", async () => {
    pc.focus = box("Email");
    await type("sam@example.com");
    await wait(1000);
    key("Tab");
    pc.focus = box("Password", { secret: true });
    await type("hunter2!x");
    key("Enter");
    const out = await finish();
    expect(JSON.stringify(out)).not.toContain("hunter2");
    expect(out.steps).toMatchObject([{ kind: "type", text: "sam@example.com", element: { name: "Email" } }, { kind: "key", keys: "Tab" }, { kind: "type", secret: true, element: { name: "Password" } }, { kind: "key", keys: "Enter" }]);
  });

  it("goes by the words alone when the answers come after the typing, the Tab and the Enter", async () => {
    pc.delay = 5000;
    pc.focus = box("Email");
    await type("sam@example.com");
    key("Tab");
    await type("letmein");
    key("Enter");
    // by the time they're asked, the page has moved on
    pc.focus = box("Search");
    const out = await finish();
    expect(JSON.stringify(out)).not.toContain("letmein");
    expect(out.steps).toMatchObject([{ kind: "type", text: "sam@example.com" }, { kind: "key" }, { kind: "type", secret: true }, { kind: "key" }]);
    expect(out.steps[0]).not.toHaveProperty("element");
  });

  it("drops text that looks like a password when the answer is late", async () => {
    pc.delay = 5000;
    pc.focus = box("Name");
    await type("s3cretpw");
    await click();
    expect((await typed())[0]).toEqual({ kind: "type", at: expect.any(Number), secret: true });
  });

  it("counts a late answer that names a password box against the typing", async () => {
    pc.delay = 500;
    pc.focus = box("New password", { secret: true });
    await type("swordfish");
    key("Tab");
    expect((await typed())[0]).toMatchObject({ secret: true });
    expect(await all()).not.toContain("swordfish");
  });

  it("puts answers that come out of order with the typing they were about", async () => {
    pc.focused.mockImplementationOnce(() => new Promise((resolve) => setTimeout(() => resolve(box("Email")), 3000)));
    await type("sam@example.com");
    key("Tab");
    pc.focus = box("Password", { secret: true });
    await type("hunter2!x");
    await wait(5000);
    const steps = await typed();
    expect(steps).toMatchObject([{ text: "sam@example.com" }, { secret: true, element: { name: "Password" } }]);
    expect(await all()).not.toContain("hunter2");
  });

  it("decides by the words when no answer ever comes, without waiting forever", async () => {
    pc.mode = "never";
    await type("red lamp");
    key("Tab");
    await type("Xy7!kq9z");
    expect(await typed()).toMatchObject([{ text: "red lamp" }, { secret: true }]);
    expect(await all()).not.toContain("Xy7!kq9z");
  });

  it("stops asking an older computer after its first error, and judges by the words", async () => {
    pc.mode = "old";
    await type("red lamp");
    await wait(11_000);
    key("Tab");
    await type("Xy7!kq9z");
    key("Tab");
    await type("more words");
    await wait(1000);
    expect(pc.asked).toBeLessThanOrEqual(2);
    const before = pc.asked;
    key("Tab");
    await type("still no question");
    await wait(1000);
    expect(pc.asked).toBe(before);
    expect((await typed()).map((s) => s.text ?? "secret")).toEqual(["red lamp", "secret", "more words", "still no question"]);
  });

  it("makes one step of the pieces typed into one box, asking again after a pause", async () => {
    pc.focus = box("Search");
    for (const piece of ["red ", "la", "mp"]) await type(piece);
    expect(pc.asked).toBe(1);
    await wait(2000);
    expect(pc.asked).toBe(2);
    expect(await typed()).toMatchObject([{ text: "red lamp" }]);
    expect(counts.at(-1)).toBe(1);
  });

  it("keeps everything private once it is, until the focus moves on", async () => {
    pc.focus = box("Password", { secret: true });
    await type("hun");
    await wait(200);
    // the same box, whatever a later answer says
    pc.focus = box("Note");
    for (const piece of ["ter", "2!", "x"]) await type(piece);
    await wait(2000);
    key("Tab");
    await type("thanks");
    await wait(1000);
    const out = await finish();
    expect(JSON.stringify(out)).not.toMatch(/hun|ter2|2!x/);
    expect(out.steps.map((s) => (s.secret ? "secret" : (s.text ?? s.keys)))).toEqual(["secret", "Tab", "thanks"]);
  });

  it("finds out after a pause that the typing went on into a private box", async () => {
    pc.focus = box("Card holder");
    await type("Sam ");
    await wait(2000);
    pc.focus = box("Card number", { secret: true });
    await type("4242424242");
    await wait(2000);
    expect(await all()).not.toContain("4242");
    expect((await typed())[0]).toMatchObject({ secret: true, element: { name: "Card number" } });
  });

  it("asks again as soon as text arrives that was already quiet for a while (a live screen holds it back)", async () => {
    pc.focus = box("Card holder");
    rec.typing();
    await wait(200);
    // the page moved on into the card number by itself
    pc.focus = box("Card number", { secret: true });
    await wait(1500);
    rec.input({ kind: "type", text: "Sam 4242424242" });
    key("Tab");
    expect(await all()).not.toContain("4242");
  });

  it("works Backspace into the words it keeps, and nothing of it into a private box", async () => {
    pc.focus = box("Search");
    await type("red lampp");
    key("Backspace");
    await type("s");
    key("shift+Backspace");
    await wait(1000);
    key("Tab");
    pc.focus = box("Password", { secret: true });
    await type("abc");
    key("Backspace");
    await type("d!");
    await wait(1000);
    expect((await finish()).steps.map((s) => (s.secret ? "secret" : (s.text ?? s.keys)))).toEqual(["red lamp", "Tab", "secret"]);
  });

  it("doesn't ask again for every Backspace", async () => {
    pc.focus = box("Search");
    await type("red lamp");
    await wait(1000);
    const asked = pc.asked;
    for (let i = 0; i < 4; i++) {
      key("Backspace");
      await wait(100);
    }
    expect(pc.asked).toBe(asked);
  });

  it("presses Backspace as a key where nothing was typed", async () => {
    await click();
    key("Backspace");
    expect((await finish()).steps.map((s) => s.kind)).toEqual(["click", "key"]);
  });

  it("starts a new step after a key that moves in the box, which stays private", async () => {
    pc.focus = box("Password", { secret: true });
    await type("abc");
    key("Home");
    pc.focus = null;
    await type("zz");
    await wait(1000);
    expect((await finish()).steps).toMatchObject([{ secret: true }, { kind: "key", keys: "Home" }, { secret: true }]);
    expect(await all()).not.toContain("zz");
  });

  it("stays private after a word is deleted in the box, where only the click said it was", async () => {
    pc.mode = "old";
    pc.at = element("textbox", "", { selector: "#password" });
    await click();
    await wait(200);
    await type("oops");
    key("ctrl+Backspace");
    await type("letmein");
    key("alt+shift+Left");
    await type("again");
    const out = await finish();
    expect(JSON.stringify(out)).not.toMatch(/oops|letmein|again/);
    expect(out.steps.filter((s) => s.kind === "type").every((s) => s.secret)).toBe(true);
  });

  it("leaves lock keys out, and keeps typing into the same step", async () => {
    pc.focus = box("Search");
    await type("red ");
    key("CapsLock");
    await type("LAMP");
    await wait(1000);
    expect((await finish()).steps.map((s) => s.text ?? s.keys)).toEqual(["red LAMP"]);
  });

  it("takes a code box's code as private, and six digits where nothing can tell", async () => {
    pc.focus = box("Verification code", { secret: true, role: "textbox" });
    await type("493021");
    await wait(1000);
    key("Tab");
    pc.focus = null;
    await type("118822");
    const out = await finish();
    expect(JSON.stringify(out)).not.toMatch(/493021|118822/);
    expect(out.steps.filter((s) => s.secret)).toHaveLength(2);
  });

  it("never keeps a card number, whatever its box is called", async () => {
    pc.focus = box("Number");
    await type("4242 4242 4242 4242");
    await wait(1000);
    expect(await all()).not.toContain("4242 4242");
  });

  it("judges typing into the page itself by its words", async () => {
    pc.focus = box(undefined, { role: "document" });
    await type("j");
    key("Tab");
    await type("g1tmpass!");
    await wait(1000);
    expect(await typed()).toMatchObject([{ text: "j" }, { secret: true }]);
    expect((await typed())[0]).not.toHaveProperty("element");
  });

  it("keeps out what's typed after a click on a box inspect calls private, however late that answer is", async () => {
    pc.delay = 4000;
    pc.at = element("textbox", "", { selector: 'input[name="password"]' });
    await click();
    await type("letmein");
    await wait(100);
    key("Enter");
    const out = await finish();
    expect(JSON.stringify(out)).not.toContain("letmein");
    expect(out.steps[1]).toMatchObject({ kind: "type", secret: true });
  });

  it("names a box inspect already called private by the label it has when typed in", async () => {
    pc.at = element("textbox", "", { selector: "#password" });
    await click();
    await wait(200);
    pc.focus = box("Your sign-in word", { secret: true });
    await type("letmein");
    await wait(200);
    expect((await finish()).steps[1]).toMatchObject({ secret: true, element: { name: "Your sign-in word" } });
  });

  it("doesn't call a link about passwords a password box", async () => {
    pc.at = element("link", "Forgot password?");
    await click();
    pc.focus = null;
    await type("sam@example.com");
    await wait(1000);
    expect(await typed()).toMatchObject([{ text: "sam@example.com" }]);
  });
});

describe("what a click keeps", () => {
  it("never keeps what inspect says is in a box, and names the box by its label once typed in", async () => {
    pc.at = element("textbox", "hunter2!x", { url: `${LOGIN}?token=abc#x`, selector: "#pw", value: "hunter2!x" });
    await click();
    pc.focus = null;
    expect(await all()).not.toContain("hunter2");
    expect(await all()).not.toContain("token=abc");
    expect((await finish()).steps[0].element).toEqual({ url: LOGIN, role: "textbox", name: "", selector: "#pw" });
    pc.at = element("textbox", "Email", { selector: "#email" });
    await click();
    pc.focus = box("Email");
    await type("sam@example.com");
    await wait(1000);
    expect((await finish()).steps[1].element).toMatchObject({ name: "Email", selector: "#email" });
  });

  it("keeps the name of a button, but not one that holds a key", async () => {
    pc.at = element("button", "Export CSV");
    await click();
    await wait(200);
    pc.at = element("div", "sk-abcdefghij0123456789");
    await click();
    expect((await finish()).steps.map((s) => s.element?.name)).toEqual(["Export CSV", ""]);
  });
});

describe("pictures", () => {
  const pictured = async () => (await finish()).steps.map((s) => (s.picture ? "picture" : "none"));
  const CARD = "4242 4242 4242 4242";

  it("takes none after a private box until the page is another one", async () => {
    pc.at = element("textbox", "Card number");
    await click();
    pc.focus = box("Card number", { secret: true });
    await type(CARD);
    await wait(1000);
    pc.at = element("textbox", "Name on card");
    await click();
    pc.focus = box("Name on card");
    await type("Sam Rivera");
    await wait(1000);
    pc.at = element("button", "Pay");
    await click();
    await wait(200);
    // the next page: what was on the card one is gone
    pc.at = element("link", "Receipt", { url: "https://shop.example/thanks" });
    await wait(1000);
    await click();
    await wait(1000);
    await click();
    //                                     card      -       name    -       Pay     first     next
    expect(await pictured()).toEqual(["picture", "none", "none", "none", "none", "none", "picture"]);
    expect(await all()).not.toContain("4242");
  });

  it("takes none for a click made before the answer said the box was private", async () => {
    pc.delay = 2000;
    pc.focus = box("Card number", { secret: true });
    await type(CARD);
    pc.at = element("button", "Pay");
    await click();
    expect(await pictured()).toEqual(["none", "none"]);
  });

  it("takes none for the Enter that sends it", async () => {
    pc.focus = box("Password", { secret: true });
    await type("hunter2!x");
    key("Enter");
    expect(await pictured()).toEqual(["none", "none"]);
  });

  it("takes none after a paste into a private box, without reading what was pasted", async () => {
    pc.focus = box("Card number", { secret: true });
    key("Tab");
    key("cmd+v");
    await wait(200);
    pc.at = element("button", "Pay");
    await click();
    await click();
    expect(await pictured()).toEqual(["none", "none", "none", "none"]);
    expect((await finish()).steps[1]).toEqual({ kind: "key", at: expect.any(Number), keys: "cmd+v" });
  });

  it("counts a click into a private box as filling it: the browser may offer what it saved", async () => {
    pc.at = element("textbox", "Card number");
    await click();
    await wait(200);
    pc.at = element("button", "Pay");
    await click();
    expect(await pictured()).toEqual(["picture", "none"]);
  });

  it("takes one for Enter, as before, and none for Shift+Enter", async () => {
    pc.focus = box("Note");
    await type("first line");
    key("shift+Enter");
    await type("second line");
    key("Enter");
    expect(await pictured()).toEqual(["none", "none", "none", "picture"]);
  });

  it("leaves out only the next one where there are no addresses", async () => {
    pc.focus = null;
    await type("4242424242424242");
    await click();
    await click();
    expect(await pictured()).toEqual(["none", "none", "picture"]);
  });

  it("says how big the screen was", async () => {
    await click(640, 400);
    expect((await finish()).screen).toEqual({ width: 1280, height: 800 });
  });
});

describe("ending", () => {
  it("forgets everything when the person leaves while typing", async () => {
    pc.delay = 1000;
    pc.focus = box("Password", { secret: true });
    await type("hunter2!x");
    rec.stop();
    await wait(30_000);
    expect((await rec.finish()).steps).toEqual([]);
    rec.input({ kind: "click", x: 1, y: 1 });
    expect((await rec.finish()).steps).toEqual([]);
  });

  it("can finish again, as when saving failed", async () => {
    pc.focus = box("Search");
    await type("red lamp");
    expect(await finish()).toEqual(await finish());
    await type(" green");
    expect((await typed()).map((s) => s.text)).toEqual(["red lamp", " green"]);
  });

  it("splits more than the server takes in one step", async () => {
    pc.focus = box("Notes");
    await type("a ".repeat(3000));
    await wait(1000);
    expect((await typed()).map((s) => s.text!.length)).toEqual([5000, 1000]);
  });
});

describe("pausing", () => {
  it("keeps nothing done while paused, and the time stands still", async () => {
    pc.focus = box("Search");
    await type("red");
    await wait(1000);
    rec.pause();
    await wait(60_000);
    pc.at = element("button", "Delete everything");
    await click();
    pc.focus = box("Note");
    await type("do not keep this");
    key("Tab");
    key("cmd+a");
    await wait(1000);
    expect(rec.state()).toMatchObject({ steps: 1, paused: true });
    rec.resume();
    expect(rec.state().paused).toBe(false);
    await wait(500);
    key("Enter");
    const out = await finish();
    expect(out.steps.map((s) => s.kind)).toEqual(["type", "key"]);
    expect(JSON.stringify(out)).not.toMatch(/do not keep|Delete everything/);
    // the minute it was paused isn't counted
    expect(out.steps[1].at - out.steps[0].at).toBeLessThan(3000);
  });

  it("takes no picture of a card typed in while paused", async () => {
    pc.at = element("textbox", "Card number");
    rec.pause();
    await click();
    pc.focus = box("Card number", { secret: true });
    await type("4242 4242 4242 4242");
    await wait(1000);
    rec.resume();
    pc.at = element("button", "Pay");
    await click();
    pc.at = element("button", "Next", { url: "https://shop.example/thanks" });
    await click();
    await wait(200);
    await click();
    const out = await finish();
    expect(out.steps.map((s) => (s.picture ? "picture" : "none"))).toEqual(["none", "none", "picture"]);
    expect(JSON.stringify(out)).not.toContain("4242");
  });

  it("starts a step of its own for a box begun while paused", async () => {
    rec.pause();
    pc.focus = box("Search");
    await type("skip me ");
    rec.resume();
    await type("keep me");
    await wait(1000);
    expect(await typed()).toMatchObject([{ text: "keep me" }]);
  });

  it("judges the whole of what was typed into a box, and keeps only what was typed while recording", async () => {
    pc.focus = box("Search");
    await type("red ");
    rec.pause();
    await type("hidden words ");
    rec.resume();
    await type("lamp");
    await wait(1000);
    expect(await typed()).toMatchObject([{ text: "red lamp" }]);
    expect(await all()).not.toContain("hidden words");
  });

  it("calls it private when the part kept before a pause looks like a password, whatever was typed after", async () => {
    pc.focus = null;
    await type("Xy7!kq9z");
    rec.pause();
    for (let i = 0; i < 8; i++) key("Backspace");
    await type("lamp");
    rec.resume();
    expect((await typed())[0]).toMatchObject({ secret: true });
    expect(await all()).not.toContain("Xy7");
  });
});

describe("undo", () => {
  it("takes back the last step, and the one before it", async () => {
    await click();
    key("Tab");
    key("Enter");
    expect(rec.state().steps).toBe(3);
    rec.undo();
    rec.undo();
    expect(rec.state().steps).toBe(1);
    expect(counts.at(-1)).toBe(1);
    expect((await finish()).steps.map((s) => s.kind)).toEqual(["click"]);
    rec.undo();
    rec.undo();
    expect(rec.state().steps).toBe(0);
  });

  it("takes back typing that's still going on, and what's typed next is a new step", async () => {
    pc.focus = box("Search");
    await type("red lamp");
    rec.undo();
    expect(rec.state().steps).toBe(0);
    await type("desk");
    await wait(1000);
    expect((await typed()).map((s) => s.text)).toEqual(["desk"]);
  });

  it("still takes no picture after the private box that was taken back", async () => {
    pc.at = element("textbox", "Card number");
    await click();
    pc.focus = box("Card number", { secret: true });
    await type("4242 4242 4242 4242");
    await wait(500);
    rec.undo();
    rec.undo();
    pc.at = element("button", "Pay");
    await click();
    expect((await finish()).steps.map((s) => (s.picture ? "picture" : "none"))).toEqual(["none"]);
  });

  it("gives the pictures it took back to the count", async () => {
    for (let i = 0; i < 45; i++) await click();
    for (let i = 0; i < 10; i++) rec.undo();
    await click();
    expect((await finish()).steps.filter((s) => s.picture)).toHaveLength(36);
  });
});

describe("marking what matters", () => {
  it("marks the last thing done, never a note or something said, and takes the mark off again", async () => {
    await click();
    rec.say("this is the report");
    expect(rec.note("always last month")).toBe(true);
    expect(rec.state()).toMatchObject({ markable: true, marked: false });
    rec.important();
    expect(rec.state().marked).toBe(true);
    expect((await finish()).steps.map((s) => !!s.important)).toEqual([true, false, false]);
    rec.important();
    expect(rec.state().marked).toBe(false);
    expect((await finish()).steps.some((s) => s.important)).toBe(false);
  });

  it("can't mark words alone", () => {
    rec.say("hello");
    rec.important();
    expect(rec.state()).toMatchObject({ steps: 1, markable: false, marked: false });
  });

  it("keeps the mark on typing that's long enough to be split", async () => {
    pc.focus = box("Notes");
    await type("a ".repeat(3000));
    rec.important();
    await wait(1000);
    expect((await typed()).map((s) => s.important)).toEqual([true, true]);
  });
});

describe("notes and words said", () => {
  it("adds a note after the last step", async () => {
    await click();
    expect(rec.note("  Use last month  ")).toBe(true);
    expect((await finish()).steps.map((s) => [s.kind, s.text])).toEqual([["click", undefined], ["note", "Use last month"]]);
  });

  it("doesn't add an empty note, or one that holds a key", async () => {
    expect(rec.note("   ")).toBe(false);
    expect(rec.note("password: swordfish")).toBe(false);
    expect(rec.note("sk-abcdefghij0123456789")).toBe(false);
    expect((await finish()).steps).toEqual([]);
  });

  it("keeps only that something was said when it holds a secret", async () => {
    rec.say("the card is 4242 4242 4242 4242");
    rec.say("then I press send");
    const out = await finish();
    expect(out.steps).toEqual([{ kind: "say", at: expect.any(Number), secret: true }, { kind: "say", at: expect.any(Number), text: "then I press send" }]);
  });

  it("hears nothing while paused", async () => {
    rec.pause();
    rec.say("not this");
    rec.resume();
    expect((await finish()).steps).toEqual([]);
  });
});

describe("the most it can hold", () => {
  it("stops at 500 steps until one is taken back", async () => {
    for (let i = 0; i < 499; i++) key("Tab");
    expect(rec.state().full).toBe(false);
    key("Tab");
    expect(rec.state()).toMatchObject({ steps: 500, full: true });
    key("Tab");
    await click();
    rec.say("too late");
    expect(rec.note("too late")).toBe(false);
    expect(rec.state().steps).toBe(500);
    rec.undo();
    expect(rec.state().full).toBe(false);
    key("Enter");
    expect(rec.state()).toMatchObject({ steps: 500, full: true });
  });

  it("lets the typing that filled it finish", async () => {
    for (let i = 0; i < 499; i++) key("Tab");
    pc.focus = box("Search");
    await type("red ");
    expect(rec.state().full).toBe(true);
    await type("lamp");
    await wait(1000);
    await click();
    const out = await finish();
    expect(out.steps).toHaveLength(500);
    expect(out.steps.at(-1)).toMatchObject({ kind: "type", text: "red lamp" });
  });

  it("still watches private boxes once it's full", async () => {
    for (let i = 0; i < 500; i++) key("Tab");
    pc.focus = box("Password", { secret: true });
    await type("hunter2!x");
    await wait(1000);
    rec.undo();
    pc.at = element("button", "Sign in");
    await click();
    const out = await finish();
    expect(out.steps.at(-1)!.picture).toBeUndefined();
    expect(JSON.stringify(out)).not.toContain("hunter2");
  });
});

describe("what the bar says", () => {
  it("never shows what's being typed before it's known to be fine", async () => {
    pc.delay = 3000;
    pc.focus = box("Password", { secret: true });
    await type("hunter2!x");
    expect(rec.state().last).toEqual({ step: { kind: "type", at: expect.any(Number) }, typing: true });
    expect(JSON.stringify(rec.state())).not.toContain("hunter2");
    await wait(10_000);
    // the box is still being typed in: it can't be known to be fine until it's left
    expect(rec.state().last).toMatchObject({ typing: false, step: { secret: true, element: { name: "Password" } } });
    expect(JSON.stringify(rec.state())).not.toContain("hunter2");
  });

  it("says typing until the box is left, then what went in and where", async () => {
    pc.focus = box("Search");
    await type("red lamp");
    await wait(2000);
    expect(rec.state().last!.typing).toBe(true);
    expect(JSON.stringify(rec.state())).not.toContain("red lamp");
    key("Tab");
    await wait(200);
    expect(rec.state().last).toMatchObject({ typing: false, step: { kind: "key", keys: "Tab" } });
    rec.undo();
    expect(rec.state().last).toMatchObject({ typing: false, step: { kind: "type", text: "red lamp", element: { name: "Search" } } });
  });

  it("names what was clicked once the computer says", async () => {
    pc.at = element("button", "Export CSV");
    let changes = 0;
    const own = teachRecorder(pc, undefined, () => changes++);
    own.press();
    own.input({ kind: "click", x: 10, y: 10 });
    expect(own.state().last!.step.element).toBeUndefined();
    await wait(200);
    expect(own.state().last!.step.element).toMatchObject({ name: "Export CSV" });
    expect(changes).toBeGreaterThan(1);
    own.stop();
  });
});

describe("scrolling", () => {
  it("is one step while it goes on the same way", async () => {
    const scroll = (direction: "up" | "down") => rec.input({ kind: "scroll", x: 10, y: 10, direction });
    for (let i = 0; i < 6; i++) scroll("down");
    scroll("up");
    scroll("up");
    await click();
    scroll("up");
    expect((await finish()).steps.map((s) => s.direction ?? s.kind)).toEqual(["down", "up", "click", "up"]);
  });
});
