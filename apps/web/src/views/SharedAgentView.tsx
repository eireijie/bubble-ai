/**
 * Adding an agent someone shared (#/shared[/<code>]): from their link, or from a `.bubbleagent`
 * file. Everything in it is someone else's writing, so it is shown as plain text and nothing is made
 * until Add. A pop-up on desktops, a page on phones.
 */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ChevronLeft, FileUp, HardDrive, Mail, Plug, Puzzle, Repeat, ScrollText, Sparkles } from "lucide-react";
import { harnessLabel } from "@bubble-ai/core";
import { useStore } from "../store.ts";
import { closePopup, go } from "../router.ts";
import { openDm } from "../openDm.ts";
import { useAccess, shareOrigin, type AccessInfo } from "../access.ts";
import { importShared, inspectShared, plainText, readAgentFile, readShareLink, type Imported, type SharedFound, type ShareSource } from "../agentShare.ts";
import { AgentHead, CardRow, PlainWords, RowCard } from "../components/ShareAgent.tsx";
import { useInPopup } from "../components/SettingsDialog.tsx";
import { cx } from "../components/ui.tsx";

const APP_ICONS: [RegExp, typeof Mail][] = [
  [/mail/i, Mail],
  [/drive/i, HardDrive],
];
const appIcon = (name: string) => {
  const Icon = APP_ICONS.find(([re]) => re.test(name))?.[1] ?? Plug;
  return <Icon size={16} strokeWidth={1.8} />;
};

/** Where to get an agent from: a link pasted in, or a saved file. */
export function PickShared({ text, error, busy, onText, onOpen, onFile }: { text: string; error: string | null; busy: boolean; onText: (t: string) => void; onOpen: () => void; onFile: (f: File) => void }) {
  const file = useRef<HTMLInputElement>(null);
  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        onOpen();
      }}
      className="flex flex-col gap-3 pt-4"
    >
      <label className="block">
        <span className="mb-2 block text-xs font-medium text-muted">Paste a link</span>
        <span className="flex gap-2">
          <input
            value={text}
            onChange={(e) => onText(e.target.value)}
            autoComplete="off"
            spellCheck={false}
            className="h-10 min-w-0 flex-1 rounded-[8px] border border-input bg-transparent px-3 text-sm outline-none focus:border-ring focus:ring-3 focus:ring-ring/30 max-md:h-11 max-md:text-[16px]"
          />
          <button type="submit" disabled={busy || !text.trim()} className="btn btn-primary btn-lg max-md:h-11!">
            Open
          </button>
        </span>
      </label>
      {error && (
        <p role="alert" className="text-[13px] text-bad">
          {error}
        </p>
      )}
      <div>
        <button type="button" onClick={() => file.current?.click()} disabled={busy} className="btn btn-lg btn-secondary bg-card! max-md:h-11!">
          <FileUp size={16} strokeWidth={1.8} aria-hidden /> Choose a file
        </button>
        <input
          ref={file}
          type="file"
          accept=".bubbleagent,.json,application/json"
          className="hidden"
          aria-label="Agent file"
          onChange={(e) => {
            const f = e.target.files?.[0];
            // the same file can be chosen again after a failure
            e.target.value = "";
            if (f) onFile(f);
          }}
        />
      </div>
    </form>
  );
}

export interface ConfirmProps {
  found: SharedFound;
  mods: string[];
  busy: boolean;
  error: string | null;
  onMods: (ids: string[]) => void;
  onAdd: () => void;
  onCancel: () => void;
}

