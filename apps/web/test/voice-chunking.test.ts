import { describe, expect, it } from "vitest";
import { LONG_PIECE_CHARS, MIN_CLAUSE_CHARS, plainWords, speechPieces, spokenSentences } from "../src/voice/text.ts";
import { speechChunks } from "../src/voice/providers.ts";

const done = (t: string) => speechPieces(t, true).pieces;
const live = (t: string) => speechPieces(t, false);

/** Letters and digits only, no spaces: comparable across scripts that don't use spaces. */
const squash = (s: string) => plainWords(s).join("");

describe("constants", () => {
  it("are the documented thresholds", () => {
    expect(MIN_CLAUSE_CHARS).toBe(20);
    expect(LONG_PIECE_CHARS).toBe(160);
  });
});

describe("titles and abbreviations never end a sentence", () => {
  it.each([
    ["Dr. Smith arrived early. He sat down."],
    ["Mr. Jones and Mrs. Lee met Ms. Park today. Fine."],
    ["Prof. Xu and Rev. Ann are here now. Fine."],
    ["Use a tool, e.g. the hammer, for it. Then go."],
    ["Use a tool, i.e. the hammer, for it. Then go."],
    ["It was Smith vs. Jones in court today. Wow."],
  ])("%s", (text) => {
    const pieces = done(text);
    expect(pieces).toHaveLength(2);
    expect(pieces.join(" ")).toBe(text);
    expect(pieces[0]).toMatch(/\.$/);
    expect(pieces[1]).toMatch(/\.$/);
    // the title's own stop is inside the first piece
    expect(pieces[0]).toMatch(/\b(?:Dr|Mr|Mrs|Ms|Prof|Rev|e\.g|i\.e|vs)\./);
  });
  it("splits exactly after the sentence that follows the title", () => {
    expect(done("Dr. Smith arrived. He sat.")).toEqual(["Dr. Smith arrived.", "He sat."]);
    expect(done("See e.g. the docs. Then go.")).toEqual(["See e.g. the docs.", "Then go."]);
  });
  it("etc. ends only when a capital or digit follows", () => {
    expect(done("We sell widgets, gadgets, etc. Then we left.")).toEqual(["We sell widgets, gadgets, etc.", "Then we left."]);
    expect(done("We sell widgets, etc. and more. Done now.")).toEqual(["We sell widgets, etc. and more.", "Done now."]);
    expect(done("We sell widgets, etc. 5 more arrived.")).toEqual(["We sell widgets, etc.", "5 more arrived."]);
  });
  it("company suffixes end only before a capital", () => {
    expect(done("Call Acme Inc. makes the parts. Fine.")).toEqual(["Call Acme Inc. makes the parts.", "Fine."]);
    expect(done("We work for Acme Inc. Then we left.")).toEqual(["We work for Acme Inc.", "Then we left."]);
  });
  it("dotted acronyms (U.S.) end only before a capital or digit", () => {
    expect(done("He moved to the U.S. Then he left.")).toEqual(["He moved to the U.S.", "Then he left."]);
    expect(done("He lives in the U.S. economy is big. Next one.")).toEqual(["He lives in the U.S. economy is big.", "Next one."]);
  });
  it("p.m. both ways", () => {
    expect(done("Meet at 5 p.m. Tomorrow works. Ok.")).toEqual(["Meet at 5 p.m.", "Tomorrow works.", "Ok."]);
    expect(done("Meet at 5 p.m. tomorrow works. Ok then.")).toEqual(["Meet at 5 p.m. tomorrow works.", "Ok then."]);
  });
  it("a single-letter initial never ends a sentence", () => {
    expect(done("Ask J. Smith about it. Then go.")).toEqual(["Ask J. Smith about it.", "Then go."]);
    expect(done("Ask J. R. R. Tolkien about it. Then go.")).toEqual(["Ask J. R. R. Tolkien about it.", "Then go."]);
  });
  it("is case-insensitive for titles", () => {
    expect(done("DR. SMITH is here today. Yes.")).toEqual(["DR. SMITH is here today.", "Yes."]);
  });
});

