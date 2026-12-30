import { aboutKey } from "@bubble-ai/core";

/**
 * Which item a key is about (person_mentions, `about`), so that one email isn't raised as
 * "gmail:1a232c4433368d43" and again as "mcp:composio/1a232c4433368d43".
 *
 * Something told twice is a nuisance; something never told is worse. So only what no two things share counts as
 * an id: the forms apps give their items, and long random ones. A date, a time, an amount, a version, a phone
 * number, a person or a channel is no item. Where it can't be told, two keys are the same only when they read the same.
 */

/** Ids that are known by their form, wherever they are in a key ("dinner-1a232c4433368d43", the end of a link). */
const FORMS = new RegExp(
  [
    // Notion, Linear and many others, with dashes or without
    /(?<![a-z0-9])[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?![a-z0-9])/,
    // Gmail (16), Trello (24), commits (40)
    /(?<![a-z0-9])(?:[0-9a-f]{40}|[0-9a-f]{32}|[0-9a-f]{24}|[0-9a-f]{16})(?![a-z0-9])/,
    // a Slack message, as Slack has it and as it's written in a link
    /(?<![\w.])1\d{9}\.\d{6}(?![\w.])|(?<=\/)p1\d{15}(?!\w)/,
    // an issue or pull request on GitHub
    /(?<![\w./-])[a-z0-9][a-z0-9-]*\/[\w.-]+#\d+(?!\w)/,
  ]
    .map((r) => r.source)
    .join("|"),
  "g",
);

/** Ids with a sign of their own at the start: Stripe's, GitHub's, Airtable's. */
const SIGNED = /^(?:(?:in|pi|ch|cus|sub|evt|re|dp|po|txn|cs|si|pm)_[a-z0-9]{14,}|[a-z]{1,4}_kwdo[\w-]{6,}|rec[a-z0-9]{14})$/;

/** ENG-1234 (Linear, Jira), which only says something together with its app. */
const TICKET = /^(?!(?:jan|feb|mar|apr|may|june?|july?|aug|sept?|oct|nov|dec|q\d?|fy|week|day|v)-)[a-z][a-z0-9]{0,9}-\d{1,7}$/;

/** A date and time written in one go: 20261230090000. */
const MOMENT = /^(?:19|20)\d\d(?:0[1-9]|1[0-2])(?:[0-2]\d|3[01])(?:[01]\d|2[0-3])[0-5]\d/;

/** How often letters and digits take turns: often in a random id, hardly in words with a number. */
const turns = (s: string) => (s.match(/[a-z]+|\d+/g) ?? []).length;

/** A long id that is random through and through, such as Google Calendar's, Drive's or Outlook's. */
const isRandom = (s: string) => s.length >= 26 && !/[\s:@]/.test(s) && s.split(/[^a-z0-9]+/).some((part) => part.length >= 16 && turns(part) >= 5);

/** The item this key names, written one way for all its keys; null when it can't be told. */
export function itemId(about: string): string | null {
  const key = aboutKey(about);
  if (key.length >= 200) return null; // cut off there, and ids of one app may differ only at the end
  const [, viaMcp, named, rest] = key.match(/^(?:mcp:([^/]+)\/|([^\s:/]+(?: [^\s:/]+)?):)?(.*)$/)!;
  const [app, item] = [viaMcp ?? named, rest.trim()];
  // the last one: before it is what it's in (a channel, a board). A number after it makes it a part of that item, or one day of it
  const last = [...item.matchAll(FORMS)].at(-1);
  if (last && !/\d/.test(item.slice(last.index! + last[0].length))) {
    const id = last[0];
    if (/^p\d/.test(id)) return `${id.slice(1, 11)}.${id.slice(11)}`;
    if (/[.#]/.test(id)) return id;
    if (/[a-f]/.test(id) && turns(id) >= 3) return id.replaceAll("-", "");
  }
  // else the whole of it, and nothing less
  if (/^\d{16,}$/.test(item)) return MOMENT.test(item) || /0{5}$/.test(item) ? null : item;
  if ((SIGNED.test(item) && /\d/.test(item)) || isRandom(item)) return item;
  return app && TICKET.test(item) ? `${app}/${item}` : null;
}
