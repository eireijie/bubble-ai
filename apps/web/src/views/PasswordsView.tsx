import { useEffect, useRef, useState } from "react";
import { Braces, ChevronLeft, Ellipsis, KeyRound, Pencil, Plus, Search, ShieldOff, Smartphone, StickyNote, Trash2 } from "lucide-react";
import { api } from "../api.ts";
import { usePrefs, useStore } from "../store.ts";
import { go, goBack, useRoute } from "../router.ts";
import { toBody } from "../overlays.ts";
import { Button, Menu, clockTime, cx } from "../components/ui.tsx";
import { ConfirmDialog } from "../components/InboxParts.tsx";
import { ConnectOnePassword } from "./passwords/ConnectOnePassword.tsx";
import { VaultForm, addSpec, changeSpec, type FormKind, type FormSpec } from "./passwords/VaultForm.tsx";
import { useHistory, useVault } from "./passwords/data.ts";
import { accessRequest, deleteWarning, entriesOf, groupsOf, problem, type Access, type Entry } from "./passwords/logic.ts";
import { AccessList, ItemFields, ItemList, ItemTitle, LastUsed, MenuKeys, SourceLine, type Replacing } from "./passwords/parts.tsx";

const phoneSize = () => typeof window !== "undefined" && !!window.matchMedia?.("(max-width: 767px)").matches;
const menuIcon = { size: 15, strokeWidth: 1.75 } as const;

