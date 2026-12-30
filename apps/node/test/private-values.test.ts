import { describe, expect, it } from "vitest";
import { PrivateValues, type PrivateBox } from "../src/computers/private-values.ts";

/** What a browser tool's answer may say about private boxes: that they're there, and at most that something's in them. */
const page = (body: string, url = "https://till.example/") => `### Page\n- Page URL: ${url}\n- Page Title: Till\n### Snapshot\n\`\`\`yaml\n${body}\n\`\`\``;
const known = (boxes: PrivateBox[], sure = true) => {
  const p = new PrivateValues();
  p.learn(boxes, sure);
  return p;
};

describe("a snapshot", () => {
  const body = [
    '- generic [ref=e1]:', '  - text: Till PIN', '  - textbox "Till PIN" [ref=e4]: "4821"', '  - textbox "Your word" [ref=e5]: zebra-quartz',
    '  - textbox [ref=e6]: "hunter2: x"', '  - textbox "City" [ref=e9]: Lisbon', '  - textbox "Notes" [ref=e11]: call Sam about 4 things',
    '  - \'textbox "One-time code: SMS" [active] [ref=e13]\': "993311"', '  - searchbox "Search" [ref=e14]: shoes',
    '  - textbox "Card number" [ref=e16]:', "    - /placeholder: 0000 0000", '    - text: "4242424242424242"', '  - spinbutton "Quantity" [ref=e17]: "3"', '  - button "Pay 3 items" [ref=e18]',
  ].join("\n");
  it("shows private boxes without what's in them, and ordinary ones as they are", () => {
    const out = known([{ v: "4821", names: ["Till PIN"] }, { v: "zebra-quartz", names: ["Your word"] }, { v: "hunter2: x", names: [] }]).clean(page(body));
    for (const gone of ["4821", "zebra", "hunter2", "993311", "4242"]) expect(out).not.toContain(gone);
    expect(out).toContain('- textbox "Till PIN" [ref=e4]: (private, filled in)');
    expect(out).toContain('- textbox "Your word" [ref=e5]: (private, filled in)');
    expect(out).toContain("- textbox [ref=e6]: (private, filled in)");
    expect(out).toContain("- 'textbox \"One-time code: SMS\" [active] [ref=e13]': (private, filled in)");
    expect(out).toContain("    - /placeholder: 0000 0000\n    - text: (private, filled in)");
    for (const kept of ['"City" [ref=e9]: Lisbon', "call Sam about 4 things", '"Search" [ref=e14]: shoes', '"Quantity" [ref=e17]: "3"', "Pay 3 items"]) expect(out).toContain(kept);
  });
  it("goes by the name when the page's answer is a moment old: half a code is still a code", () => {
    const out = known([{ v: "4821", names: ["Your word"] }]).clean(page('- textbox "Your word" [ref=e5]: "48"\n- textbox "Passcode" [ref=e6]: "7"'));
    expect(out).toContain('"Your word" [ref=e5]: (private, filled in)');
    expect(out).toContain('"Passcode" [ref=e6]: (private, filled in)');
  });
  it("knows a box the tools name a little differently: by its letters and digits, not its stars, colons or spaces", () => {
    // what the look called it, and what the outline does
    for (const [looked, outline] of [["Code *", "Code"], ["Code *", "Code*"], ["Code", "Code*"]]) {
      const out = known([{ v: "482193", names: [looked] }]).clean(page(`- textbox "${outline}" [ref=e5]: "482193"`));
      expect(out, `${looked} / ${outline}`).toContain(`- textbox "${outline}" [ref=e5]: (private, filled in)`);
    }
    // a name that's only signs still tells its box from another
    expect(known([{ v: "482193", names: ["*"] }]).clean('- textbox "?" [ref=e6]: yes')).toContain(": yes");
  });
  it("knows a box whose label is only an icon by its hint, and by what's in it", () => {
    const p = known([{ v: "sunflower", names: ["\uf023", "Password"] }]);
    // half of it, typed since the page was asked: the hint tells
    for (const name of ["", ' "\uf023"', ' "lock"']) expect(p.clean(`- textbox${name} [ref=e5]:\n    - /placeholder: Password\n    - text: sunfl`), name).toBe(`- textbox${name} [ref=e5]:\n    - /placeholder: Password\n    - text: (private, filled in)`);
    // a search of the page may leave the hint out, and not every box has one
    expect(p.clean("- textbox [ref=e5]:\n    ...\n    - text: sunflower")).toBe("- textbox [ref=e5]:\n    ...\n    - text: (private, filled in)");
    expect(p.clean('- textbox "\uf023" [ref=e5]: sunflower')).toBe('- textbox "\uf023" [ref=e5]: (private, filled in)');
    // an ordinary one like it, and the next one's hint, change nothing
    for (const s of ["- textbox [ref=e5]:\n    - /placeholder: Email\n    - text: sam", "- textbox [ref=e5]: sam\n- textbox [ref=e6]:\n    - /placeholder: Password", "- textbox \"Flower\" [ref=e5]:\n    - /placeholder: Rose\n    - text: sunflower"]) expect(p.clean(s)).toBe(s);
  });
  it("says nothing of an empty box, and hides which option is chosen in a private one", () => {
    const out = known([{ v: "12", names: ["Expiry month"] }]).clean(page('- textbox "PIN" [ref=e4]\n- combobox "Expiry month" [ref=e5]:\n  - option "11"\n  - option "12" [selected]\n- combobox "Size" [ref=e6]:\n  - option "12" [selected]'));
    expect(out).toContain('- textbox "PIN" [ref=e4]\n');
    expect(out).toContain('  - option "11"\n  - option "12"\n- combobox "Size" [ref=e6]:\n  - option "12" [selected]');
  });
  it("holds back every line inside a private rich text box, or one that couldn't be checked", () => {
    const box = (name: string) => `- textbox "${name}" [ref=e5]:\n    - paragraph [ref=e6]: ripple candle\n    - list [ref=e7]:\n      - listitem [ref=e8]:\n        - link "orbit fence" [ref=e9]:\n          - /url: https://x.example/orbit\n    - strong: velvet\n- paragraph [ref=e10]: after it`;
    const out = known([]).clean(box("Recovery phrase"));
    expect(out).not.toMatch(/ripple|orbit|velvet/);
    expect(out).toContain("- paragraph [ref=e6]: (private, filled in)\n    - list [ref=e7]:\n      - listitem [ref=e8]:\n        - link [ref=e9]: (private, filled in)");
    expect(out).toContain("- paragraph [ref=e10]: after it");
    expect(known([], false).clean(box("Message"))).not.toMatch(/ripple|orbit|velvet/);
    expect(known([]).clean(box("Message"))).toBe(box("Message"));
    // and each of its lines is known by itself, wherever else it's shown
    expect(known([{ v: "ripple candle 77\n\norbit fence 31", names: ["Notes"] }]).clean("ripple candle 77 / orbit fence 31")).toBe("(private) / (private)");
  });
  it("leaves out what every text box holds when that page couldn't be asked, and only then", () => {
    const text = page('- textbox "City" [ref=e9]: Lisbon\n- textbox "Empty" [ref=e10]\n- heading "Lisbon" [level=1]');
    const out = known([], false).clean(text);
    expect(out).toContain('"City" [ref=e9]: (not shown: this page couldn\'t be checked for private boxes)');
    expect(out).toContain('- textbox "Empty" [ref=e10]\n- heading "Lisbon" [level=1]');
    expect(known([]).clean(text)).toContain('"City" [ref=e9]: Lisbon');
    // nor is anything taken for checked before anyone looked
    expect(new PrivateValues().clean(text)).not.toContain("[ref=e9]: Lisbon");
  });
});

