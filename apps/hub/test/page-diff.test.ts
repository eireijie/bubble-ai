import { describe, expect, it } from "vitest";
import { addedLines, asksToSignIn, lineKey, pageLines, readPage } from "../src/page-diff.ts";

const issues = (titles: string[], ago = "3 hours ago") => `<!doctype html><html><head><title>Issues</title><script>window.nonce="${Math.random()}"</script><style>.a{}</style></head>
<body><nav><a href="/">Home</a> <a href="/issues">Issues</a></nav><main><h1>Issues · octo/hello</h1>
<p>Track bugs and feature requests for the hello project. Search all issues, filter by label, or open a new one.</p>
<ul>${titles.map((t, i) => `<li><a href="/issues/${i}">${t}</a><span> opened ${ago} by mona</span></li>`).join("")}</ul>
<footer>&copy; 2026 Example &mdash; terms and privacy</footer></main></body></html>`;

describe("reading a page without a model", () => {
  it("keeps the text a person sees, one line per block, without scripts or times that only say how long ago", () => {
    const lines = pageLines(issues(["Login button broken on Safari", "Add dark mode"]));
    expect(lines).toContain("Issues · octo/hello");
    expect(lines).toContain("Login button broken on Safari opened by mona");
    expect(lines.join("\n")).not.toMatch(/nonce|\.a\{\}|ago/);
    expect(lines).toContain("© 2026 Example — terms and privacy");
  });

  it("finds only lines that were added, not ones whose relative time moved on", () => {
    const before = pageLines(issues(["Login button broken on Safari"])).map(lineKey);
    expect(addedLines(before, pageLines(issues(["Login button broken on Safari"], "5 hours ago")))).toEqual([]);
    expect(addedLines(before, pageLines(issues(["Crash when saving a draft", "Login button broken on Safari"], "a day ago")))).toEqual(["Crash when saving a draft opened by mona"]);
  });

  it("ignores dates and clock times that tick on every look, but not the words around them", () => {
    const status = (stamp: string, deploy = "Deploy #4412 to production: ok") => `<h1>Acme deploy status</h1><p>${deploy}</p><p>Last refreshed at ${stamp}</p><p>Region us-east-1: healthy, 12 instances</p><p>Released v2.10.1 to Marathon 5 region</p>`;
    const before = pageLines(status("2026-11-30 20:15:02 UTC")).map(lineKey);
    for (const stamp of ["2026-11-30 20:20:02 UTC", "2026-11-30T20:25:02.123Z", "Mon, 30 Nov 2026 20:30:00 GMT", "Nov 30, 2026 3:35 PM EST", "30 November 2026 at 15:40", "11/30/2026, 3:45 pm", "15:50:02", "1764535802"])
      expect(addedLines(before, pageLines(status(stamp))), stamp).toEqual([]);
    expect(pageLines(status("x"))).toContain("Released v2.10.1 to Marathon 5 region");
    expect(addedLines(before, pageLines(status("2026-11-30 21:00:00 UTC", "Deploy #4412 to production: failed, migration 0042 timed out")))).toEqual(["Deploy #4412 to production: failed, migration 0042 timed out"]);
  });

  it("hands sign-in pages, empty app shells and errors to the agent's browser", async () => {
    const reply = (body: string, init?: ResponseInit) => (async () => new Response(body, { headers: { "content-type": "text/html" }, ...init })) as unknown as typeof fetch;
    expect(asksToSignIn(`<form><input name=p type="password"></form>`)).toBe(true);
    expect(await readPage(reply(`<form>Sign in to continue<input type=password></form>`), "https://x.test")).toMatchObject({ ok: false, why: "it asks to sign in" });
    expect(await readPage(reply(`<div id=root></div><script src=app.js></script>`), "https://x.test")).toMatchObject({ ok: false });
    expect(await readPage(reply("nope", { status: 403 }), "https://x.test")).toMatchObject({ ok: false, why: "the site answered 403" });
    expect(await readPage((async () => { throw new Error("redirected"); }) as unknown as typeof fetch, "https://x.test")).toMatchObject({ ok: false, why: "redirected" });
    const ok = await readPage(reply(issues(["Login button broken on Safari", "Add dark mode", "Docs typo in README", "Flaky test on CI runners"])), "https://x.test");
    expect(ok.ok).toBe(true);
  });
});
