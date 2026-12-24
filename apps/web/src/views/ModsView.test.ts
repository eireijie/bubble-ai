import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { readPackage } from "./community.ts";

const example = fs.readFileSync(new URL("../../../../docs/examples/note-search.bubble-mod.json", import.meta.url), "utf8");

describe("the example tool in the docs", () => {
  it("can be added as it is, and says what's wrong once a part of it is broken", () => {
    const read = readPackage(example);
    expect("pkg" in read && read.pkg.name).toBe("Shared memory finder");
    const wrong = readPackage(JSON.stringify({ ...JSON.parse(example), version: "one" }));
    expect("problem" in wrong && wrong.problem).toMatch(/version/);
  });
});
