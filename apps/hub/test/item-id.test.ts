import { describe, expect, it } from "vitest";
import { itemId } from "../src/item-id.ts";

/** Which item a key names (item-id.ts): the same one under another key is found, and two different ones never count as one. */

const same = (...keys: string[]) => {
  const ids = keys.map(itemId);
  expect(ids, keys.join("  ")).not.toContain(null);
  expect(new Set(ids).size, `${keys.join("  ")}: ${ids.join("  ")}`).toBe(1);
};
/** None of these is the same thing as another one here. */
const apart = (...keys: string[]) => {
  const ids = keys.map(itemId).filter((id) => id !== null);
  expect(new Set(ids).size, `${keys.join("  ")}: ${ids.join("  ")}`).toBe(ids.length);
};

describe("the same item, whatever key names it", () => {
  it.each([
    ["Gmail", "gmail:1a232c4433368d43", "mcp:composio/1a232c4433368d43", "dinner-1a232c4433368d43", "GMAIL: 1A232C4433368D43", "gmail:1a232c4433368d43-rsvp", "email 1a232c4433368d43", "https://mail.google.com/mail/u/0/#inbox/1a232c4433368d43"],
    ["Google Calendar", "gcal:7cbh8rpc10lrc0ckih9tafss99", "mcp:composio/7cbh8rpc10lrc0ckih9tafss99", "calendar:7cbh8rpc10lrc0ckih9tafss99"],
    ["one day of a repeating event", "gcal:7cbh8rpc10lrc0ckih9tafss99_20261230t090000z", "mcp:google-calendar/7cbh8rpc10lrc0ckih9tafss99_20261230T090000Z"],
    ["Google Drive", "gdrive:1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms", "mcp:composio/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms"],
    ["Slack", "slack:C0123ABCD9:1735550012.123456", "mcp:composio/1735550012.123456", "https://acme.slack.com/archives/C0123ABCD9/p1735550012123456", "slack:C0123ABCD9:1735550012.123456-reply"],
    ["GitHub", "github:acme/site#12", "mcp:composio/acme/site#12", "review acme/site#12"],
    ["a GitHub id", "github:PR_kwDOJt5xYz5aBcD9eF12", "mcp:github/PR_kwDOJt5xYz5aBcD9eF12"],
    ["Linear, by its number", "linear:ENG-1234", "mcp:linear/eng-1234"],
    ["Linear, by its id", "linear:9cfb482a-81e3-4154-b5b9-2c805e70a02d", "mcp:composio/9cfb482a-81e3-4154-b5b9-2c805e70a02d"],
    ["Notion", "notion:1f2e3d4c-5b6a-7980-91a2-b3c4d5e6f708", "mcp:composio/1f2e3d4c5b6a798091a2b3c4d5e6f708", "https://www.notion.so/acme/Launch-plan-1f2e3d4c5b6a798091a2b3c4d5e6f708", "launch-plan-1f2e3d4c-5b6a-7980-91a2-b3c4d5e6f708"],
    ["Stripe", "stripe:in_1OabcDEFghiJKL2mnOPQrst9", "mcp:stripe/in_1OabcDEFghiJKL2mnOPQrst9"],
    ["a message in an app that numbers them", "inbox:msg-2", "mcp:inbox/msg-2"],
    ["a post", "x:1868012345678901234", "mcp:composio/1868012345678901234"],
  ])("%s", (_app, ...keys) => same(...keys));
});

