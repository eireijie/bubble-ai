import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { BarChart3, BookOpen, Calculator, CalendarDays, ChevronLeft, CircleAlert, ClipboardPaste, Code, CupSoda, Download, FileUp, Flag, Gem, Heart, Leaf, ListChecks, Mail, Map as MapIcon, MoreHorizontal, Music, NotebookPen, Pencil, Plus, Puzzle, Search, Share2, Shapes, Sparkles, Star, Timer, Trash2, Wallet, Wheat, Wrench, type LucideIcon } from "lucide-react";
import { api } from "../api.ts";
import { goBack } from "../router.ts";
import { useStore } from "../store.ts";
import { saveBlob } from "../save.ts";
import { RemoveConfirm } from "../components/MarketParts.tsx";
import { useInPopup } from "../components/SettingsDialog.tsx";
import { AgentAvatar, Menu, cx } from "../components/ui.tsx";
import { KitCard, KitRow, Label, PillButton, PopTop, RoundButton, Switch } from "../components/kit.tsx";
import { CAN, EXAMPLE, MAX_FILE, madeBy, readPackage, shortText, toolIcons, type InstalledMod, type ModCapability, type ModOutput, type ModPackage, type ToolIcon } from "./community.ts";
import "./community.css";

const ICONS: Record<ToolIcon, LucideIcon> = {
  wheat: Wheat, timer: Timer, notes: NotebookPen, calculator: Calculator, calendar: CalendarDays, mail: Mail, money: Wallet, list: ListChecks, chart: BarChart3, search: Search, map: MapIcon, music: Music, heart: Heart,
  puzzle: Puzzle, wrench: Wrench, star: Star, flag: Flag, leaf: Leaf, cup: CupSoda, gem: Gem, shapes: Shapes,
};
const CAN_ICON: Record<ModCapability, LucideIcon> = { "memory.search": Search, "memory.read": BookOpen, "memory.write": Pencil };
const line = { size: 18, strokeWidth: 1.8, "aria-hidden": true } as const;

/** What the page shows besides the list: a package to look over, a box to paste one in, or a tool's code. */
type Step = { kind: "look"; pkg: ModPackage; was: InstalledMod | null } | { kind: "paste"; text: string; was: InstalledMod | null } | { kind: "code"; pkg: ModPackage; hash?: string; back: Step | null };

function Problem({ text, className }: { text: string | null; className?: string }) {
  if (!text) return null;
  return (
    <p role="alert" className={cx("break-words px-1 text-[13px] text-bad", className)}>
      {text}
    </p>
  );
}

/** Who may use a tool: a switch for each agent, or the names alone for people who can't change it. */
function WhoRows({ ids, onChange }: { ids: string[]; onChange?: (id: string, on: boolean) => void }) {
  const agents = useStore((s) => s.agents);
  const shown = (onChange ? [...agents] : agents.filter((a) => ids.includes(a.id))).sort((a, b) => a.name.localeCompare(b.name));
  if (!shown.length) return null;
  return (
    <>
      <Label className="pb-[9px] pt-[22px]">Who can use it</Label>
      <KitCard>
        {shown.map((a) => (
          <KitRow key={a.id} icon={<AgentAvatar agent={a} size={26} interactive={false} />} label={a.name} end={onChange ? <Switch on={ids.includes(a.id)} onChange={(on) => onChange(a.id, on)} label={`${a.name} can use it`} /> : null} />
        ))}
      </KitCard>
    </>
  );
}

/** What a tool may do with notes: only what it asked for, each off until someone turns it on. */
function CanRows({ title, asks, grants, onChange }: { title: string; asks: ModCapability[]; grants: ModCapability[]; onChange?: (cap: ModCapability, on: boolean) => void }) {
  const rows = CAN.filter(([cap]) => asks.includes(cap));
  if (!rows.length) return null;
  return (
    <>
      <Label className="pb-[9px] pt-[22px]">{title}</Label>
      <KitCard>
        {rows.map(([cap, words]) => {
          const Icon = CAN_ICON[cap];
          return <KitRow key={cap} icon={<Icon {...line} />} label={words} end={onChange ? <Switch on={grants.includes(cap)} onChange={(on) => onChange(cap, on)} label={words} /> : <span className="text-[13.5px] text-muted">{grants.includes(cap) ? "On" : "Off"}</span>} />;
        })}
      </KitCard>
    </>
  );
}

