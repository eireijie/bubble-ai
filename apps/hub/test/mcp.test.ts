import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { WispClient } from "@bubble-ai/sdk";
import { createWispMcp } from "@bubble-ai/mcp/src/server.ts";
import { buildHub } from "../src/app.ts";
import type { Hub } from "../src/hub.ts";
import { makeRoomFor } from "./room.ts";

let dir: string;
let close: () => Promise<void>;
let mcp: Client;
let hub: Hub;
let owner: WispClient;
let agentId: string;

/** A plain chat room: the API only makes teams of two or more agents. */
const room = async (body: Parameters<typeof makeRoomFor>[2]) => (await makeRoomFor(hub, owner, body)).data;

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "wisp-mcp-"));
  const built = await buildHub({ dataDir: dir, setupCode: false });
  const { app } = built;
  hub = built.hub;
  await app.listen({ port: 0, host: "127.0.0.1" });
  const url = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  close = () => app.close();

  const setup = await (await fetch(url + "/api/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "me@example.com", name: "Me", password: "password123", features: "everything" }) })).json();
  owner = new WispClient({ url, token: setup.token });
  await room({ name: "general" });
  const agent = await owner.request("POST", "/api/agents", { handle: "scout", name: "Scout", harness: "claude-code" });
  await owner.request("POST", "/api/agents", { handle: "helper", name: "Helper", harness: "codex" });
  agentId = agent.id;
  const { token } = await owner.request("POST", `/api/agents/${agent.id}/token`);

  const server = await createWispMcp(new WispClient({ url, token }));
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  mcp = new Client({ name: "test", version: "0" });
  await mcp.connect(b);
});

afterAll(async () => {
  await mcp?.close();
  await close();
  await fs.rm(dir, { recursive: true, force: true });
});

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await mcp.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
  return { text: r.content.map((c) => c.text).join("\n"), isError: !!r.isError };
};

