import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { REPORT_ADDRESS, parseReportAddress, reportInbox } from "@bubble-ai/core";
import { WispClient } from "@bubble-ai/sdk";
import { REPO_ROOT } from "@bubble-ai/update";
import { createWispMcp } from "@bubble-ai/mcp/src/server.ts";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";
import { Scrubber, suspects } from "../src/share-scrub.ts";

vi.setConfig({ testTimeout: 40_000, hookTimeout: 40_000 });

/** A stand-in for the developer's form: takes what Google's formResponse address takes, and keeps it. */
const got: { url: string; type: string; text: string; raw: string }[] = [];
let answer = 200;
/** a closed form leads to another page */
let closed = false;
const inbox = http.createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    if (req.url!.endsWith("/closedform")) return void res.writeHead(200).end("No longer accepting responses");
    const raw = Buffer.concat(chunks).toString("utf8");
    got.push({ url: req.url!, type: String(req.headers["content-type"]), raw, text: new URLSearchParams(raw).get("entry.42") ?? "" });
    if (closed) return void res.writeHead(302, { location: req.url!.replace("formResponse", "closedform") }).end();
    res.writeHead(answer, { "content-type": "text/html" }).end("Your response has been recorded.");
  });
});

let dir: string;
let built: Awaited<ReturnType<typeof buildHub>>;
let hub: Hub;
let owner: string;
let guest: string;
let ownerId: string;
let ws: string;
let scout: { id: string; token: string };
let dm: string;
let mcp: Client;
let port: number;

const call = async (method: string, url: string, body?: unknown, auth = owner) => {
  const r = await built.app.inject({ method: method as never, url, headers: auth ? { authorization: `Bearer ${auth}` } : {}, ...(body !== undefined ? { payload: body as never } : {}) });
  return { status: r.statusCode, data: r.json() as any };
};
const tool = async (args: Record<string, unknown>) => {
  const r = (await mcp.callTool({ name: "problem_report", arguments: args })) as { content: { text: string }[]; isError?: boolean };
  return { text: r.content.map((c) => c.text).join("\n"), isError: !!r.isError };
};
const pending = () => hub.store.approvals(ws, "pending");
/** What the agent was told once the card was answered. */
const told = () => vi.mocked(hub.answerApproval).mock.calls.at(-1)?.[2] ?? "";

