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
    .replace(/^\s*(?:#{1,6}\s+|>\s*|[-+]\s+|\d+[.)]\s+)/gm, "");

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

/** Recognition can hear the speakers; don't send the ghost's own words back to it. */
export function isSpeechEcho(heard: string, spoken: string): boolean {
  const a = plainWords(heard), b = plainWords(spoken);
  if (!a.length) return false;
  if (b.join(" ").includes(a.join(" "))) return true;
  // the recogniser writes "10" for "ten" and drops a word now and then: a long run that is nearly all ours is still ours
  const said = new Set(b);
  return a.length >= 6 && a.filter((w) => said.has(w)).length / a.length >= 0.8;
}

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

/** Words only, lower case: for comparing what was said with what was heard. */
export const plainWords = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, "").trim().split(/\s+/).filter(Boolean);

/** Just "stop", "wait" or "never mind": the person wants the work to stop, and there's nothing to send. */
export function isStopCommand(text: string): boolean {
  return /^(?:(?:ok|okay|hey|no|oh) )?(?:stop|wait|never ?mind)(?: (?:stop|wait))*(?: please)?$/.test(plainWords(text).join(" "));
}

/** "Okay, thanks": nothing new is being asked, so it mustn't stop the work it is said over. */
export const isAcknowledgement = (text: string) =>
  /^(?:(?:ok|okay|thanks|thank you|got it|cool|great|nice|perfect|alright|all right|sounds good) ?)+$/.test(plainWords(text).join(" "));

/** "Mm-hm" and "um": a noise, not something to answer or to stop for. */
export const isNoise = (text: string) => /^(?:(?:m+|h+m+|mhm+|mm+ ?h?mm*|u+h+|u+m+|uh ?huh) ?)+$/.test(plainWords(text).join(" "));

/**
 * "Actually, only the June ones", "No, make it Friday": it changes what the agent is working on, so
 * that work stops and the new words are asked instead. ("No problem" and "no thanks" aren't.)
 */
export const isCorrection = (text: string) =>
  /^(?:(?:oh|um|uh|hmm|wait|sorry) )*(?:actually|instead|rather|scratch that|change (?:that|it)|cancel (?:that|it)|forget (?:that|it|about it)|never mind (?:that|it)|dont|do not|stop (?:that|it|doing)|make it|only|not that|i meant|i mean|no(?! (?:problem|worries|rush|thanks|thank you)\b)(?= \S))\b/.test(plainWords(text).join(" "));

/** "How's it going?", "Are you done yet?": the call can answer these itself from what it knows. */
export const isStatusQuestion = (text: string) =>
  /^(?:(?:so|hey|and|ok|okay|um) )*(?:hows (?:it|that|this) (?:going|coming along|coming)|how is (?:it|that) going|how much longer|how long (?:will (?:it|that) take|is (?:it|that) going to take|left)|are you (?:done|finished)(?: yet)?|is (?:it|that) (?:done|ready|finished)(?: yet)?|what are you (?:doing|working on)(?: now| right now)?|whats (?:the )?status|status(?: update)?|any (?:progress|update|news))$/.test(plainWords(text).join(" "));