describe("wisp-mcp", () => {
  it("exposes the tool set", async () => {
    const names = (await mcp.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual([
      "agent_create",
      "agents_list",
      "approval_request",
      "branch_merge",
      "bubble_guide",
      "chat_channels",
      "chat_react",
      "chat_read",
      "chat_send",
      "chat_status",
      "connect_suggest",
      "connected_apps",
      "discussion_start",
      "drive_edit",
      "drive_list",
      "drive_move",
      "drive_read",
      "drive_share_to_chat",
      "drive_write",
      "file_download",
      "file_upload",
      "file_view",
      "followup_cancel",
      "followup_list",
      "followup_set",
      "harness_settings",
      "harness_settings_change",
      "memory_append",
      "memory_context",
      "memory_forget",
      "memory_handoff",
      "memory_list",
      "memory_move",
      "memory_read",
      "memory_recent",
      "memory_remember",
      "memory_search",
      "memory_share",
      "memory_tree",
      "memory_write",
      "message_person",
      "mod_check",
      "mod_list",
      "mod_propose",
      "mod_run",
      "next_check",
      "problem_report",
      "routine_list",
      "routine_save",
      "session_list",
      "session_stop",
      "settings_change",
      "settings_read",
      "setup_step",
      "skill_save",
      "task_delegate",
      "task_list",
      "task_update",
      "team_create",
      "team_run",
      "team_setup",
      "teams_list",
      "vault_fetch",
      "vault_list",
      "vault_read",
      "watch_list",
      "watch_start",
      "watch_stop",
      "widget_list",
      "widget_remove",
      "widget_set",
    ]);
  });

  it("chats", async () => {
    expect((await call("chat_send", { channel: "general", message: "hello from scout" })).text).toContain("Posted");
    expect((await call("chat_read", { channel: "#general" })).text).toContain("@scout: hello from scout");
    expect((await call("agents_list")).text).toContain("@helper");
    const id = (await call("chat_read", { channel: "general" })).text.match(/\[(msg_[^\]]+)\]/)![1];
    expect((await call("chat_react", { message_id: id, emoji: "✅" })).text).toBe("Reacted ✅.");
    expect((await call("chat_react", { message_id: id, emoji: "lol" })).isError).toBe(true);
  });

  it("uses private and shared memory with the me/ shorthand", async () => {
    await call("memory_write", { path: "me/findings.md", content: "# Findings\nThe flux capacitor needs [[Welcome]]" });
    expect((await call("memory_read", { path: `agents/${agentId}/findings.md` })).text).toContain("flux capacitor");
    expect((await call("memory_search", { query: "flux" })).text).toContain(`agents/${agentId}/findings.md`);
    expect((await call("memory_read", { path: "shared/Welcome.md" })).text).toContain(`Linked from: agents/${agentId}/findings.md`);
    await call("memory_append", { path: "me/log", text: "- did a thing" });
    expect((await call("memory_list", { prefix: "me/" })).text).toContain("log.md");
    const helper = (await owner.agents()).find((a) => a.handle === "helper")!;
    expect((await call("memory_read", { path: `agents/${helper.id}/SOUL.md` })).isError).toBe(true);
  });

  it("fills in a note's header and hints at similar notes and links", async () => {
    await call("memory_write", { path: "shared/projects/apollo.md", content: "# Apollo\nThe launch site rebuild." });
    await call("memory_write", { path: "shared/projects/apollo-launch-plan.md", content: "# Apollo launch plan\nLaunch the rebuilt site on November 3 after the content freeze and QA pass." });
    const r = await call("memory_write", { path: "shared/projects/apollo-launch.md", content: "# Apollo launch\nWe launch the rebuilt site November 3, after QA and the content freeze." });
    expect(r.text).toBe(
      // it linked nothing, so Bubble AI linked what it mentions and the note it's closest to
      "Saved shared/projects/apollo-launch.md.\nIt linked to nothing, so Bubble AI added \"Related: [[apollo]], [[apollo-launch-plan]]\". Change it if a better note fits.\nSimilar notes (if it's the same idea, merge into one and delete the other):\n- shared/projects/apollo-launch-plan.md (Apollo launch plan)",
    );
    const saved = (await call("memory_read", { path: "shared/projects/apollo-launch.md" })).text;
    expect(saved).toMatch(/^---\ntype: project\ncreated: \d{4}-\d\d-\d\d\nupdated: \d{4}-\d\d-\d\d\n---\n\n# Apollo launch/);
    expect((await call("memory_append", { path: "me/journal/2026-10-17", text: "- Planned the Apollo launch" })).text).toBe(`Appended to agents/${agentId}/journal/2026-10-17.\nMentions you could link: [[apollo-launch]], [[apollo]]`);

    // a person's edit in Bubble AI is saved exactly as typed
    await owner.writeNote("shared/projects/apollo.md", "# Apollo\nEdited by hand.");
    expect((await owner.readNote("shared/projects/apollo.md")).content).toBe("# Apollo\nEdited by hand.");
  });

  it("shares a note with another agent", async () => {
    await call("memory_write", { path: "me/handoff.md", content: "# Handoff" });
    expect((await call("memory_share", { path: "me/handoff", with: "@helper" })).text).toBe(`Shared agents/${agentId}/handoff.md with @helper (read-only).`);
    const rules = await owner.request<any[]>("GET", "/api/access/rules");
    expect(rules.some((r) => r.path === `agents/${agentId}/handoff.md` && r.subject.kind === "agent")).toBe(true);
    expect((await call("memory_share", { path: "shared/Welcome.md", with: "@nobody" })).isError).toBe(true);
  });

  it("remembers things about people and knows its teams", async () => {
    const saved = await call("memory_remember", { kind: "preference", text: "Likes tea, not coffee" });
    expect(saved.text).toMatch(/^Remembered \(preference\) about Me in people\/usr_[\w-]+\/preferences\/likes-tea-not-coffee\.md\.$/);
    expect((await call("memory_remember", { kind: "preference", text: "likes tea not coffee" })).text).toContain("Not saved");
    expect((await call("memory_context")).text).toContain("Likes tea, not coffee");
    const p = saved.text.match(/in (\S+)\.$/)![1];
    expect((await call("memory_forget", { path: p })).text).toBe(`Forgot ${p}.`);
    const helperId = (await owner.agents()).find((a) => a.handle === "helper")!.id;
    await owner.request("POST", "/api/channels", { name: "scouts", settings: { team: { nodes: [{ agentId, lead: true, x: 0, y: 0, role: "Scout" }, { agentId: helperId, lead: false, x: 0, y: 0 }], edges: [{ from: agentId, to: helperId }], folder: "teams/scouts" } } });
    expect(JSON.parse((await call("teams_list")).text)[0]).toMatchObject({ channel: "#scouts", leads: ["@scout"], memory: "teams/scouts/", members: [{ agent: "@scout", role: "Scout" }, { agent: "@helper" }] });
    expect(JSON.parse((await call("agents_list")).text).find((a: any) => a.handle === "@scout").teams).toEqual(["#scouts"]);
  });

  it("delegates tasks and moves files", async () => {
    expect((await call("task_delegate", { to: "@helper", title: "Check", brief: "check it" })).text).toMatch(/Created task task_/);
    const local = path.join(dir, "report.txt");
    await fs.writeFile(local, "report body");
    const up = (await call("file_upload", { local_path: local })).text;
    const fileId = up.match(/file id (file_[\w-]+)/)![1];
    const down = await call("file_download", { file_id: fileId, dest_dir: path.join(dir, "dl") });
    expect(await fs.readFile(path.join(dir, "dl", "report.txt"), "utf8")).toBe("report body");
    expect(down.text).toContain("Saved");
  });

  it("reads a note's links both ways, and finds [[Name With Spaces]] by its file name", async () => {
    await owner.writeNote("shared/topics/cloudflare-pages.md", "# Cloudflare Pages\nWhere the site is hosted.");
    await call("memory_write", { path: "me/deploy.md", content: "# Deploy\nShip to [[Cloudflare Pages]], then tell [[Ops Rota]]. #deploy" });
    const read = (await call("memory_read", { path: "me/deploy.md" })).text;
    expect(read).toContain("Links to: shared/topics/cloudflare-pages.md");
    expect(read).toContain("Not written yet: [[ops rota]]");
    expect((await call("memory_read", { path: "shared/topics/cloudflare-pages.md" })).text).toContain(`Linked from: agents/${agentId}/deploy.md`);
  });

  it("searches with Obsidian's operators", async () => {
    expect((await call("memory_search", { query: "tag:#deploy" })).text).toContain(`agents/${agentId}/deploy.md`);
    expect((await call("memory_search", { query: "ship path:shared" })).text).toBe("No matches.");
    expect((await call("memory_search", { query: '"where the site" file:cloudflare pages' })).text).toContain("shared/topics/cloudflare-pages.md");
  });

  it("moves a note and fixes the links to it", async () => {
    await call("memory_write", { path: "shared/topics/cdn.md", content: "# CDN\nCaching in front of the site." });
    await call("memory_write", { path: "me/caching.md", content: "# Caching\nSee [[cdn#Rules|the CDN rules]] and [[cloudflare-pages]]." });
    const moved = await call("memory_move", { from: "shared/topics/cdn.md", to: "shared/topics/content-delivery.md" });
    expect(moved.text).toBe(`Moved shared/topics/cdn.md to shared/topics/content-delivery.md.\nUpdated links in: agents/${agentId}/caching.md`);
    expect((await call("memory_read", { path: "me/caching.md" })).text).toContain("See [[content-delivery#Rules|the CDN rules]] and [[cloudflare-pages]].");
    // a "to" folder keeps the name
    expect((await call("memory_move", { from: "me/caching.md", to: "me/archive/" })).text).toBe(`Moved agents/${agentId}/caching.md to agents/${agentId}/archive/caching.md.`);
  });

  it("shows the shape of memory and what changed lately", async () => {
    const tree = (await call("memory_tree")).text;
    expect(tree).toMatch(/^\d+ notes you can read:/);
    expect(tree).toMatch(new RegExp(`\\n  agents/ \\(\\d+ notes\\)\\n    ${agentId}/ \\(\\d+ notes, you\\)`));
    expect(tree).toMatch(/\n    topics\/ \(\d+ notes\)/);
    const inside = (await call("memory_tree", { folder: "shared/topics" })).text;
    expect(inside).toContain("shared/topics/ (2 notes)");
    expect(inside).toContain("  - content-delivery.md (CDN)");
    expect((await call("memory_tree", { folder: "nowhere" })).text).toBe("Nothing you can read in nowhere/.");

    const recent = (await call("memory_recent", { folder: "shared/topics" })).text;
    expect(recent.split("\n")[0]).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d @scout \(you\) renamed shared\/topics\/content-delivery\.md \(was shared\/topics\/cdn\.md\): Move /);
    expect(recent).toMatch(/Me added shared\/topics\/cloudflare-pages\.md/);
    expect((await call("memory_recent", { since: "2999-01-01" })).text).toBe("No changes.");
    expect((await call("memory_recent", { since: "not a date" })).isError).toBe(true);
  });

  it("hands information to another agent until it has read it", async () => {
    const helper = (await owner.agents()).find((a) => a.handle === "helper")!;
    const { token } = await owner.request("POST", `/api/agents/${helper.id}/token`);
    const asHelper = new WispClient({ url: owner.url, token });
    await call("memory_write", { path: "me/research/pricing.md", content: "# Pricing research\nCompetitors charge 20 a seat. [[cloudflare-pages]]" });
    expect((await asHelper.readNote(`agents/${agentId}/research/pricing.md`).catch((e) => e.status))).toBe(403);

    const r = await call("memory_handoff", { to: "@helper", title: "Pricing is ready", text: "Use the per-seat numbers for the deck.", links: ["me/research/pricing.md"] });
    const p = r.text.match(/ in (\S+)\. /)![1];
    expect(p).toMatch(new RegExp(`^agents/${agentId}/handoffs/\\d{4}-\\d\\d-\\d\\d-pricing-is-ready\\.md$`));
    expect(r.text).toContain(`Also shared with them: agents/${agentId}/research/pricing.md`);
    const note = await asHelper.readNote(p).then((n) => n.content);
    expect(note).toMatch(/^---\ntype: handoff\nfrom: "@scout"\nto: "@helper"\ncreated: \d{4}-\d\d-\d\d\n---\n\n# Pricing is ready\n\nUse the per-seat numbers for the deck\.\n\nLinks: \[\[agents\/.+\/research\/pricing\]\]\n$/);
    // the linked private note came along
    expect((await asHelper.readNote(`agents/${agentId}/research/pricing.md`)).content).toContain("20 a seat");
  });

  it("lists a handoff in the recipient's context until it opens it", async () => {
    const helper = (await owner.agents()).find((a) => a.handle === "helper")!;
    const { token } = await owner.request("POST", `/api/agents/${helper.id}/token`);
    const asHelper = new WispClient({ url: owner.url, token });
    const r = await call("memory_handoff", { to: "@helper", title: "Deploy notes", text: "The site deploys from main." });
    const p = r.text.match(/ in (\S+)\. /)![1];
    const before = (await asHelper.memoryContext()).text;
    expect(before).toContain("## Handed to you");
    expect(before).toContain(`- ${p}: Deploy notes (from @scout, `);
    expect(before).toContain("— The site deploys from main.");
    // not in the sender's own context, and not for agents it wasn't handed to
    expect((await call("memory_context")).text).not.toContain("Handed to you");
    await asHelper.readNote(p);
    const after = (await asHelper.memoryContext()).text;
    expect(after).not.toContain(p);

    // to a team: every member sees it, the sender doesn't; to yourself or nobody: refused
    const team = await call("memory_handoff", { to: "#scouts", title: "Team heads-up", text: "Standup moves to 10." });
    expect(team.text).toContain("to #scouts in ");
    expect((await asHelper.memoryContext()).text).toContain("Team heads-up");
    expect((await call("memory_context")).text).not.toContain("Team heads-up");
    expect((await call("memory_handoff", { to: "@scout", title: "x", text: "y" })).isError).toBe(true);
    expect((await call("memory_handoff", { to: "@nobody", title: "x", text: "y" })).isError).toBe(true);
  });
});
