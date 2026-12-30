/** The links to files and notes in one chat message: whose folders they mean, and what a click on one does. */
import { useMemo, useState, type MouseEvent } from "react";
import type { Actor, MessagePart } from "@bubble-ai/core";
import { api } from "./api.ts";
import { useStore } from "./store.ts";
import { go, href } from "./router.ts";
import { findFile, type FileOwners } from "./fileLinks.ts";
import { drive } from "./views/files/driveApi.ts";
import { notify } from "./views/files/notice.tsx";
import { fileKind } from "./components/fileKind.ts";
import { downloadFile, FilePreview, SAVE_WORDS } from "./components/FilePreview.tsx";

export function useFileLinks(channelId: string, author: Actor, parts: MessagePart[] = []) {
  // in a chat with an agent, "person/" is whose chat it is; elsewhere it's only certain with one person here
  const person = useStore((s) => {
    const channel = s.channels.find((c) => c.id === channelId);
    if (channel?.kind === "dm") return channel.name.split(":")[1];
    const people = s.members.filter((m) => m.role !== "guest");
    return people.length === 1 ? people[0]!.id : undefined;
  });
  const names = parts.flatMap((p) => (p.type === "file" ? [p.name] : [])).join("\n");
  const owners = useMemo<FileOwners>(() => {
    const attached = names ? { attached: names.split("\n") } : {};
    // what a person wrote means their own folder either way
    if (author.kind === "user") return { me: `people/${author.id}`, person: `people/${author.id}`, ...attached };
    return { me: `agents/${author.id}`, ...(person ? { person: `people/${person}` } : {}), ...attached };
  }, [author.kind, author.id, person, names]);
  const [preview, setPreview] = useState<{ fileId: string; name: string } | null>(null);

  /** `note`: the link is a note's name ("[[House rules]]"), looked up the way the Vault does; `tab`: in a new one */
  async function open(link: string, note = false, tab = false) {
    const from = location.hash;
    const what = note ? "note" : "file";
    try {
      const attached = parts.flatMap((p) => (p.type === "file" ? [p] : []));
      const named = note ? (await api<{ path: string | null }>("GET", `/api/vault/resolve?${new URLSearchParams({ target: link, from: `${owners.me}/chat.md` })}`)).path : null;
      const found = named ? { route: { view: "vault" as const, path: named } } : await findFile(link, owners, attached, { info: drive.info, notes: () => api<{ path: string }[]>("GET", "/api/vault/notes"), agents: useStore.getState().agents });
      // they went somewhere else while it was looked up
      if (location.hash !== from) return;
      if (!found) return notify({ text: `That ${what} isn't there.`, bad: true });
      if ("route" in found) return tab ? void window.open(href(found.route), "_blank") : go(found.route);
      if ("several" in found) return notify({ text: "Several files have that name. Open one below.", bad: true });
      // as its card does: a preview, or a download for what can't be shown
      if (fileKind(found.file.name) !== "other") return setPreview(found.file);
      notify({ text: SAVE_WORDS[await downloadFile(found.file.fileId, found.file.name)] });
    } catch {
      notify({ text: `Couldn't open that ${what}.`, bad: true });
    }
  }

  const onClick = (e: MouseEvent) => {
    const a = (e.target as Element).closest?.("a[data-file], a[data-wikilink]");
    if (!a) return;
    e.preventDefault();
    const note = a.getAttribute("data-wikilink");
    void open(note ?? a.getAttribute("data-file")!, note !== null, e.metaKey || e.ctrlKey || e.shiftKey);
  };

  return { owners, onClick, preview: preview && <FilePreview id={preview.fileId} name={preview.name} onClose={() => setPreview(null)} /> };
}
