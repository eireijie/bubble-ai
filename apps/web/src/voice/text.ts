/** Markdown as words to read out: no code, tables, links or marks. */
const proseOf = (markdown: string) =>
  markdown
    .replace(/(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\1|$)/g, "")
    .replace(/^(?: {4}|\t).*$/gm, "")
    .replace(/^.*\|.*$/gm, "")
    .replace(/!?\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/!?\[[^\]]*\]\[[^\]]*\]/g, "")
    .replace(/^\s*\[[^\]]+\]:.*$/gm, "")
    .replace(/https?:\/\/\S+|www\.\S+/g, "")
    .replace(/<[^>]*>/g, "")
    .replace(/[`*_~]/g, "")
    // only this line's own spaces: the blank line before a list is what ends the part read out
    .replace(/^[ \t]*(?:#{1,6}[ \t]+|>[ \t]*|[-+][ \t]+|\d+[.)][ \t]+)/gm, "");

/** A small spoken answer; the complete Markdown stays in chat. */
export function spokenReply(markdown: string): string {
  const plain = proseOf(markdown).trim();
  const paragraph = plain.split(/\n\s*\n/).find((p) => p.trim())?.replace(/\s+/g, " ").trim() ?? "";
  const sentences = paragraph.match(/[^.!?]+(?:[.!?]+(?=\s|$)|$)/g)?.slice(0, 2).join("").trim() ?? paragraph;
  return sentences.length > 480 ? `${sentences.slice(0, 477).replace(/\s+\S*$/, "")}…` : sentences;
}

export function voiceIndex(seed: string, count: number): number {
  let hash = 0;
  for (const c of seed) hash = (Math.imul(hash, 31) + c.charCodeAt(0)) >>> 0;
  return count ? hash % count : 0;
}

const NUMBERS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
/** The recogniser writes "10" for "ten"; and "let me know" heard back as "no" is not an answer. */
const sameWord = (w: string) => (NUMBERS.includes(w) ? String(NUMBERS.indexOf(w)) : w === "know" ? "no" : w);

/**
 * Recognition can hear the speakers: of what was heard, only the words that aren't the agent's own.
 * A run of its words, in order and with a few misheard or dropped, is taken out. A word on its own that
 * it happened to say too stays, unless everything heard is in what it said. `inARow`: leave out shorter
 * stretches of what remains, which can be its words misheard.
 */
export function withoutEcho(heard: string, spoken: string, inARow = 1): string {
  const tokens = heard.split(/\s+/).filter(Boolean);
  const a = tokens.flatMap((token, at) => plainWords(token).map((w) => ({ w: sameWord(w), at })));
  const b = plainWords(spoken).map(sameWord);
  if (!a.length || ` ${b.join(" ")} `.includes(` ${a.map((x) => x.w).join(" ")} `)) return "";
  const theirs = new Set<number>(), used = new Set<number>(), gone = new Set<number>();
  for (;;) {
    // local alignment (Smith-Waterman) of what's left of each: the best run that is clearly its own
    // `miss`: heard words in a row that aren't its own; more than two aren't misheard, someone spoke
    type Cell = { score: number; hits: number; miss: number; i: number; j: number };
    const none: Cell = { score: 0, hits: 0, miss: 0, i: -1, j: -1 };
    let above: Cell[] = [], best: (Cell & { toI: number; toJ: number }) | undefined;
    for (let i = 0; i < a.length; i++) {
      const row: Cell[] = [];
      for (let j = 0; j < b.length; j++) {
        row[j] = none;
        if (theirs.has(i) || used.has(j)) continue;
        const hit = a[i].w === b[j];
        const before = above[j - 1] ?? none;
        const skipped = row[j - 1] ?? none;
        for (const [from, add] of [[before, hit ? 2 : -1], [above[j] ?? none, -1], [skipped, -1]] as const) {
          const gained = from === before && hit ? 1 : 0;
          const miss = gained ? 0 : from.miss + (from === skipped ? 0 : 1);
          if (from.score + add <= row[j].score || (!from.score && !gained) || miss > 2) continue;
          row[j] = { score: from.score + add, hits: from.hits + gained, miss, i: from.score ? from.i : i, j: from.score ? from.j : j };
        }
        const { score, hits, i: start } = row[j];
        const span = i - start + 1;
        const own = hit && hits * 5 >= span * 3 && (hits >= 3 || (hits === 2 && span * 2 > a.length));
        if (own && score > (best?.score ?? 0)) best = { ...row[j], toI: i, toJ: j };
      }
      above = row;
    }
    if (!best) break;
    for (let i = best.i; i <= best.toI; i++) { theirs.add(i); gone.add(a[i].at); }
    for (let j = best.j; j <= best.toJ; j++) used.add(j);
  }
  if (!gone.size && a.length >= inARow) return heard;
  const stretches: string[][] = [[]];
  tokens.forEach((token, at) => { if (gone.has(at)) stretches.push([]); else if (plainWords(token).length) stretches.at(-1)!.push(token); });
  return stretches.filter((words) => words.length >= inARow).flat().join(" ");
}

/**
 * A quick, short answer heard once the agent has finished: "Should I send it?" "Yes." It runs on from
 * the agent's last words ("should I send it yes"), or is a plain yes, no or thanks by itself. A
 * misheard last word ("what's on your mine") is still the agent's.
 */
export function quickAnswer(heard: string, spoken: string): string {
  const tokens = heard.split(/\s+/).filter((t) => plainWords(t).length);
  const a = tokens.map((t) => plainWords(t).map(sameWord).join("")), b = plainWords(spoken).map(sameWord);
  if (spokenAnswer(heard) || isAcknowledgement(heard)) return withoutEcho(heard, spoken);
  // for every start of what was heard, how many words differ from the end of what was said
  let row = b.map(() => 0).concat(0), best = { end: 0, off: Infinity };
  a.forEach((w, i) => {
    const next = [i + 1];
    b.forEach((v, j) => next.push(Math.min(row[j] + (w === v ? 0 : 1), row[j + 1] + 1, next[j] + 1)));
    row = next;
    const off = row[b.length], end = i + 1;
    if (end > 1 && off * 10 <= end * 3 && off <= best.off) best = { end, off };
  });
  if (!best.end) return "";
  const rest = tokens.slice(best.end);
  // "go a head" for "go ahead" leaves a "head": where its last words were misheard, one more word proves nothing
  return !best.off || rest.length > best.off || spokenAnswer(rest.join(" ")) ? rest.join(" ") : "";
}

/**
 * What someone said who went on after it had stopped. Only its own last sentences in front are cut ("should I
 * send it? Yes"), whole ones, and only when something is left. An answer often begins with its last words: "the
 * long version, but make it funny", "send it to Sam tomorrow".
 */
export function answerAfter(heard: string, spoken: string): string {
  const tokens = heard.split(/\s+/).filter((t) => plainWords(t).length);
  const a = tokens.map((t) => plainWords(t).map(sameWord).join(""));
  let b: string[] = [], cut = 0;
  for (const sentence of spoken.split(/(?<=[.!?…])\s+/).reverse()) {
    b = [...plainWords(sentence).map(sameWord), ...b];
    if (b.length >= a.length) break;
    if (b.length >= 3 && a.slice(0, b.length).join(" ") === b.join(" ")) cut = b.length;
  }
  return cut ? tokens.slice(cut).join(" ") : heard;
}

/** Nothing of the person's is left in it. */
export const isSpeechEcho = (heard: string, spoken: string) => !!plainWords(heard).length && !plainWords(withoutEcho(heard, spoken)).length;

/** Shorter clauses (ended by ":", ";" or a line break) wait for more, so speech doesn't stutter. */
export const MIN_CLAUSE_CHARS = 20;
const MIN_CLAUSE_WORDS = 3;
/** A piece this long with no full stop yet may end at a comma, so the first words aren't held back. */
export const LONG_PIECE_CHARS = 160;

// A full stop after these doesn't end the sentence: a name or an example always follows.
const NEVER_ENDS = new Set(["mr", "mrs", "ms", "mx", "dr", "prof", "rev", "gen", "capt", "lt", "col", "sgt", "gov", "sen", "rep", "hon", "st", "mt", "vs", "e.g", "i.e", "cf", "viz", "approx", "fig", "eq", "vol", "pp", "ca"]);
// After these it does only when a capital letter starts the next word ("etc. Then" ends, "Inc. makes" doesn't).
const MAYBE_ENDS = new Set(["etc", "inc", "ltd", "co", "corp", "jr", "sr", "dept", "al", "ave", "blvd", "no"]);
const SENTENCE_END = new Set([".", "!", "?", "…", "。", "！", "？", "؟", "।", "॥"]);
/** Full stops written without a space after them (Chinese, Japanese): they end where they stand. */
const ENDS_WITHOUT_SPACE = new Set(["。", "！", "？"]);
const CLAUSE_END = new Set([":", ";", "：", "；"]);
const CLOSERS = new Set(['"', "'", "”", "’", ")", "]", "}", "»", "」", "』"]);

/** The word right before a full stop at `dot`, lower case, without opening quotes or brackets. */
function wordBefore(text: string, dot: number): string {
  let start = dot;
  while (start > 0 && !/\s/.test(text[start - 1])) start--;
  return text.slice(start, dot).toLowerCase().replace(/^[("'“‘\[{«]+/, "");
}

/** Whether a "." at `dot` ends a sentence: not after "Dr", "e.g", "U.S" or one initial. `next` is the next word's first letter. */
function stopEnds(text: string, dot: number, next: string | undefined): boolean | undefined {
  const word = wordBefore(text, dot);
  if (!word) return true;
  if (NEVER_ENDS.has(word) || /^\p{L}$/u.test(word)) return false;
  const dotted = /^(?:\p{L}\.)+\p{L}$/u.test(word);
  if (!dotted && !MAYBE_ENDS.has(word)) return true;
  // "U.S. economy", "p.m. tomorrow" go on; "etc. Then" doesn't. Nothing after it yet: wait to see.
  if (next === undefined) return undefined;
  return /\p{Lu}|\p{N}/u.test(next);
}

/**
 * Speech in pieces, each said as soon as it is complete: sentences, and clauses ended by ":", ";" or
 * a line break when they're long enough to stand alone. Full stops in "Dr. Lee", "e.g.", "U.S.",
 * "3.14", "main.ts" and links don't end anything. `done`: nothing more is coming, so the text left
 * over is a piece too; otherwise it comes back as `rest`.
 *
 * Every break is decided from the text up to it and at most the next word's first letter, so the
 * pieces found while a reply streams are the same as those found in the finished reply.
 */
export function speechPieces(text: string, done: boolean): { pieces: string[]; rest: string } {
  const pieces: string[] = [];
  let start = 0;
  const cut = (end: number) => {
    const piece = text.slice(start, end).replace(/\s+/g, " ").trim();
    if (piece) pieces.push(piece);
    start = end;
  };
  const sizeable = (end: number) => {
    const piece = text.slice(start, end).trim();
    return piece.length >= MIN_CLAUSE_CHARS && piece.split(/\s+/).length >= MIN_CLAUSE_WORDS;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\n") {
      if (sizeable(i)) cut(i + 1);
      continue;
    }
    const sentence = SENTENCE_END.has(c), clause = CLAUSE_END.has(c);
    const comma = (c === "," || c === "，" || c === "、") && text.slice(start, i).trim().length >= LONG_PIECE_CHARS;
    if (!sentence && !clause && !comma) continue;
    // "?!", "...", then a closing quote or bracket belong to the same end
    let end = i + 1;
    while (end < text.length && (SENTENCE_END.has(text[end]) || (sentence && text[end] === "."))) end++;
    while (end < text.length && CLOSERS.has(text[end])) end++;
    const after = text[end];
    if (after === undefined && !done) break; // what follows decides it
    if (after !== undefined && !/\s/.test(after) && !(sentence && ENDS_WITHOUT_SPACE.has(c))) { i = end - 1; continue; } // "3.14", "main.ts", "https://", "10:30"
    if (sentence && c === "." && end === i + 1) {
      const next = text.slice(end).match(/\S/)?.[0];
      const ends = stopEnds(text, i, next ?? (done ? "" : undefined));
      if (ends === undefined) break;
      if (!ends) continue;
    }
    if (!sentence && !sizeable(i)) { i = end - 1; continue; }
    cut(end);
    i = end - 1;
  }
  if (done) { cut(text.length); return { pieces, rest: "" }; }
  return { pieces, rest: text.slice(start) };
}

/**
 * The finished pieces (sentences and long clauses) of a reply's first paragraph, the part a call
 * reads out. `done`: nothing more is coming, so what's left counts too; while it streams, only
 * pieces with something after them do.
 */
export function spokenSentences(markdown: string, done: boolean): string[] {
  const [first, ...more] = proseOf(markdown).replace(/^\s+/, "").split(/\n\s*\n/);
  const complete = done || more.length > 0;
  // a line break inside the paragraph is a pause; other runs of space are one space
  return speechPieces(first.replace(/[^\S\n]+/g, " ").replace(/ ?\n ?/g, "\n"), complete).pieces;
}

/** The whole first sentence of a finished text, for when only that is said: a clause alone ("The backup is finished:") would leave out the point. */
export function firstSentence(markdown: string): string {
  const pieces = spokenSentences(markdown, true);
  const ends = (piece: string) => {
    const chars = [...piece];
    while (CLOSERS.has(chars.at(-1)!)) chars.pop();
    return SENTENCE_END.has(chars.at(-1)!);
  };
  const last = pieces.findIndex(ends);
  return pieces.slice(0, last < 0 ? undefined : last + 1).join(" ");
}

/** What is written so far is whole pieces, whatever comes after it: "Done." is, "at 5 p.m." and "I asked Dr." may go on. */
export const endsSurely = (markdown: string) => spokenSentences(`${markdown} a`, false).length === spokenSentences(markdown, true).length;

/** Words only, lower case: for comparing what was said with what was heard. */
export const plainWords = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, "").trim().split(/\s+/).filter(Boolean);

/** Just "stop", "wait", "hold on" or "never mind": the person wants the work to stop, and there's nothing to send. */
export function isStopCommand(text: string): boolean {
  return /^(?:(?:ok|okay|hey|no|oh) )?(?:stop|wait|never ?mind|(?:hold|hang) (?:on|up)|be quiet|shut up)(?: (?:stop|wait|(?:hold|hang) (?:on|up)))*(?: please)?$/.test(plainWords(text).join(" "));
}

/**
 * A plain yes or no to the question on screen, and nothing else: "yes", "go ahead", "yes please",
 * "not yet". Anything longer is something to say to the agent, never an answer given for the person.
 */
export function spokenAnswer(text: string): "yes" | "no" | null {
  const said = plainWords(text).join(" ");
  const manners = "(?: please| thanks| thank you)?";
  if (new RegExp(`^(?:(?:yes|yeah|yep|yup|sure)(?: (?:go ahead|do it|go for it))?|go ahead|do it|go for it|allow it|allow)${manners}$`).test(said)) return "yes";
  if (new RegExp(`^(?:(?:no|nope|nah)(?: (?:not yet|not now|dont|dont do it|hold off))?|not yet|not now|dont|dont do it|do not|hold off)${manners}$`).test(said)) return "no";
  return null;
}

/** "Okay, thanks": nothing new is being asked, so it mustn't stop the work it is said over. */
export const isAcknowledgement = (text: string) =>
  /^(?:(?:ok|okay|thanks|thank you|got it|cool|great|nice|perfect|alright|all right|sounds good) ?)+$/.test(plainWords(text).join(" "));

const TRAILING = new Set("and but or so because cause the a an to of for with from in on at by my your our their his her its this that these those is are was were am be been i im we you they he she if when while as than then like um uh about into only very really just".split(" "));
/** "You're", "and the": bits of a sentence with nothing in them, which over the agent's work are the room and not a correction. */
export const isScrap = (text: string) => plainWords(text).every((w) => TRAILING.has(w) || /^(?:youre|theyre|were|thats|theres|hes|shes|well|oh|ah|yeah)$/.test(w));
/** Said up to a pause in the middle of a thought: "The only…", "so I was thinking, maybe", "send it to the". */
export function unfinished(text: string): boolean {
  const t = text.trim();
  if (/(?:…|\.\.\.|[,;:–—-])$/.test(t)) return true;
  if (/[?!]$/.test(t)) return false;
  const words = plainWords(t);
  // one or two words alone ("I am") are an answer more often than a start, and "what is that for" is whole
  const last = words.at(-1)!;
  return words.length > 2 && TRAILING.has(last) && (!/^(?:what|whats|where|who|whos|how|which)$/.test(words[0]) || /^(?:the|a|an|my|your|and|but|or|because)$/.test(last));
}

/** "Mm-hm" and "um": a noise, not something to answer or to stop for. */
export const isNoise = (text: string) => /^(?:(?:m+|h+m+|mhm+|mm+ ?h?mm*|u+h+|u+m+|uh ?huh) ?)+$/.test(plainWords(text).join(" "));

/**
 * The longest a piece of speech is waited for. Bubble's voice has 5 s to get ready, and the device's, which then
 * says it, two tries of up to 5 s to begin; speech at the slowest speed takes about 85 ms a letter, and about 300 ms
 * a character where each one is a syllable or more (Chinese, Japanese, Korean).
 */
export const speechDeadline = (text: string) => {
  const syllables = text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu)?.length ?? 0;
  return 17_000 + text.length * 120 + syllables * 280;
};
