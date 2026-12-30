import { describe, expect, it } from "vitest";
import { TaskPlan, TaughtStep, unknownInputs } from "@bubble-ai/core";
import {
  EditRefused,
  addInput,
  addStep,
  commonOtherwise,
  joined,
  keyFor,
  leaveOut,
  makeValue,
  moveStep,
  pieces,
  putBack,
  putValue,
  readable,
  removeInput,
  rename,
  replaceStep,
  setCondition,
  setFinal,
  setList,
  setOtherwise,
  setOtherwiseAll,
  setSay,
  setText,
  unknownNames,
  updateInput,
  usesInput,
} from "./planEdit.ts";
import { sales } from "./testTask.ts";

/** Everything an edit makes is still a plan core takes, unchanged. */
const whole = (plan: TaskPlan) => {
  expect(TaskPlan.parse(plan)).toStrictEqual(plan);
  return plan;
};
const refusal = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(EditRefused);
    return (e as Error).message;
  }
  throw new Error("it wasn't refused");
};
const step = (plan: TaskPlan, id: string) => plan.steps.find((s) => s.id === id)!;

describe("sentences and pills", () => {
  const odd = [
    "Choose {{month}}",
    "{{month}}{{location}}",
    "{{ month }} then {{Month}}",
    "Type {{}} or {{ }} and }} {{ by itself",
    "Emoji 🧾 before {{month}} 👩‍🍳 after",
    "שלום {{location}} مرحبا",
    "{{{month}}}",
    "a {{unknown_thing}} here",
    "",
    "no pills at all",
  ];
  it.each(odd)("goes to pieces and back without a letter changed: %j", (text) => {
    expect(joined(pieces(text, sales().inputs))).toBe(text);
  });
  it("knows which blanks something fills", () => {
    expect(pieces("Choose {{month}} or {{week}}", sales().inputs)).toEqual([{ words: "Choose " }, { key: "month", raw: "{{month}}", known: true }, { words: " or " }, { key: "week", raw: "{{week}}", known: false }]);
    // an empty one names nothing: it's only what they typed
    expect(pieces("a {{}} b", sales().inputs)).toEqual([{ words: "a {{}} b" }]);
  });
  it("reads with the usual value, else the name, and names an unfilled one", () => {
    const plan = updateInput(sales(), "location", { usual: "" });
    expect(readable("Choose {{month}} at {{location}} for {{week_end}}", plan.inputs)).toBe("Choose last month at Location for (Week end)");
  });
});

describe("steps", () => {
  it("changes a sentence, one line, and nothing when it's the same", () => {
    const plan = sales();
    const next = whole(setSay(plan, "p4", "  Click\nExport  CSV "));
    expect(step(next, "p4").say).toBe("Click Export CSV");
    expect(setSay(next, "p4", "Click Export CSV")).toBe(next);
    expect(setSay(plan, "nope", "x")).toBe(plan);
    expect(plan.steps[3].say).toBe("Click Export CSV in Monthly sales");
  });
  it("says why a sentence can't be empty or too long", () => {
    expect(refusal(() => setSay(sales(), "p1", "   "))).toBe("A step needs words. Leave it out instead.");
    expect(refusal(() => setSay(sales(), "p1", "x".repeat(1001)))).toBe("A step can be up to 1,000 characters.");
    whole(setSay(sales(), "p1", "x".repeat(1000)));
  });
  it("renames, keeping the old name when emptied", () => {
    expect(whole(rename(sales(), "  Monthly sales ")).name).toBe("Monthly sales");
    const plan = sales();
    expect(rename(plan, "  ")).toBe(plan);
    expect(refusal(() => rename(plan, "n".repeat(81)))).toBe("A name can be up to 80 characters.");
  });
  it("sets and takes off only if, the check, asking first and what to do when it fails", () => {
    let plan = whole(setCondition(sales(), "p4", "when", " there are sales "));
    expect(step(plan, "p4").when).toBe("there are sales");
    plan = whole(setCondition(plan, "p4", "when", ""));
    expect("when" in step(plan, "p4")).toBe(false);
    expect(refusal(() => setCondition(plan, "p4", "check", "c".repeat(301)))).toBe("How to tell it worked can be up to 300 characters.");
    plan = whole(setFinal(plan, "p4", true));
    expect(step(plan, "p4").final).toBe(true);
    expect(setFinal(plan, "p4", true)).toBe(plan);
    plan = whole(setFinal(plan, "p4", false));
    expect("final" in step(plan, "p4")).toBe(false);
    plan = whole(setOtherwise(plan, "p4", "stop"));
    expect(step(plan, "p4").otherwise).toBe("stop");
    // the card for all of them leaves a step that stops alone
    const all = whole(setOtherwiseAll(plan, "again"));
    expect(all.steps.map((s) => s.otherwise)).toEqual(["again", "again", "again", "stop", "again", "again", "again"]);
    expect(commonOtherwise(all)).toBe("again");
    expect(setOtherwiseAll(all, "again")).toBe(all);
    expect(commonOtherwise(sales())).toBe("ask");
  });
  it("moves steps and says nothing changed when it didn't", () => {
    const plan = sales();
    expect(whole(moveStep(plan, "p6", 0)).steps.map((s) => s.id)).toEqual(["p6", "p1", "p2", "p3", "p4", "p5", "p7"]);
    expect(moveStep(plan, "p1", 99).steps.map((s) => s.id).at(-1)).toBe("p1");
    expect(moveStep(plan, "p1", -3)).toBe(plan);
  });
  it("leaves one out and puts it back where it was", () => {
    const plan = sales();
    const out = leaveOut(plan, "p3");
    expect(out.index).toBe(2);
    expect(whole(out.plan).steps.map((s) => s.id)).toEqual(["p1", "p2", "p4", "p5", "p6", "p7"]);
    expect(whole(putBack(out.plan, out.step, out.index))).toStrictEqual(plan);
    // put back where another took its id: it gets a new one
    const taken = putBack(plan, out.step, 0);
    expect(new Set(taken.steps.map((s) => s.id)).size).toBe(8);
    expect(refusal(() => leaveOut({ ...plan, steps: plan.steps.slice(0, 1) }, "p1"))).toBe("A task needs at least one step.");
  });
  it("adds a step below with a new id, up to a hundred", () => {
    const { plan, id } = addStep(sales(), "p2", "Wait for the page");
    expect(id).toBe("p8");
    expect(whole(plan).steps[2]).toEqual({ id: "p8", say: "Wait for the page", otherwise: "ask", from: [] });
    expect(addStep(sales(), null, "First").plan.steps[0].say).toBe("First");
    let full = plan;
    while (full.steps.length < 100) full = addStep(full, "p1", "x").plan;
    whole(full);
    expect(refusal(() => addStep(full, "p1", "one more"))).toBe("A task can have up to 100 steps.");
  });
});