/** "Add <agent>?": everything it brings, before anything is made. */
export function ConfirmShared({ found, mods, busy, error, onMods, onAdd, onCancel }: ConfirmProps) {
  const { package: pkg, plan } = found;
  const name = plainText(pkg.name);
  const words = [pkg.instructions && (["Instructions", pkg.instructions] as const), pkg.soul && (["Personality", pkg.soul] as const), pkg.roleNotes && (["About its role", pkg.roleNotes] as const)].filter((x) => !!x);
  const asks = plan.apps.filter((a) => !a.connected);
  const otherApp = plan.agent.harness !== pkg.app.harness;
  return (
    <>
      <AgentHead
        agent={{ name: pkg.name, handle: plan.agent.handle, harness: (plan.agent.harness ?? pkg.app.harness) as never, settings: { appearance: pkg.look } as never }}
        line={found.from ? `From ${found.from}` : "From a file"}
      />
      {plan.warnings.length > 0 && (
        <RowCard title="Check before you add it">
          {plan.warnings.map((w, i) => (
            <CardRow key={i} label={<span className="text-[13px] text-st-needs">{plainText(w)}</span>} />
          ))}
        </RowCard>
      )}
      <RowCard title="What you get">
        <CardRow
          icon={<ScrollText size={16} strokeWidth={1.8} />}
          label="Instructions"
          value={words.length ? "Read" : "None"}
          more={words.length ? words.map(([t, text]) => <PlainWords key={t} title={t} text={text} />) : undefined}
        />
        {pkg.skills.length > 0 && (
          <CardRow
            icon={<Sparkles size={16} strokeWidth={1.8} />}
            label="Skills"
            value={String(pkg.skills.length)}
            more={pkg.skills.map((s) => <PlainWords key={s.name} title={plainText(s.name)} text={s.description ? `${s.description}\n\n${s.content}` : s.content} />)}
          />
        )}
        {pkg.routines.length > 0 && (
          <CardRow
            icon={<Repeat size={16} strokeWidth={1.8} />}
            label="Routines, switched off"
            value={String(pkg.routines.length)}
            more={pkg.routines.map((r, i) => <PlainWords key={i} title={plainText(r.schedule ? `${r.name} · ${r.schedule}` : r.name)} text={r.steps} />)}
          />
        )}
      </RowCard>
      {plan.mods.length > 0 && (
        <RowCard title={plan.canAddMods ? "Add-ons (code). Tick to add." : "Add-ons (code). Only an owner can add them."}>
          {plan.mods.map((m) => (
            <CardRow
              key={m.id}
              icon={<Puzzle size={16} strokeWidth={1.8} />}
              label={
                <label className="flex items-center justify-between gap-3">
                  <span className="min-w-0 break-words">
                    {plainText(m.name)}
                    <span className="block text-[13px] text-muted">{plainText(m.status === "different-code-installed" ? "A different version is installed here." : m.description)}</span>
                  </span>
                  {plan.canAddMods && m.status !== "different-code-installed" && (
                    <input type="checkbox" className="size-4 shrink-0" checked={mods.includes(m.id)} onChange={(e) => onMods(e.target.checked ? [...mods, m.id] : mods.filter((x) => x !== m.id))} />
                  )}
                </label>
              }
            />
          ))}
        </RowCard>
      )}
      {asks.length > 0 && (
        <RowCard title="It will ask you before">
          {asks.map((a) => (
            <CardRow key={a.name} icon={appIcon(a.name)} label={`Connecting ${plainText(a.name)}`} />
          ))}
        </RowCard>
      )}
      {otherApp && (
        <p className="mt-3 text-[13px] text-muted">
          Made for {harnessLabel(pkg.app.harness)}.{" "}
          {plan.agent.harness ? `It will run on ${harnessLabel(plan.agent.harness)}.` : "None of your devices has it yet."}
        </p>
      )}
      {error && (
        <p role="alert" className="mt-4 text-[13px] text-bad">
          {error}
        </p>
      )}
      <div className="mt-[22px] flex items-center justify-between gap-2.5">
        <button type="button" onClick={onAdd} disabled={busy} className="btn btn-primary btn-lg min-w-0 max-md:h-11!">
          <span className="truncate">{busy ? "Adding…" : `Add ${name}`}</span>
        </button>
        <button type="button" onClick={onCancel} className="btn btn-secondary btn-lg bg-card! shrink-0 max-md:h-11!">
          Cancel
        </button>
      </div>
    </>
  );
}

/** It's in, but not all of it: say what didn't come, then go to its chat. */
export function AddedWithProblems({ made, onChat }: { made: Imported; onChat: () => void }) {
  return (
    <div className="flex flex-col items-start gap-3 pt-4">
      {made.problems.map((p) => (
        <p key={p} role="alert" className="text-sm text-bad">
          {plainText(p)}
        </p>
      ))}
      <button type="button" onClick={onChat} className="btn btn-primary btn-lg max-md:h-11!">
        Open chat
      </button>
    </div>
  );
}

