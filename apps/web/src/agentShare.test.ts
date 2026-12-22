import { beforeEach, describe, expect, it, vi } from "vitest";
import { AGENT_PACKAGE_MAX_BYTES, AGENT_SHARE_ALWAYS_LEFT_OUT } from "@bubble-ai/core";
import { api } from "./api.ts";
import type { AccessInfo } from "./access.ts";
import { NOT_AN_AGENT, TOO_BIG, extrasLeftOut, hiddenLine, importShared, mayShare, plainText, reachLine, readAgentFile, readShareLink, shareLink, warningLine, type SharedFound } from "./agentShare.ts";

vi.mock("./api.ts", () => ({ api: vi.fn() }));
beforeEach(() => vi.mocked(api).mockReset());

const CODE = "AB12C-DE34F-GH56J-KM78N";
const tail: AccessInfo["tailscale"] = { state: "missing", dnsName: null, serving: false, funnel: false };
const info = (more: Partial<AccessInfo> = {}): AccessInfo => ({ publicUrl: null, lan: [], download: "", hubPlatform: "darwin", tailscale: tail, ...more });
const file = (text: string, size = text.length) => ({ size, text: async () => text });

describe("the link", () => {
  it("is this Bubble AI's address and the code", () => {
    expect(shareLink("https://bubbles.example.com/", CODE)).toBe(`https://bubbles.example.com/#/shared/${CODE}`);
  });

  it("says when it wouldn't open everywhere", () => {
    expect(reachLine("http://localhost:4747", info())).toBe("The link only works on this computer.");
    expect(reachLine("http://192.168.1.20:4747", info())).toBe("The link only works on your home network.");
    expect(reachLine("http://bakery.local:4747", info())).toBe("The link only works on your home network.");
    expect(reachLine("https://mac.tail1.ts.net", info())).toBe("The link only works on your Tailscale devices.");
    expect(reachLine("https://mac.tail1.ts.net", info({ tailscale: { ...tail, funnel: true } }))).toBeNull();
    expect(reachLine("https://bubbles.example.com", info())).toBeNull();
  });

  it("reads a pasted link or a bare code, and nothing else", () => {
    expect(readShareLink(`  https://bubbles.example.com/#/shared/${CODE} `)).toEqual({ code: CODE, origin: "https://bubbles.example.com" });
    expect(readShareLink(CODE.toLowerCase())).toEqual({ code: CODE.toLowerCase(), origin: null });
    expect(readShareLink("ab12c de34f gh56j km78n")?.code).toBe("ab12c-de34f-gh56j-km78n");
    for (const no of ["", "hello", "https://example.com", "javascript:alert(1)", "#/shared/%", `#/shared/short`, `${CODE}x`]) expect(readShareLink(no), no).toBeNull();
  });
});

describe("a chosen file", () => {
  it("gives the package inside", async () => {
    expect(await readAgentFile(file('{"format":"bubble-agent/1"}'))).toEqual({ format: "bubble-agent/1" });
  });

  it("says when it isn't an agent or is too big", async () => {
    for (const no of ["not json", "[1]", "3", "null"]) await expect(readAgentFile(file(no))).rejects.toThrow(NOT_AN_AGENT);
    await expect(readAgentFile(file("{}", AGENT_PACKAGE_MAX_BYTES * 3 + 1))).rejects.toThrow(TOO_BIG);
    await expect(readAgentFile(file(JSON.stringify({ soul: "x".repeat(AGENT_PACKAGE_MAX_BYTES) })))).rejects.toThrow(TOO_BIG);
  });
});

describe("adding", () => {
  const found = { package: { skills: [{ name: "Invoices" }, { name: "Totals" }] }, plan: { hash: "h".repeat(64) } } as unknown as SharedFound;

  it("adds what was shown: the hash looked at, its skills, and only the add-ons ticked", async () => {
    await importShared({ code: CODE }, found, []);
    expect(api).toHaveBeenLastCalledWith("POST", "/api/agents/share/import", { code: CODE, hash: "h".repeat(64), skills: ["Invoices", "Totals"], mods: [] });
    await importShared({ package: { a: 1 } }, found, ["qa.tally"]);
    expect(api).toHaveBeenLastCalledWith("POST", "/api/agents/share/import", { package: { a: 1 }, hash: "h".repeat(64), skills: ["Invoices", "Totals"], mods: ["qa.tally"] });
  });
});

describe("what was taken out or needs a look", () => {
  it("lists only what is particular to this agent as left behind", () => {
    expect(extrasLeftOut({ leftOut: [...AGENT_SHARE_ALWAYS_LEFT_OUT, "Its photo"], hidden: [], warnings: [] })).toEqual(["Its photo"]);
  });

  it("puts it in plain words", () => {
    expect(hiddenLine({ what: "an email address", where: "its instructions", count: 1 })).toBe("An email address, taken out of its instructions");
    expect(hiddenLine({ what: "a file path", where: "its soul", count: 3 })).toBe("A file path (3), taken out of its soul");
    expect(warningLine({ where: "its soul", why: "has its own words" })).toBe("Its soul has its own words");
  });

  it("drops the marks that reorder text", () => {
    expect(plainText("safe\u202egnp.exe\u2066x\u2069\u200f")).toBe("safegnp.exex");
  });
});

describe("who sees Share", () => {
  it("is whoever the hub lets list its links", async () => {
    vi.mocked(api).mockResolvedValueOnce([]);
    expect(await mayShare("a1")).toBe(true);
    expect(api).toHaveBeenLastCalledWith("GET", "/api/agents/a1/share/codes");
    vi.mocked(api).mockRejectedValueOnce(new Error("only they can share it"));
    expect(await mayShare("a1")).toBe(false);
  });
});
