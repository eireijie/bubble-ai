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

/**
 * The finished sentences of a reply's first paragraph, the part a call reads out. `done`: nothing
 * more is coming, so what's left counts as a sentence too; while it streams, only sentences with
 * something after them do.
 */
export function spokenSentences(markdown: string, done: boolean): string[] {
  const [first, ...more] = proseOf(markdown).replace(/^\s+/, "").split(/\n\s*\n/);
  const complete = done || more.length > 0;
  let text = first.replace(/\s+/g, " ");
  if (complete) text = `${text.trim()} `;
  const sentences: string[] = [];
  let end = 0;
  for (const m of text.matchAll(/[\s\S]*?[.!?…]+["')\]]*(?=\s)/g)) {
    sentences.push(m[0].trim());
    end = m.index + m[0].length;
  }
  if (complete && text.slice(end).trim()) sentences.push(text.slice(end).trim());
  return sentences.filter(Boolean);
}

/** Words only, lower case: for comparing what was said with what was heard. */
export const plainWords = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, "").trim().split(/\s+/).filter(Boolean);

/** Just "stop", "wait" or "never mind": the person wants the work to stop, and there's nothing to send. */
export function isStopCommand(text: string): boolean {
  return /^(?:(?:ok|okay|hey|no|oh) )?(?:stop|wait|never ?mind)(?: (?:stop|wait))*(?: please)?$/.test(plainWords(text).join(" "));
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

/** "Mm-hm" and "um": a noise, not something to answer or to stop for. */
export const isNoise = (text: string) => /^(?:(?:m+|h+m+|mhm+|mm+ ?h?mm*|u+h+|u+m+|uh ?huh) ?)+$/.test(plainWords(text).join(" "));
