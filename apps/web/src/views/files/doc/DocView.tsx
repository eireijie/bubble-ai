/** Typing in a doc. It saves by itself, and shows what others change while you have it open. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Bold, Download, Heading, History, Image, Italic, Link, List, ListChecks, MoreHorizontal, Send, Table, Users } from "lucide-react";
import type { DriveEntry } from "@bubble-ai/core/src/drive.ts";
import type { Actor } from "@bubble-ai/core";
import { AgentAvatar, Button, cx } from "../../../components/ui.tsx";
import { saveBlob } from "../../../save.ts";
import { useStore } from "../../../store.ts";
import { download, useFileActions } from "../actions.tsx";
import { docPdf, drive, driveBlob, tooBig, upload } from "../driveApi.ts";
import { useLoad } from "../hooks.ts";
import { fail, notify } from "../notice.tsx";
import { crumbs, displayName, freeName, parentOf, resolveIn, type Who } from "../paths.ts";
import { Bar, Blank, fileHref, PointMenu, Quiet, ToolButton, under, type MenuAt, type MenuItem } from "../parts.tsx";
import { PeopleDialog } from "../PeopleButton.tsx";
import { AskAgent } from "../AskAgent.tsx";
import { draftKeyFor, readDraft, writeDraft } from "./drafts.ts";
import { LinkDialog } from "./LinkDialog.tsx";
import { Saver, type Choice, type SaveState } from "./saver.ts";
import { SendToChat } from "../SendToChat.tsx";
import { Surface, type Command } from "./surface.ts";
import { VersionsDialog } from "./Versions.tsx";

export const HIGHLIGHT_MS = 6000;

export interface DocViewProps {
  entry: DriveEntry;
  who: Who;
  /** goes up when the drive changes */
  version: number;
  onBack?: () => void;
  changed(): void;
}

/** What the corner says, and the line under the bar when saving needs you. */
export function saveWords(state: SaveState, message: string | undefined): { short: string; long: string | null } {
  if (state === "saved") return { short: "Saved", long: null };
  if (state === "saving") return { short: "Saving…", long: null };
  if (state === "offline") return { short: "Couldn’t save", long: "Can’t reach Bubble AI. Your text is kept on this device and saves when you’re back." };
  if (state === "conflict") return { short: "Not saved", long: "Someone else changed the same lines. Choose what to keep." };
  return { short: "Couldn’t save", long: message ?? "Your text is still here. Try again." };
}