/** What to say when a link didn't open: the hub's words, and why a link from somewhere else can't. */
export function openFailed(message: string, linkOrigin: string | null, mine: string[]): string {
  return linkOrigin && !mine.includes(linkOrigin) ? `${message} A link only works on the Bubble AI that made it; ask for the file instead.` : message;
}

const ownOrigins = (info: AccessInfo | null) => [location.origin, shareOrigin(info), ...(info?.lan ?? [])];

function Add({ code, onBack }: { code: string | null; onBack?: () => void }) {
  const popup = !!useInPopup();
  const access = useAccess();
  const refreshAgents = useStore((s) => s.refreshAgents);
  const [source, setSource] = useState<ShareSource | null>(code ? { code } : null);
  const [found, setFound] = useState<SharedFound | null>(null);
  const [made, setMade] = useState<Imported | null>(null);
  const [mods, setMods] = useState<string[]>([]);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** the site of a pasted link: a link only works where it was made */
  const linkOrigin = useRef<string | null>(null);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  useEffect(() => {
    if (!source) return;
    let on = true;
    setError(null);
    setFound(null);
    inspectShared(source).then(
      (f) => on && setFound(f),
      (e) => {
        if (!on) return;
        setSource(null);
        setError(openFailed((e as Error).message, linkOrigin.current, ownOrigins(access)));
      },
    );
    return () => {
      on = false;
    };
  }, [source]);

  const openLink = () => {
    const link = readShareLink(text);
    if (!link) return setError("That isn't a Bubble AI share link.");
    linkOrigin.current = link.origin;
    setSource({ code: link.code });
  };
  const openFile = async (file: File) => {
    setError(null);
    linkOrigin.current = null;
    try {
      setSource({ package: await readAgentFile(file) });
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const chat = async (id: string) => {
    try {
      await openDm(id);
    } catch {
      // it's made; its row in Agents opens the chat too
      go({ view: "agents", agentId: null });
    }
  };
  const add = async () => {
    if (!found || !source || busy) return;
    setBusy(true);
    setError(null);
    try {
      const out = await importShared(source, found, mods);
      await refreshAgents().catch(() => {});
      if (!here.current) return;
      if (out.problems.length) setMade(out);
      else await chat(out.agent.id);
    } catch (e) {
      if (here.current) setError((e as Error).message);
    } finally {
      if (here.current) setBusy(false);
    }
  };
  const cancel = () => (onBack ? onBack() : closePopup());

  const title = made ? `${plainText(made.agent.name)} was added` : found ? `Add ${plainText(found.package.name)}?` : "Add an agent";
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className={cx("flex shrink-0 items-center gap-3 px-6 pt-5 max-md:px-4 max-md:pt-[max(0.75rem,env(safe-area-inset-top))]", popup && "md:pr-14")}>
        {onBack && (
          <button type="button" className="circle md:hidden!" onClick={onBack} aria-label="Back">
            <ChevronLeft size={22} aria-hidden />
          </button>
        )}
        <h1 className="t-title min-w-0 flex-1 truncate">{title}</h1>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6 max-md:px-4">
        <div className="mx-auto max-w-[520px]">
          {made ? (
            <AddedWithProblems made={made} onChat={() => void chat(made.agent.id)} />
          ) : found ? (
            <ConfirmShared found={found} mods={mods} busy={busy} error={error} onMods={setMods} onAdd={() => void add()} onCancel={cancel} />
          ) : source ? (
            // quiet while it's read
            <p role="status" className="sr-only">
              Loading
            </p>
          ) : (
            <PickShared text={text} error={error} busy={false} onText={setText} onOpen={openLink} onFile={(f) => void openFile(f)} />
          )}
        </div>
      </div>
    </div>
  );
}

export function SharedAgentView({ code, onBack }: { code: string | null; onBack?: () => void }) {
  // a different link starts over
  return <Add key={code ?? ""} code={code} onBack={onBack} />;
}
