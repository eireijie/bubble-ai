import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { api, setToken } from "../src/api.ts";
import { createOrg, kindLabel } from "../src/orgs.ts";
import { NewOrgDialog, OrgTile } from "../src/components/OrgSwitcher.tsx";
import { AtAGlance, KindRow, type Overview } from "../src/views/settings/workspaceGlance.tsx";

vi.mock("../src/api.ts", () => ({ api: vi.fn(async () => ({ org: { id: "o", name: "x" }, token: "t" })), setToken: vi.fn(), getToken: vi.fn(), uploadFile: vi.fn() }));
vi.mock("../src/theme.ts", () => ({ motionReduced: () => false }));
beforeEach(() => {
  vi.mocked(api).mockClear();
  vi.stubGlobal("location", { hash: "", reload: vi.fn() });
});

describe("workspace kind", () => {
  it("labels kinds, treating a missing one as Business", () => {
    expect(kindLabel("personal")).toBe("Personal");
    expect(kindLabel("business")).toBe("Business");
    expect(kindLabel(undefined)).toBe("Business");
  });

  it("createOrg sends the kind, and stays compatible without one", async () => {
    vi.stubGlobal("window", new EventTarget());
    await createOrg("Home", "simple", "personal");
    expect(api).toHaveBeenLastCalledWith("POST", "/api/orgs", { name: "Home", features: "simple", kind: "personal" });
    await createOrg("Acme");
    expect(api).toHaveBeenLastCalledWith("POST", "/api/orgs", { name: "Acme" });
    expect(setToken).toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("the new workspace form has Personal / Business, Business first picked", () => {
    const html = renderToStaticMarkup(createElement(NewOrgDialog, { onClose: () => {} }));
    expect(html).toContain("Personal");
    expect(html).toMatch(/aria-checked="true"[^>]*>Business/);
  });

  it("the tile is a person for personal workspaces and a building otherwise", () => {
    expect(renderToStaticMarkup(createElement(OrgTile, { org: { id: "a", name: "A", kind: "personal" } }))).toContain("lucide-user");
    expect(renderToStaticMarkup(createElement(OrgTile, { org: { id: "a", name: "A", kind: "business" } }))).toContain("lucide-building");
  });

  it("owners get a Kind control, others a read-only label", () => {
    expect(renderToStaticMarkup(createElement(KindRow, { kind: "personal", owner: true, onChange: () => {} }))).toContain('role="radiogroup"');
    const ro = renderToStaticMarkup(createElement(KindRow, { kind: "personal", owner: false, onChange: () => {} }));
    expect(ro).not.toContain("radiogroup");
    expect(ro).toContain("Personal");
  });

  it("At a glance links agents, devices and shared computers", () => {
    const o: Overview = { id: "w", name: "W", kind: "business", agents: 3, devices: [{ id: "a", name: "A", kind: null, effectiveKind: "server", online: true }, { id: "b", name: "B", kind: "thin", effectiveKind: "thin", online: false }], sharedComputers: [{ id: "c", name: "C", nodeId: "a", status: "on", default: true }], vault: { primary: true } };
    const html = renderToStaticMarkup(createElement(AtAGlance, { overview: o }));
    expect(html).toContain("#/agents");
    expect(html).toContain("#/settings/devices");
    expect(html).toContain("#/computers");
    expect(html).toContain("lucide-server");
    expect(html).toContain("lucide-tablet-smartphone");
  });
});
