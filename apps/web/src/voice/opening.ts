/**
 * The first words of an answer, said while the agent has only just begun: "Let me check your calendar."
 * Picked from what was asked, never made up: a small model takes as long to begin as the agent itself,
 * and these can't state a fact, answer for the agent or promise that something is done. Null for
 * anything the agent simply answers (small talk, opinions, questions it knows), which is most of a call.
 */
type Phrase = readonly [RegExp, ...string[]];

/** Someone wants something looked at. */
const LOOKS = /\b(?:check|look|see|find|search|read|open|pull up|go through|go over|summari[sz]e|what(?:['’]s| is| are| was| were)|what do i have|do i have|did i|am i|any(?:thing)?|when(?:['’]s| is| are)|who(?:['’]s| is)|is there|are there|how many|how much|did (?:he|she|they|\w+) (?:reply|answer|email|text|write|send))\b/;
/** Someone wants something done. */
const DOES = /^(?:(?:hey|hi|ok|okay|so|and|also|now|then|well|please|alright|yeah|yes|sure|nice|great|cool|thanks)[ ,.!]+|\w+,\s+)*(?:(?:can|could|would|will) you(?: please)?|please|i (?:want|need) you to|go ahead and)?\s*(?:check|find|look|open|read|send|make|create|write|draft|book|add|move|cancel|delete|remove|rename|start|run|search|order|set|put|schedule|remind|update|change|fix|build|download|upload|install|reply|email|text|message|organi[sz]e|sort|clean up|summari[sz]e|compare)\b/;
/** …which the agent does by just saying it. */
const SAYS = /^(?:\W*\w+\W+){0,4}?(?:tell|give|explain|describe|say|talk|chat|imagine|guess|make (?:me laugh|sense|up)|write me a (?:joke|poem|haiku)|remind me (?:what|why|how|who))\b/;

const ABOUT: readonly Phrase[] = [
  [/\b(?:my|our|the|any) (?:\w+ )?(?:calendar|schedule|agenda|meetings?|appointments?)\b|\bon (?:my|our) calendar\b|\b(?:am i|are we) (?:free|busy)\b|\bmeetings? (?:do i|today|tomorrow|this|next)\b/, "Let me check your calendar.", "Checking your calendar."],
  [/\b(?:my|our|the|any|new|unread) (?:\w+ )?(?:e-?mails?|inbox|mail)\b|\bemail(?:ed)? me\b/, "Let me look at your email.", "Checking your email."],
  [/\b(?:my|our|the|any|new|unread) (?:\w+ )?(?:texts?|messages?|imessages?)\b|\btext(?:ed)? me\b/, "Let me look at your messages.", "Checking your messages."],
  [/\b(?:my|our) (?:\w+ )?(?:notes?|vault)\b/, "Let me look at your notes.", "Checking your notes."],
  [/\b(?:my|our) (?:\w+ )?(?:reminders?|to-?dos?|to-?do list|tasks?)\b/, "Let me look at your list.", "Checking your list."],
  [/\b(?:weather|forecast|news|headlines|flights?|near me|nearby|online|on the web|google|stock price|exchange rate|opening hours|open (?:now|today|on))\b|\blook (?:it|that|this|him|her|them) up\b/, "Let me look that up.", "Looking that up."],
  [/\b(?:files?|folders?|documents?|docs?|pdfs?|spreadsheets?|photos?|pictures?|downloads?|desktop|repos?|branch|logs?|code)\b/, "Let me take a look.", "Having a look."],
];
const JOB = ["Sure, give me a moment.", "Okay, one moment."] as const;

const pick = (words: readonly string[], seed: string) => words[[...seed].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7) % words.length]!;

/** What to say at once, or null to leave the first word to the agent. */
export function opening(said: string, language = ""): string | null {
  if (language && !/^en\b/i.test(language)) return null;
  // what was asked last is what counts: "Nice. Can you book it?"
  const asked = said.toLowerCase().replace(/[’]/g, "'").split(/(?<=[.!?])\s+/).filter((s) => /\w/.test(s)).at(-1) ?? "";
  if (!asked || SAYS.test(asked)) return null;
  const does = DOES.test(asked);
  // putting something in the calendar isn't looking at it
  if (does && !/\b(?:check|find|look|open|read|search|summari[sz]e|compare)\b/.test(asked)) return pick(JOB, said);
  if (!does && !LOOKS.test(asked)) return null;
  const about = ABOUT.find(([is]) => is.test(asked));
  return about ? pick(about.slice(1) as string[], said) : does ? pick(JOB, said) : null;
}

/** "I'll check the folder for it.": the agent saying what `opening` has said already. */
export const announces = (sentence: string) =>
  sentence.length < 160 && /^(?:(?:ok|okay|sure|alright|got it|yes|absolutely|of course)[,.!]? )?(?:i['’]ll|i will|i['’]m (?:going to|checking|looking|pulling|opening)|let me|one (?:sec|second|moment)|checking|looking|pulling|give me a)\b/i.test(sentence);
