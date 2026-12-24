import { Fragment, useCallback, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { Check, ChevronsUpDown, Search, Sparkles } from "lucide-react";
import type { Agent, ModelOption } from "@bubble-ai/core";
import { meantModel, modelGroups, type AgentModels } from "../models.ts";
import { modelList, modelValue, modelWord, modelWords, offered } from "../agentPages.ts";
import { toBody } from "../overlays.ts";
import { cx } from "./ui.tsx";
import "./ModelMenu.css";

/** Past this many models the menu gets a box to search them. */
export const SEARCH_FROM = 25;
/** A few words fit beside a name; a whole sentence stays in the row's tooltip. */
const FEW = 24;

type Patch = { model?: string | null; settings?: { effort: string | null } };

/**
 * The Model row and its menu (boards Settings and Profile): every model the app reports, a block per
 * line with the newest first, a tick on the one in use and Automatic at the top. The same row and menu
 * sit on the agent's Thinking page and on its profile.
 */
export function ModelRow({ agent, info, loaded, save, icon = <Sparkles size={18} strokeWidth={1.8} aria-hidden /> }: { agent: Agent; info: AgentModels | null | undefined; loaded: boolean; save: (patch: never) => Promise<boolean>; icon?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const name = agent.model || loaded ? modelValue(agent, info) : "";
  const close = useCallback((back = true) => {
    setOpen(false);
    if (back) button.current?.focus();
  }, []);
  return (
    <>
      <button ref={button} type="button" className="kit-row is-press mm-row" aria-haspopup="menu" aria-expanded={open} aria-label={name ? `Model, ${name}` : "Model"} onClick={() => setOpen((o) => !o)}>
        <span className="kit-row-icon">{icon}</span>
        <span className="min-w-0 flex-1 text-[14px] leading-5 max-md:text-[16px] max-md:leading-6">Model</span>
        <span className="min-w-0 max-w-[60%] truncate text-[13.5px] text-muted">{name}</span>
        <ChevronsUpDown size={14} strokeWidth={1.8} className="shrink-0 text-faint" aria-hidden />
      </button>
      {open && <ModelMenu anchor={button} agent={agent} info={info} loaded={loaded} save={save} onClose={close} />}
    </>
  );
}

function ModelMenu({ anchor, agent, info, loaded, save, onClose }: { anchor: React.RefObject<HTMLButtonElement | null>; agent: Agent; info: AgentModels | null | undefined; loaded: boolean; save: (patch: never) => Promise<boolean>; onClose: (back?: boolean) => void }) {
  const models = modelList(info);
  const mine = agent.settings.effort;
  const current = agent.model ? meantModel(agent.harness, models, agent.model) : null;
  // a model picked before that the list doesn't have (typed in, or the app moved on) still shows as itself
  const other = !!current && !models.some((m) => m.id === current);
  const [q, setQ] = useState("");
  const [typing, setTyping] = useState(false);
  const [typed, setTyped] = useState(agent.model ?? "");
  const [failed, setFailed] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<CSSProperties | null>(null);
  const jump = useRef({ words: "", when: 0 });
  const searching = models.length > SEARCH_FROM;
  const needle = q.trim().toLowerCase();
  const groups = modelGroups(models)
    .map((g) => ({ ...g, models: needle ? g.models.filter((m) => `${modelWord(info, m.id)} ${m.id}`.toLowerCase().includes(needle)) : g.models }))
    .filter((g) => g.models.length);

  // under the row when it fits there; else moved up as far as it needs, scrolling inside itself
  useLayoutEffect(() => {
    const place = () => {
      const r = anchor.current?.getBoundingClientRect();
      const box = panel.current;
      if (!r || !box) return;
      const phone = window.innerWidth < 768;
      const width = Math.min(phone ? 330 : 292, window.innerWidth - 24);
      const want = (body.current?.scrollHeight ?? 0) + (box.offsetHeight - (body.current?.offsetHeight ?? 0));
      const top = Math.max(12, Math.min(r.bottom + 4, window.innerHeight - 12 - want));
      setAt({ width, top, left: Math.max(12, Math.min(r.right - width, window.innerWidth - width - 12)), maxHeight: window.innerHeight - top - 12 });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [anchor, models.length, typing, searching]);

  const items = () => Array.from(panel.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? []);
  // it opens on the one in use (or the search box), ready for the arrows
  const placed = !!at;
  useLayoutEffect(() => {
    if (!placed) return;
    const first = typing || searching ? panel.current?.querySelector<HTMLElement>("input") : (panel.current?.querySelector<HTMLElement>('[aria-checked="true"]') ?? items()[0]);
    first?.focus({ preventScroll: true });
    const on = panel.current?.querySelector<HTMLElement>('[aria-checked="true"]');
    if (on && body.current) body.current.scrollTop = Math.max(0, on.offsetTop - body.current.clientHeight / 2);
  }, [placed, typing]); // eslint-disable-line react-hooks/exhaustive-deps

  // an effort the new model doesn't offer goes back to the default with it
  const pick = (id: string | null) => save({ model: id, ...(mine && !offered(info, id).efforts.includes(mine) ? { settings: { effort: null } } : {}) } satisfies Patch as never);
  const choose = (id: string | null) => {
    onClose();
    if (id !== current && id !== agent.model) void pick(id);
  };

  const key = (e: KeyboardEvent) => {
    const list = items();
    const i = list.indexOf(document.activeElement as HTMLElement);
    const to = (n: number) => list[(n + list.length) % list.length]?.focus();
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      return onClose();
    }
    if (e.key === "Tab") {
      e.preventDefault();
      return onClose();
    }
    if (typing) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      return void to(i < 0 ? (e.key === "ArrowDown" ? 0 : -1) : i + (e.key === "ArrowDown" ? 1 : -1));
    }
    const inSearch = (e.target as HTMLElement).tagName === "INPUT";
    if (inSearch) {
      // Enter in the search box takes the first one found
      if (e.key === "Enter" && needle && groups[0]) (e.preventDefault(), choose(groups[0].models[0]!.id));
      return;
    }
    if (e.key === "Home" || e.key === "End") return (e.preventDefault(), void to(e.key === "Home" ? 0 : -1));
    if (e.key.length === 1 && e.key !== " " && !e.metaKey && !e.ctrlKey && !e.altKey) {
      if (searching) return void panel.current?.querySelector("input")?.focus();
      // type to jump: the next row whose name starts with what was typed just now
      const now = Date.now();
      const words = (now - jump.current.when < 700 ? jump.current.words : "") + e.key.toLowerCase();
      jump.current = { words, when: now };
      const from = words.length > 1 ? Math.max(0, i) : i + 1;
      const hit = [...list.slice(from), ...list.slice(0, from)].find((x) => x.textContent?.trim().toLowerCase().startsWith(words));
      if (hit) (e.preventDefault(), hit.focus());
    }
  };

  const row = (id: string | null, name: string, { on = false, bold = false, words = "", title }: { on?: boolean; bold?: boolean; words?: string; title?: string } = {}) => (
    <button key={id ?? "auto"} type="button" role="menuitemradio" aria-checked={on} tabIndex={-1} className={cx("mm-item", on && "is-on")} title={title} onClick={() => choose(id)}>
      <span className="mm-tick">{on && <Check size={15} strokeWidth={2.2} aria-hidden />}</span>
      <span className={cx("min-w-0 flex-1 truncate", bold && "font-semibold")}>{name}</span>
      {words && <span className="mm-words">{words}</span>}
    </button>
  );
  const usual = info?.catalog?.defaultModel;

  return toBody(
    <>
      <div className="mm-back" onClick={() => onClose(false)} aria-hidden />
      <div ref={panel} className="mm" style={at ?? { visibility: "hidden", top: 0, left: 0 }} onKeyDown={key}>
        {typing ? (
          <form
            ref={body as never}
            role="dialog"
            aria-modal="true"
            aria-label="Type a model's name"
            className="mm-type"
            onSubmit={(e) => {
              e.preventDefault();
              setFailed(false);
              void pick(typed.trim() || null).then((ok) => (ok ? onClose() : setFailed(true)));
            }}
          >
            <label>
              Its exact name
              <input value={typed} onChange={(e) => setTyped(e.target.value)} aria-label="The model's exact name" placeholder={agent.harness === "codex" ? "gpt-6.1-sol" : "claude-opus-5-5"} autoCapitalize="off" autoCorrect="off" spellCheck={false} />
            </label>
            {failed && (
              <p role="alert" className="text-bad">
                Couldn't save it.
              </p>
            )}
            <button type="submit" className="kit-pill is-main">
              Save
            </button>
          </form>
        ) : (
          <>
            {searching && (
              <label className="mm-search">
                <Search size={15} strokeWidth={1.8} aria-hidden />
                <input type="text" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search models" aria-label="Search models" />
              </label>
            )}
            <div ref={body} role="menu" aria-label="Model" className="mm-list">
              {!needle && row(null, "Automatic", { on: !agent.model, words: !agent.model && usual ? `${modelWord(info, usual)} for now` : "" })}
              {other && !needle && row(agent.model, modelWord(info, agent.model!), { on: true, words: loaded && models.length ? "Not in its list" : "" })}
              {groups.map((g) => (
                <Fragment key={g.key}>
                  <div role="separator" className="mm-line" />
                  {g.models.map((m: ModelOption, i) => {
                    const lead = g.lead && i === 0 && !needle;
                    const words = lead ? modelWords(agent.harness, m) : "";
                    return row(m.id, modelWord(info, m.id), { on: current === m.id, bold: lead, words: words.length <= FEW ? words : "", title: words.length > FEW ? words : undefined });
                  })}
                </Fragment>
              ))}
              {needle && !groups.length && <p className="mm-none">No model by that name</p>}
              <div role="separator" className="mm-line" />
              <button type="button" role="menuitem" tabIndex={-1} className="mm-item" onClick={() => setTyping(true)}>
                <span className="mm-tick" />
                <span className="min-w-0 flex-1 truncate">Type a model's name</span>
              </button>
            </div>
          </>
        )}
      </div>
    </>,
  );
}
