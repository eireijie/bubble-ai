import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { Check, ChevronDown, ChevronRight, ChevronUp, ChevronsUpDown, Gauge, RotateCcw, Search, Sparkles, Zap } from "lucide-react";
import { harnessLabel, modelNames, type Agent, type ModelOption } from "@bubble-ai/core";
import { meantModel, modelSections, type AgentModels } from "../models.ts";
import { fastWords, fromOutside, heldBy, modelList, modelValue, modelWord, modelWords, offered } from "../agentPages.ts";
import { useDevices } from "../devices.ts";
import { toBody } from "../overlays.ts";
import { useStore } from "../store.ts";
import { useAgentModels, useAgentSave, type AgentPatch } from "../views/agentHooks.ts";
import { EffortSlider, effortName } from "./EffortSlider.tsx";
import { KitCard, KitRow, Switch } from "./kit.tsx";
import { useNarrow } from "./SetupShell.tsx";
import { cx } from "./ui.tsx";
import "./ModelMenu.css";

/**
 * What an agent thinks with. In its chat the message box has the model's name, which opens a small card
 * the way ChatGPT shows it (board "Slider card", 2026-12-26): fast mode, the effort and model by name,
 * back to automatic, and a slider with a dot for each effort level; the model's name in it opens the list.
 * On the profile's Setup tab it's plain rows, like the rest of it (board "Model page, no bar", 2026-12-28):
 * Model opens the same list, Effort a menu of its levels. All of it is what the app reports where the
 * agent runs.
 */

/** Past this many models the whole list gets a box to search them. */
export const SEARCH_FROM = 25;
/** A list this short shows whole. A longer one opens on the newest, the rest behind "All 38 models". */
const FEW = 8;

/** An agent with its changes already in it, what its app offers, and how to save. */
export interface Thinking {
  agent: Agent;
  info: AgentModels | null | undefined;
  /** the hub has answered */
  loaded: boolean;
  save: (patch: AgentPatch) => Promise<boolean>;
}

/** The level while the slider moves: it shows at once and is saved when the slider rests (or the card goes). */
function useEffortDrag(save: Thinking["save"]) {
  const [ahead, setAhead] = useState<string | null>(null);
  const waiting = useRef<{ level: string; timer: ReturnType<typeof setTimeout> } | null>(null);
  const latest = useRef(save);
  latest.current = save;
  const flush = () => {
    const w = waiting.current;
    if (!w) return;
    clearTimeout(w.timer);
    waiting.current = null;
    void latest.current({ settings: { effort: w.level } }).finally(() => waiting.current || setAhead(null));
  };
  const leave = useRef(flush);
  leave.current = flush;
  useEffect(() => () => leave.current(), []);
  const drag = (level: string) => {
    if (waiting.current) clearTimeout(waiting.current.timer);
    waiting.current = { level, timer: setTimeout(flush, 350) };
    setAhead(level);
  };
  /** forget a move that isn't saved yet: something else decides now */
  const drop = () => {
    if (waiting.current) clearTimeout(waiting.current.timer);
    waiting.current = null;
    setAhead(null);
  };
  return { ahead, drag, drop };
}

/** The card over the message box. `onList`: the model's name opens the list. */
export function ModelCard({ agent, info, loaded, save, onList }: Thinking & { onList: () => void }) {
  const phone = useNarrow("(max-width: 767px)");
  const { ahead, drag, drop } = useEffortDrag(save);
  const { model: running, efforts, effort: usual } = offered(info, agent.model);
  const mine = ahead ?? agent.settings.effort;
  const level = mine && efforts.includes(mine) ? mine : usual;
  const name = agent.model || loaded ? modelValue(agent, info) : "";
  const fast = !!agent.settings.fast;
  const auto = !agent.model && !mine && !fast;
  const effort = efforts.length ? (level ? effortName(level) : "Automatic") : null;
  const quick = running?.fast ? fastWords(running.fast) : null;
  return (
    <div className="mp-card">
      <div className="mp-head">
        {quick ? (
          <button type="button" className={cx("mp-side", fast && "is-on")} aria-pressed={fast} aria-label="Fast mode" title={`Fast mode: ${quick.charAt(0).toLowerCase()}${quick.slice(1)}`} onClick={() => void save({ settings: { fast: !fast } })}>
            <Zap size={phone ? 19 : 16} strokeWidth={1.8} fill={fast ? "currentColor" : "none"} aria-hidden />
          </button>
        ) : (
          <span className="mp-side" aria-hidden />
        )}
        <button type="button" className="mp-name" aria-label={`Model, ${name || "loading"}`} onClick={onList}>
          <span className="mp-effort">{effort ?? name}</span>
          <span className="mp-model">
            <span className="truncate">{effort ? name : "Change model"}</span>
            <ChevronRight size={13} strokeWidth={2} aria-hidden />
          </span>
        </button>
        <button
          type="button"
          className="mp-side"
          disabled={auto}
          aria-label="Back to automatic"
          title="Back to automatic"
          onClick={() => {
            drop();
            void save({ model: null, settings: { effort: null, fast: false } });
          }}
        >
          <RotateCcw size={phone ? 18 : 15} strokeWidth={1.9} aria-hidden />
        </button>
      </div>
      {efforts.length > 1 && <EffortSlider levels={efforts} value={level} onChange={drag} label="Effort" tone="card" size={phone ? "touch" : "card"} />}
    </div>
  );
}