/** Sign-ins, keys and private notes, and which agents may use them. */
export function PasswordsView({ itemId, onBack }: { itemId: string | null; onBack?: () => void }) {
  const me = useStore((s) => s.me)!;
  const owner = me.role === "owner";
  const agents = useStore((s) => s.agents);
  const members = useStore((s) => s.members);
  const clock = usePrefs().clock;
  const route = useRoute();
  const { data, source, error, version, reload } = useVault();
  const [query, setQuery] = useState("");
  const [form, setForm] = useState<FormSpec | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [asking, setAsking] = useState<"delete" | "disconnect" | "nocode" | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const before = useRef<HTMLElement | null>(null);

  const entries = data ? entriesOf(data) : [];
  // desktops show an item beside the list from the start; on phones the list is its own page
  const selected = entries.find((e) => e.id === itemId) ?? (itemId ? null : (groupsOf(entries)[0]?.items[0] ?? null));
  const history = useHistory(owner && selected ? selected.ref : null, version);

  // going somewhere else (the browser's Back included) drops whatever pop-up was open, and what was typed in it
  useEffect(() => {
    setForm(null);
    setConnecting(false);
    setAsking(null);
    setFailed(null);
  }, [itemId, route.view]);

  const send = (spec: FormSpec) => async (body: Record<string, unknown>) => {
    const made = await api<{ id: string }>(spec.method, spec.method === "POST" ? "/api/vault/items" : `/api/vault/items/${encodeURIComponent(spec.itemId)}`, body);
    await reload();
    if (spec.method === "POST") {
      setQuery("");
      go({ view: "passwords", itemId: made.id });
    }
  };

  /** One change from a button (access, delete, disconnect): quiet while it runs, a plain line if it fails. */
  const change = async (key: string, verb: "change" | "delete", run: () => Promise<unknown>) => {
    setWorking(key);
    setFailed(null);
    try {
      await run();
    } catch (err) {
      setFailed(problem(err, verb));
    }
    await reload();
    setWorking(null);
  };
  const setAccess = (e: Entry) => (agentId: string, next: Access) => {
    const request = accessRequest(e, agentId, next);
    if (request) void change(agentId, "change", () => api(request.method, request.path));
  };

  const ask = (what: "delete" | "disconnect" | "nocode") => {
    before.current = document.activeElement as HTMLElement | null;
    setAsking(what);
  };
  const answered = () => {
    setAsking(null);
    setTimeout(() => before.current?.isConnected && before.current.focus({ preventScroll: true }), 0);
  };

  const remove = (e: Entry) => {
    answered();
    void change("delete", "delete", async () => {
      await api("DELETE", `/api/vault/items/${encodeURIComponent(e.id)}`);
      if (phoneSize()) goBack({ view: "passwords", itemId: null });
      else go({ view: "passwords", itemId: null });
    });
  };

  const changeFrom = (e: Entry) => (r: Replacing) => setForm(changeSpec(e, r.what === "value" ? { key: r.key } : r.what));
  const connectedBy = source?.source ? (members.find((m) => m.id === source.source!.connectedBy)?.name ?? null) : null;
  const sourceLine = data && (
    <SourceLine source={source?.source ?? null} problem={source?.problem ?? null} connectedBy={connectedBy} owner={owner} onConnect={() => setConnecting(true)} onDisconnect={() => ask("disconnect")} />
  );
  const retry = (
    <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-bad">
      <span>{error}</span>
      <Button className="max-md:h-11" onClick={() => void reload()}>
        Try again
      </Button>
    </div>
  );
  const failure = failed && (
    <p role="alert" className="mt-3 text-sm text-bad">
      {failed}
    </p>
  );
  const empty = !!data && entries.length === 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col md:flex-[0_1_680px]">
      <header className="flex shrink-0 items-center gap-2 px-6 pb-3 pt-[14px] md:pr-[54px] max-md:px-4 max-md:pt-[max(0.75rem,env(safe-area-inset-top))]">
        {onBack && (
          <button type="button" className="circle md:hidden!" aria-label={itemId ? "Back to Passwords" : "Back"} onClick={itemId ? () => goBack({ view: "passwords", itemId: null }) : onBack}>
            <ChevronLeft size={22} strokeWidth={2} aria-hidden />
          </button>
        )}
        <h1 className={cx("t-title min-w-0 flex-1 truncate", itemId && "max-md:invisible")}>Passwords</h1>
        {owner && data && <AddMenu className={cx(itemId && "max-md:hidden")} onPick={(kind) => setForm(addSpec(kind))} />}
      </header>

      {!data ? (
        <div className="flex-1 border-line px-6 py-5 md:border-t max-md:px-4">
          {error ? (
            retry
          ) : (
            <p role="status" className="text-sm text-faint">
              Loading…
            </p>
          )}
        </div>
      ) : empty ? (
        <div className="flex min-h-0 flex-1 flex-col border-line md:border-t">
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-16 text-center">
            {error && retry}
            {failure}
            <p className="text-sm text-muted">Nothing saved yet</p>
            {owner && (
              <Button variant="primary" className="max-md:h-11" onClick={() => setForm(addSpec("login"))}>
                Add a sign-in
              </Button>
            )}
          </div>
          {sourceLine}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 border-line md:border-t">
          <div className={cx("flex min-h-0 w-full flex-col border-line px-2.5 pt-2.5 md:w-[300px] md:shrink-0 md:border-r", itemId && "max-md:hidden")}>
            <label className="flex h-[34px] shrink-0 items-center gap-2 rounded-full bg-card px-3 text-sm focus-within:ring-2 focus-within:ring-ring/40 max-md:h-11">
              <Search size={14} strokeWidth={1.75} className="shrink-0 text-faint" aria-hidden />
              <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setQuery("")} placeholder="Search" aria-label="Search" autoComplete="off" className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-faint [&::-webkit-search-cancel-button]:hidden" />
            </label>
            {error && <div className="px-3 pt-2">{retry}</div>}
            <nav aria-label="Saved items" className="min-h-0 flex-1 overflow-y-auto pb-2">
              <ItemList entries={entries} agents={agents} query={query} selected={selected?.id ?? null} owner={owner} />
            </nav>
            {sourceLine}
          </div>
          <div className={cx("min-h-0 min-w-0 flex-1 overflow-y-auto px-6 py-5 max-md:px-4 max-md:pb-[max(2rem,env(safe-area-inset-bottom))] max-md:pt-1", !itemId && "max-md:hidden")}>
            {!selected ? (
              <p className="text-sm text-muted">That item is gone.</p>
            ) : (
              <>
                <ItemTitle entry={selected}>
                  {owner && selected.source === "vault" && (
                    <MoreMenu entry={selected} onEdit={() => setForm(changeSpec(selected, "edit"))} onCode={() => setForm(changeSpec(selected, "totp"))} onNoCode={() => ask("nocode")} onDelete={() => ask("delete")} />
                  )}
                </ItemTitle>
                {failure}
                <div className="mt-[18px]">
                  <ItemFields entry={selected} canChange={owner} onChange={changeFrom(selected)} />
                </div>
                <h3 className="mb-2 mt-5 text-[12px] font-medium text-muted">Who can use it</h3>
                <AccessList entry={selected} agents={agents} canChange={owner} busy={working} onSet={setAccess(selected)} />
                {owner && (
                  <>
                    <h3 className="mb-2 mt-5 text-[12px] font-medium text-muted">Last used</h3>
                    <LastUsed history={history} entry={selected} agents={agents} time={(d) => clockTime(d, clock)} />
                  </>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {form && <VaultForm key={`${form.method}:${form.itemId}:${form.title}`} spec={form} send={send(form)} onClose={() => setForm(null)} />}
      {connecting && (
        <ConnectOnePassword
          onClose={() => setConnecting(false)}
          onDone={() => {
            setConnecting(false);
            void reload();
          }}
        />
      )}
      {asking === "delete" &&
        selected &&
        toBody(<ConfirmDialog title={`Delete ${selected.name}?`} body={deleteWarning(selected, agents)} confirm="Delete" keep="Keep it" danger busy={working !== null} onConfirm={() => remove(selected)} onClose={answered} />)}
      {asking === "nocode" &&
        selected &&
        toBody(
          <ConfirmDialog
            title="Remove the phone code?"
            body="Agents will have to ask you for the code."
            confirm="Remove"
            keep="Keep it"
            danger
            onConfirm={() => {
              answered();
              void change("totp", "change", () => api("PATCH", `/api/vault/items/${encodeURIComponent(selected.id)}`, { totp: null }));
            }}
            onClose={answered}
          />,
        )}
      {asking === "disconnect" &&
        toBody(
          <ConfirmDialog
            title="Disconnect 1Password?"
            body="Agents stop filling its sign-ins until you connect it again."
            confirm="Disconnect"
            keep="Keep it"
            danger
            onConfirm={() => {
              answered();
              void change("source", "change", () => api("DELETE", "/api/logins/source"));
            }}
            onClose={answered}
          />,
        )}
    </div>
  );
}

/** Add asks which kind first; each kind then has its own few fields. */
function AddMenu({ onPick, className }: { onPick: (kind: FormKind) => void; className?: string }) {
  const button = useRef<HTMLButtonElement>(null);
  return (
    <div className={className}>
      <Menu
        align="right"
        trigger={(open, toggle) => (
          <>
            <button ref={button} type="button" aria-haspopup="menu" aria-expanded={open} onClick={toggle} className="btn btn-secondary h-[34px]! max-md:h-11!">
              <Plus size={16} strokeWidth={1.75} aria-hidden /> Add
            </button>
            <MenuKeys open={open} button={button} />
          </>
        )}
        items={[
          { label: "Sign-in", icon: <KeyRound {...menuIcon} />, onSelect: () => onPick("login") },
          { label: "Key", icon: <Braces {...menuIcon} />, onSelect: () => onPick("credential") },
          { label: "Note", icon: <StickyNote {...menuIcon} />, onSelect: () => onPick("note") },
        ]}
      />
    </div>
  );
}

function MoreMenu({ entry: e, onEdit, onCode, onNoCode, onDelete }: { entry: Entry; onEdit: () => void; onCode: () => void; onNoCode: () => void; onDelete: () => void }) {
  const button = useRef<HTMLButtonElement>(null);
  return (
    <Menu
      align="right"
      trigger={(open, toggle) => (
        <>
          <button ref={button} type="button" aria-label="More" title="More" aria-haspopup="menu" aria-expanded={open} onClick={toggle} className="circle circle-sm shrink-0">
            <Ellipsis size={17} strokeWidth={1.75} aria-hidden />
          </button>
          <MenuKeys open={open} button={button} />
        </>
      )}
      items={[
        { label: "Edit", icon: <Pencil {...menuIcon} />, onSelect: onEdit },
        ...(e.type === "login" && e.hasTotp
          ? [
              { label: "Replace phone code", icon: <Smartphone {...menuIcon} />, onSelect: onCode },
              { label: "Remove phone code", icon: <ShieldOff {...menuIcon} />, onSelect: onNoCode },
            ]
          : []),
        "divider",
        { label: "Delete", icon: <Trash2 {...menuIcon} />, onSelect: onDelete, danger: true },
      ]}
    />
  );
}