describe("what goes with a step's words", () => {
  it("lets the old faster way go when the words change, so it can't do what they no longer say", () => {
    const sam = { ...sales(), steps: [{ ...sales().steps[0], id: "p1", say: "Email the report to Sam", instead: "Use Gmail to send it to Sam" }] };
    const now = whole(setSay(sam, "p1", "Email the report to Priya"));
    expect(now.steps[0].say).toBe("Email the report to Priya");
    expect(now.steps[0]).not.toHaveProperty("instead");
    expect(JSON.stringify(now.steps)).not.toContain("Sam");
    // the same words again change nothing
    expect(setSay(sam, "p1", " Email the report to  Sam ")).toBe(sam);
  });
  it("keeps what a step was done to only while its words still name it", () => {
    const on = { app: "Mail", window: "Contacts", role: "link", name: "Sam" };
    const click = (say: string, from: string[] = []) => ({ ...sales(), steps: [{ ...sales().steps[0], id: "p1", say, on, from }] });
    expect(whole(setSay(click("Click Sam in Contacts"), "p1", "Click Priya in Contacts")).steps[0].on).toEqual({ app: "Mail", window: "Contacts" });
    expect(setSay(click("Click Sam in Contacts"), "p1", "Click Sam at the top").steps[0].on).toEqual(on);
    // the page never showed the name, so nobody would know the agent still goes by the old one
    expect(setSay(click("Pick who it's for"), "p1", "Pick Priya").steps[0].on).toEqual({ app: "Mail", window: "Contacts" });
    // nothing left to say about the place: still there and empty, or the server would fill the name in again
    const bare = { ...click("Pick who it's for"), steps: [{ ...click("Pick who it's for").steps[0], on: { role: "option", name: "Sam Lee" } }] };
    expect(whole(setSay(bare, "p1", "Pick Priya")).steps[0].on).toEqual({});
  });
  it("changes and empties the faster way, and the rest of what the agent goes by", () => {
    let plan = whole(setCondition(sales(), "p4", "instead", "Use the till's own report"));
    expect(plan.steps[3].instead).toBe("Use the till's own report");
    expect(setCondition(plan, "p4", "instead", " ").steps[3]).not.toHaveProperty("instead");
    plan = whole(setText(plan, "result", "Post  the total in #sales"));
    expect(plan.result).toBe("Post the total in #sales");
    expect(setText(plan, "result", "").result).toBe("");
    expect(whole(setList(plan, "says", ["do the sales", "", " monthly  sales "])).says).toEqual(["do the sales", "monthly sales"]);
    expect(setList(plan, "logins", plan.logins)).toBe(plan);
    expect(refusal(() => setList(plan, "says", Array.from({ length: 13 }, (_, i) => `way ${i}`)))).toBe("Up to 12 ways to ask for it.");
    expect(refusal(() => setText(plan, "result", "x".repeat(501)))).toMatch(/up to 500 characters/);
  });
});

