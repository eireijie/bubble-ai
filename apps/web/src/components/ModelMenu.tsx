import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type RefObject } from "react";
import { Check, ChevronDown, ChevronRight, ChevronUp, RotateCcw, Search, Zap } from "lucide-react";
import { harnessLabel, type Agent, type ModelOption } from "@bubble-ai/core";
import { meantModel, modelGroups, type AgentModels } from "../models.ts";
import { fastWords, fromOutside, heldBy, modelList, modelValue, modelWord, modelWords, offered } from "../agentPages.ts";
import { useDevices } from "../devices.ts";
import { toBody } from "../overlays.ts";
import { useStore } from "../store.ts";
import { useAgentModels, useAgentSave, type AgentPatch } from "../views/agentHooks.ts";
import { EffortSlider, effortName } from "./EffortSlider.tsx";
import { useNarrow } from "./SetupShell.tsx";
import { cx } from "./ui.tsx";
import "./ModelMenu.css";

/**
 * What an agent thinks with, the way ChatGPT shows it (board "Slider card", 2026-12-26): one small
 * card with fast mode, the effort and model by name, back to automatic, and a slider with a dot for
 * each effort level. In the agent's chat the message box has the model's name, which opens the card
 * over it; the model's name in the card opens the list. The same card is on the profile's Model tab,
 * with the list under it. All of it is what the app reports where the agent runs.
 */

/** Past this many models the list gets a box to search them. */
export const SEARCH_FROM = 25;
/** The Model tab shows this many at once; more wait behind "More models". */
const AT_ONCE = 7;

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

/** The card. `onList`: the model's name opens the list; without it the name is only said. */
export function ModelCard({ agent, info, loaded, save, floating = false, onList }: Thinking & { /** over the message box, not in a page */ floating?: boolean; onList?: () => void }) {
  const phone = useNarrow("(max-width: 767px)");
  const { ahead, drag, drop } = useEffortDrag(save);
  const { model: running, efforts, effort: usual } = offered(info, agent.model);
  const mine = ahead ?? agent.settings.effort;
  const level = mine && efforts.includes(mine) ? mine : usual;
  const name = agent.model || loaded ? modelValue(agent, info) : "";
  const fast = !!agent.settings.fast;
  const auto = !agent.model && !mine && !fast;
  const effort = efforts.length ? (level ? effortName(level) : "Automatic") : null;
  const words = (
    <>
      <span className="mp-effort">{effort ?? name}</span>
      {(effort || onList) && (
        <span className="mp-model">
          <span className="truncate">{effort ? name : "Change model"}</span>
          {onList && <ChevronRight size={13} strokeWidth={2} aria-hidden />}
        </span>
      )}
    </>
  );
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
        {onList ? (
          <button type="button" className="mp-name" aria-label={`Model, ${name || "loading"}`} onClick={onList}>
            {words}
          </button>
        ) : (
          <div className="mp-name">{words}</div>
        )}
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
      {efforts.length > 1 && <EffortSlider levels={efforts} value={level} onChange={drag} label="Effort" tone="card" size={phone ? "touch" : floating ? "card" : "tab"} />}
    </div>
  );
}