describe("any other answer", () => {
  const p = known([{ v: "4821", names: ["PIN"] }, { v: "zq-48210", names: ["Code"] }, { v: `it's "a b" & c`, names: ["Password"] }, { v: "4242 4242 4242 4242", names: ["Card"] }, { v: "737", names: ["CVC"] }, { v: "7", names: ["Digit"] }]);
  it("doesn't repeat what a private box holds, however it's written", () => {
    const seen = [
      '### Result\n[\n  "4821",\n  "it\'s \\"a b\\" & c"\n]', "await page.locator('#pw').fill('it\\'s \"a b\" & c');", "[LOG] pin is 4821 @ https://till.example/:3", "[LOG] sent zq-48210 to https://till.example/zq-48210/done",
      "3. [POST] https://till.example/api?x=it%27s%20%22a%20b%22%20%26%20c => [200]", "x=it%27s+%22a+b%22+%26+c", "<p>it's &quot;a b&quot; &amp; c</p>", "card 4242424242424242", "card 4242-4242-4242-4242", "cvc 737.", "cvc: 737", "body was '4821'", '{\\"a\\":\\"4821\\"}',
    ];
    for (const s of seen) expect(p.clean(s), s).not.toMatch(/4821|a b|a%20b|a\+b|4242|737/);
  });
  it("leaves ordinary words alone, short values above all", () => {
    for (const s of ["Order 148213 shipped", "7 items, 17 left", "Room 7375", "The 4820 model"]) expect(p.clean(s)).toBe(s);
  });
  it("never touches the tool's own marks, a price, a link or a sentence for a short code or a plain word", () => {
    const q = known([{ v: "123", names: ["CVC"] }, { v: "admin", names: ["Password"] }, { v: "New York", names: ["First city"] }]);
    for (const s of [
      '- button "Pay now" [ref=e123]', '- heading "123 items for $123" [level=1]', "- Page URL: http://localhost:3000/admin/users", '- link "admin" [ref=e4]:\n    - /url: /admin',
      '- textbox "Username" [ref=e5]: admin', '- textbox "Quantity" [ref=e6]: "123"', "3. [GET] http://localhost:3000/admin/123 => [200] OK", "Signed in as admin, room 123, New York", '{"admin":true,"page":"/admin"}', "await page.goto('http://localhost:3000/admin');",
    ]) expect(q.clean(s), s).toBe(s);
    expect(q.clean('- textbox "CVC" [ref=e123]: "123"\n- textbox "Password" [ref=e7]: admin')).toBe('- textbox "CVC" [ref=e123]: (private, filled in)\n- textbox "Password" [ref=e7]: (private, filled in)');
    expect(q.clean("await page.locator('#pw').fill('admin');")).toBe("await page.locator('#pw').fill('(private)');");
    expect(q.clean('[\n  "123",\n  "New York"\n]')).toBe('[\n  "(private)",\n  "(private)"\n]');
    expect(q.clean("password: admin and the password is admin")).toBe("password: (private) and the password is (private)");
    // one that's nobody's ordinary word goes everywhere but the marks
    const rare = known([{ v: "e12345678", names: ["Key"] }]);
    expect(rare.clean('- link "e12345678" [ref=e12345678]:\n    - /url: /k/e12345678')).toBe('- link "(private)" [ref=e12345678]:\n    - /url: /k/(private)');
  });
  it("takes a long run of letters and hyphens for a password, not a word: in an address and in a log", () => {
    const q = known([{ v: "correct-horse-battery-staple", names: ["Password"] }, { v: "abcdqrstwxyzmnop", names: ["App password"] }]);
    for (const v of ["correct-horse-battery-staple", "abcdqrstwxyzmnop"]) {
      expect(q.clean(`- Page URL: https://till.example/done?ref=${v}`)).toBe("- Page URL: https://till.example/done?ref=(private)");
      expect(q.clean(`[LOG] signing in as sam with ${v}`)).toBe("[LOG] signing in as sam with (private)");
    }
  });
  it("finds a short one with a quote or a backslash in it, however it's written between quotes or after its name", () => {
    const q = known([{ v: 'p"4$x!z', names: ["Password"] }, { v: "a\\b4", names: ["PIN"] }, { v: "o'brien-kay", names: ["Answer"] }, { v: "xy7\\", names: ["Key"] }]);
    // as the tools answer in JSON
    for (const v of ['p"4$x!z', "a\\b4"]) expect(q.clean(`### Result\n[\n  ${JSON.stringify(v)}\n]`), v).toBe('### Result\n[\n  "(private)"\n]');
    // as they write it in their own line of code
    expect(q.clean("await page.locator('#pw').fill('o\\'brien-kay');")).toBe("await page.locator('#pw').fill('(private)');");
    for (const v of ['p"4$x!z', "a\\b4", "xy7\\"]) expect(q.clean(JSON.stringify(`password: ${v}`)), v).toBe('"password: (private)"');
  });
  it("copes with a very long string, and with a value cut in the middle of a character", () => {
    const long = `{"img":"data:image/png;base64,${"iVBORw0KGgo".repeat(1_500_000)}","pin":"4821"}`;
    expect(p.clean(long).slice(-20)).toBe('Kgo","pin":"(private)"}'.slice(-20));
    expect(p.clean(JSON.stringify({ body: long })).slice(-30)).toContain('\\"pin\\":\\"(private)\\"');
    expect(known([{ v: `some long words 42${"\ud83d\ude00".slice(0, 1)}`, names: ["Key"] }]).clean("fine")).toBe("fine");
  });
  it("goes by names in addresses, forms and JSON, also for what was sent before anyone looked", () => {
    const q = known([]);
    expect(q.clean("[POST] https://x.example/in?user=sam&pin=9913#a => [200]")).toBe("[POST] https://x.example/in?user=sam&pin=(private)#a => [200]");
    expect(q.clean("user=sam&password=open%20sesame")).toBe("user=sam&password=(private)");
    expect(q.clean('{"user":"sam","password":"open \\"sesame\\"","otp": 991331,"maxTokens":4096}')).toBe('{"user":"sam","password":"(private)","otp": "(private)","maxTokens":4096}');
    expect(q.clean('"body": "{\\"card_number\\":\\"4000123412341234\\",\\"city\\":\\"Lisbon\\"}"')).toBe('"body": "{\\"card_number\\":\\"(private)\\",\\"city\\":\\"Lisbon\\"}"');
    for (const s of ["[GET] https://x.example/?q=shoes&page=2", 'type="password" autocomplete="one-time-code"', "const pinned = 3"]) expect(q.clean(s)).toBe(s);
  });
  it("cleans every string of a message, but not pictures", () => {
    const m = { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "pin 4821" }, { type: "image", data: "4821AAAA", mimeType: "image/png" }], structuredContent: { a: ["zq-48210"] } } };
    const out = p.message(m);
    expect(out.result.content[0]).toEqual({ type: "text", text: "pin (private)" });
    expect(out.result.content[1]).toEqual(m.result.content[1]);
    expect(out.result.structuredContent).toEqual({ a: ["(private)"] });
    expect(p.message({ jsonrpc: "2.0", id: 2, error: { code: -1, message: "zq-48210 is wrong" } }).error.message).toBe("(private) is wrong");
  });
  it("keeps a card's year, or a choice from a list, to its box: elsewhere they're ordinary words", () => {
    const q = known([{ v: "2027", names: ["Year"], common: true }]);
    expect(q.clean('- textbox "Year" [ref=e1]: "2027"\n- heading "Fair 2027" [level=1]')).toBe('- textbox "Year" [ref=e1]: (private, filled in)\n- heading "Fair 2027" [level=1]');
  });
  it("forgets the half of a word it saw while someone was typing, and takes the longest first", () => {
    const q = known([{ v: "hunt", names: ["Password"] }]);
    q.learn([{ v: "hunter two", names: ["Password"] }], true);
    expect(q.clean("a hunt for 'hunter two'")).toBe("a hunt for '(private)'");
    const both = known([{ v: "open sesame 1", names: ["A"] }, { v: "open sesame 1 street", names: ["B"] }]);
    expect(both.clean("open sesame 1 street")).toBe("(private)");
  });
  it("goes by the names on the page now, not on one left long ago", () => {
    const q = known([{ v: "zebra", names: ["Answer"] }]);
    q.learn([], true);
    expect(q.clean('- textbox "Answer" [ref=e1]: yes')).toContain("(private, filled in)");
    q.learn([], true);
    expect(q.clean('- textbox "Answer" [ref=e1]: yes')).toContain(": yes");
  });
  it("remembers what was in a box after the page has moved on, and keeps no endless list", () => {
    const q = known([{ v: "zq-99130", names: ["PIN"] }]);
    q.learn([], true);
    expect(q.clean("sent zq-99130")).toBe("sent (private)");
    for (let i = 0; i < 2000; i++) q.learn([{ v: `value-${i}`, names: [] }], true);
    expect(q.size).toBeLessThanOrEqual(500);
    expect(q.clean("value-1999")).toBe("(private)");
  });
});
