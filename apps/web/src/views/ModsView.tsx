import { useEffect, useRef, useState } from "react";
import { ChevronLeft, FileUp, MoreHorizontal, Package, PencilLine, Plus } from "lucide-react";
import { ModPackage, type InstalledMod, type ModCapability, type ModOutput } from "@bubble-ai/core";
import { api } from "../api.ts";
import { goBack } from "../router.ts";
import { useStore } from "../store.ts";
import { saveBlob } from "../save.ts";
import { Add, AreaBox, Dlg, FactRow, Item, Label, Labeled, Panel, RemoveConfirm, Rows, Sec, Switch, TextBox, Tile } from "../components/MarketParts.tsx";
import { AgentAvatar, Button, Menu, Problem } from "../components/ui.tsx";

const STARTER: ModPackage = {
  format: "bubble-mod", apiVersion: 1, id: "community.focus-counter", name: "Focus counter", publisher: "You", version: "1.0.0",
  description: "Counts the focus sessions you finish.", capabilities: [],
  code: '(input) => { const count = Number(input.state || 0) + (input.event === "done" ? 1 : 0); return { title: "Focus counter", text: count + (count === 1 ? " session" : " sessions") + " finished", state: count, actions: [{id:"done",label:"Finished one"}] }; }',
};

/** What a mod may do with notes, in the words on its switches. It only ever reaches notes the person or agent using it can. */
export const MOD_CAN: Record<ModCapability, string> = { "memory.search": "Search notes", "memory.read": "Read notes", "memory.write": "Write and change notes" };

/** "Search notes, read notes", or that it reaches nothing of yours. */
export const canLine = (grants: ModCapability[]) => {
  const words = grants.map((g) => MOD_CAN[g]).join(", ");
  return words ? words.charAt(0) + words.slice(1).replace(/, [A-Z]/g, (x) => x.toLowerCase()) : "Use only what it saves itself";
};

/** A mod's file as it was written, or what's wrong with it: one plain line, and the exact problem for whoever wrote it. */
export function readMod(text: string): { mod: ModPackage } | { problem: string; details: string } {
  try {
    const read = ModPackage.safeParse(JSON.parse(text));
    if (read.success) return { mod: read.data };
    return { problem: "This isn't a mod Bubble AI can use.", details: read.error.issues.map((i) => `${i.path.join(".") || "file"}: ${i.message}`).join("\n") };
  } catch (e) {
    return { problem: "This isn't a mod Bubble AI can use.", details: (e as Error).message };
  }
}

const MAX_FILE = 80_000;
const asText = (mod: ModPackage) => JSON.stringify(mod, null, 2);

/** The author's side of a mod: its code, folded away. */
function Code({ mod }: { mod: ModPackage }) {
  return (
    <details className="px-1 text-[14px]">
      <summary className="w-fit cursor-pointer select-none text-muted hover:text-ink">Show its code</summary>
      <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap wrap-anywhere rounded-[12px] bg-chip p-3 font-mono text-xs">{mod.code}</pre>
    </details>
  );
}

