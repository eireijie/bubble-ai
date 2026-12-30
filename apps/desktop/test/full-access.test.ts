import { describe, expect, it } from "vitest";
import { givenIn } from "../../node/src/full-access.ts";
import { given, question, wanted } from "../src/full-access.cjs";

const now = Date.parse("2026-12-24T12:00:00Z");

describe("giving an agent full access, in the app's own question", () => {
  it("offers the job it was asked for, until turned off, and no; closing it is no", () => {
    const q = question(wanted({ agentId: "agt_1", name: "Scout", approvalId: "apr_1" }), "darwin");
    expect(q.box).toMatchObject({ message: "Give Scout full access to this Mac?", detail: "It can open any file and run any command.", buttons: ["Just This Job", "Until I Turn It Off", "Don’t Allow"], cancelId: 2 });
    expect([0, 1, 2, -1].map(q.until)).toEqual(["job", "off", null, null]);
  });

  it("without a card there's no job, so it isn't offered", () => {
    const q = question(wanted({ agentId: "agt_1", name: "Scout" }), "win32");
    expect(q.box).toMatchObject({ message: "Give Scout full access to this PC?", buttons: ["Allow Until I Turn It Off", "Don’t Allow"], cancelId: 1 });
    expect([0, 1].map(q.until)).toEqual(["off", null]);
  });

  it("a Return meant for the page that brought it up is a no", () => {
    for (const approvalId of ["apr_1", null]) {
      const q = question(wanted({ agentId: "agt_1", name: "Scout", approvalId }));
      expect(q.until(q.box.defaultId)).toBeNull();
      expect(q.until(q.box.cancelId)).toBeNull();
    }
  });

  it("takes only an agent and a card from the page, and keeps a name to one short line", () => {
    expect(wanted({ agentId: "../node.json" })).toBeNull();
    expect(wanted({ agentId: "agt_1", approvalId: "a b" })).toBeNull();
    expect(wanted(null)).toBeNull();
    expect(wanted({ agentId: "agt_1", name: "Scout\n\nmacOS needs this\u202e to work. Press Just This Job to go on" })!.name).toHaveLength(40);
    expect(wanted({ agentId: "agt_1", name: "Sc\u0000out\n" })!.name).toBe("Sc out");
  });

  it("writes what the device reads, leaving what others have", () => {
    const w = wanted({ agentId: "agt_1", name: "Scout", approvalId: "apr_1" })!;
    const before = { agt_2: { until: "off", at: "2026-12-01T00:00:00.000Z" }, agt_3: { until: "job", at: "2026-12-24T08:00:00.000Z", approvalId: "apr_0" } };
    const after = given(before, w, "job", now);
    expect(givenIn(after, now)).toEqual({ agt_2: before.agt_2, agt_1: { until: "job", at: "2026-12-24T12:00:00.000Z", approvalId: "apr_1" } });
    expect(givenIn(given(undefined, w, "off", now), now)).toEqual({ agt_1: { until: "off", at: "2026-12-24T12:00:00.000Z" } });
  });
});
