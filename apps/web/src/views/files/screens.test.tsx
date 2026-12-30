/** What each kind of person is offered on the Files screens. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { DriveEntry, DriveTrashEntry } from "@bubble-ai/core/src/drive.ts";
import { useFileActions } from "./actions.tsx";
import { askable, askMessage } from "./AskAgent.tsx";
import { DocView, saveWords } from "./doc/DocView.tsx";
import { Column, shownRoots } from "./Column.tsx";
import { FolderView, readSort } from "./FolderView.tsx";
import { PeopleDialog } from "./PeopleButton.tsx";
import { goingList, TrashView } from "./TrashView.tsx";
import type { MenuItem } from "./parts.tsx";
import type { Who } from "./paths.ts";

const state = vi.hoisted(() => ({ role: "owner" as "owner" | "member" | "guest" }));
vi.mock("../../store.ts", () => {
  const snapshot = () => ({ me: { user: { id: "usr_me" }, role: state.role }, agents: [{ id: "agt_atlas", name: "Atlas", handle: "atlas" }], members: [{ id: "usr_sam", name: "Sam Baker" }], channels: [], computers: [], approvals: [], live: {}, connected: true });
  return { useStore: (select: (s: any) => unknown) => select(snapshot()), usePrefs: () => ({ clock: "auto" }), useTeams: () => [], usePersonPhoto: () => null };
});
vi.mock("../ChannelView.tsx", () => ({ useDictation: () => ({ supported: false, on: false, toggle: () => {} }), attachToDraft: () => {} }));
vi.mock("../../components/InboxParts.tsx", () => ({ ConfirmDialog: () => null }));
vi.mock("../../theme.ts", () => ({ motionReduced: () => false }));
vi.mock("../../markdown.ts", () => ({ renderMarkdown: (s: string) => s }));
vi.mock("../../components/ui.tsx", () => ({
  cx: (...c: unknown[]) => c.filter(Boolean).join(" "),
  AgentAvatar: ({ agent }: { agent?: { name: string } }) => <i data-agent={agent?.name} />,
  UserAvatar: ({ name }: { name: string }) => <i data-person={name} />,
  Button: ({ children, variant: _, ...p }: any) => <button {...p}>{children}</button>,
  Input: (p: any) => <input {...p} />,
  Modal: ({ title, children }: any) => <div role="dialog" aria-label={title}>{children}</div>,
}));

const who: Who = { meId: "usr_me", members: [{ id: "usr_sam", name: "Sam Baker" }], agents: [{ id: "agt_atlas", name: "Atlas", handle: "atlas" }], teams: [] };
const entry = (path: string, extra: Partial<DriveEntry> = {}): DriveEntry => ({ id: `drv_${path}`, path, name: path.split("/").at(-1)!, kind: "file", size: 100, mime: "text/plain", version: 1, createdAt: null, updatedAt: "2026-12-01T10:00:00Z", updatedBy: { kind: "user", id: "usr_sam" }, access: "edit", ...extra });
const folder = (path: string, extra: Partial<DriveEntry> = {}) => entry(path, { kind: "folder", size: null, mime: null, version: null, items: 2, folders: 0, ...extra });
const loaded = <T,>(data: T) => ({ data, error: null, reload: () => {} });
beforeEach(() => (state.role = "owner"));

const column = (phone = false) =>
  renderToStaticMarkup(<Column who={who} path="shared" selected="shared" phone={phone} roots={loaded([folder("shared", { id: null }), folder("people/usr_me", { id: null }), folder("people/usr_sam", { id: null, items: 0 }), folder("agents/agt_atlas", { id: null })])} places={[{ kind: "storage", id: "s1", name: "Shop NAS", list: "", access: "read" }, { kind: "computer", id: "c1", name: "Shared computer", list: "", access: "edit", online: true }, { kind: "computer", id: "c2", name: "Old laptop", list: "", access: "edit", online: false }]} trashCount={2} version={0} />);

describe("the column", () => {
  it("lists Recent, whose files, what's connected, computers and Trash, under the Vault's switch", () => {
    const html = column();
    expect(html).toMatch(/aria-checked="true"[^>]*>Files</);
    const at = ["Recent", "Shared", "Only you", "Atlas", "Connected", "Shop NAS", "Computers", "Shared computer", "Trash"].map((word) => html.indexOf(`>${word}<`));
    expect(at.every((i) => i > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    // another person's empty folder isn't listed, and neither is a computer whose files can't be opened now
    expect(html).not.toContain("Sam Baker");
    expect(html).not.toContain("Old laptop");
  });

  it("gives guests no Trash, and phones the search", () => {
    expect(column()).not.toContain("Search files");
    expect(column(true)).toContain("Search files");
    state.role = "guest";
    expect(column()).not.toContain(">Trash<");
  });

  it("puts Shared first, then yours, then agents, then other people's", () => {
    expect(shownRoots([folder("people/usr_sam", { items: 1 }), folder("agents/a"), folder("people/usr_me"), folder("shared")], "usr_me", "").map((r) => r.path)).toEqual(["shared", "people/usr_me", "agents/a", "people/usr_sam"]);
  });
});

const view = (access: "read" | "edit", entries: DriveEntry[], path: string | null = "shared/Suppliers") => renderToStaticMarkup(<FolderView who={who} path={path} list={loaded(entries)} access={access} onNewDoc={() => {}} onNewFolder={() => {}} changed={() => {}} />);
const seen = (grid: "0" | "1") => vi.stubGlobal("localStorage", { getItem: (k: string) => (k === "wisp.files.grid" ? grid : null), setItem: () => {} });
afterEach(() => vi.unstubAllGlobals());

describe("a folder", () => {
  const some = [folder("shared/Suppliers/Invoices", { items: 18 }), entry("shared/Suppliers/Supplier list.md", { updatedBy: { kind: "agent", id: "agt_atlas" }, size: 4096, updatedAt: new Date(Date.now() - 86_400_000).toISOString() })];

  it("shows folders as tiles and files as cards, with who changed each and when", () => {
    const html = view("edit", some);
    for (const word of ["files-tile", "files-card", "18 files", ">Supplier list.md<", ">Atlas, yesterday<", "Search files", "Pictures", ">New<", 'aria-label="Forward"', 'aria-label="About Suppliers"']) expect(html, word).toContain(word);
    expect(html).not.toContain("4 KB");
  });

  it("shows the same as a list when that's picked, with columns to sort by", () => {
    seen("0");
    const html = view("edit", some);
    for (const word of ["Sort by name", "Sort by changed", "Sort by size", "18 files", ">Supplier list.md<", ">Atlas, yesterday<", ">4 KB<"]) expect(html, word).toContain(word);
    expect(html).not.toContain("files-card");
  });

  it("puts one stop on Tab, and marks nothing picked at first", () => {
    const html = view("edit", some);
    expect(html.match(/data-row="true"[^>]*tabindex="0"/g)).toHaveLength(1);
    expect(html).not.toContain("is-on");
  });

  it("says an empty one is empty, and only offers to add when you can", () => {
    expect(view("edit", [])).toContain("New doc");
    const read = view("read", []);
    expect(read).toContain("You can read it, not add to it.");
    expect(read).not.toContain("New doc");
    expect(read).toMatch(/disabled=""[^>]*title="You can read this folder, not add to it"|title="You can read this folder, not add to it"[^>]*disabled=""/);
  });

  it("keeps what changed lately in its own order, and says where each thing is", () => {
    seen("0");
    const html = view("edit", [entry("shared/b.txt"), entry("people/usr_me/a.txt")], null);
    expect(html.indexOf("b.txt")).toBeLessThan(html.indexOf("a.txt"));
    expect(html).toContain(">Only you<");
  });

  it("copes with 200 things and a very long name", () => {
    const long = `shared/Suppliers/${"a very long name ".repeat(20)}.pdf`;
    const html = view("edit", [...Array.from({ length: 200 }, (_, i) => entry(`shared/Suppliers/${i}.txt`)), entry(long)]);
    expect(html.match(/data-row="true"/g)).toHaveLength(201);
    expect(html).toContain("truncate");
  });

  it("remembers the sort, and ignores one it doesn't know", () => {
    expect(readSort("size:down")).toEqual({ by: "size", down: true });
    expect(readSort("name")).toEqual({ by: "name", down: false });
    expect([readSort(null), readSort(""), readSort("colour")]).toEqual([null, null, null]);
  });
});

function itemsFor(e: DriveEntry): string[] {
  let out: MenuItem[] = [];
  const Probe = () => ((out = useFileActions(who, "", () => {}).items(e)), null);
  renderToStaticMarkup(<Probe />);
  return out.map((i) => (i === "divider" ? "-" : i.label));
}

describe("what a row offers", () => {
  it("is everything when you may change it", () => expect(itemsFor(entry("shared/a.txt"))).toEqual(["Rename", "Move", "Download", "-", "Move to Trash"]));
  it("is only Download when you may read", () => expect(itemsFor(entry("shared/a.txt", { access: "read" }))).toEqual(["Download"]));
  it("never moves or throws away a top folder", () => expect(itemsFor(folder("shared", { id: null }))).toEqual([]));
});

const doc = (access: "read" | "edit") => renderToStaticMarkup(<DocView entry={entry("shared/Suppliers/Supplier list.md", { access })} who={who} version={0} changed={() => {}} />);

describe("a doc", () => {
  it("has the board's toolbar and top buttons", () => {
    const html = doc("edit");
    for (const label of ["Heading", "Bold", "Italic", "Bullet list", "Checklist", "Table", "Link", "Picture", "Earlier versions", "Download", "Share in a chat", "More", "Saved"]) expect(html).toContain(label);
    expect(html).toContain('contentEditable="true"');
  });

  it("can't be typed in when you may only read", () => {
    const html = doc("read");
    expect(html).toContain("Read only");
    expect(html).toContain('contentEditable="false"');
    expect(html).not.toContain('aria-label="Formatting"');
  });

  it("says Saving, Saved or what to do", () => {
    expect(saveWords("saving", undefined)).toEqual({ short: "Saving…", long: null });
    expect(saveWords("saved", undefined)).toEqual({ short: "Saved", long: null });
    expect(saveWords("offline", undefined).short).toBe("Couldn’t save");
    expect(saveWords("offline", undefined).long).toContain("kept on this device");
    expect(saveWords("error", "Moved.").long).toBe("Moved.");
    expect(saveWords("conflict", undefined).long).toContain("Choose what to keep");
  });
});

describe("asking an agent", () => {
  const agents = [{ id: "a" }, { id: "b" }];
  it("offers only agents that can change the folder", () => {
    const access = { agents: [{ id: "a", level: "edit" as const }, { id: "b", level: "read" as const }] };
    expect(askable(agents, "shared/x.md", "usr_me", access)).toEqual([{ id: "a" }]);
    expect(askable(agents, "shared/x.md", "usr_me", null)).toEqual([]);
  });
  it("offers any agent for your own folder, and none for someone else's", () => {
    expect(askable(agents, "people/usr_me/x.md", "usr_me", null)).toEqual(agents);
    expect(askable(agents, "people/usr_sam/x.md", "usr_me", null)).toEqual([]);
  });
  it("sends the words with the doc's path", () => {
    expect(askMessage("  Add Saturday ", "doc", "people/usr_me/Rota.md", "agt_atlas", who)).toBe("Add Saturday\n\nThe doc: `person/Rota.md`");
  });
});

const trashed: DriveTrashEntry[] = [{ id: "1", path: "shared/Old.md", name: "Old.md", kind: "file", size: 5, trashedAt: "2026-12-01T00:00:00Z", trashedBy: { kind: "agent", id: "agt_atlas" } }];

describe("Trash", () => {
  const trash = () => renderToStaticMarkup(<TrashView who={who} list={loaded(trashed)} changed={() => {}} />);
  it("lets the owner empty it, and everyone restore", () => {
    expect(trash()).toContain("Empty</button>");
    state.role = "member";
    expect(trash()).not.toContain("Empty</button>");
    expect(trash()).toContain("Restore Old.md");
  });
  it("says what emptying takes", () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ ...trashed[0], name: `${i}.md` }));
    expect(goingList(many)).toBe("0.md, 1.md, 2.md, 3.md, 4.md, 5.md and 3 more");
  });
});

describe("who can open", () => {
  it("tells a guest only what they can do", () => {
    state.role = "guest";
    const html = renderToStaticMarkup(<PeopleDialog path="shared/a" who={who} access="read" onClose={() => {}} />);
    expect(html).toContain("You can read what’s here. You can’t change it.");
    expect(html).not.toContain("Sam Baker");
  });
});