describe("full stops that are not sentence ends", () => {
  it("decimals, prices and versions", () => {
    expect(done("Pi is 3.14 and it costs $3.50 today. Version 2.5.1 shipped. Yes.")).toEqual(["Pi is 3.14 and it costs $3.50 today.", "Version 2.5.1 shipped.", "Yes."]);
  });
  it("filenames", () => {
    expect(done("Open main.ts and package.json now. Go.")).toEqual(["Open main.ts and package.json now.", "Go."]);
  });
  it("urls", () => {
    expect(done("Visit https://example.com/a.b?c=d for more. Thanks.")).toEqual(["Visit https://example.com/a.b?c=d for more.", "Thanks."]);
    expect(done("Try https://example.com/a;b:c now. Thanks.")).toEqual(["Try https://example.com/a;b:c now.", "Thanks."]);
  });
  it("times", () => {
    expect(done("Meet at 10:30 sharp today. Bye.")).toEqual(["Meet at 10:30 sharp today.", "Bye."]);
  });
  it("ellipses end where the dots end, and the next word starts a new piece", () => {
    expect(done("Wait... what happened here? Nothing.")).toEqual(["Wait...", "what happened here?", "Nothing."]);
    expect(done("Hmm… let me think about it. Okay.")).toEqual(["Hmm…", "let me think about it.", "Okay."]);
  });
  it("a trailing full stop is kept with its sentence", () => {
    expect(done("One thing.")).toEqual(["One thing."]);
  });
});

describe("closers and runs of marks stay with the sentence", () => {
  it("?! stays together", () => {
    expect(done("Really?! That is wild. OK.")).toEqual(["Really?!", "That is wild.", "OK."]);
    expect(done("What?!? No way. Sure.")).toEqual(["What?!?", "No way.", "Sure."]);
  });
  it("closing quotes and brackets", () => {
    expect(done('He said "go now." Then left. Fine.')).toEqual(['He said "go now."', "Then left.", "Fine."]);
    expect(done("(See below.) Then more text. Fine.")).toEqual(["(See below.)", "Then more text.", "Fine."]);
    expect(done("She asked “why?” and left. Fine.")).toEqual(["She asked “why?”", "and left.", "Fine."]);
  });
  it("a closer at the very end is part of the final piece", () => {
    expect(done('He said "go."')).toEqual(['He said "go."']);
  });
});