describe("record again", () => {
  const shown = [
    TaughtStep.parse({ id: "r1", at: 1, kind: "click", on: { app: "Safari", role: "button", name: "Reports" } }),
    TaughtStep.parse({ id: "r2", at: 2, kind: "key", keys: "cmd+s" }),
    TaughtStep.parse({ id: "r3", at: 3, kind: "scroll", direction: "up", left: true }),
  ];
  it("puts the steps just shown where the old one was, the old conditions on the last", () => {
    let plan = setCondition(sales(), "p6", "when", "there are totals");
    plan = setCondition(plan, "p6", "check", "the row is filled");
    plan = setOtherwise(plan, "p6", "again");
    const next = whole(replaceStep(plan, "p6", shown));
    expect(next.steps.map((s) => s.say)).toEqual(["Open Monthly sales in Safari", "Choose {{month}}", "Choose {{location}}", "Click Export CSV in Monthly sales", "Open Sales 2026 in Numbers", "Click Reports", "Press ⌘S", "Save Sales 2026"]);
    const [first, last] = next.steps.slice(5, 7);
    expect(first).toEqual({ id: "p8", say: "Click Reports", on: { app: "Safari", role: "button", name: "Reports" }, otherwise: "ask", from: [] });
    expect(last).toEqual({ id: "p6", say: "Press ⌘S", when: "there are totals", check: "the row is filled", final: true, otherwise: "again", from: [] });
    // an agent's computer says its keys its own way
    expect(replaceStep(plan, "p6", shown, false).steps[6].say).toBe("Press Win+S");
  });
  it("takes what they said meanwhile as words, not as steps, unless it's all there was", () => {
    const said = TaughtStep.parse({ id: "r4", at: 4, kind: "say", text: "Always the last one" });
    const secret = TaughtStep.parse({ id: "r5", at: 5, kind: "note", secret: true });
    expect(replaceStep(sales(), "p6", [said, shown[0], secret]).steps.map((s) => s.say).slice(5)).toEqual(["Click Reports", "Save Sales 2026"]);
    expect(replaceStep(sales(), "p6", [said, secret]).steps[5].say).toBe("“Always the last one”");
  });
  it("changes nothing when nothing is left in what was shown, or the step is gone", () => {
    const plan = sales();
    expect(replaceStep(plan, "p6", [shown[2]])).toBe(plan);
    expect(replaceStep(plan, "p6", [])).toBe(plan);
    expect(replaceStep(plan, "zz", shown)).toBe(plan);
  });
  it("is refused when it wouldn't fit", () => {
    let full = sales();
    while (full.steps.length < 100) full = addStep(full, "p1", "x").plan;
    expect(refusal(() => replaceStep(full, "p1", shown.slice(0, 2)))).toBe("A task can have up to 100 steps.");
    expect(replaceStep(full, "p1", shown.slice(0, 1)).steps).toHaveLength(100);
  });
});

