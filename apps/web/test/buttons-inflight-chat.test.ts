import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { runOnce } from "../src/components/inflight.ts";

const read = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");

describe("runOnce", () => {
  it("ignores a second call while the first is in flight, and allows one after", async () => {
    const lock = { current: false };
    let n = 0;
    let release!: () => void;
    const slow = () => new Promise<void>((r) => (n++, (release = r)));
    const first = runOnce(lock, slow);
    const second = runOnce(lock, slow);
    expect(await second).toBeUndefined();
    expect(n).toBe(1);
    release();
    await first;
    const third = runOnce(lock, async () => "ok");
    expect(await third).toBe("ok");
  });
  it("lets go of the lock when the call fails", async () => {
    const lock = { current: false };
    await expect(runOnce(lock, async () => Promise.reject(new Error("no")))).rejects.toThrow("no");
    expect(await runOnce(lock, async () => 1)).toBe(1);
  });
});

describe("chat and channel buttons", () => {
  it("Ask an agent sends once at a time", () => {
    const s = read("components/AskAgent.tsx");
    expect(s).toMatch(/useInflight/);
    expect(s).toMatch(/disabled=\{!text\.trim\(\) \|\| sending\}/);
  });
  it("Channels: section dialog, browser, Leave and Unpin are guarded and report errors", () => {
    const s = read("components/Channels.tsx");
    expect(s).toMatch(/<Button type="submit" variant="primary" disabled=\{saving\}>/);
    expect(s).toMatch(/setOpenError\(\(e as Error\)\.message\)/);
    expect(s).toMatch(/disabled=\{leaving\}/);
    // an unpin error sits above the list; only a failed load replaces it
    expect(s).toMatch(/if \(error && !pins\) return/);
    expect(s).toMatch(/\{unpinError && /);
  });
  it("Get one and Disconnect are guarded", () => {
    const s = read("views/AgentSettings.tsx");
    expect(s).toMatch(/disabled=\{getting\}/);
    expect(s).toMatch(/disabled=\{removing\}/);
    expect(s).toMatch(/<Problem text=\{error\} \/>/);
  });
  it("Delete section reports a failure", () => {
    expect(read("components/ChatList.tsx")).toMatch(/try \{\s*await api\("DELETE", `\/api\/sections\/\$\{section\.id\}`\);[\s\S]*?catch \(e\) \{\s*alert/);
  });
  it("a chat image opens from a real button", () => {
    expect(read("views/ChannelView.tsx")).toMatch(/<button type="button" onClick=\{\(\) => setPreview\(true\)\} aria-label=\{`Open \$\{name\}`\}[^>]*>\s*<img/);
  });
});