describe("line breaks and clauses", () => {
  it("a line break ends a piece only when it is long enough; short lines merge into the next", () => {
    expect(done("Hello\nWorld is great\nThis is a long enough line here\nAnother line is long enough too\nx")).toEqual([
      "Hello World is great", "This is a long enough line here", "Another line is long enough too", "x",
    ]);
  });
  it("a one-word line merges into the next line", () => {
    expect(done("Okay\nI checked the calendar and it is clear.")).toEqual(["Okay I checked the calendar and it is clear."]);
  });
  it("a long line with few words does not break", () => {
    expect(done("Supercalifragilisticexpialidocious\nok")).toEqual(["Supercalifragilisticexpialidocious ok"]);
  });
  it("a line with ≥20 chars and ≥3 words breaks", () => {
    expect(done("aaa bbb ccc ddd eee fff\nrest")).toEqual(["aaa bbb ccc ddd eee fff", "rest"]);
  });
  it("collapses whitespace inside a piece", () => {
    expect(done("Too    many   spaces   here.\n\n Next   one.")).toEqual(["Too many spaces here.", "Next one."]);
  });
  it("breaks at ':' and ';' only when the clause is long enough", () => {
    expect(done("Here is the list: apples and oranges and pears; then more stuff to say.")).toEqual(["Here is the list: apples and oranges and pears;", "then more stuff to say."]);
    expect(done("Short: no. Yes; ok. Go on then please.")).toEqual(["Short: no.", "Yes; ok.", "Go on then please."]);
    // "Note:" is far too short on its own
    expect(done("Note: the build is green and fast today. Good.")).toEqual(["Note: the build is green and fast today.", "Good."]);
  });
  it("a first clause that is exactly long enough breaks, one char shorter does not", () => {
    const ok = "abcd efgh ijkl mnop qr"; // 22 chars
    expect(ok.length).toBeGreaterThanOrEqual(MIN_CLAUSE_CHARS);
    expect(done(`${ok}: and then the rest follows.`)).toEqual([`${ok}:`, "and then the rest follows."]);
    const short = "a b c d e f g hi"; // 16 chars, 8 words
    expect(done(`${short}: and then the rest.`)).toEqual([`${short}: and then the rest.`]);
  });
  it("a clause with fewer than three words does not break even if long", () => {
    const text = "Supercalifragilistic expialidocious: and then more words follow.";
    expect(done(text)).toEqual([text]);
  });
  it("breaks at a comma only once the piece is at least 160 chars", () => {
    const base = "word ".repeat(31).trim(); // 154 chars
    expect(base.length).toBeLessThan(LONG_PIECE_CHARS);
    expect(done(`${base}, and then the end of it.`)).toEqual([`${base}, and then the end of it.`]);
    const long = `${"word ".repeat(33).trim()}, and then the end of it.`;
    expect(long.indexOf(",")).toBeGreaterThanOrEqual(LONG_PIECE_CHARS);
    const pieces = done(long);
    expect(pieces).toHaveLength(2);
    expect(pieces[0].endsWith("word,")).toBe(true);
    expect(pieces[1]).toBe("and then the end of it.");
  });
  it("the long-comma rule counts from the start of the current piece, not the text", () => {
    const first = "A short first sentence here.";
    const second = `${"word ".repeat(10).trim()}, and the rest of the sentence ends here.`;
    expect(done(`${first} ${second}`)).toEqual([first, second]);
  });
});

describe("other scripts", () => {
  it("CJK full stops end without a following space", () => {
    expect(done("今日は晴れです。明日は雨です。")).toEqual(["今日は晴れです。", "明日は雨です。"]);
    expect(done("你好吗？我很好！谢谢。")).toEqual(["你好吗？", "我很好！", "谢谢。"]);
  });
  it("a CJK stop at the very end of a stream still waits (a closing bracket may follow), and is decided by the next character", () => {
    expect(live("今日は晴れです。").pieces).toEqual([]);
    expect(live("今日は晴れです。明").pieces).toEqual(["今日は晴れです。"]);
    expect(live("今日は晴れです。」明").pieces).toEqual(["今日は晴れです。」"]);
  });
  it("Devanagari danda", () => {
    expect(done("यह एक वाक्य है। यह दूसरा है।")).toEqual(["यह एक वाक्य है।", "यह दूसरा है।"]);
  });
  it("Arabic question mark", () => {
    expect(done("مرحبا كيف حالك؟ أنا بخير.")).toEqual(["مرحبا كيف حالك؟", "أنا بخير."]);
  });
});

describe("empty and blank input", () => {
  it.each(["", "   ", "\n\n", " \t\n "])("%j gives no pieces", (t) => {
    expect(speechPieces(t, true)).toEqual({ pieces: [], rest: "" });
    expect(speechPieces(t, false).pieces).toEqual([]);
  });
  it("blank text gives no audio pieces to fetch", () => {
    expect(speechChunks("")).toEqual([]);
    expect(speechChunks("  \n ")).toEqual([]);
  });
  it("text with only punctuation is still a piece", () => {
    expect(done("...")).toEqual(["..."]);
  });
});