describe("different things that only look alike", () => {
  it.each([
    ["the same day", "bill:2026-12-30", "meeting:2026-12-30", "20261230", "rent-2026-12-30", "mcp:bank/2026-12-30", "essay-due-2026-12-30", "call:20261230"],
    ["the same time", "bill:2026-12-30t09:00:00z", "meeting:2026-12-30T09:00:00Z", "standup-20261230T090000Z", "gym:20261230t090000z", "flight:2026-12-30t09:00", "call:20261230090000", "backup:20261230090000123"],
    ["the same moment, as computers write it", "call:1798621200", "meeting:1798621200", "a:1798621200000", "b:1798621200000", "c:1798621200000000", "d:1798621200000000"],
    ["the same amount", "invoice:$1,234.56", "refund:$1,234.56", "rent:1200", "deposit:1200", "bank/12345678.90", "paypal:12345678.90", "fee:eur1234567890"],
    ["the same version", "update:v1.2.3-beta4", "bug:v1.2.3-beta4", "node-22.23.2", "deploy:22.23.2", "ios:26.1.2", "release-2026.12.30-1", "notes:2026.12.30-1"],
    ["the same number", "call:+15551234567", "text:+15551234567", "order-1234567890", "parcel:1234567890", "room-204", "meeting:room-204", "server:192.168.100.200", "backup:192.168.100.200"],
    ["the same person", "gmail:maria.garcia1987@example.com", "slack:maria.garcia1987@example.com", "invite-garcia1987", "birthday:garcia1987"],
    ["the same thing in a few words", "price:iphone17pro256gb", "review:iphone17pro256gb", "q4-2026-budget", "essay:q4-2026-budget", "covid-19", "travel:covid-19", "flight-ba2490", "refund:flight-ba2490", "calendar:dec-30", "mcp:calendar/dec-30", "gym:week-12"],
    ["the same channel", "slack:C0123ABCD9:lunch", "slack:C0123ABCD9:keys", "slack:c0123abcd9:1735550012.123456", "slack:c0123abcd9:1735550013.123456", "slack:c0123abcd9"],
    ["days of a repeating event", "gcal:7cbh8rpc10lrc0ckih9tafss99_20261230t090000z", "gcal:7cbh8rpc10lrc0ckih9tafss99_20261231t090000z", "gcal:7cbh8rpc10lrc0ckih9tafss99", "gcal:5f1d7f3e8b3c4a0017a1b2c3d4e5f607_20261230", "gcal:5f1d7f3e8b3c4a0017a1b2c3d4e5f607_20261231"],
    ["pages made in the same moment", "notion:1f2e3d4c-5b6a-7980-91a2-b3c4d5e6f708", "notion:1f2e3d4c-5b6a-7980-91a2-b3c4d5e6f709", "notion:1f2e3d4c-5b6a-7980-8001-b3c4d5e6f708"],
    ["two things in one folder", "trello:5f1d7f3e8b3c4a0017a1b2c3/5f1d7f3e8b3c4a0017a1b2c4", "trello:5f1d7f3e8b3c4a0017a1b2c3/5f1d7f3e8b3c4a0017a1b2c5", "trello:5f1d7f3e8b3c4a0017a1b2c3"],
    ["mail in one Outlook folder", "mcp:outlook/AAMkAGI2NGVhZTVlLTI1OGMtNDI4My1iZmE5LTA5OGJiZGEzMTc0YQBGAAAAAADUuTJK1K9aTpCdqXop+4NaBwCd9nJ/tVysQos2hTfspaWRAAAAAAEJ=", "mcp:outlook/AAMkAGI2NGVhZTVlLTI1OGMtNDI4My1iZmE5LTA5OGJiZGEzMTc0YQBGAAAAAADUuTJK1K9aTpCdqXop+4NaBwCd9nJ/tVysQos2hTfspaWRAAAAAAEK="],
    ["issues with one number", "github:acme/site#12", "github:acme/shop#12", "github:acme/site#1", "linear:eng-12", "jira:eng-12", "linear:eng-123", "github:acme/site#12-comment-7", "github:acme/site#12-comment-8", "https://acme.com/page#12", "https://shop.com/page#12"],
  ])("%s", (_what, ...keys) => {
    apart(...keys);
  });

  it("goes by the key alone when its end is cut off", () => {
    const long = (end: string) => `mcp:outlook/${"AAMkAGI2NGVhZTVlLTI1OGMt".repeat(9)}${end}`;
    expect(itemId(long("x1y2z3"))).toBeNull();
  });

  it("says nothing about keys in plain words", () => {
    for (const key of ["essay-due-friday", "watching:composio", "reply to Dana", "", "  ", ":", "mcp:composio/"]) expect(itemId(key), key).toBeNull();
  });
});
