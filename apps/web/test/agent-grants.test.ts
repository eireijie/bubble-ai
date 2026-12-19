import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("../src/api.ts", () => ({ api: vi.fn(async () => ({})), uploadFile: vi.fn() }));
vi.mock("../src/theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false }));

import { GrantList, grantTargets, type Grant } from "../src/views/AgentWorkspaces.tsx";
import { ACCESS_LABEL, visitorName, type Visitor } from "../src/visitors.ts";
import type { Org } from "../src/orgs.ts";

const org = (id: string, name: string, role: Org["role"] = "owner", more: Partial<Org> = {}): Org => ({ id, name, role, members: 1, agents: 0, current: false, unread: false, ...more });
const grant = (workspaceId: string, workspaceName: string, access: Grant["access"] = "read"): Grant => ({ agentId: "agt_scout", workspaceId, workspaceName, access });
const noop = async () => {};
const render = (props: Partial<Parameters<typeof GrantList>[0]>) =>
  renderToStaticMarkup(createElement(GrantList, { agentName: "Scout", home: "Personal", grants: [], targets: [], personal: new Set<string>(), error: null, onGrant: noop, onRevoke: noop, ...props }));

describe("letting an agent into another workspace", () => {
  it("offers only workspaces the person owns, other than the agent's own, not already granted", () => {
    const orgs = [org("ws_home", "Personal", "owner", { current: true }), org("ws_shop", "Meadows Bakery"), org("ws_club", "Book club", "member"), org("ws_side", "Side")];
    expect(grantTargets(orgs, "ws_home", []).map((o) => o.id)).toEqual(["ws_shop", "ws_side"]);
    expect(grantTargets(orgs, "ws_home", [grant("ws_shop", "Meadows Bakery")]).map((o) => o.id)).toEqual(["ws_side"]);
    expect(grantTargets(null, "ws_home", [])).toEqual([]);
  });

  it("shows nothing when there's nothing to grant and nothing granted", () => {
    expect(render({})).toBe("");
  });

  it("names the agent, its own workspace, each target workspace and what it can do there", () => {
    const html = render({ grants: [grant("ws_shop", "Meadows Bakery", "edit"), grant("ws_side", "Side", "read")], targets: [org("ws_more", "More")] });
    expect(html).toContain("Other workspaces");
    expect(html).toContain("Scout from Personal");
    // what any grant reaches is said beside the list, so "write" includes the shared notes
    expect(html).toContain("public chats and shared notes");
    expect(html).toContain("Meadows Bakery");
    expect(html).toMatch(/aria-label="What Scout can do in Meadows Bakery"[^>]*>.*<option value="edit" selected="">Can read and write<\/option>/s);
    expect(html).toMatch(/aria-label="What Scout can do in Side"[^>]*>.*<option value="read" selected="">Can read<\/option>/s);
    expect(html).toContain('aria-label="Remove Scout from Meadows Bakery"');
    expect(html).toContain("Let into another workspace");
  });

  it("asks for the workspace and how far when adding", () => {
    const html = render({ targets: [org("ws_shop", "Meadows Bakery"), org("ws_side", "Side")], startAdding: true });
    expect(html).toMatch(/aria-label="Workspace"/);
    expect(html).toMatch(/<option value="ws_shop"[^>]*>Meadows Bakery<\/option>/);
    expect(html).toMatch(/aria-label="What it can do there"/);
    expect(html).toContain(">Add</button>");
  });

  it("keeps phone-sized hit areas on its controls", () => {
    const html = render({ grants: [grant("ws_shop", "Meadows Bakery")], targets: [] });
    expect(html).toMatch(/aria-label="What Scout can do in Meadows Bakery" class="[^"]*max-sm:h-11/);
    expect(html).toMatch(/aria-label="Remove Scout from Meadows Bakery" title="Remove" class="[^"]*max-sm:size-11/);
  });

  it("says visiting agents' names with where they're from", () => {
    const v: Visitor = { agentId: "agt_scout", name: "Scout", handle: "scout", appearance: null, fromWorkspace: { id: "ws_home", name: "Personal" }, access: "edit" };
    expect(visitorName(v)).toBe("Scout · Personal");
    expect(ACCESS_LABEL[v.access]).toBe("Can read and write");
    expect(ACCESS_LABEL.read).toBe("Can read");
  });
});