describe("streaming: undecided breaks wait, and rest holds what is left", () => {
  it("a stop at the very end of the buffer is undecided", () => {
    expect(live("Done.")).toEqual({ pieces: [], rest: "Done." });
    expect(live("Done.").pieces).toEqual([]);
    expect(speechPieces("Done.", true).pieces).toEqual(["Done."]);
  });
  it("a stop followed by a space is decided", () => {
    expect(live("Done. ")).toEqual({ pieces: ["Done."], rest: " " });
  });
  it("\"In the U.S.\" waits for the next word", () => {
    expect(live("In the U.S.").pieces).toEqual([]);
    expect(live("In the U.S. ").pieces).toEqual([]); // still no next word
    expect(live("In the U.S. e").pieces).toEqual([]);
    expect(live("In the U.S. E").pieces).toEqual(["In the U.S."]);
  });
  it("\"etc.\" at the end waits", () => {
    expect(live("We sell widgets, etc.").pieces).toEqual([]);
    expect(live("We sell widgets, etc. ").pieces).toEqual([]);
    expect(live("We sell widgets, etc. T").pieces).toEqual(["We sell widgets, etc."]);
    expect(live("We sell widgets, etc. t").pieces).toEqual([]);
  });
  it("a title never waits for anything: it simply doesn't end", () => {
    expect(live("Dr. ").pieces).toEqual([]);
    expect(live("Dr. S").pieces).toEqual([]);
  });
  it("a number is held until its next character shows it is not a decimal", () => {
    expect(live("It costs 3.").pieces).toEqual([]);
    expect(live("It costs 3.5 dollars. ").pieces).toEqual(["It costs 3.5 dollars."]);
  });
  it("a stream of ellipsis dots waits until the run is over", () => {
    expect(live("Wait.").pieces).toEqual([]);
    expect(live("Wait..").pieces).toEqual([]);
    expect(live("Wait... ").pieces).toEqual(["Wait..."]);
  });
  it("a closing quote after a stop is waited for", () => {
    expect(live('He said "go.').pieces).toEqual([]);
    expect(live('He said "go."').pieces).toEqual([]);
    expect(live('He said "go." ').pieces).toEqual(['He said "go."']);
  });
  it("a clause end at the end of the buffer waits too", () => {
    expect(live("Here is the list of things:").pieces).toEqual([]);
    expect(live("Here is the list of things: ").pieces).toEqual(["Here is the list of things:"]);
  });
  it("a line break at the end of the buffer is decided right away (nothing after it can change it)", () => {
    expect(live("This is a long enough line\n").pieces).toEqual(["This is a long enough line"]);
  });
  it("rest is exactly the text after the last cut", () => {
    const r = live("First one here. Second one here. Thi");
    expect(r.pieces).toEqual(["First one here.", "Second one here."]);
    expect(r.rest).toBe(" Thi");
  });
  it("pieces + rest account for every word", () => {
    const t = "First one here. Second one here. Thi";
    const r = live(t);
    expect(plainWords([...r.pieces, r.rest].join(" "))).toEqual(plainWords(t));
  });
  it("done=true leaves nothing in rest", () => {
    expect(speechPieces("First one here. And the tail", true)).toEqual({ pieces: ["First one here.", "And the tail"], rest: "" });
  });
});