/** Before a mod is added, and later to change it: what it may reach, and which agents may use it. */
function Access({ mod, before, busy, error, onClose, onSave }: { mod: ModPackage; before: InstalledMod | null; busy: boolean; error: string | null; onClose: () => void; onSave: (grants: ModCapability[], agentIds: string[]) => void }) {
  const agents = useStore((s) => s.agents);
  // new code asks again: only what was allowed for exactly this code stays on
  const same = !!before && asText(before.package) === asText(mod);
  const [grants, setGrants] = useState<ModCapability[]>(same ? before!.grants : []);
  const [agentIds, setAgentIds] = useState<string[]>(same ? before!.agentIds : []);
  const flip = <T,>(list: T[], v: T, on: boolean) => (on ? [...list, v] : list.filter((x) => x !== v));
  return (
    <Dlg
      title={same ? mod.name : `${before ? "Update" : "Add"} ${mod.name}?`}
      sub={`Made by ${mod.publisher}. Bubble AI hasn't checked who that is.`}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={busy} onClick={() => onSave(grants, agentIds)}>
            {same ? "Save" : before ? "Update" : "Add"}
          </Button>
        </>
      }
    >
      {mod.description && <p className="px-1 text-[14px] leading-5 text-muted">{mod.description}</p>}
      {error && <Problem text={error} />}
      <div className="space-y-1.5">
        <Label>It can</Label>
        {mod.capabilities.length ? (
          <Panel>
            {mod.capabilities.map((c) => (
              <Item key={c} title={MOD_CAN[c]} right={<Switch label={MOD_CAN[c]} on={grants.includes(c)} onChange={(on) => setGrants(flip(grants, c, on))} />} />
            ))}
          </Panel>
        ) : (
          <p className="px-1 text-[14px]">{canLine([])}</p>
        )}
      </div>
      {agents.length > 0 && (
        <div className="space-y-1.5">
          <Label>Agents that can use it</Label>
          <Panel className="max-h-72 overflow-y-auto">
            {agents.map((a) => (
              <Item key={a.id} icon={<AgentAvatar agent={a} size={30} interactive={false} />} title={a.name} right={<Switch label={a.name} on={agentIds.includes(a.id)} onChange={(on) => setAgentIds(flip(agentIds, a.id, on))} />} />
            ))}
          </Panel>
        </div>
      )}
      <Code mod={mod} />
    </Dlg>
  );
}

/** Write or paste a mod's file. */
function Write({ start, onClose, onNext }: { start: string; onClose: () => void; onNext: (mod: ModPackage) => void }) {
  const [text, setText] = useState(start);
  const [wrong, setWrong] = useState<{ problem: string; details: string } | null>(null);
  const next = () => {
    const read = readMod(text);
    if ("mod" in read) onNext(read.mod);
    else setWrong(read);
  };
  return (
    <Dlg
      wide
      title="Write a mod"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!text.trim()} onClick={next}>
            Next
          </Button>
        </>
      }
    >
      {wrong && <Problem text={wrong.problem} details={wrong.details} />}
      <AreaBox aria-label="The mod's file" value={text} onChange={(e) => (setText(e.target.value), setWrong(null))} spellCheck={false} className="min-h-72 font-mono text-xs!" />
    </Dlg>
  );
}