/** Which models there are, the one in use, and picking another. */
function useModels({ agent, info, loaded, save }: Thinking) {
  const models = modelList(info);
  const current = agent.model ? meantModel(agent.harness, models, agent.model) : null;
  const usual = info?.catalog?.defaultModel;
  const sections = modelSections(models);
  const names = modelNames(models);
  // an effort the new model doesn't offer goes back to the default with it
  const mine = agent.settings.effort;
  const pick = (id: string | null) => save({ model: id, ...(mine && !offered(info, id).efforts.includes(mine) ? { settings: { effort: null } } : {}) });
  return {
    models,
    sections,
    current,
    /** picked before, but not in the list (typed in, or the app moved on): it still shows as itself */
    other: !!current && !models.some((m) => m.id === current),
    otherWords: loaded && models.length ? "Not in its list" : undefined,
    /** what "Automatic" comes to */
    usual: usual ? `${modelWord(info, usual)} for now` : `${harnessLabel(agent.harness)} picks`,
    word: (id: string) => names.get(id) ?? modelWord(info, id),
    about: (m: ModelOption) => modelWords(agent.harness, m) || undefined,
    pick,
    choose: (id: string | null) => {
      if (id !== current && id !== agent.model) void pick(id);
    },
  };
}

const matches = (needle: string, word: string, id: string) => `${word} ${id}`.toLowerCase().includes(needle);

/** A model by its exact name, for one the app takes but doesn't list. */
function TypeName({ agent, pick, onDone }: { agent: Agent; pick: (id: string | null) => Promise<boolean>; onDone: () => void }) {
  const [typed, setTyped] = useState(agent.model ?? "");
  const [failed, setFailed] = useState(false);
  return (
    <form
      className="mm-type"
      onSubmit={(e) => {
        e.preventDefault();
        setFailed(false);
        void pick(typed.trim() || null).then((ok) => (ok ? onDone() : setFailed(true)));
      }}
    >
      <label>
        Its exact name
        <input value={typed} onChange={(e) => setTyped(e.target.value)} aria-label="The model's exact name" placeholder={agent.harness === "codex" ? "gpt-6.1-sol" : "claude-opus-5-5"} autoCapitalize="off" autoCorrect="off" spellCheck={false} autoFocus />
      </label>
      {failed && (
        <p role="alert" className="text-bad">
          Couldn't save it.
        </p>
      )}
      <span className="flex justify-end gap-2">
        <button type="button" className="kit-pill" onClick={onDone}>
          Cancel
        </button>
        <button type="submit" className="kit-pill is-main">
          Save
        </button>
      </span>
    </form>
  );
}

function SearchBox({ value, onChange }: { value: string; onChange: (q: string) => void }) {
  return (
    <label className="mm-search">
      <Search size={15} strokeWidth={1.8} aria-hidden />
      <input type="search" value={value} onChange={(e) => onChange(e.target.value)} placeholder="Search models" aria-label="Search models" />
    </label>
  );
}