describe("prefix stability while a reply streams", () => {
  const replies: Record<string, string> = {
    abbreviations: "Dr. Lee said the U.S. economy grew by 3.5% in Q3, e.g. in retail, etc. Then Mr. Park disagreed. J. Smith, i.e. the analyst, vs. the board? Nobody knew. The meeting is at 5 p.m. tomorrow. Bring the report.",
    decimals: "Version 2.5.1 shipped today. It costs $3.50 per seat and 0.5 off for teams. Open main.ts, then package.json; check https://example.com/a.b?c=d and 10:30 on the clock. Done.",
    clauses: "Here is what I found: the build passed on the second try; two tests were slow and one was flaky. I left them alone, because the flaky one is known. Wait... what happened with the third? Really?! It was fine.",
    newlines: "Sure thing\nI looked at the calendar and you have two meetings today\nThe first is at nine and the second is at noon.\nOkay\nAnything else you need me to do?",
    quotes: 'She said "we should go now." Then (after a pause.) he agreed. “Why?” she asked. Fine.',
    long: `${"This sentence keeps going and going with many many words ".repeat(5)}, and finally it ends, here. Next up is a short one. Bye.`,
    cjk: "今日は晴れです。明日は雨です。Then English follows here. 你好吗？很好！",
  };
  for (const [name, full] of Object.entries(replies)) {
    describe(name, () => {
      const final = speechPieces(full, true).pieces;
      it("every streamed prefix yields a prefix of the final pieces", () => {
        for (let n = 0; n <= full.length; n++) {
          const { pieces } = speechPieces(full.slice(0, n), false);
          expect(pieces, `after ${n} chars: ${JSON.stringify(full.slice(0, n))}`).toEqual(final.slice(0, pieces.length));
        }
      });
      it("the pieces found never shrink as more text arrives", () => {
        let seen = 0;
        for (let n = 0; n <= full.length; n++) {
          const count = speechPieces(full.slice(0, n), false).pieces.length;
          expect(count).toBeGreaterThanOrEqual(seen);
          seen = count;
        }
        expect(seen).toBeLessThanOrEqual(final.length);
      });
      it("nothing is lost or duplicated", () => {
        expect(squash(final.join(" "))).toBe(squash(full));
        if (name !== "cjk") expect(plainWords(final.join(" "))).toEqual(plainWords(full));
      });
      it("pieces + rest of every prefix cover that prefix's words", () => {
        for (let n = 0; n <= full.length; n += 7) {
          const prefix = full.slice(0, n);
          const r = speechPieces(prefix, false);
          expect(squash([...r.pieces, r.rest].join(" "))).toBe(squash(prefix));
        }
      });
      it("arrival in random-sized chunks gives the same pieces as one shot", () => {
        // a deterministic pseudo random walk through the text
        let seed = 7, n = 0;
        let last: string[] = [];
        while (n < full.length) {
          seed = (seed * 48271) % 2147483647;
          n = Math.min(full.length, n + 1 + (seed % 23));
          last = speechPieces(full.slice(0, n), false).pieces;
          expect(last).toEqual(final.slice(0, last.length));
        }
        expect(speechPieces(full, true).pieces).toEqual(final);
      });
    });
  }
});

