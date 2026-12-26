import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { Agent, VaultAuditLine, VaultItemSummary } from "@bubble-ai/core";
import { PasswordsView } from "../PasswordsView.tsx";
import { Fields, addSpec, changeSpec, startValues } from "./VaultForm.tsx";
import { accessOf, accessRequest, addKey, addLogin, addNote, deleteWarning, editEntry, entriesOf, groupsOf, lastUse, matches, problem, replaceValue, setPhoneCode, subLabel, validTotp, whenUsed, type Entry, type VaultData } from "./logic.ts";
import { AccessList, ItemFields, ItemList, ItemTitle, LastUsed, SourceLine } from "./parts.tsx";

const vault = vi.hoisted(() => ({ data: null as unknown, source: null as unknown, error: null as string | null, role: "owner", agents: [] as unknown[] }));
vi.mock("../../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false, useAppearance: () => ({ resolvedMode: "dark", toggleMode: () => {} }) }));
vi.mock("./data.ts", () => ({ useVault: () => ({ data: vault.data, source: vault.source, error: vault.error, version: 1, reload: async () => {} }), useHistory: () => [] }));
vi.mock("../../store.ts", () => ({
  useStore: (pick: (s: unknown) => unknown) => pick({ me: { id: "u1", role: vault.role }, agents: vault.agents, members: [{ id: "u1", name: "Maya Fields" }] }),
  usePrefs: () => ({ clock: "auto" }),
}));
vi.mock("../../router.ts", async (original) => ({ ...(await original<typeof import("../../router.ts")>()), useRoute: () => ({ view: "passwords", itemId: null }) }));
vi.mock("../../components/ui.tsx", async (original) => ({ ...(await original<typeof import("../../components/ui.tsx")>()), AgentAvatar: () => <i data-avatar /> }));
vi.mock("../../api.ts", async (original) => ({ ...(await original<typeof import("../../api.ts")>()), api: vi.fn() }));

const agent = (id: string, name: string) => ({ id, name }) as Agent;
const atlas = agent("a1", "Atlas");
const scout = agent("a2", "Scout");
const fern = agent("a3", "Fern");
const agents = [atlas, scout, fern];

const item = (over: Partial<VaultItemSummary>): VaultItemSummary => ({ id: "v1", type: "login", name: "Hollis Mill", site: "hollismill.com", username: "orders@meadowsbakery.com", hasTotp: true, keys: [], hosts: ["hollismill.com"], grants: [], blocked: [], createdBy: "u1", createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z", ...over }) as VaultItemSummary;
const grant = (agentId: string, until: string | null = null) => ({ agentId, grantedBy: "u1", grantedAt: "2026-12-01T00:00:00Z", until }) as VaultItemSummary["grants"][number];

const data: VaultData = {
  items: [
    item({ grants: [grant("a1")], blocked: ["a3"] }),
    item({ id: "v2", type: "credential", name: "Stripe", site: null, username: null, hasTotp: false, keys: ["API_KEY"], hosts: ["api.stripe.com"] }),
    item({ id: "v3", type: "note", name: "Alarm code", site: null, username: null, hasTotp: false, keys: [], hosts: [] }),
  ],
  logins: [{ ref: "op:abc", name: "Flour supplier", site: "flourco.com", username: "maya", grants: [], blocked: [] }],
};
const entries = entriesOf(data);
const by = (name: string): Entry => entries.find((e) => e.name === name)!;

beforeEach(() => Object.assign(vault, { data, source: { source: null, problem: null }, error: null, role: "owner", agents }));

describe("the list", () => {
  it("groups Sign-ins, Keys and Notes, with 1Password's among the sign-ins", () => {
    expect(groupsOf(entries).map((g) => [g.title, g.items.map((i) => i.name)])).toEqual([
      ["Sign-ins", ["Flour supplier", "Hollis Mill"]],
      ["Keys", ["Stripe"]],
      ["Notes", ["Alarm code"]],
    ]);
    expect(by("Flour supplier")).toMatchObject({ id: "op:abc", ref: "op:abc", source: "1password" });
    expect(by("Hollis Mill")).toMatchObject({ id: "v1", ref: "vault:v1", source: "vault" });
  });

  it("searches names, sites, usernames and key names, and leaves out empty groups", () => {
    expect(groupsOf(entries, "stripe").map((g) => g.title)).toEqual(["Keys"]);
    for (const q of ["hollismill", "orders@", "HOLLIS"]) expect(matches(by("Hollis Mill"), q), q).toBe(true);
    expect(matches(by("Stripe"), "api_key")).toBe(true);
    expect(groupsOf(entries, "zzz")).toEqual([]);
  });

  it("says where each is used, quietly marking 1Password's", () => {
    expect(subLabel(by("Hollis Mill"), agents)).toBe("hollismill.com");
    expect(subLabel(by("Flour supplier"), agents)).toBe("flourco.com · 1Password");
    expect(subLabel(by("Stripe"), agents)).toBe("api.stripe.com");
    expect(subLabel(by("Alarm code"), agents)).toBe("Only you");
    // someone who can't open it isn't "you"
    expect(subLabel(by("Alarm code"), agents, false)).toBe("No agents");
    expect(subLabel({ ...by("Alarm code"), grants: [grant("a1"), grant("a2")] }, agents)).toBe("Atlas and Scout");
  });

  it("keeps 200 rows and long names to one line each", () => {
    const many = entriesOf({ items: Array.from({ length: 200 }, (_, i) => item({ id: `v${i}`, name: `Supplier number ${i} with a very long name that goes on and on` })), logins: [] });
    const html = renderToStaticMarkup(<ItemList entries={many} agents={agents} query="" selected="v3" />);
    expect(html.match(/<li/g)).toHaveLength(200);
    expect(html.match(/truncate/g)!.length).toBeGreaterThanOrEqual(400);
    expect(html).toContain('aria-current="true"');
    expect(html).toContain('href="#/passwords/v3"');
  });
});

describe("who can use it", () => {
  const hollis = by("Hollis Mill");

  it("reads Always, Ask me or No from grants and blocks; a one-time yes still asks", () => {
    expect([accessOf(hollis, "a1"), accessOf(hollis, "a2"), accessOf(hollis, "a3")]).toEqual(["always", "ask", "no"]);
    expect(accessOf({ ...hollis, grants: [grant("a2", "2099-01-01T00:00:00Z")] }, "a2")).toBe("ask");
  });

  it("sends the one change that gets there", () => {
    expect(accessRequest(hollis, "a2", "always")).toEqual({ method: "PUT", path: "/api/vault/grants/vault%3Av1/a2" });
    expect(accessRequest(hollis, "a2", "no")).toEqual({ method: "PUT", path: "/api/vault/blocks/vault%3Av1/a2" });
    expect(accessRequest(hollis, "a3", "ask")).toEqual({ method: "DELETE", path: "/api/vault/blocks/vault%3Av1/a3" });
    expect(accessRequest(hollis, "a1", "ask")).toEqual({ method: "DELETE", path: "/api/vault/grants/vault%3Av1/a1" });
    expect(accessRequest(hollis, "a1", "always")).toBeNull();
    expect(accessRequest(hollis, "a2", "ask")).toBeNull();
    // pressing Ask me on a one-time yes takes it back now
    expect(accessRequest({ ...hollis, grants: [grant("a2", "2099-01-01T00:00:00Z")] }, "a2", "ask")?.method).toBe("DELETE");
  });

  it("shows owners three buttons with the current one pressed, and members the words only", () => {
    const owner = renderToStaticMarkup(<AccessList entry={hollis} agents={agents} canChange busy={null} onSet={() => {}} />);
    expect(owner.match(/aria-pressed="true"/g)).toHaveLength(3);
    expect(owner).toContain('aria-label="Can Atlas use it"');
    const member = renderToStaticMarkup(<AccessList entry={hollis} agents={agents} canChange={false} busy={null} onSet={() => {}} />);
    expect(member).not.toContain("<button");
    expect(member).toContain("Always");
    expect(member).toContain(">No<");
  });

  it("says who loses it before deleting", () => {
    expect(deleteWarning(hollis, agents)).toBe("Atlas loses it. This can't be undone.");
    expect(deleteWarning({ ...hollis, grants: [grant("a1"), grant("a2")] }, agents)).toBe("Atlas and Scout lose it. This can't be undone.");
    expect(deleteWarning(by("Alarm code"), agents)).toBe("No agent has it. This can't be undone.");
  });
});

describe("an item's fields", () => {
  const fields = (name: string, canChange = true) => renderToStaticMarkup(<ItemFields entry={by(name)} canChange={canChange} onChange={() => {}} />);

  it("shows dots and Replace for a saved password, never a way to reveal it", () => {
    const html = fields("Hollis Mill");
    expect(html).toContain("••••••••••••");
    expect(html).toContain('aria-label="Replace password"');
    expect(html).toContain("Filled in for you");
    expect(html).not.toMatch(/reveal|show password|<input/i);
  });

  it("offers Set up when there's no phone code", () => {
    const html = renderToStaticMarkup(<ItemFields entry={{ ...by("Hollis Mill"), hasTotp: false }} canChange onChange={() => {}} />);
    expect(html).toContain("Not set up");
    expect(html).toContain('aria-label="Set up the phone code"');
  });

  it("gives a key one line per value and a note a Replace", () => {
    expect(fields("Stripe")).toContain('aria-label="Replace API_KEY"');
    expect(fields("Alarm code")).toContain('aria-label="Replace note"');
  });

  it("can't change 1Password's, and members can't change anything", () => {
    for (const html of [fields("Flour supplier"), fields("Hollis Mill", false), fields("Stripe", false)]) expect(html).not.toContain("<button");
    expect(fields("Flour supplier")).not.toContain("Phone code");
    expect(renderToStaticMarkup(<ItemTitle entry={by("Flour supplier")} />)).toContain("Change it in 1Password.");
  });

  it("is honest that a note can be read", () => {
    expect(renderToStaticMarkup(<ItemTitle entry={by("Alarm code")} />)).toContain("Agents you allow can read this.");
    expect(renderToStaticMarkup(<ItemTitle entry={by("Hollis Mill")} />)).toContain("Agents sign in with this. They never see it.");
  });
});

describe("last used", () => {
  const line = (detail: string, over: Partial<VaultAuditLine> = {}) => ({ id: "l", itemRef: "vault:v1", itemName: "Hollis Mill", action: "use", agentId: "a1", actorKind: "agent", actorId: "a1", detail, at: "2026-12-21T19:38:00Z", ...over }) as VaultAuditLine;
  const said = (detail: string) => lastUse([line(detail)], by("Hollis Mill"), agents)?.text;

  it("puts the newest real use into words", () => {
    expect(said("filled on hollismill.com")).toBe("Atlas signed in to hollismill.com");
    expect(said("nothing filled (page on evil.example)")).toBe("Atlas tried to sign in to hollismill.com");
    expect(said("GET api.stripe.com/v1/charges → 200")).toBe("Atlas used it with api.stripe.com");
    expect(said("read")).toBe("Atlas read it");
    expect(said("ran deploy.sh → exit 0")).toBe("Atlas used it in a command");
    expect(lastUse([line("x", { action: "grant" }), line("read", { agentId: "gone" })], by("Hollis Mill"), agents)?.text).toBe("A removed agent read it");
    expect(lastUse([line("x", { action: "grant" })], by("Hollis Mill"), agents)).toBeNull();
  });

  it("says when: today, yesterday or the date", () => {
    const now = new Date(2026, 11, 21, 20, 0);
    const time = () => "7:38 PM";
    expect(whenUsed(new Date(2026, 11, 21, 19, 38).toISOString(), time, now)).toBe("Today, 7:38 PM");
    expect(whenUsed(new Date(2026, 11, 20, 23, 59).toISOString(), time, now)).toBe("Yesterday, 7:38 PM");
    expect(whenUsed(new Date(2025, 0, 3, 9, 0).toISOString(), time, now)).toContain("2025");
  });

  it("draws nothing while loading, and says when it was never used", () => {
    expect(renderToStaticMarkup(<LastUsed history={null} entry={by("Stripe")} agents={agents} time={() => ""} />)).not.toContain("Not used yet");
    expect(renderToStaticMarkup(<LastUsed history={[]} entry={by("Stripe")} agents={agents} time={() => ""} />)).toContain("Not used yet");
  });
});

describe("what was typed", () => {
  it("sends the fewest fields, and nothing when something is missing", () => {
    expect(addLogin({ site: "https://FlourCo.com/login", username: " maya ", password: "pw", name: "" })).toEqual({ errors: {}, body: { type: "login", name: "flourco.com", site: "https://FlourCo.com/login", username: "maya", password: "pw" } });
    expect(addLogin({ site: "not a site", password: "" }).body).toBeNull();
    expect(Object.keys(addLogin({ site: "", password: "" }).errors)).toEqual(["site", "password"]);
    expect(addKey({ name: "Stripe", value: "k", variable: "API_KEY", hosts: "api.stripe.com, *.stripe.com" }).body).toEqual({ type: "credential", name: "Stripe", values: { API_KEY: "k" }, hosts: ["api.stripe.com", "*.stripe.com"] });
    expect(Object.keys(addKey({ name: "", value: " ", variable: "1 BAD", hosts: "nope" }).errors)).toEqual(["name", "value", "variable", "hosts"]);
    expect(Object.keys(addNote({ name: "", body: " " }).errors)).toEqual(["name", "body"]);
  });

  it("never echoes a secret into what it says is wrong", () => {
    const secret = "hunter2-very-secret";
    for (const r of [addLogin({ site: "bad site", password: secret }), addKey({ name: "", value: secret, variable: "1", hosts: "" }), setPhoneCode({ totp: secret })]) expect(JSON.stringify(r.errors)).not.toContain(secret);
  });

  it("takes a setup key or an otpauth link for the phone code", () => {
    expect(validTotp("JBSW Y3DP EHPK 3PXP")).toBe(true);
    expect(validTotp("otpauth://totp/x?secret=JBSWY3DPEHPK3PXP")).toBe(true);
    for (const bad of ["", "123456", "otpauth://totp/x", "otpauth://hotp/x?secret=JBSWY3DPEHPK3PXP", "not base32 !!!!!!!!!"]) expect(validTotp(bad), bad).toBe(false);
  });

  it("changes only what was changed, and a key's other values stay", () => {
    expect(editEntry(by("Hollis Mill"), { name: "Hollis Mill", site: "hollismill.com", username: "" })).toEqual({ errors: {}, body: { username: null } });
    expect(editEntry(by("Hollis Mill"), { name: "Hollis Mill", site: "hollismill.com", username: "orders@meadowsbakery.com" }).body).toEqual({});
    expect(replaceValue({ ...by("Stripe"), keys: ["ID", "SECRET"] }, "SECRET", { value: "new" }).body).toEqual({ values: { ID: "", SECRET: "new" } });
  });

  it("asks for a secret hidden, with autofill, saving and spellcheck off", () => {
    const specs = [addSpec("login"), addSpec("credential"), addSpec("note"), changeSpec(by("Hollis Mill"), "password"), changeSpec(by("Hollis Mill"), "totp")];
    for (const spec of specs) {
      const html = renderToStaticMarkup(<Fields fields={spec.fields} values={startValues(spec)} errors={{}} idBase="f" onChange={() => {}} />);
      for (const f of spec.fields.filter((x) => x.secret || x.area)) {
        const tag = html.match(new RegExp(`<(input|textarea)[^>]*id="f-${f.key}"[^>]*>`))![0];
        if (f.secret) expect(tag).toContain('type="password"');
        for (const attr of ['autoComplete="new-password"', 'spellCheck="false"', 'data-1p-ignore="true"', 'data-lpignore="true"']) expect(tag.toLowerCase(), `${spec.title} ${attr}`).toContain(attr.toLowerCase());
      }
    }
  });

  it("repeats the Bubble AI's own words, and otherwise says to check the connection", () => {
    expect(problem(Object.assign(new Error("that one-time-code secret isn't valid"), { status: 400 }), "save")).toBe("That one-time-code secret isn't valid.");
    expect(problem(Object.assign(new Error("boom"), { status: 500 }), "save")).toBe("Couldn't save that. Try again.");
    expect(problem(new TypeError("fetch failed"), "delete")).toBe("Couldn't delete that. Check your connection and try again.");
  });
});

describe("the screen", () => {
  const screen = () => renderToStaticMarkup(<PasswordsView itemId={null} onBack={() => {}} />);

  it("loads quietly, and says what to do when it can't", () => {
    Object.assign(vault, { data: null });
    expect(screen()).toContain("Loading…");
    Object.assign(vault, { data: null, error: "Couldn't load that. Check your connection and try again." });
    expect(screen()).toContain("Check your connection");
    expect(screen()).toContain("Try again");
  });

  it("when empty, gives owners the one useful button and members only the line", () => {
    Object.assign(vault, { data: { items: [], logins: [] } });
    expect(screen()).toContain("Nothing saved yet");
    expect(screen()).toContain("Add a sign-in");
    expect(screen()).toContain("Connect 1Password");
    vault.role = "member";
    expect(screen()).toContain("Nothing saved yet");
    expect(screen()).not.toContain("Add a sign-in");
    expect(screen()).not.toContain("Connect 1Password");
  });

  it("shows the list beside the first item, and members get no Add, More, Replace or Last used", () => {
    const owner = screen();
    for (const text of ["Passwords", "Search", "Sign-ins", "Keys", "Notes", "Who can use it", "Last used", "Add", 'aria-label="Back"']) expect(owner, text).toContain(text);
    vault.role = "member";
    Object.assign(vault, { data: { ...data, logins: [] } });
    const member = screen();
    expect(member).toContain("Who can use it");
    for (const text of ["Last used", 'aria-label="More"', 'aria-label="Replace', "> Add<", "aria-pressed"]) expect(member, text).not.toContain(text);
  });

  it("shows how 1Password is doing to everyone, with its buttons for owners", () => {
    const line = (over: Partial<Parameters<typeof SourceLine>[0]>) => renderToStaticMarkup(<SourceLine source={{ label: "1Password" }} problem={null} connectedBy="Maya Fields" owner onConnect={() => {}} onDisconnect={() => {}} {...over} />);
    expect(line({})).toContain("1Password connected");
    expect(line({})).toContain("Disconnect");
    expect(line({ problem: "the token was revoked" })).toContain("1Password isn&#x27;t answering");
    expect(line({ problem: "the token was revoked" })).toContain("New token");
    expect(line({ owner: false })).not.toContain("<button");
    expect(line({ owner: false, source: null })).toBe("");
  });
});
