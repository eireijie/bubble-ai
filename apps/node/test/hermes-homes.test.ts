import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, expect, it } from "vitest";
import { HermesHomes } from "../src/hermes-homes.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-homes-"));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
const make = <T extends { dir: string }>(h: T): T => (fs.mkdirSync(h.dir, { recursive: true }), h);

it("a chat keeps its folder while it goes on, over a restart too, and it goes with the chat", () => {
  const dir = path.join(root, "a"), chats = new Set(["one", "two"]);
  let homes = new HermesHomes(dir, (k) => chats.has(k));
  const one = make(homes.take("one")), two = make(homes.take("two"));
  expect(one.dir).not.toBe(two.dir);
  one.done();
  two.done();
  homes = new HermesHomes(dir, (k) => chats.has(k));
  const again = homes.take("one");
  expect(again.dir).toBe(one.dir);
  again.done();
  chats.delete("two");
  // and one a crash set aside
  fs.mkdirSync(path.join(dir, ".0123456789.before"));
  fs.mkdirSync(path.join(dir, "someone-elses"));
  homes.take("one").done();
  expect(fs.readdirSync(dir).sort()).toEqual([path.basename(one.dir), "homes.json", "someone-elses"].sort());
});

it("a run beside the chat's own, or one that won't go on, gets a folder that goes when it ends", () => {
  const homes = new HermesHomes(path.join(root, "b"), () => true);
  const chat = make(homes.take("chat")), beside = make(homes.take("chat")), once = make(homes.take(null));
  expect(new Set([chat.dir, beside.dir, once.dir]).size).toBe(3);
  beside.done();
  once.done();
  expect([chat, beside, once].map((h) => fs.existsSync(h.dir))).toEqual([true, false, false]);
  // still the chat's own at work
  expect(homes.take("chat").dir).not.toBe(chat.dir);
  chat.done();
  expect(homes.take("chat").dir).toBe(chat.dir);
});

it("what was brought up before a chat began becomes the chat's", () => {
  const homes = new HermesHomes(path.join(root, "c"), () => true);
  const next = homes.take("agent:dm:main:next");
  next.done();
  homes.adopt("agent:dm:main:next", "agent:dm:main:c1");
  expect(homes.take("agent:dm:main:c1").dir).toBe(next.dir);
  expect(homes.take("agent:dm:main:next").dir).not.toBe(next.dir);
});