describe("spokenSentences", () => {
  it("only the first paragraph", () => {
    expect(spokenSentences("First part here. More.\n\nSecond paragraph is ignored. Really.", false)).toEqual(["First part here.", "More."]);
    expect(spokenSentences("First part here. More.\n\nSecond paragraph is ignored. Really.", true)).toEqual(["First part here.", "More."]);
  });
  it("while the first paragraph is still open only finished sentences count, but a following paragraph finishes it", () => {
    expect(spokenSentences("Done.", false)).toEqual([]);
    expect(spokenSentences("Done. ", false)).toEqual(["Done."]);
    expect(spokenSentences("All good\n\nDetails follow", false)).toEqual(["All good"]);
    expect(spokenSentences("Done.", true)).toEqual(["Done."]);
  });
  it("skips leading blank space", () => {
    expect(spokenSentences("\n\n  Hello there. Bye now.", true)).toEqual(["Hello there.", "Bye now."]);
  });
  it("strips code fences, even unfinished ones", () => {
    expect(spokenSentences("```sh\nrm x. y", false)).toEqual([]);
    expect(spokenSentences("Run this. ```sh\nrm -rf x\n```\n\nThen more.", true)).toEqual(["Run this."]);
    expect(spokenSentences("```js\nconst a = 1.\n```\n\nAfter the code. Done.", true)).toEqual(["After the code.", "Done."].slice(0, 2));
  });
  it("strips links, images and bare urls", () => {
    expect(spokenSentences("See [the docs](https://x.y/z) for more. Also ![pic](a.png) and https://example.com/a here. Fine.", true)).toEqual(["See for more.", "Also and here.", "Fine."]);
  });
  it("strips emphasis, headings and list markers", () => {
    expect(spokenSentences("# Title here\n\nIt is **very** `good` and _nice_. Ok.", true)).toEqual(["Title here"]);
    expect(spokenSentences("It is **very** `good` and _nice_. Ok.", true)).toEqual(["It is very good and nice.", "Ok."]);
    expect(spokenSentences("- first thing to do here\n- second thing to do here", true)).toEqual(["first thing to do here", "second thing to do here"]);
    expect(spokenSentences("1. first thing to do here\n2) second thing to do here", true)).toEqual(["first thing to do here", "second thing to do here"]);
    expect(spokenSentences("> quoted text is read out loud. Yes.", true)).toEqual(["quoted text is read out loud.", "Yes."]);
  });
  it("drops table rows and html tags", () => {
    expect(spokenSentences("| a | b |\n| - | - |\nHello <b>there</b> friend. Bye.", true)).toEqual(["Hello there friend.", "Bye."]);
  });
  it("a line break inside the paragraph is a pause (if long enough)", () => {
    expect(spokenSentences("Line one is long enough\nLine two is long enough too", true)).toEqual(["Line one is long enough", "Line two is long enough too"]);
  });
  it("keeps abbreviations together", () => {
    expect(spokenSentences("Dr. Lee will call at 5 p.m. Tomorrow. Bye.", true)).toEqual(["Dr. Lee will call at 5 p.m.", "Tomorrow.", "Bye."]);
  });
  it("returns nothing for empty or code-only text", () => {
    expect(spokenSentences("", true)).toEqual([]);
    expect(spokenSentences("```\ncode\n```", true)).toEqual([]);
  });
});

describe("speechChunks", () => {
  it("folds a short piece into the next one", () => {
    expect(speechChunks("Sure. I moved the meeting to Friday at ten. Want me to tell Sam?")).toEqual(["Sure. I moved the meeting to Friday at ten.", "Want me to tell Sam?"]);
  });
  it("folds a short piece in a row of short ones", () => {
    expect(speechChunks("Ok. Yes. No. Maybe. All of these were short pieces indeed. Last one is a long enough tail.")).toEqual([
      "Ok. Yes. No. Maybe. All of these were short pieces indeed.", "Last one is a long enough tail.",
    ]);
  });
  it("a short last piece stays alone when the one before is long enough", () => {
    expect(speechChunks("I moved the meeting to Friday at ten. Ok.")).toEqual(["I moved the meeting to Friday at ten.", "Ok."]);
  });
  it("a single short piece stays whole", () => {
    expect(speechChunks("Hi.")).toEqual(["Hi."]);
    expect(speechChunks("No punctuation here")).toEqual(["No punctuation here"]);
  });
  it("never returns an empty list for non-empty input", () => {
    for (const t of ["Hi", " x ", "...", "!!!", "。", "a", "\n\nx\n\n", "etc."]) {
      const chunks = speechChunks(t);
      expect(chunks.length).toBeGreaterThan(0);
      expect(chunks.every((c) => c.trim().length > 0)).toBe(true);
    }
  });
  it("keeps every word, in order", () => {
    const t = "Ok. Dr. Lee said 3.14 is pi, e.g. in math. Yes! Really? Fine. Bye now, friend.";
    expect(plainWords(speechChunks(t).join(" "))).toEqual(plainWords(t));
  });
  it("keeps decimals and abbreviations inside one chunk", () => {
    expect(speechChunks("Version 2.5 shipped today, and it's faster.")).toEqual(["Version 2.5 shipped today, and it's faster."]);
  });
});