export function DocView({ entry, who, version, onBack, changed }: DocViewProps) {
  const ref = entry.id ?? entry.path;
  const meId = useStore((s) => s.me?.user.id) ?? "";
  const first = useLoad(`doc:${ref}`, () => drive.readDoc(ref));
  const readOnly = entry.access === "read";

  const root = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const surface = useRef<Surface | null>(null);
  const saver = useRef<Saver | null>(null);
  const path = useRef(entry.path);
  path.current = entry.path;
  const lastBy = useRef<Actor | null>(null);
  const pictures = useRef(new Map<string, Promise<string | null>>());

  const [state, setState] = useState<{ state: SaveState; message?: string }>({ state: "saved" });
  const [noRoom, setNoRoom] = useState(false);
  const [mark, setMark] = useState<{ ranges: Range[]; agentId: string } | null>(null);
  const [menu, setMenu] = useState<MenuAt | null>(null);
  const [linking, setLinking] = useState<{ href: string; apply(href: string): void } | null>(null);
  const [sharing, setSharing] = useState(false);
  const [history, setHistory] = useState(false);
  const [people, setPeople] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const actions = useFileActions(who, entry.path, changed);

  const addPictures = useCallback(async (files: File[]) => {
    const folder = parentOf(path.current);
    for (const file of files) {
      const big = tooBig(file);
      if (big) {
        notify({ text: big, bad: true });
        continue;
      }
      try {
        const there = (await drive.list(folder)).entries.map((e) => e.name);
        const kept = await upload(folder, file, freeName(file.name || "Picture.png", there));
        const src = kept.name.replace(/[%\s()<>]/g, (c) => `%${c.charCodeAt(0).toString(16).padStart(2, "0").toUpperCase()}`);
        surface.current?.insertPicture(src, kept.name.replace(/\.[^.]+$/, ""));
        changed();
      } catch (e) {
        fail(e);
      }
    }
  }, []);

  useLayoutEffect(() => {
    if (!first.data || !root.current) return;
    const key = draftKeyFor(meId, ref);
    const s = new Surface(root.current, {
      readOnly,
      onChange: (text) => saver.current?.edit(text),
      image: (src) => {
        const at = resolveIn(path.current, src);
        // pictures from the web aren't fetched: opening a doc tells nobody
        if (!at) return Promise.resolve(null);
        let url = pictures.current.get(at);
        if (!url) {
          url = driveBlob(at).then(
            (b) => URL.createObjectURL(b),
            () => null,
          );
          pictures.current.set(at, url);
        }
        return url;
      },
      pictures: (files) => void addPictures(files),
      onLink: () => setLinking(surface.current?.linkTarget() ?? null),
    });
    surface.current = s;
    lastBy.current = first.data.entry.updatedBy;
    const sv = new Saver(
      {
        save: (text, v) => drive.saveDoc(ref, text, v).then((e) => ({ version: e.version! })),
        load: async () => {
          const doc = await drive.readDoc(ref);
          // their words mustn't replace a line with a word half typed in it
          await s.settled();
          lastBy.current = doc.entry.updatedBy;
          return { text: doc.text, version: doc.entry.version! };
        },
        keep: (draft) => setNoRoom(!writeDraft(key, draft)),
        apply: (text, theirs) => {
          s.replace(text);
          const by = lastBy.current;
          if (by?.kind !== "agent") return setMark(null);
          setMark({ ranges: s.ranges(theirs.before, theirs.after), agentId: by.id });
        },
        state: (next, message) => setState({ state: next, message }),
      },
      { text: first.data.text, version: first.data.entry.version! },
      readOnly ? null : readDraft(key),
    );
    saver.current = sv;
    s.load(sv.text);

    const leave = () => void sv.flush();
    const hidden = () => document.visibilityState === "hidden" && leave();
    const back = () => void sv.retry();
    const unload = (e: BeforeUnloadEvent) => {
      if (!sv.dirty) return;
      leave();
      e.preventDefault();
    };
    window.addEventListener("pagehide", leave);
    window.addEventListener("beforeunload", unload);
    window.addEventListener("online", back);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("beforeunload", unload);
      window.removeEventListener("online", back);
      document.removeEventListener("visibilitychange", hidden);
      void sv.close();
      s.destroy();
      saver.current = null;
      surface.current = null;
    };
  }, [first.data, readOnly]);

  useEffect(
    () => () => {
      for (const url of pictures.current.values()) void url.then((u) => u && URL.revokeObjectURL(u));
    },
    [],
  );

  // someone (or an agent) may have saved it
  useEffect(() => {
    if (version) void saver.current?.remote();
  }, [version]);

  // what an agent just wrote: tinted, with its name, for a few seconds
  const [tag, setTag] = useState<{ x: number; y: number; h: number } | null>(null);
  useLayoutEffect(() => {
    const last = mark?.ranges.at(-1);
    if (!mark || !last || !scroller.current) return setTag(null);
    const highlights = typeof CSS !== "undefined" && "highlights" in CSS && typeof Highlight !== "undefined" ? CSS.highlights : null;
    const marked: Element[] = [];
    if (highlights) highlights.set("agent-edit", new Highlight(...mark.ranges));
    else
      for (const r of mark.ranges) {
        const el = (r.startContainer.nodeType === 1 ? (r.startContainer as Element) : r.startContainer.parentElement)?.closest("p,h1,h2,h3,h4,h5,h6,li,td,th,pre");
        if (el) (el.classList.add("agent-changed"), marked.push(el));
      }
    const rect = [...last.getClientRects()].at(-1);
    const box = scroller.current.getBoundingClientRect();
    setTag(rect ? { x: rect.right - box.left + scroller.current.scrollLeft, y: rect.top - box.top + scroller.current.scrollTop, h: rect.height } : null);
    const t = setTimeout(() => setMark(null), HIGHLIGHT_MS);
    // typing moves the words: the mark goes rather than sit in the wrong place
    const typed = () => setMark(null);
    root.current?.addEventListener("beforeinput", typed, { once: true });
    return () => {
      clearTimeout(t);
      root.current?.removeEventListener("beforeinput", typed);
      highlights?.delete("agent-edit");
      for (const el of marked) el.classList.remove("agent-changed");
      setTag(null);
    };
  }, [mark]);
  const marking = useStore((s) => (mark ? s.agents.find((a) => a.id === mark.agentId) : undefined));

  const run = (c: Command) => surface.current?.command(c);
  const trail = crumbs(entry.path, who);
  if (trail.length) trail[trail.length - 1] = { ...trail[trail.length - 1], name: displayName(entry.name) };
  const words = saveWords(state.state, state.message);
  const resolve = (c: Choice) => void saver.current?.resolve(c).then(changed, fail);

  /** The words as they are now, on the server, before something reads them from there. */
  const saved = async () => {
    await saver.current?.flush();
    if (saver.current?.dirty) throw new Error("Couldn’t save the doc first. Try again once it says Saved.");
  };
  const downloadPdf = async () => {
    try {
      await saved();
      await saveBlob(await docPdf(ref), `${displayName(entry.name)}.pdf`);
    } catch (e) {
      fail(e);
    }
  };
  const asNew = async () => {
    try {
      const folder = parentOf(path.current);
      const there = await drive.list(folder).then(
        (r) => r.entries.map((e) => e.name),
        () => [],
      );
      const kept = await drive.saveDoc(`${folder}/${freeName(entry.name, there)}`, saver.current!.text);
      writeDraft(draftKeyFor(meId, ref), null);
      changed();
      location.assign(fileHref(kept.path));
    } catch (e) {
      fail(e);
    }
  };

  const more = (): MenuItem[] => {
    const own = actions.items(entry).filter((i) => i === "divider" || i.label !== "Download");
    return [{ label: "Who can open it", icon: <Users size={15} />, onSelect: () => setPeople(true) }, ...(own.length ? (["divider", ...own] as MenuItem[]) : [])];
  };

  const tool = (label: string, icon: ReactNode, onClick: () => void) => (
    <ToolButton label={label} onMouseDown={(e) => e.preventDefault()} onClick={onClick}>
      {icon}
    </ToolButton>
  );
  const rule = <span className="w-px h-[18px] mx-1.5 max-md:mx-0.5 shrink-0 bg-line" aria-hidden />;
  const gone = state.state === "error" && !!state.message?.includes("Trash");

  return (
    <section aria-label={displayName(entry.name)} className="relative flex flex-1 flex-col min-w-0 min-h-0">
      <Bar crumbs={trail} onBack={onBack}>
        <span role="status" className={cx("text-xs mr-2 max-md:mr-0", words.long ? "text-bad" : "text-faint max-md:sr-only")}>
          {readOnly ? "Read only" : words.short}
        </span>
        <ToolButton label="Earlier versions" onClick={() => setHistory(true)}>
          <History size={16} strokeWidth={1.75} />
        </ToolButton>
        <ToolButton
          label="Download"
          aria-haspopup="menu"
          onClick={(e) =>
            setMenu(
              under(e.currentTarget, [
                { label: "PDF", onSelect: () => void downloadPdf() },
                { label: "Markdown", onSelect: () => void saved().then(() => download(entry), fail) },
              ]),
            )
          }
        >
          <Download size={16} strokeWidth={1.75} />
        </ToolButton>
        <ToolButton label="Share in a chat" onClick={() => void saved().then(() => setSharing(true), fail)}>
          <Send size={16} strokeWidth={1.75} />
        </ToolButton>
        <ToolButton label="More" aria-haspopup="menu" onClick={(e) => setMenu(under(e.currentTarget, more()))}>
          <MoreHorizontal size={16} strokeWidth={1.75} />
        </ToolButton>
      </Bar>

      {!readOnly && (
        <div role="toolbar" aria-label="Formatting" className="shrink-0 flex items-center justify-center gap-0.5 min-h-10 px-2 border-b border-line2 overflow-x-auto">
          {tool("Heading", <Heading size={16} strokeWidth={1.75} />, () => run("heading"))}
          {tool("Bold", <Bold size={16} strokeWidth={1.75} />, () => run("bold"))}
          {tool("Italic", <Italic size={16} strokeWidth={1.75} />, () => run("italic"))}
          {rule}
          {tool("Bullet list", <List size={16} strokeWidth={1.75} />, () => run("list"))}
          {tool("Checklist", <ListChecks size={16} strokeWidth={1.75} />, () => run("check"))}
          {tool("Table", <Table size={16} strokeWidth={1.75} />, () => run("table"))}
          {rule}
          {tool("Link", <Link size={16} strokeWidth={1.75} />, () => setLinking(surface.current?.linkTarget() ?? null))}
          {tool("Picture", <Image size={16} strokeWidth={1.75} />, () => fileInput.current?.click())}
          <input
            ref={fileInput}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={(e) => {
              void addPictures([...(e.target.files ?? [])]);
              e.target.value = "";
            }}
          />
        </div>
      )}

      {words.long && !readOnly && (
        <div role="alert" className="shrink-0 flex flex-wrap items-center gap-2 px-6 max-md:px-4 py-2 border-b border-line bg-card text-sm">
          <span className="mr-auto">{words.long}</span>
          {state.state === "conflict" ? (
            <>
              <Button variant="ghost" onClick={() => resolve("mine")} className="max-md:h-11">
                Keep mine
              </Button>
              <Button variant="ghost" onClick={() => resolve("theirs")} className="max-md:h-11">
                Keep theirs
              </Button>
              <Button variant="primary" onClick={() => resolve("both")} className="max-md:h-11">
                Keep both
              </Button>
            </>
          ) : gone ? (
            <Button variant="primary" onClick={() => void asNew()} className="max-md:h-11">
              Save as a new doc
            </Button>
          ) : (
            <Button variant="ghost" onClick={() => void saver.current?.retry()} className="max-md:h-11">
              Try again
            </Button>
          )}
        </div>
      )}
      {noRoom && (
        <p role="alert" className="shrink-0 px-6 py-2 border-b border-line text-sm text-bad">
          This device has no room to keep your text. Stay on this page until it says Saved.
        </p>
      )}

      <div ref={scroller} className="relative min-h-0 flex-1 overflow-y-auto">
        {!first.data && !first.error && <Quiet />}
        {first.error && <Blank text={first.error.message} action={{ label: "Try again", onClick: first.reload }} />}
        <article className={cx("mx-auto w-[min(680px,calc(100%-64px))] max-md:w-[calc(100%-32px)] pt-10 max-md:pt-5 pb-32", !first.data && "hidden")}>
          <div ref={root} className="doc-body" contentEditable={!readOnly} suppressContentEditableWarning role="textbox" aria-multiline="true" aria-readonly={readOnly} aria-label={`Text of ${displayName(entry.name)}`} spellCheck />
        </article>
        {tag && marking && (
          <div className="pointer-events-none absolute left-0 top-0" style={{ transform: `translate(${tag.x}px, ${tag.y}px)` }} aria-hidden>
            <span className="absolute left-0.5 w-0.5 bg-(--agent-mark)" style={{ height: tag.h }} />
            <span className="absolute left-0.5 inline-flex items-center gap-1.5 h-6 pl-1 pr-2.5 rounded-full bg-(--agent-mark) text-(--agent-mark-ink) text-xs font-semibold whitespace-nowrap -translate-x-1/2" style={{ top: tag.h + 2 }}>
              <AgentAvatar agent={marking} size={16} interactive={false} />
              {marking.name}
            </span>
          </div>
        )}
        <p role="status" className="sr-only">
          {mark && marking ? `${marking.name} changed this doc` : ""}
        </p>
      </div>

      {first.data && !readOnly && <AskAgent entry={entry} who={who} thing="doc" before={saved} className="absolute left-1/2 -translate-x-1/2 bottom-[18px] w-[min(560px,calc(100%-32px))]" />}

      {menu && <PointMenu at={menu} onClose={() => setMenu(null)} />}
      {linking && <LinkDialog initial={linking.href} onClose={() => setLinking(null)} onApply={linking.apply} />}
      {sharing && <SendToChat entry={entry} offerPdf before={saved} onClose={() => setSharing(false)} />}
      {people && <PeopleDialog path={entry.path} who={who} access={entry.access} onClose={() => setPeople(false)} />}
      {history && (
        <VersionsDialog
          entry={entry}
          onClose={() => setHistory(false)}
          onRestore={async (v) => {
            await saved();
            await drive.restoreVersion(ref, v);
            await saver.current?.remote();
            changed();
          }}
        />
      )}
      {actions.dialogs}
    </section>
  );
}