/** Which models there are, the one in use, and picking another. */
function useModels({ agent, info, loaded, save }: Thinking) {
  const models = modelList(info);
  const current = agent.model ? meantModel(agent.harness, models, agent.model) : null;
  const usual = info?.catalog?.defaultModel;
  const groups = modelGroups(models);
  // an effort the new model doesn't offer goes back to the default with it
  const mine = agent.settings.effort;
  const pick = (id: string | null) => save({ model: id, ...(mine && !offered(info, id).efforts.includes(mine) ? { settings: { effort: null } } : {}) });
  return {
    models: groups.flatMap((g) => g.models),
    /** the newest of each line */
    leads: groups.filter((g) => g.lead).map((g) => g.models[0]!),
    current,
    /** picked before, but not in the list (typed in, or the app moved on): it still shows as itself */
    other: !!current && !models.some((m) => m.id === current),
    otherWords: loaded && models.length ? "Not in its list" : undefined,
    /** what "Automatic" comes to */
    usual: usual ? `${modelWord(info, usual)} for now` : `${harnessLabel(agent.harness)} picks`,
    word: (id: string) => modelWord(info, id),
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

/** The models on the profile's Model tab: Automatic and the newest of each line, the rest behind "More models". */
export function ModelList(thinking: Thinking) {
  const m = useModels(thinking);
  const [all, setAll] = useState(false);
  const [typing, setTyping] = useState(false);
  const [q, setQ] = useState("");
  const few = m.models.length <= AT_ONCE;
  const needle = all ? q.trim().toLowerCase() : "";
  const short = few ? m.models : m.models.filter((x) => m.leads.slice(0, AT_ONCE - 1).includes(x) || x.id === m.current);
  const shown = all || few ? m.models.filter((x) => !needle || matches(needle, m.word(x.id), x.id)) : short;
  const row = (id: string | null, name: string, on: boolean, o: { sub?: string; title?: string } = {}) => (
    <button key={id ?? "auto"} type="button" role="radio" aria-checked={on} className="mm-item" title={o.title} onClick={() => m.choose(id)}>
      <span className="min-w-0 flex-1">
        <span className="block truncate">{name}</span>
        {o.sub && <span className="mm-sub">{o.sub}</span>}
      </span>
      {on && <Check size={16} strokeWidth={2} className="shrink-0" aria-hidden />}
    </button>
  );
  if (typing)
    return (
      <div className="mm-inline kit-card">
        <TypeName agent={thinking.agent} pick={m.pick} onDone={() => setTyping(false)} />
      </div>
    );
  return (
    <div className="mm-inline kit-card">
      {all && m.models.length > SEARCH_FROM && <SearchBox value={q} onChange={setQ} />}
      <div role="radiogroup" aria-label="Model">
        {!needle && row(null, "Automatic", !thinking.agent.model, { sub: thinking.agent.model ? undefined : m.usual })}
        {m.other && !needle && row(thinking.agent.model, m.word(thinking.agent.model!), true, { sub: m.otherWords })}
        {shown.map((x) => row(x.id, m.word(x.id), m.current === x.id, { title: m.about(x) }))}
        {needle && !shown.length && <p className="mm-none">No model by that name</p>}
      </div>
      {!few && (
        <button type="button" className="mm-item is-more" aria-expanded={all} onClick={() => (setAll(!all), setQ(""))}>
          <span className="flex-1">{all ? "Fewer models" : "More models"}</span>
          {all ? <ChevronUp size={15} strokeWidth={1.9} aria-hidden /> : <ChevronDown size={15} strokeWidth={1.9} aria-hidden />}
        </button>
      )}
      {(all || few) && (
        <button type="button" className="mm-item is-more" onClick={() => setTyping(true)}>
          <span className="flex-1">Type a model's name</span>
        </button>
      )}
    </div>
  );
}

/** Every model, in the card's place over the message box. */
function PopList({ thinking, onBack, onType }: { thinking: Thinking; onBack: () => void; onType: () => void }) {
  const m = useModels(thinking);
  const [q, setQ] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const jump = useRef({ words: "", when: 0 });
  const searching = m.models.length > SEARCH_FROM;
  const needle = q.trim().toLowerCase();
  const shown = m.models.filter((x) => !needle || matches(needle, m.word(x.id), x.id));
  const items = () => Array.from(list.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? []);
  // it opens on the one in use (or the search box), ready for the arrows
  useLayoutEffect(() => {
    const on = list.current?.querySelector<HTMLElement>('[aria-checked="true"]');
    const box = searching ? list.current?.parentElement?.querySelector<HTMLElement>("input") : null;
    (box ?? on ?? items()[0])?.focus({ preventScroll: true });
    if (on && list.current) list.current.scrollTop = Math.max(0, on.offsetTop - list.current.clientHeight / 2);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const choose = (id: string | null) => {
    m.choose(id);
    onBack();
  };
  const key = (e: KeyboardEvent) => {
    const all = items();
    const i = all.indexOf(document.activeElement as HTMLElement);
    const to = (n: number) => all[(n + all.length) % all.length]?.focus();
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      return void to(i < 0 ? (e.key === "ArrowDown" ? 0 : -1) : i + (e.key === "ArrowDown" ? 1 : -1));
    }
    if ((e.target as HTMLElement).tagName === "INPUT") {
      // Enter in the search box takes the first one found
      if (e.key === "Enter" && needle && shown[0]) (e.preventDefault(), choose(shown[0].id));
      return;
    }
    if (e.key === "Home" || e.key === "End") return (e.preventDefault(), void to(e.key === "Home" ? 0 : -1));
    if (e.key.length === 1 && e.key !== " " && !e.metaKey && !e.ctrlKey && !e.altKey) {
      if (searching) return void list.current?.parentElement?.querySelector("input")?.focus();
      // type to jump: the next row whose name starts with what was typed just now
      const now = Date.now();
      const words = (now - jump.current.when < 700 ? jump.current.words : "") + e.key.toLowerCase();
      jump.current = { words, when: now };
      const from = words.length > 1 ? Math.max(0, i) : i + 1;
      const hit = [...all.slice(from), ...all.slice(0, from)].find((x) => x.textContent?.trim().toLowerCase().startsWith(words));
      if (hit) (e.preventDefault(), hit.focus());
    }
  };
  const row = (id: string | null, name: string, on: boolean, o: { sub?: string; title?: string } = {}) => (
    <button key={id ?? "auto"} type="button" role="menuitemradio" aria-checked={on} tabIndex={-1} className="mm-item" title={o.title} onClick={() => choose(id)}>
      <span className="min-w-0 flex-1">
        <span className="block truncate">{name}</span>
        {o.sub && <span className="mm-sub">{o.sub}</span>}
      </span>
      {on && <Check size={15} strokeWidth={2} className="shrink-0" aria-hidden />}
    </button>
  );
  return (
    <div className="mm-pop" onKeyDown={key}>
      <p className="mm-title">Select model</p>
      {searching && <SearchBox value={q} onChange={setQ} />}
      <div ref={list} role="menu" aria-label="Model" className="mm-list">
        {!needle && row(null, "Automatic", !thinking.agent.model, { sub: m.usual })}
        {m.other && !needle && row(thinking.agent.model, m.word(thinking.agent.model!), true, { sub: m.otherWords })}
        {shown.map((x) => row(x.id, m.word(x.id), m.current === x.id, { title: m.about(x) }))}
        {needle && !shown.length && <p className="mm-none">No model by that name</p>}
        <button type="button" role="menuitem" tabIndex={-1} className="mm-item is-more" onClick={onType}>
          <span className="flex-1">Type a model's name</span>
        </button>
      </div>
    </div>
  );
}

/** What opens over the message box: the card, or the list of models in its place. It grows upwards from the name that opened it. */
function ModelPop({ anchor, thinking, onClose }: { anchor: RefObject<HTMLButtonElement | null>; thinking: Thinking; onClose: () => void }) {
  const [view, setView] = useState<"card" | "list" | "type">("card");
  const panel = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<CSSProperties | null>(null);
  useLayoutEffect(() => {
    const place = () => {
      const r = anchor.current?.getBoundingClientRect();
      if (!r) return;
      const width = Math.min(window.innerWidth < 768 ? 310 : 268, window.innerWidth - 24);
      setAt({ width, bottom: window.innerHeight - r.top + 8, left: Math.max(12, Math.min(r.right - width, window.innerWidth - width - 12)), maxHeight: Math.max(160, Math.min(440, r.top - 8 - 44)) });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [anchor]);
  // the slider is ready for the arrow keys; back from the list, too
  const placed = !!at;
  useLayoutEffect(() => {
    if (placed && view === "card") (panel.current?.querySelector<HTMLElement>('[role="slider"]') ?? panel.current?.querySelector<HTMLElement>(".mp-name"))?.focus({ preventScroll: true });
  }, [placed, view]);
  const key = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      return view === "card" ? onClose() : setView("card");
    }
    if (e.key !== "Tab" || view === "list") return void (e.key === "Tab" && e.preventDefault());
    // Tab goes round inside it
    const stops = Array.from(panel.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input, [role="slider"]') ?? []);
    const i = stops.indexOf(document.activeElement as HTMLElement);
    e.preventDefault();
    stops[(i + (e.shiftKey ? -1 : 1) + stops.length) % stops.length]?.focus();
  };
  return toBody(
    <>
      <div className="mm-back" onClick={onClose} aria-hidden />
      <div ref={panel} role="dialog" aria-modal="true" aria-label="Model and effort" className="mm pop-glass" style={at ?? { visibility: "hidden", bottom: 0, left: 0 }} onKeyDown={key}>
        {view === "card" ? <ModelCard {...thinking} floating onList={() => setView("list")} /> : view === "list" ? <PopList thinking={thinking} onBack={() => setView("card")} onType={() => setView("type")} /> : <TypeName agent={thinking.agent} pick={(id) => thinking.save({ model: id })} onDone={() => setView("card")} />}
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