/** A mod in use: its words, its boxes and its buttons. */
function Running({ mod, onClose }: { mod: InstalledMod; onClose: () => void }) {
  const [output, setOutput] = useState<ModOutput | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const run = async (event: string) => {
    setBusy(true);
    setError(null);
    try {
      const result = await api<ModOutput>("POST", `/api/mods/${encodeURIComponent(mod.package.id)}/run`, { event, fields: event === "open" ? {} : fields });
      setOutput(result);
      setFields(Object.fromEntries(result.fields.map((f) => [f.id, f.value])));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const opened = useRef(false);
  useEffect(() => {
    // once: opening can change what the mod remembers
    if (opened.current) return;
    opened.current = true;
    void run("open");
  }, []);
  return (
    <Dlg title={output?.title || mod.package.name} onClose={onClose}>
      {error && <Problem text={error} />}
      {!output && (busy ? <p role="status" className="px-1 text-[14px] text-muted">Opening…</p> : <Sec onClick={() => void run("open")}>Try again</Sec>)}
      {output && (
        <>
          {output.text && <p className="whitespace-pre-wrap wrap-anywhere px-1 text-[14px] leading-[22px]">{output.text}</p>}
          {output.fields.map((f) => (
            <Labeled key={f.id} label={f.label}>
              {(id) => <TextBox id={id} value={fields[f.id] ?? ""} onChange={(e) => setFields({ ...fields, [f.id]: e.target.value })} />}
            </Labeled>
          ))}
          {output.actions.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {output.actions.map((a) => (
                <Sec key={a.id} disabled={busy} onClick={() => void run(a.id)}>
                  {a.label}
                </Sec>
              ))}
            </div>
          )}
        </>
      )}
    </Dlg>
  );
}

/** Everything else there is to know about a mod, for someone who wants it. */
function Details({ mod, onClose }: { mod: InstalledMod; onClose: () => void }) {
  const agents = useStore((s) => s.agents);
  const users = agents.filter((a) => mod.agentIds.includes(a.id)).map((a) => a.name);
  return (
    <Dlg title={mod.package.name} sub={mod.package.description} onClose={onClose}>
      <Rows>
        <FactRow label="It can" value={canLine(mod.grants)} wrap />
        <FactRow label="Agents" value={users.join(", ") || "None"} wrap />
        <FactRow label="Made by" value={`${mod.package.publisher} (not checked)`} wrap />
        <FactRow label="Version" value={mod.package.version} />
        {mod.published && <FactRow label="Listed for this workspace" value="Yes" />}
        <FactRow label="Fingerprint" value={<span className="font-mono text-xs">{mod.hash}</span>} wrap />
      </Rows>
      <Code mod={mod.package} />
    </Dlg>
  );
}

type Open = { kind: "write"; start: string } | { kind: "access"; mod: ModPackage; before: InstalledMod | null } | { kind: "run" | "details" | "remove"; mod: InstalledMod };

/** Community mods: small tools made by people, one row each. Everything about one is behind its "…". */
export function ModsView() {
  const owner = useStore((s) => s.me?.role === "owner");
  const me = useStore((s) => s.me?.user.name);
  const [mods, setMods] = useState<InstalledMod[] | null>(null);
  const [problem, setProblem] = useState<{ text: string; details?: string } | null>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const load = () => api<InstalledMod[]>("GET", "/api/mods").then((m) => (setMods(m), setProblem(null)), (e) => setProblem({ text: e.message }));
  useEffect(() => void load(), []);

  const review = (mod: ModPackage) => {
    setFailed(null);
    setProblem(null);
    setOpen({ kind: "access", mod, before: mods?.find((m) => m.package.id === mod.id) ?? null });
  };
  const choose = async (file: File) => {
    if (file.size > MAX_FILE) return setProblem({ text: "That file is too big to be a mod." });
    const read = readMod(await file.text().catch(() => ""));
    if ("mod" in read) review(read.mod);
    else setProblem({ text: read.problem, details: read.details });
  };
  const install = async (mod: ModPackage, grants: ModCapability[], agentIds: string[]) => {
    if (busy) return;
    setBusy(true);
    setFailed(null);
    try {
      await api("POST", "/api/mods", { package: mod, grants, agentIds });
      setOpen(null);
      await load();
    } catch (e) {
      setFailed((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const change = async (method: "POST" | "DELETE", mod: InstalledMod, action = "") => {
    setOpen(null);
    try {
      await api(method, `/api/mods/${encodeURIComponent(mod.package.id)}${action}`, {});
      await load();
    } catch (e) {
      setProblem({ text: (e as Error).message });
    }
  };

  const more = (mod: InstalledMod) => [
    ...(owner ? [{ label: "Change access", onSelect: () => (setFailed(null), setOpen({ kind: "access" as const, mod: mod.package, before: mod })) }, { label: "Edit", onSelect: () => setOpen({ kind: "write" as const, start: asText(mod.package) }) }] : []),
    { label: "Details", onSelect: () => setOpen({ kind: "details" as const, mod }) },
    { label: "Save a copy", onSelect: () => saveBlob(new Blob([asText(mod.package)], { type: "application/json" }), `${mod.package.id}.bubble-mod.json`) },
    ...(owner && !mod.published ? [{ label: "List for this workspace", onSelect: () => void change("POST", mod, "/publish") }] : []),
    ...(owner ? (["divider", { label: "Remove", danger: true, onSelect: () => setOpen({ kind: "remove" as const, mod }) }] as const) : []),
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 px-[22px] pt-5 max-md:px-4 max-md:pt-[max(1rem,env(safe-area-inset-top))]">
        <button type="button" className="-ml-2 grid size-[34px] place-items-center rounded-full text-ink outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/40 max-md:size-11" aria-label="Back" onClick={() => goBack({ view: "marketplace" })}>
          <ChevronLeft size={20} aria-hidden />
        </button>
        <h1 className="t-title min-w-0 flex-1 truncate">Community mods</h1>
        {owner && (
          <Menu
            align="right"
            items={[
              { label: "Choose a file", icon: <FileUp size={15} />, onSelect: () => input.current?.click() },
              { label: "Write one", icon: <PencilLine size={15} />, onSelect: () => setOpen({ kind: "write", start: asText({ ...STARTER, publisher: me ?? STARTER.publisher }) }) },
            ]}
            trigger={(shown, toggle) => (
              <Add onClick={toggle} aria-expanded={shown} aria-haspopup="menu">
                <Plus size={14} aria-hidden /> Add
              </Add>
            )}
          />
        )}
        <input
          ref={input}
          type="file"
          accept=".json,application/json"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void choose(file);
          }}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pb-[max(1.5rem,env(safe-area-inset-bottom))]">
        <div className="mx-auto w-full max-w-[592px] space-y-4 px-4 pt-5">
          {problem && <Problem text={problem.text} details={problem.details} />}
          {!mods && !problem && <p role="status" className="px-1 text-[14px] text-muted">Loading…</p>}
          {!mods && problem && <Sec onClick={() => void load()}>Try again</Sec>}
          {mods && !mods.length && <p className="px-1 text-[14px] text-muted">{owner ? "No mods yet. Ask an agent to make you one, or add a file someone sent you." : "No mods yet."}</p>}
          {!!mods?.length && (
            <Panel>
              {mods.map((mod) => (
                <Item
                  key={mod.package.id}
                  icon={
                    <Tile>
                      <Package size={19} strokeWidth={1.75} />
                    </Tile>
                  }
                  title={<span className="line-clamp-2 whitespace-normal">{mod.package.name}</span>}
                  children={<span className="line-clamp-2 text-sm text-faint">{mod.package.description}</span>}
                  right={
                    <span className="flex shrink-0 items-center gap-1">
                      <Add aria-label={`Open ${mod.package.name}`} onClick={() => setOpen({ kind: "run", mod })}>
                        Open
                      </Add>
                      <Menu
                        align="right"
                        items={more(mod)}
                        trigger={(shown, toggle) => (
                          <button type="button" className="ibtn max-md:size-11! pointer-coarse:size-11!" aria-label={`More for ${mod.package.name}`} title="More" aria-expanded={shown} aria-haspopup="menu" onClick={toggle}>
                            <MoreHorizontal size={16} />
                          </button>
                        )}
                      />
                    </span>
                  }
                />
              ))}
            </Panel>
          )}
        </div>
      </div>
      {open?.kind === "write" && <Write start={open.start} onClose={() => setOpen(null)} onNext={review} />}
      {open?.kind === "access" && <Access key={open.mod.id + open.mod.version} mod={open.mod} before={open.before} busy={busy} error={failed} onClose={() => setOpen(null)} onSave={(grants, agentIds) => void install(open.mod, grants, agentIds)} />}
      {open?.kind === "run" && <Running mod={open.mod} onClose={() => setOpen(null)} />}
      {open?.kind === "details" && <Details mod={open.mod} onClose={() => setOpen(null)} />}
      {open?.kind === "remove" && <RemoveConfirm name={open.mod.package.name} body="It stops working for you and your agents. What it saved stays, in case you add it back." onCancel={() => setOpen(null)} onRemove={() => void change("DELETE", open.mod)} />}
    </div>
  );
}