const flip = <T,>(list: T[], item: T, on: boolean) => (on ? [...list.filter((x) => x !== item), item] : list.filter((x) => x !== item));

/** One tool, open: what it shows and asks for, live, then what it may do and who may use it. */
function Tool({ mod, owner, back, onStep, onRemove, onSaved }: { mod: InstalledMod; owner: boolean; back?: () => void; onStep: (s: Step) => void; onRemove: () => void; onSaved: (m: InstalledMod) => void }) {
  const { package: pkg } = mod;
  const [output, setOutput] = useState<ModOutput | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [saveProblem, setSaveProblem] = useState<string | null>(null);
  const [published, setPublished] = useState(mod.published);
  const [allowed, setAllowed] = useState({ grants: mod.grants, agentIds: mod.agentIds });
  const latest = useRef(allowed);
  const saving = useRef(Promise.resolve());

  const run = async (event: string) => {
    setBusy(true);
    setProblem(null);
    try {
      const r = await api<ModOutput>("POST", `/api/mods/${encodeURIComponent(pkg.id)}/run`, { event, fields: event === "open" ? {} : fields });
      setOutput(r);
      setFields(Object.fromEntries(r.fields.map((f) => [f.id, f.value])));
    } catch (e) {
      // a failed action keeps the tool as it was, with what you typed
      const said = (e as Error).message;
      setProblem(said.startsWith("This mod couldn't") ? "That didn't work. The tool may be broken." : said);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => void run("open"), []); // eslint-disable-line react-hooks/exhaustive-deps -- once per tool: the page keys it by id and code

  // the switches save as they're flipped, one after another, so two quick ones both hold
  const allow = (next: typeof allowed) => {
    const before = latest.current;
    latest.current = next;
    setAllowed(next);
    setSaveProblem(null);
    saving.current = saving.current.then(async () => {
      try {
        onSaved(await api<InstalledMod>("POST", "/api/mods", { package: pkg, ...next }));
      } catch (e) {
        if (latest.current === next) {
          latest.current = before;
          setAllowed(before);
        }
        setSaveProblem((e as Error).message);
      }
    });
  };
  const publish = async () => {
    try {
      await api("POST", `/api/mods/${encodeURIComponent(pkg.id)}/publish`, {});
      setPublished(true);
      onSaved({ ...mod, published: true });
    } catch (e) {
      setSaveProblem((e as Error).message);
    }
  };

  const mi = { size: 16, strokeWidth: 1.8 };
  const [first, ...rest] = output?.actions ?? [];
  const beside = !!output && shortText(output.text) && !rest.length;
  return (
    <div className="com-tool">
      <div className="mb-3.5 flex items-center gap-2">
        {back && <RoundButton icon={<ChevronLeft size={20} aria-hidden />} label="Back to Community" onClick={back} />}
        <h2 className="min-w-0 flex-1 truncate text-[18px] font-[650] leading-7">{pkg.name}</h2>
        <Menu
          align="right"
          items={[
            { label: "See the code", icon: <Code {...mi} />, onSelect: () => onStep({ kind: "code", pkg, hash: mod.hash, back: null }) },
            { label: "Save as a file", icon: <Download {...mi} />, onSelect: () => saveBlob(new Blob([JSON.stringify(pkg, null, 2)], { type: "application/json" }), `${pkg.id}.bubble-mod.json`) },
            ...(owner
              ? [
                  { label: "Change it", icon: <Pencil {...mi} />, onSelect: () => onStep({ kind: "paste", text: JSON.stringify(pkg, null, 2), was: mod }) },
                  published ? { label: "Listed for your workspace", icon: <Share2 {...mi} />, checked: true, onSelect: () => {} } : { label: "List it for your workspace", icon: <Share2 {...mi} />, onSelect: () => void publish() },
                  "divider" as const,
                  { label: "Remove", icon: <Trash2 {...mi} />, danger: true, onSelect: onRemove },
                ]
              : []),
          ]}
          trigger={(open, toggle) => <RoundButton size={32} icon={<MoreHorizontal size={16} aria-hidden />} label={`More for ${pkg.name}`} aria-haspopup="menu" aria-expanded={open} onClick={toggle} />}
        />
      </div>
      {/* what the tool itself shows; it keeps its height while it works something out */}
      <section aria-label={pkg.name} aria-busy={busy}>
        {output && output.title && output.title !== pkg.name && <Label className="pb-[9px]" as="h3">{output.title}</Label>}
        {output && (output.fields.length > 0 || output.text || first) && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (first && !busy) void run(first.id);
            }}
          >
            <KitCard>
              {output.fields.map((f) => (
                <label key={f.id} className="kit-row com-field">
                  <span className="min-w-0 flex-1 text-[13.5px] text-muted">{f.label}</span>
                  <input value={fields[f.id] ?? ""} maxLength={4000} onChange={(e) => setFields({ ...fields, [f.id]: e.target.value })} />
                </label>
              ))}
              {output.text && !beside && <p className="whitespace-pre-wrap break-words px-4 py-3.5 text-[14px] leading-[21px]">{output.text}</p>}
              {(first || (output.text && beside)) && (
                <div className="com-end">
                  {beside && (
                    <p role="status" className="min-w-0 flex-1 break-words text-[17px] font-[650] leading-6">
                      {output.text}
                    </p>
                  )}
                  {[first, ...rest].filter(Boolean).map((a, i) => (
                    <PillButton key={a.id} type={i ? "button" : "submit"} main={!i} disabled={busy} onClick={i ? () => void run(a.id) : undefined}>
                      {a.label}
                    </PillButton>
                  ))}
                </div>
              )}
            </KitCard>
          </form>
        )}
        {problem && (
          <div className="flex items-center gap-3 pt-3">
            <Problem text={problem} className="flex-1" />
            {!output && <PillButton onClick={() => void run("open")}>Try again</PillButton>}
          </div>
        )}
      </section>
      <CanRows title="It can" asks={pkg.capabilities} grants={allowed.grants} onChange={owner ? (cap, on) => allow({ ...latest.current, grants: flip(latest.current.grants, cap, on) }) : undefined} />
      <WhoRows ids={allowed.agentIds} onChange={owner ? (id, on) => allow({ ...latest.current, agentIds: flip(latest.current.agentIds, id, on) }) : undefined} />
      <Problem text={saveProblem} className="pt-3" />
    </div>
  );
}