beforeAll(async () => {
  await new Promise<void>((r) => inbox.listen(0, "127.0.0.1", r));
  port = (inbox.address() as { port: number }).port;
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-reports-"));
  built = await buildHub({ dataDir: dir, setupCode: false });
  hub = built.hub;
  await built.app.listen({ port: 0, host: "127.0.0.1" });
  const url = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  owner = (await call("POST", "/api/setup", { email: "owner@example.test", name: "Olive Tremblay", password: "Synthetic-1234!", features: "everything" }, "")).data.token;
  const me = (await call("GET", "/api/me")).data;
  ws = me.workspace.id;
  ownerId = me.user.id;
  const { code } = (await call("POST", "/api/invites", { role: "guest" })).data;
  guest = (await call("POST", "/api/invites/accept", { code, email: "g@example.test", name: "Gus", password: "password123" }, "")).data.token;
  const a = (await call("POST", "/api/agents", { name: "Scout", handle: "scout", harness: "codex", model: "gpt-test", greet: "later" })).data;
  scout = { id: a.id, token: (await call("POST", `/api/agents/${a.id}/token`)).data.token };
  dm = hub.store.dmChannel(ws, ownerId, scout.id).id;
  const [x, y] = InMemoryTransport.createLinkedPair();
  await (await createWispMcp(new WispClient({ url, token: scout.token }))).connect(x);
  mcp = new Client({ name: "test", version: "0" });
  await mcp.connect(y);
  vi.spyOn(hub, "answerApproval").mockImplementation(() => {});
});
beforeEach(() => {
  process.env.BUBBLE_REPORTS = `http://127.0.0.1:${port}/forms/d/e/abc-1_X/viewform?usp=pp_url&entry.42=report`;
  got.length = 0;
  answer = 200;
  closed = false;
  vi.mocked(hub.answerApproval).mockClear();
  (hub.reports as unknown as { sent: Map<string, number[]> }).sent.clear();
});
afterAll(async () => {
  delete process.env.BUBBLE_REPORTS;
  await mcp?.close();
  await built.app.close();
  inbox.close();
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const failRun = (error: string, channelId = dm) => {
  const m = hub.postMessage({ channelId, threadId: null, author: { kind: "user", id: ownerId }, body: "Hello", route: false });
  const runId = hub.store.createRun({ agentId: scout.id, channelId, threadId: null, triggerMessageId: m.id, hop: 0, requestedBy: ownerId });
  hub.store.db.prepare("UPDATE runs SET status = 'failed', error = ?, finished_at = ? WHERE id = ?").run(error, new Date().toISOString(), runId);
  return runId;
};

describe("the address reports go to", () => {
  it("is read from a Google Form's pre-filled link, and anything else is no address", () => {
    const at = { url: "https://docs.google.com/forms/d/e/1FAIp-Q_x/formResponse", field: "entry.77" };
    expect(parseReportAddress("https://docs.google.com/forms/d/e/1FAIp-Q_x/viewform?usp=pp_url&entry.77=report")).toEqual(at);
    expect(parseReportAddress(" https://docs.google.com/forms/d/e/1FAIp-Q_x/viewform?entry.77 ")).toEqual(at);
    const bad = ["", "nonsense", "https://docs.google.com/forms/d/e/x/viewform", "https://docs.google.com/forms/d/x/edit?entry.7=a", "http://docs.google.com/forms/d/e/x/viewform?entry.7=a", "https://docs.google.com.evil.example/forms/d/e/x/viewform?entry.7=a", "https://forms.gle/abc?entry.7=a"];
    for (const b of bad) expect(parseReportAddress(b), b).toBeNull();
    expect(reportInbox("off")).toBeNull();
    // the one every Bubble AI is released with
    expect(parseReportAddress(REPORT_ADDRESS)).not.toBeNull();
  });
});

describe("an agent reporting a problem", () => {
  const ask = { title: "drive_read fails on accents", what: "I read a file with an accent in its name and got an error.", error: `Error: ENOENT at ${REPO_ROOT}apps/hub/src/drive.ts:12\nopen /Users/olive/Taxes/résumé.pdf` };

  it("asks first, shows all of it, and sends exactly that on a yes", async () => {
    const r = await tool(ask);
    expect(r.isError, r.text).toBe(false);
    expect(got).toHaveLength(0);
    const [card] = pending();
    expect(card.report).toEqual({ title: ask.title });
    expect(card.details).toContain("bubble-ai/apps/hub/src/drive.ts:12");
    expect(card.details).not.toContain("Taxes");
    expect(card.details).toContain("Agent: Codex, gpt-test");
    // one at a time
    expect((await tool(ask)).text).toContain("already asked");

    expect((await call("POST", `/api/approvals/${card.id}/decide`, { approve: true })).status).toBe(200);
    await vi.waitFor(() => expect(told()).toContain("Sent:"));
    expect(got).toHaveLength(1);
    const { url, type, text, raw } = got[0];
    expect(url).toBe("/forms/d/e/abc-1_X/formResponse");
    expect(type).toContain("application/x-www-form-urlencoded");
    // the card held every word of it
    expect(card.details.endsWith(text)).toBe(true);
    expect(text).toContain("Written by the agent");
    for (const gone of ["Olive", "owner@example.test", "/Users/", os.hostname()]) expect(decodeURIComponent(raw)).not.toContain(gone);
  });

  it("sends nothing on a no", async () => {
    await tool(ask);
    await call("POST", `/api/approvals/${pending()[0].id}/decide`, { approve: false });
    await vi.waitFor(() => expect(told()).toContain("nothing was sent"));
    expect(got).toHaveLength(0);
  });

  it("only brings up its last failed reply from the chat it asks in", async () => {
    const other = hub.store.createChannel(ws, "elsewhere", "channel").id;
    failRun("SECRETPLAN went wrong in another chat", other);
    failRun("codex: stream disconnected");
    await tool(ask);
    const [card] = pending();
    expect(card.details).toContain("stream disconnected");
    expect(card.details).not.toContain("SECRETPLAN");
    await call("POST", `/api/approvals/${card.id}/decide`, { approve: false });
  });

  it("says so when the inbox can't be reached, and when there isn't one", async () => {
    answer = 500;
    await tool(ask);
    await call("POST", `/api/approvals/${pending()[0].id}/decide`, { approve: true });
    await vi.waitFor(() => expect(told()).toContain("wasn't sent"));
    process.env.BUBBLE_REPORTS = "off";
    const r = await tool(ask);
    expect(r.isError).toBe(true);
    expect(r.text).toContain("nowhere to send reports");
    expect(pending()).toHaveLength(0);
  });
});

describe("a person reporting a problem", () => {
  it("sees what will be sent, with secrets and names out, then sends just that", async () => {
    const key = `sk-${"a1B2".repeat(8)}`;
    // the key sits where the text gets shortened, so half of it must not be left
    const runId = failRun(`${"x".repeat(2480)} ${key} for olive@example.com`);
    const body = { what: "Scout stopped answering. My password: hunter22 didn't help, says Olive Tremblay.", runId };
    const seen = (await call("POST", "/api/reports/preview", body)).data;
    expect(got).toHaveLength(0);
    expect(seen.title).toBe("Scout stopped answering.");
    for (const gone of ["hunter22", "Olive", "sk-a1", "olive@example.com"]) expect(seen.text).not.toContain(gone);
    expect((await call("POST", "/api/reports", body)).data).toEqual({ ok: true });
    expect(got[0].text).toBe(`${seen.title}\n\n${seen.text}`);
  });

  const preview = async (what: string, runId?: string) => (await call("POST", "/api/reports/preview", { what, runId })).data as { title: string; text: string; look: string[] };
  const s = String.raw;

  it.each([
    // in quotes, a path goes on to the closing one
    [s`open '/Users/otremblay/Desktop/Divorce papers draft 2.pdf'`, "open '[file path]'"],
    [s`"/Users/otremblay/My Clients/Smith v Jones/notes.md"`, `"[file path]"`],
    [s`'/Users/otremblay/Olive's papers/Divorce papers' is gone`, "'[file path]' is gone"],
    [s`at read (/Users/otremblay/Divorce papers) again`, "at read ([file path]) again"],
    // without, over spaces while a slash or a file ending follows
    [s`It can't open /Users/otremblay/My Clients/Smith v Jones/notes.md today`, "It can't open [file path] today"],
    [s`C:\Users\Olive Tremblay\Documents\Bank statements 2026.xlsx is locked`, "[file path] is locked"],
    [s`Lost ~/Taxes/Statement (1).pdf and /Volumes/Back Up/old.zip`, "Lost [file path] and [file path]"],
    [s`Lost /Users/otremblay/Divorce papers v. final/x.pdf today`, "Lost [file path] today"],
    [s`cp /Users/otremblay/My\ Clients/Smith\ v\ Jones /tmp/x`, "cp [file path] [file path]"],
    [s`ls: /Users/otremblay/Divorce papers: No such file or directory`, "ls: [file path] No such file or directory"],
    [s`cd: no such file or directory: /Users/otremblay/Divorce papers`, "cd: no such file or directory: [file path]"],
    // after a colon or =, and C:/ too
    [s`PATH=/usr/bin:/Users/otremblay/.local/bin`, "PATH=/usr/bin:[file path]"],
    [s`The folder it ran in: PWD=/Users/otremblay/My Clients/Smith v Jones/a SHELL=/bin/zsh`, "The folder it ran in: PWD=[file path] SHELL=/bin/zsh"],
    [s`Look at C:/Users/otremblay/Documents/x.txt please`, "Look at [file path] please"],
  ])("takes out all of a path: %s", async (what, left) => {
    expect(await preview(what)).toMatchObject({ title: left, look: [] });
  });

  it.each([
    "It said yes/no and/or 1/2 on 12/30/2026, see https://docs.example.com/home/guide and GET /api/files",
    "tokens=1200, max_tokens=99, pinned=yes",
  ])("leaves ordinary words alone: %s", async (what) => {
    expect(await preview(what)).toMatchObject({ title: what, look: [] });
  });

  it.each([
    [s`I opened /Users/otremblay/x.txt and then picked yes/no in foo/bar`, "I opened [file path] and then picked yes/no in foo/bar"],
    [s`I looked in /Users/otremblay/Documents and got yes/no, and/or 1/2 from https://example.com/a/b`, "I looked in [file path] and got yes/no, and/or 1/2 from https://example.com/a/b"],
    [s`mkdir /Users/otremblay/foo failed at GET /api/files`, "mkdir [file path] failed at GET /api/files"],
    [`open /Users/otremblay/foo failed at ${REPO_ROOT}apps/hub/src/drive.ts:12`, "open [file path] failed at bubble-ai/apps/hub/src/drive.ts:12"],
    ["Tidy /Users/otremblay/Reports every Friday, ask me before you delete anything in out/old", "Tidy [file path] every Friday, ask me before you delete anything in out/old"],
    ["Run ~/bin/tool to check it. Then open the CRM/Leads page", "Run [file path] to check it."],
  ])("stops where a path stops: %s", async (what, left) => {
    expect(await preview(what)).toMatchObject({ title: left, look: [] });
  });

  it("takes the home folder's own name out wherever it stands alone, in every part", async () => {
    const seen = await preview("ssh otremblay@nas says no. So does id otremblay.", failRun("uid=501(otremblay) can't read /Users/otremblay/x.txt"));
    expect(seen.title).toBe("ssh [name]@nas says no.");
    expect(seen.text).not.toContain("otremblay");
    expect(seen.text).toContain("uid=501([name])");
    // one that's also a word is only taken out of the path
    expect((await preview("It will not open /home/will/x.txt")).title).toBe("It will not open [file path]");
  });

  it("takes out what a password, secret or token is set to, whatever it looks like", async () => {
    const seen = await preview(s`It broke. PASSWORD=correcthorse DB_PASSWORD="correct horse" SECRET=battery GITHUB_TOKEN=staple AWS_SECRET_ACCESS_KEY=abc {"token": "shorty"}`);
    expect(seen.text).toContain(s`PASSWORD=[hidden] DB_PASSWORD=[hidden] SECRET=[hidden] GITHUB_TOKEN=[hidden] AWS_SECRET_ACCESS_KEY=[hidden] {"token": [hidden]}`);
  });

  it("asks for a look at what still reads like a path", async () => {
    for (const what of ["Clients/Smith v Jones/notes.md is gone", s`\Documents\Bank statements`, "gcc -I/Users/otremblay/include", s`HOMEPATH=\Users\Olive`]) expect((await preview(what)).look, what).toContain("has what looks like the name of a file or folder");
  });

  it("is quick with long text", () => {
    const scrub = new Scrubber(hub, ws);
    const homes = Array.from({ length: 8000 }, (_, i) => `/home/n${i} `).join("");
    for (const bit of ["a", "a.", "a-", "a ", "/", "\\", "'", "(", "\n", "1.", "password", "password=", "secret_key_", "/home/", "/home/x ", "'/home/x ", "(/home/x (", "/home/x (a) ", "C:\\a b\\", "eyJ-", "[file path] a", "\\Aaa b", homes]) {
      for (const before of ["", "/home/x ", "'/home/x "]) {
        const text = (before + bit.repeat(Math.ceil(100_000 / bit.length))).slice(0, 100_000);
        const from = performance.now();
        suspects(scrub.clean(text));
        // hundredths of a second each; a pattern that starts over at every letter takes many seconds. "eyJ-" is the
        // check for keys every app shares (secrets.ts): over a second by itself, and more on a busy computer
        expect(performance.now() - from, `${before}${bit.slice(0, 20)}`).toBeLessThan(bit === "eyJ-" ? 20_000 : 4000);
      }
    }
  }, 90_000);

  it("can send a failed reply without a word", async () => {
    const runId = failRun(`stream disconnected before completion 123\nat ${REPO_ROOT}apps/node/src/runner.ts:212`);
    const seen = (await call("POST", "/api/reports/preview", { what: "", runId })).data;
    expect(seen.title).toBe("A reply failed: stream disconnected before completion 123");
    expect(seen.text).toContain("bubble-ai/apps/node/src/runner.ts:212");
    expect((await call("POST", "/api/reports", { what: "  ", runId })).data).toEqual({ ok: true });
    expect(got[0].text).toBe(`${seen.title}\n\n${seen.text}`);
  });

  it("needs a word when there's no failed reply, but shows what goes with it before that", async () => {
    const seen = (await call("POST", "/api/reports/preview", { what: "" })).data;
    expect(seen.title).toBe("");
    expect(seen.text).toMatch(/^Bubble AI /);
    expect(await call("POST", "/api/reports", { what: " " })).toMatchObject({ status: 400, data: { error: "Say what went wrong first." } });
    expect(got).toHaveLength(0);
  });

  it("is only for people who can see the chat, never guests or agents", async () => {
    expect((await call("POST", "/api/reports", { what: "Hi" }, guest)).status).toBe(403);
    expect((await call("POST", "/api/reports", { what: "Hi" }, scout.token)).status).toBe(403);
    expect((await call("POST", "/api/reports", { what: "Hi" }, "")).status).toBe(401);
    expect((await call("POST", "/api/reports/ask", { title: "a", what: "b" })).status).toBe(403);
    expect((await call("POST", "/api/reports", { what: "Hi", runId: "run_nope" })).status).toBe(404);
    expect(got).toHaveLength(0);
  });

  it("says so when the form is closed, though Google answers 200", async () => {
    closed = true;
    expect(await call("POST", "/api/reports", { what: "It broke" })).toMatchObject({ status: 503, data: { error: "The developer's inbox isn't taking reports right now." } });
  });

  it("stops after ten in an hour; ones that didn't arrive don't count", async () => {
    answer = 429;
    expect((await call("POST", "/api/reports", { what: "It broke" })).status).toBe(503);
    answer = 200;
    for (let i = 0; i < 10; i++) expect((await call("POST", "/api/reports", { what: `It broke ${i}` })).status).toBe(200);
    expect((await call("POST", "/api/reports", { what: "Again" })).status).toBe(429);
    expect(got).toHaveLength(11);
  });

  it("knows whether it can send at all", async () => {
    expect((await call("GET", "/api/reports")).data).toEqual({ on: true });
    process.env.BUBBLE_REPORTS = "off";
    expect((await call("GET", "/api/reports")).data).toEqual({ on: false });
    expect((await call("POST", "/api/reports", { what: "It broke" })).status).toBe(409);
  });
});