describe("changes each time", () => {
  it("makes a key from a name, one nothing else has, that core takes", () => {
    expect(keyFor("Month", [])).toBe("month");
    expect(keyFor("Café number #2", [])).toBe("cafe_number_2");
    expect(keyFor("2nd shift", [])).toBe("value_2nd_shift");
    expect(keyFor("مرحبا", [])).toBe("value");
    expect(keyFor("Month", ["month", "month_2"])).toBe("month_3");
    for (const label of ["x".repeat(60), "a_______________________________________________b", "   "]) expect(keyFor(label, [])).toMatch(/^[a-z][a-z0-9_]{0,39}$/);
  });
  it("adds, changes and keeps one within its limits", () => {
    const { plan, key } = addInput(sales(), { label: " Till number ", kind: "number", usual: "3", example: "3" });
    expect(key).toBe("till_number");
    expect(whole(plan).inputs[2]).toEqual({ key: "till_number", label: "Till number", kind: "number", usual: "3", example: "3" });
    const next = whole(updateInput(plan, key, { label: "Register", usual: "" }));
    expect(next.inputs[2]).toEqual({ key: "till_number", label: "Register", kind: "number", example: "3" });
    // an emptied name keeps the old one; the key never changes under its steps
    expect(updateInput(next, key, { label: "  " })).toBe(next);
    expect(refusal(() => updateInput(next, key, { label: "l".repeat(61) }))).toBe("A name can be up to 60 characters.");
    expect(refusal(() => addInput(next, { label: "" }))).toBe("Give it a name.");
    let many = sales();
    for (let n = many.inputs.length; n < 20; n++) many = addInput(many, { label: `Thing ${n}` }).plan;
    expect(refusal(() => addInput(many, { label: "One more" }))).toBe("Up to 20 things can change each time.");
  });
  it("only takes one of the choices as a choice's usual value", () => {
    const plan = addInput(sales(), { label: "Size", kind: "choice", choices: ["Small", "Large"], usual: "Small" }).plan;
    whole(plan);
    expect(refusal(() => updateInput(plan, "size", { usual: "Medium" }))).toBe("Size has to be one of Small, Large.");
    expect(updateInput(plan, "size", { usual: "Large" }).inputs[2].usual).toBe("Large");
  });
  it("writes the usual value in where a removed one was used", () => {
    const plan = setCondition(sales(), "p7", "check", "the {{month}} total matches the page");
    expect(usesInput(plan, "month")).toBe(true);
    const next = whole(removeInput(plan, "month"));
    expect(next.inputs.map((i) => i.key)).toEqual(["location"]);
    expect(next.steps[1].say).toBe("Choose last month");
    expect(next.steps[5].say).toBe("Put the totals in the last month row");
    expect(next.steps[6].check).toBe("the last month total matches the page");
    expect(unknownInputs(next)).toEqual([]);
    // no usual value: what it was when shown, else its name
    expect(removeInput(updateInput(sales(), "month", { usual: "" }), "month").steps[1].say).toBe("Choose November");
    expect(removeInput(updateInput(sales(), "month", { usual: "", example: "" }), "month").steps[1].say).toBe("Choose Month");
    // braces in a value can't make a new blank
    const odd = removeInput(updateInput(sales(), "month", { usual: "{{week}}" }), "month");
    expect(unknownInputs(odd)).toEqual([]);
    expect(odd.steps[1].say).toBe("Choose { {week} }");
  });
  it("says which step a removed value doesn't fit in", () => {
    let plan = setSay(sales(), "p2", `${"x".repeat(980)} {{month}}`);
    plan = updateInput(plan, "month", { usual: "y".repeat(100) });
    expect(refusal(() => removeInput(plan, "month"))).toBe("Month doesn't fit in step 2. Make that shorter first.");
  });
  it("puts one into a sentence with its own space", () => {
    expect(putValue("Choose", 6, "month")).toBe("Choose {{month}}");
    expect(putValue("Choose the row", 11, "month")).toBe("Choose the {{month}} row");
    expect(putValue("Save.", 4, "month")).toBe("Save {{month}}.");
  });
  it("turns selected words into something that changes, named by what they are", () => {
    const month = makeValue(sales(), "p5", "Open Sales 2026 in Numbers", 5, 15);
    expect(month.plan.steps[4].say).toBe(`Open {{${month.key}}} in Numbers`);
    expect(month.plan.inputs.at(-1)).toEqual({ key: "item", label: "Item", kind: "text", usual: "Sales 2026", example: "Sales 2026" });
    const date = makeValue(sales(), "p4", "Click yesterday in Monthly sales", 6, 16);
    expect(date.plan.inputs.at(-1)).toMatchObject({ label: "Date", kind: "date", usual: "yesterday" });
    expect(date.plan.steps[3].say).toBe("Click {{date}} in Monthly sales");
    const name = setSay(sales(), "p4", "Pick Cedar Street");
    const at = makeValue({ ...name, steps: name.steps.map((s) => (s.id === "p4" ? { ...s, on: { role: "popup button", name: "Store" } } : s)) }, "p4", "Pick Cedar Street", 5, 17);
    expect(at.plan.inputs.at(-1)).toMatchObject({ label: "Store", kind: "text", usual: "Cedar Street" });
    whole(at.plan);
  });
  it("reuses one the words already are, and tells two of a kind apart", () => {
    const same = makeValue(sales(), "p4", "Click last month", 6, 16);
    expect(same.key).toBe("month");
    expect(same.plan.inputs).toHaveLength(2);
    const two = makeValue(sales(), "p4", "Type March in it", 5, 10);
    expect(two.plan.inputs.at(-1)).toMatchObject({ label: "Month 2", usual: "March" });
  });
  it("wants words, not a pill or nothing", () => {
    expect(refusal(() => makeValue(sales(), "p2", "Choose {{month}}", 3, 12))).toBe("Select some words first.");
    expect(refusal(() => makeValue(sales(), "p2", "Choose it", 6, 7))).toBe("Select some words first.");
  });
  it("names the blanks nothing fills", () => {
    const plan = setSay(sales(), "p3", "Choose {{location}} in {{the_week}}");
    expect(unknownNames(plan)).toEqual(["The week"]);
    expect(unknownNames(sales())).toEqual([]);
  });
});