/** Arrows, Home, End and typing a name move through a menu; it opens on the one in use. */
function useMenuKeys(list: RefObject<HTMLDivElement | null>, { searching = false, onEnter }: { searching?: boolean; /** Enter in the search box */ onEnter?: () => boolean } = {}) {
  const jump = useRef({ words: "", when: 0 });
  const items = () => Array.from(list.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? []);
  const box = () => list.current?.parentElement?.querySelector<HTMLElement>("input");
  useEffect(() => {
    const on = list.current?.querySelector<HTMLElement>('[aria-checked="true"]');
    (on ?? items()[0])?.focus({ preventScroll: true });
    if (on && list.current) list.current.scrollTop = Math.max(0, on.offsetTop - list.current.clientHeight / 2);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (e: KeyboardEvent) => {
    const all = items();
    const i = all.indexOf(document.activeElement as HTMLElement);
    const to = (n: number) => all[(n + all.length) % all.length]?.focus();
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      return void to(i < 0 ? (e.key === "ArrowDown" ? 0 : -1) : i + (e.key === "ArrowDown" ? 1 : -1));
    }
    if ((e.target as HTMLElement).tagName === "INPUT") {
      if (e.key === "Enter" && onEnter?.()) e.preventDefault();
      return;
    }
    if (e.key === "Home" || e.key === "End") return (e.preventDefault(), void to(e.key === "Home" ? 0 : -1));
    if (e.key.length === 1 && e.key !== " " && !e.metaKey && !e.ctrlKey && !e.altKey) {
      if (searching) return void box()?.focus();
      // type to jump: the next row whose name starts with what was typed just now
      const now = Date.now();
      const words = (now - jump.current.when < 700 ? jump.current.words : "") + e.key.toLowerCase();
      jump.current = { words, when: now };
      const from = words.length > 1 ? Math.max(0, i) : i + 1;
      const hit = [...all.slice(from), ...all.slice(0, from)].find((x) => x.textContent?.trim().toLowerCase().startsWith(words));
      if (hit) (e.preventDefault(), hit.focus());
    }
  };
}

/** One to pick in a menu, with a check on the one in use. */
function Item({ name, sub, title, on, onPick }: { name: string; sub?: string; title?: string; on: boolean; onPick: () => void }) {
  return (
    <button type="button" role="menuitemradio" aria-checked={on} tabIndex={-1} className="mm-item" title={title} onClick={onPick}>
      <span className="min-w-0 flex-1">
        <span className="block truncate">{name}</span>
        {sub && <span className="mm-sub">{sub}</span>}
      </span>
      {on && <Check size={15} strokeWidth={2} className="shrink-0" aria-hidden />}
    </button>
  );
}

/** The models: Automatic, then the newest under whose they are. "All 38 models" shows the rest, with a box to search a long list. */
export function ModelList({ thinking, onDone, onType }: { thinking: Thinking; onDone: () => void; /** wants to type a name */ onType: () => void }) {
  const m = useModels(thinking);
  const [all, setAll] = useState(m.models.length <= FEW);
  const [q, setQ] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const searching = all && m.models.length > SEARCH_FROM;
  const needle = searching ? q.trim().toLowerCase() : "";
  const shown = m.sections
    .map((s) => ({ name: s.name, models: s.models.filter((x) => (all ? !needle || matches(needle, m.word(x.id), x.id) : s.newest.includes(x) || x.id === m.current)) }))
    .filter((s) => s.models.length);
  const choose = (id: string | null) => {
    m.choose(id);
    onDone();
  };
  const keys = useMenuKeys(list, { searching, onEnter: () => !!needle && !!shown[0] && (choose(shown[0].models[0]!.id), true) });
  return (
    <div className="mm-pop" onKeyDown={keys}>
      {searching && <SearchBox value={q} onChange={setQ} />}
      <div ref={list} role="menu" aria-label="Model" className="mm-list">
        {!needle && <Item name="Automatic" sub={m.usual} on={!thinking.agent.model} onPick={() => choose(null)} />}
        {m.other && !needle && <Item name={m.word(thinking.agent.model!)} sub={m.otherWords} on onPick={() => choose(thinking.agent.model)} />}
        {shown.map((s) => (
          <div key={s.name ?? ""} role="group" aria-label={s.name ?? undefined}>
            {s.name && (
              <p className="mm-title" aria-hidden>
                {s.name}
              </p>
            )}
            {s.models.map((x) => (
              <Item key={x.id} name={m.word(x.id)} title={m.about(x)} on={m.current === x.id} onPick={() => choose(x.id)} />
            ))}
          </div>
        ))}
        {needle && !shown.length && <p className="mm-none">No model by that name</p>}
        <div className="mm-rule" role="separator" />
        {m.models.length > FEW && (
          <button type="button" role="menuitem" aria-expanded={all} tabIndex={-1} className="mm-item is-more" onClick={() => (setAll(!all), setQ(""))}>
            <span className="flex-1">{all ? "Fewer models" : `All ${m.models.length} models`}</span>
            {all ? <ChevronUp size={14} strokeWidth={1.9} aria-hidden /> : <ChevronDown size={14} strokeWidth={1.9} aria-hidden />}
          </button>
        )}
        {all && (
          <button type="button" role="menuitem" tabIndex={-1} className="mm-item is-more" onClick={onType}>
            <span className="flex-1">Type a model's name</span>
          </button>
        )}
      </div>
    </div>
  );
}

/** The effort levels, for the profile's Effort row. */
export function EffortList({ thinking: { agent, info, save }, onDone }: { thinking: Thinking; onDone: () => void }) {
  const list = useRef<HTMLDivElement>(null);
  const { efforts, effort: usual } = offered(info, agent.model);
  const mine = agent.settings.effort && efforts.includes(agent.settings.effort) ? agent.settings.effort : null;
  const choose = (level: string | null) => {
    if (level !== (agent.settings.effort ?? null)) void save({ settings: { effort: level } });
    onDone();
  };
  return (
    <div className="mm-pop" onKeyDown={useMenuKeys(list)}>
      <div ref={list} role="menu" aria-label="Effort" className="mm-list">
        <Item name="Automatic" sub={usual ? `${effortName(usual)} for now` : undefined} on={!mine} onPick={() => choose(null)} />
        {efforts.map((level) => (
          <Item key={level} name={effortName(level)} on={mine === level} onPick={() => choose(level)} />
        ))}
      </div>
    </div>
  );
}

/** A row of the profile that opens a menu: two small arrows say so. */
function Opens({ at, icon, label, value, open, onOpen }: { at: RefObject<HTMLButtonElement | null>; icon: ReactNode; label: string; value: string; open: boolean; onOpen: () => void }) {
  return (
    <button ref={at} type="button" aria-haspopup="menu" aria-expanded={open} className="kit-row is-press" onClick={onOpen}>
      <span className="kit-row-icon">{icon}</span>
      <span className="min-w-0 flex-1 text-[14px] leading-5 max-md:text-[16px] max-md:leading-6">{label}</span>
      <span className="max-w-[65%] truncate text-[13.5px] text-muted">{value}</span>
      <ChevronsUpDown size={14} strokeWidth={2} className="shrink-0 text-faint" aria-hidden />
    </button>
  );
}

/** The top of the profile's Setup tab: which model, how hard it thinks, and fast mode where the model has it. `children`: more rows in the card. */
export function ModelRows({ children, ...thinking }: Thinking & { children?: ReactNode }) {
  const { agent, info, loaded, save } = thinking;
  const [open, setOpen] = useState<"list" | "effort" | null>(null);
  const model = useRef<HTMLButtonElement>(null);
  const effort = useRef<HTMLButtonElement>(null);
  const { model: running, efforts, effort: usual } = offered(info, agent.model);
  const mine = agent.settings.effort && efforts.includes(agent.settings.effort) ? agent.settings.effort : null;
  // what the app picks by itself, when it says so
  const auto = (word: string | null) => (word && word !== "Automatic" ? `Automatic · ${word}` : "Automatic");
  const at = open === "effort" ? effort : model;
  const icon = { size: 18, strokeWidth: 1.8, "aria-hidden": true } as const;
  return (
    <>
      <KitCard>
        <Opens at={model} icon={<Sparkles {...icon} />} label="Model" value={agent.model ? modelValue(agent, info) : loaded ? auto(modelValue(agent, info)) : ""} open={open === "list"} onOpen={() => setOpen("list")} />
        {efforts.length > 1 && <Opens at={effort} icon={<Gauge {...icon} />} label="Effort" value={mine ? effortName(mine) : auto(usual && effortName(usual))} open={open === "effort"} onOpen={() => setOpen("effort")} />}
        {running?.fast && <KitRow icon={<Zap {...icon} />} label="Fast mode" sub={fastWords(running.fast)} end={<Switch label="Fast mode" on={!!agent.settings.fast} onChange={(on) => void save({ settings: { fast: on } })} />} />}
        {children}
      </KitCard>
      {open && (
        <ModelPop
          key={open}
          anchor={at}
          start={open}
          thinking={thinking}
          onClose={() => {
            setOpen(null);
            at.current?.focus({ preventScroll: true });
          }}
        />
      )}
    </>
  );
}

type PopView = "card" | "list" | "type" | "effort";

/**
 * What opens from the model's name. Over the message box (`start` "card") it grows upwards, and the list
 * comes in the card's place and goes back to it. From a row of the profile it's that row's menu, under it
 * (over it when there's no room below), and a pick closes it.
 */
function ModelPop({ anchor, start = "card", thinking, onClose }: { anchor: RefObject<HTMLButtonElement | null>; start?: PopView; thinking: Thinking; onClose: () => void }) {
  const [view, setView] = useState<PopView>(start);
  const panel = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<CSSProperties | null>(null);
  const row = start !== "card";
  const back = () => (row ? onClose() : setView("card"));
  useLayoutEffect(() => {
    const place = () => {
      const r = anchor.current?.getBoundingClientRect();
      if (!r) return;
      const phone = window.innerWidth < 768;
      const width = Math.min(start === "effort" ? (phone ? 230 : 190) : phone ? 310 : row ? 262 : 268, window.innerWidth - 24);
      const right = r.right - (row ? 8 : 0);
      const left = Math.max(12, Math.min(right - width, window.innerWidth - width - 12));
      const under = window.innerHeight - r.bottom - 8;
      const over = r.top - 8 - 44;
      if (row && (under >= 420 || under >= over)) return setAt({ width, left, top: r.bottom - 4, maxHeight: Math.max(160, Math.min(500, under)) });
      setAt({ width, left, bottom: window.innerHeight - r.top + (row ? -4 : 8), maxHeight: Math.max(160, Math.min(row ? 500 : 440, over)) });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [anchor, start, row]);
  // the slider is ready for the arrow keys; back from the list, too
  const placed = !!at;
  useLayoutEffect(() => {
    if (placed && view === "card") (panel.current?.querySelector<HTMLElement>('[role="slider"]') ?? panel.current?.querySelector<HTMLElement>(".mp-name"))?.focus({ preventScroll: true });
  }, [placed, view]);
  const key = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      return view === "card" ? onClose() : back();
    }
    if (e.key !== "Tab" || view === "list" || view === "effort") return void (e.key === "Tab" && e.preventDefault());
    // Tab goes round inside it
    const stops = Array.from(panel.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input, [role="slider"]') ?? []);
    const i = stops.indexOf(document.activeElement as HTMLElement);
    e.preventDefault();
    stops[(i + (e.shiftKey ? -1 : 1) + stops.length) % stops.length]?.focus();
  };
  return toBody(
    <>
      <div className="mm-back" onClick={onClose} aria-hidden />
      <div ref={panel} role="dialog" aria-modal="true" aria-label={start === "effort" ? "Effort" : row ? "Model" : "Model and effort"} className="mm pop-glass" style={at ?? { visibility: "hidden", bottom: 0, left: 0 }} onKeyDown={key}>
        {view === "card" ? (
          <ModelCard {...thinking} onList={() => setView("list")} />
        ) : view === "effort" ? (
          placed && <EffortList thinking={thinking} onDone={back} />
        ) : view === "list" ? (
          placed && <ModelList thinking={thinking} onDone={back} onType={() => setView("type")} />
        ) : (
          <TypeName agent={thinking.agent} pick={(id) => thinking.save({ model: id })} onDone={back} />
        )}
      </div>
    </>,
  );
}

/**
 * The model and effort in the message box of an agent's own chat: "Opus 5.6 High". Only for people who
 * can change it, and only when it's changed here (Grok and other outside agents set theirs themselves).
 */
export function ModelChip({ agent: saved }: { agent: Agent }) {
  const guest = useStore((s) => s.me?.role === "guest");
  const device = useDevices(60_000)?.find((d) => d.id === saved.nodeId);
  if (guest || fromOutside(saved.harness) || heldBy(saved, device)) return null;
  return <Chip key={saved.id} agent={saved} device={device} />;
}

function Chip({ agent: saved, device }: { agent: Agent; device: Parameters<typeof useAgentModels>[1] }) {
  const { info, loaded } = useAgentModels(saved, device);
  const { now: agent, save, error } = useAgentSave(saved);
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  // nothing until there's a name to say, so it doesn't change under you
  if (!agent.model && !loaded) return null;
  const name = modelValue(agent, info);
  const { efforts, effort: usual } = offered(info, agent.model);
  const level = agent.settings.effort && efforts.includes(agent.settings.effort) ? agent.settings.effort : usual;
  const close = () => {
    setOpen(false);
    button.current?.focus({ preventScroll: true });
  };
  return (
    <>
      <button ref={button} type="button" className={cx("mp-chip", open && "is-open")} aria-haspopup="dialog" aria-expanded={open} aria-label={`Model, ${name}${level ? `, ${effortName(level)} effort` : ""}`} title={error ?? "Model and effort"} onClick={() => setOpen(true)}>
        {agent.settings.fast && <Zap size={13} strokeWidth={2} fill="currentColor" className="shrink-0 text-(--mp-word)" aria-hidden />}
        <span className="min-w-0 truncate">{name}</span>
        {level && <span className="mp-chip-effort">{effortName(level)}</span>}
      </button>
      {open && <ModelPop anchor={button} thinking={{ agent, info, loaded, save }} onClose={close} />}
    </>
  );
}
