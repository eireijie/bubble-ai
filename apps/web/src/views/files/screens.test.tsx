/** What each kind of person is offered on the Files screens. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { DriveEntry, DriveTrashEntry } from "@bubble-ai/core/src/drive.ts";
import { useFileActions } from "./actions.tsx";
import { askable, askMessage } from "./AskAgent.tsx";
import { DocView, saveWords } from "./doc/DocView.tsx";
import { Column, openFolders, shownRoots } from "./Column.tsx";
import { FolderView } from "./FolderView.tsx";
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

const column = (target: string | null) =>
  renderToStaticMarkup(<Column who={who} path="shared" selected="shared" roots={loaded([folder("shared", { id: null }), folder("people/usr_me", { id: null }), folder("people/usr_sam", { id: null, items: 0 }), folder("agents/agt_atlas", { id: null })])} places={[{ kind: "storage", id: "s1", name: "Shop NAS", list: "", access: "read" }, { kind: "computer", id: "c1", name: "Shared computer", list: "", access: "edit", online: false }]} trashCount={2} version={0} target={target} onNewDoc={() => {}} onNewFolder={() => {}} />);
const disabled = (html: string, label: string) => new RegExp(`aria-label="${label}"[^>]*disabled=""`).test(html);

describe("the column", () => {
  it("lists the folders, what's connected, computers and Trash in the board's words", () => {
    const html = column("shared");
    for (const word of ["Find a file", "Shared", "Only you", "Atlas&#x27;s files", "Connected", "Shop NAS", "Computers", "Shared computer", "Offline", "Trash"]) expect(html).toContain(word);
    // another person's empty folder isn't listed
    expect(html).not.toContain("Sam Baker");
    expect(disabled(html, "Upload")).toBe(false);
  });

  it("greys out new and upload where you can't add, and gives guests no Trash", () => {
    state.role = "guest";
    const html = column(null);
    for (const label of ["New doc", "New folder", "Upload"]) expect(disabled(html, label)).toBe(true);
    expect(html).not.toContain(">Trash<");
  });

  it("opens the folders on the way to where you are", () => {
    expect([...openFolders("shared/a/b")]).toEqual(["shared", "shared/a/b", "shared/a"]);
    expect(shownRoots([folder("people/usr_sam", { items: 1 }), folder("agents/a"), folder("shared")], "usr_me", "").map((r) => r.path)).toEqual(["shared", "agents/a", "people/usr_sam"]);
  });
});

const view = (access: "read" | "edit", entries: DriveEntry[]) => renderToStaticMarkup(<FolderView who={who} path="shared/Suppliers" list={loaded(entries)} access={access} onNewDoc={() => {}} onNewFolder={() => {}} changed={() => {}} />);

describe("a folder", () => {
  it("shows the board's columns, with docs by their title", () => {
    const html = view("edit", [folder("shared/Suppliers/Invoices", { items: 18 }), entry("shared/Suppliers/Supplier list.md", { updatedBy: { kind: "agent", id: "agt_atlas" }, size: 4096 })]);
    for (const word of ["Name", "Changed by", "When", "Size", "18 files", ">Supplier list<", "Atlas", "4 KB", "Show as pictures", "Who can open this folder", "More"]) expect(html).toContain(word);
  });

  it("says an empty one is empty, and only offers to add when you can", () => {
    expect(view("edit", [])).toContain("New doc");
    const read = view("read", []);
    expect(read).toContain("You can read it, not add to it.");
    expect(read).not.toContain("New doc");
    expect(read).not.toContain('aria-label="More"');
  });

  it("copes with 200 rows and a very long name", () => {
    const long = `shared/Suppliers/${"a very long name ".repeat(20)}.pdf`;
    const html = view("edit", [...Array.from({ length: 200 }, (_, i) => entry(`shared/Suppliers/${i}.txt`)), entry(long)]);
    expect(html.match(/data-row="true"/g)).toHaveLength(201);
    expect(html).toContain("truncate");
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
    expect(trash()).toContain(">Empty<");
    state.role = "member";
    expect(trash()).not.toContain(">Empty<");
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