/** Before a tool is added (or changed): what it does, who made it, what it wants. Everything is off until you turn it on. */
function Look({ step, onStep, onDone, onCancel }: { step: Extract<Step, { kind: "look" }>; onStep: (s: Step) => void; onDone: (id: string) => void; onCancel: () => void }) {
  const { pkg, was } = step;
  // the same code asking for the same things keeps what you allowed; anything else is allowed from scratch
  const same = !!was && was.package.code === pkg.code && was.package.capabilities.join() === pkg.capabilities.join();
  const [grants, setGrants] = useState<ModCapability[]>(same ? was.grants : []);
  const [agentIds, setAgentIds] = useState<string[]>(same ? was.agentIds : []);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const by = madeBy(pkg);
  const add = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await api("POST", "/api/mods", { package: pkg, grants, agentIds });
      onDone(pkg.id);
    } catch (e) {
      setProblem((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <div className="com-one">
      {pkg.description && <p className="break-words text-[14px] leading-[21px] text-muted">{pkg.description}</p>}
      <div className="mt-3.5 flex items-center gap-2 text-[13px] text-muted">
        {!by.checked && <CircleAlert size={16} strokeWidth={1.8} className="shrink-0 text-st-needs" aria-hidden />}
        <span className="min-w-0 flex-1 break-words">{by.text}</span>
        <button type="button" onClick={() => onStep({ kind: "code", pkg, back: step })} className="com-link">
          See the code
        </button>
      </div>
      <CanRows title="It wants to" asks={pkg.capabilities} grants={grants} onChange={(cap, on) => setGrants(flip(grants, cap, on))} />
      <WhoRows ids={agentIds} onChange={(id, on) => setAgentIds(flip(agentIds, id, on))} />
      <Problem text={problem} className="pt-4" />
      <div className="flex justify-end gap-2 pt-6">
        <PillButton className="com-big" onClick={onCancel}>Cancel</PillButton>
        <PillButton className="com-big" main disabled={busy} onClick={() => void add()}>
          {was ? "Save" : "Add"}
        </PillButton>
      </div>
    </div>
  );
}

/** A box for a whole tool: pasted from someone, or the one you're changing. */
function Paste({ step, onStep, onCancel }: { step: Extract<Step, { kind: "paste" }>; onStep: (s: Step) => void; onCancel: () => void }) {
  const [text, setText] = useState(step.text);
  const [problem, setProblem] = useState<string | null>(null);
  const next = () => {
    const r = readPackage(text);
    if ("problem" in r) setProblem(r.problem);
    else if (step.was && r.pkg.id !== step.was.package.id) setProblem(`Keep its id as ${step.was.package.id}, or it would be added as another tool.`);
    else onStep({ kind: "look", pkg: r.pkg, was: step.was });
  };
  return (
    <div className="com-one flex flex-col">
      <textarea data-draft autoFocus aria-label="The tool" className="com-code min-h-0 flex-1" value={text} spellCheck={false} onChange={(e) => (setText(e.target.value), setProblem(null))} />
      <Problem text={problem} className="pt-3" />
      <div className="flex justify-end gap-2 pt-4">
        <PillButton className="com-big" onClick={onCancel}>Cancel</PillButton>
        <PillButton className="com-big" main onClick={next}>Next</PillButton>
      </div>
    </div>
  );
}

function CodePage({ step }: { step: Extract<Step, { kind: "code" }> }) {
  return (
    <div className="com-one flex flex-col">
      <pre tabIndex={0} aria-label="The code" className="com-code min-h-0 flex-1 overflow-auto">{step.pkg.code}</pre>
      <p className="break-all px-1 pt-3 text-[12.5px] leading-[17px] text-faint">
        Version {step.pkg.version}, by {step.pkg.publisher}
        {step.hash && <> · {step.hash}</>}
      </p>
    </div>
  );
}

/**
 * Community (2026-12-23 boards): small tools people made. A list on the left, the open one live on
 * the right; adding one shows who made it and what it wants before anything runs. A tool's code
 * runs in the hub's sandbox and reaches only the notes the person allowed.
 */
export function ModsView() {
  const popup = useInPopup();
  const owner = useStore((s) => s.me?.role === "owner");
  const [mods, setMods] = useState<InstalledMod[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [step, setStep] = useState<Step | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [removing, setRemoving] = useState<InstalledMod | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const load = () => {
    setLoadFailed(false);
    return api<InstalledMod[]>("GET", "/api/mods").then(setMods, () => setLoadFailed(true));
  };
  useEffect(() => void load(), []);

  const icons = useMemo(() => toolIcons((mods ?? []).map((m) => ({ id: m.package.id, name: m.package.name, description: m.package.description }))), [mods]);
  const desktop = !!popup;
  // desktops always have one open; phones start on the list
  const open = mods?.find((m) => m.package.id === openId) ?? (desktop ? mods?.[0] : undefined) ?? null;
  const empty = !!mods && !mods.length;
  // adding, reading code and an empty page are one narrow column (the boards' 480)
  const narrow = !!step || empty;
  const setSize = popup?.setSize;
  useEffect(() => {
    setSize?.(narrow ? "narrow" : null);
  }, [setSize, narrow]);

  const start = (s: Step) => (setProblem(null), setStep(s));
  const pick = async (f: File | undefined) => {
    if (!f) return;
    if (f.size > MAX_FILE) return setProblem("That file is too big to be a tool.");
    const r = readPackage(await f.text().catch(() => ""));
    if ("problem" in r) return setProblem(r.problem);
    start({ kind: "look", pkg: r.pkg, was: mods?.find((m) => m.package.id === r.pkg.id) ?? null });
  };
  const ways: [string, LucideIcon, () => void][] = [
    ["Add from a file", FileUp, () => file.current?.click()],
    ["Paste one", ClipboardPaste, () => start({ kind: "paste", text: "", was: null })],
    ["Try an example", Sparkles, () => start({ kind: "look", pkg: EXAMPLE, was: mods?.find((m) => m.package.id === EXAMPLE.id) ?? null })],
  ];
  const remove = async (m: InstalledMod) => {
    setRemoving(null);
    try {
      await api("DELETE", `/api/mods/${encodeURIComponent(m.package.id)}`, {});
      setOpenId(null);
      await load();
    } catch (e) {
      setProblem((e as Error).message);
    }
  };

  const title = !step ? "Community" : step.kind === "paste" ? (step.was ? `Change ${step.was.package.name}` : "Paste one") : step.pkg.name;
  const leaveStep = () => setStep(step?.kind === "code" ? step.back : null);
  const phoneBack = !desktop && !step && <RoundButton icon={<ChevronLeft size={20} aria-hidden />} label="Back" onClick={() => goBack({ view: "you" })} />;
  const stepBack = step && <RoundButton size={32} icon={<ChevronLeft size={18} aria-hidden />} label="Back" onClick={leaveStep} />;
  const onPhoneTool = !desktop && !!open && !step;

  let body: ReactNode;
  if (step?.kind === "look")
    body = <Look key={step.pkg.id + step.pkg.version} step={step} onStep={start} onCancel={() => setStep(null)} onDone={(id) => (setStep(null), setOpenId(id), void load())} />;
  else if (step?.kind === "paste") body = <Paste step={step} onStep={start} onCancel={() => setStep(null)} />;
  else if (step?.kind === "code") body = <CodePage step={step} />;
  else if (!mods)
    body = loadFailed ? (
      <div role="alert" className="flex items-center gap-3 px-5 text-[14px] text-muted">
        Couldn't load Community.
        <PillButton onClick={() => void load()}>Try again</PillButton>
      </div>
    ) : (
      <p role="status" className="sr-only">Loading</p>
    );
  else if (empty)
    body = (
      <div className="com-empty">
        <p className="mb-5 text-center text-[17px] font-[650] leading-6">Small tools people made</p>
        {owner ? (
          <KitCard>
            {ways.map(([label, Icon, go]) => (
              <KitRow key={label} icon={<Icon {...line} />} label={label} onClick={go} />
            ))}
          </KitCard>
        ) : (
          <p className="text-center text-[14px] text-muted">Your workspace has none yet.</p>
        )}
        <Problem text={problem} className="pt-4 text-center" />
      </div>
    );
  else {
    const list = (
      <nav aria-label="Tools" className="com-list">
        {mods.map((m) => {
          const Icon = ICONS[icons.get(m.package.id) ?? "puzzle"];
          return (
            <button key={m.package.id} type="button" aria-current={desktop && open?.package.id === m.package.id ? "true" : undefined} onClick={() => setOpenId(m.package.id)}>
              <Icon {...line} className="shrink-0 text-muted" />
              <span className="min-w-0">
                <span className="block truncate text-[14.5px] font-semibold leading-5">{m.package.name}</span>
                {m.package.description && <span className="block truncate text-[12.5px] leading-[17px] text-faint">{m.package.description}</span>}
              </span>
            </button>
          );
        })}
      </nav>
    );
    const tool = open && <Tool key={`${open.package.id} ${open.hash}`} mod={open} owner={owner} back={desktop ? undefined : () => setOpenId(null)} onStep={start} onRemove={() => setRemoving(open)} onSaved={(m) => setMods((all) => all?.map((x) => (x.package.id === m.package.id ? m : x)) ?? all)} />;
    body = desktop ? (
      <div className="flex min-h-0 flex-1">
        {list}
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
          <Problem text={problem} className="pb-3" />
          {tool}
        </div>
      </div>
    ) : (
      <div className="min-h-0 flex-1 overflow-y-auto">
        <Problem text={problem} className="px-4 pb-3" />
        {tool || list}
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {!onPhoneTool && (
        <PopTop title={title} back={stepBack || phoneBack || undefined}>
          {!step && owner && !empty && mods && (
            <Menu
              align="right"
              items={ways.map(([label, Icon, go]) => ({ label, icon: <Icon size={16} strokeWidth={1.8} />, onSelect: go }))}
              trigger={(isOpen, toggle) => (
                <PillButton icon={<Plus size={15} strokeWidth={2} aria-hidden />} aria-haspopup="menu" aria-expanded={isOpen} onClick={toggle}>
                  Add
                </PillButton>
              )}
            />
          )}
        </PopTop>
      )}
      {onPhoneTool && <div className="shrink-0 pt-[max(0.5rem,env(safe-area-inset-top))]" />}
      <input
        ref={file}
        type="file"
        accept=".json,application/json"
        className="hidden"
        aria-label="Pick a tool's file"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          void pick(f);
        }}
      />
      {body}
      {removing && <RemoveConfirm name={removing.package.name} body="Agents can't use it any more. What it saved comes back if you add it again." onCancel={() => setRemoving(null)} onRemove={() => void remove(removing)} />}
    </div>
  );
}
