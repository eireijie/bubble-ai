import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { useStore } from "../src/store.ts";
import { DeviceMore, RoleRow } from "../src/views/DevicePage.tsx";
import { roleLabel, roleOf, roleOptions, type NodeInfo } from "../src/views/deviceBits.tsx";

vi.mock("../src/api.ts", () => ({ api: vi.fn(() => new Promise(() => {})), uploadFile: vi.fn() }));
vi.mock("../src/theme.ts", () => ({ motionReduced: () => false, useAppearance: () => ({ resolvedMode: "light", mode: "light", setMode: vi.fn(), toggleMode: vi.fn() }) }));

const initial = useStore.getInitialState();
const saved = { me: initial.me, computers: initial.computers, agents: initial.agents };
afterEach(() => Object.assign(initial, saved));

const node = (more: Partial<NodeInfo> = {}): NodeInfo => ({ id: "mac", name: "Mac mini", ownerName: "Sam", mine: true, shared: false, role: "vms", kind: "compute", effectiveKind: "compute", paused: false, capabilities: { platform: "darwin", arch: "arm64", screen: { ok: true, detail: "" }, vm: { ok: true, detail: "" } }, online: true, lastSeen: null, agents: [], version: null, update: null, ...more });

describe("device roles", () => {
  it("uses the role set, else the hub's guess, and names it", () => {
    expect(roleOf({ kind: null, effectiveKind: "server" })).toBe("server");
    expect(roleOf({})).toBe("personal");
    expect(roleLabel({ effectiveKind: "thin" })).toBe("Thin");
  });

  it("lets a device's owner set everything but Server", () => {
    const o = roleOptions({ mine: true }, false);
    expect(o.map((x) => x.label)).toEqual(["Server", "Compute", "Personal", "Thin"]);
    expect(o.filter((x) => x.disabled).map((x) => x.kind)).toEqual(["server"]);
    expect(o[0].reason).toMatch(/workspace owner/);
  });

  const enabled = (o: ReturnType<typeof roleOptions>) => o.filter((x) => !x.disabled).map((x) => x.kind);

  it("lets a workspace owner change only the Server on another person's Personal device, and says why for the rest", () => {
    const o = roleOptions({ mine: false, kind: "personal", ownerName: "Maya" }, true);
    expect(enabled(o)).toEqual(["server", "personal"]);
    expect(o.find((x) => x.kind === "compute")).toMatchObject({ disabled: true, reason: "Only Maya can change this." });
    expect(o.find((x) => x.kind === "thin")!.disabled).toBe(true);
  });

  it("lets only a workspace owner demote a Server", () => {
    expect(enabled(roleOptions({ mine: false, kind: "server", ownerName: "Maya" }, true))).toEqual(["server", "compute", "personal", "thin"]);
    const own = roleOptions({ mine: true, kind: "server" }, false);
    expect(enabled(own)).toEqual(["server"]);
    expect(own.find((x) => x.kind === "compute")!.reason).toMatch(/workspace owner/);
  });

  it("lets nobody else change a device that isn't theirs", () => {
    expect(enabled(roleOptions({ mine: false, kind: "compute" }, false))).toEqual(["compute"]);
  });

  it("locks the picker when nothing but the current role is allowed", () => {
    const html = renderToStaticMarkup(createElement(RoleRow, { node: node({ mine: false, kind: "compute", ownerName: "Maya" }), workspaceOwner: false, onPick: () => {} }));
    expect(html).toMatch(/<select[^>]*disabled/);
    expect(html).toContain("Only Maya can change this.");
  });

  it("shows only the chosen role's one-line caption", () => {
    const html = renderToStaticMarkup(createElement(RoleRow, { node: node(), workspaceOwner: true, onPick: () => {} }));
    expect(html).toContain("Always-on power for agents");
    expect(html).not.toContain("Your own laptop or desktop");
    expect(html).toContain("Server");
    expect(html).toContain("Thin");
  });

  it("disables Server in the select for a non-owner", () => {
    const html = renderToStaticMarkup(createElement(RoleRow, { node: node(), workspaceOwner: false, onPick: () => {} }));
    expect(html).toMatch(/<option value="server" disabled="" title="Only a workspace owner can choose Server\.">/);
    expect(html).not.toMatch(/<option value="compute"[^>]*disabled/);
  });

  it("says why where phones see it: in the option text and once under the row", () => {
    // a workspace owner on Sam's Personal device: only Server is theirs to pick
    const html = renderToStaticMarkup(createElement(RoleRow, { node: node({ mine: false, kind: null, effectiveKind: "personal", ownerName: "Sam" }), workspaceOwner: true, onPick: () => {} }));
    expect(html).toMatch(/<option value="compute" disabled=""[^>]*>Compute \(Only Sam can change this\)<\/option>/);
    expect(html).toMatch(/<option value="server"[^>]*>Server<\/option>/);
    // the row's own second line, not only the option (its tooltip and long text are hard to see on a phone)
    expect(html.replace(/<select[\s\S]*<\/select>/, "").match(/Only Sam can change this/g)).toHaveLength(1);
    // nothing disabled, nothing said
    expect(renderToStaticMarkup(createElement(RoleRow, { node: node(), workspaceOwner: true, onPick: () => {} }))).not.toContain("can change this");
  });

  const sheet = (n: NodeInfo, owner = true) => {
    initial.me = { kind: "user", role: owner ? "owner" : "member", user: { id: "sam", name: "Sam", email: "s@x.test", createdAt: "now" }, workspace: { id: "w", name: "Lab" }, prefs: { experience: "advanced", sendWith: "enter", clock: "auto", toolCalls: "collapsed" } };
    return renderToStaticMarkup(createElement(DeviceMore, { node: n, open: () => {}, refresh: async () => {} }));
  };

  it("keeps the role behind the … menu; running agents' own computers is a switch on the page itself (DevicePage.test.tsx)", () => {
    const html = sheet(node());
    expect(html).toContain('aria-label="What it&#x27;s for"');
    expect(html).not.toContain('aria-label="Kind"');
    expect(html).not.toContain("own computers on it");
  });
});
