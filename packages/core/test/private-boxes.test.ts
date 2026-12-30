import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { NAMES_SECRET_SOURCE, PRIVATE_AUTOCOMPLETE, namesSecret } from "../src/index.ts";

const table: { private: string[]; ordinary: string[] } = JSON.parse(readFileSync(new URL("../src/private-boxes.json", import.meta.url), "utf8"));

describe("which boxes are private", () => {
  it.each(table.private)("%s is", (name) => expect(namesSecret(name)).toBe(true));
  it.each(table.ordinary)("%s isn't", (name) => expect(namesSecret(name)).toBe(false));
  it("is the same inside a page, where nothing can be imported", () => {
    const inPage = runInNewContext(`(${NAMES_SECRET_SOURCE})`) as (s: string) => boolean;
    for (const name of [...table.private, ...table.ordinary]) expect(inPage(name), name).toBe(namesSecret(name));
    expect(inPage(undefined as never)).toBe(false);
  });
  it("reads a page's own word for what a box is for", () => {
    for (const a of ["current-password", "section-a new-password", "one-time-code", "cc-number", "billing cc-csc", "cc-exp-month"]) expect(PRIVATE_AUTOCOMPLETE.test(a), a).toBe(true);
    for (const a of ["name", "cc-name", "cc-type", "email", "street-address", "off"]) expect(PRIVATE_AUTOCOMPLETE.test(a), a).toBe(false);
  });
});
