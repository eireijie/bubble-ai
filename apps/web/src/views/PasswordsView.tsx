import { useEffect, useRef, useState } from "react";
import { Braces, ChevronLeft, Ellipsis, History, KeyRound, Link2, Pencil, Plus, Search, ShieldOff, Smartphone, StickyNote, Trash2, X } from "lucide-react";
import { api } from "../api.ts";
import { usePrefs, useStore } from "../store.ts";
import { go, goBack, useRoute } from "../router.ts";
import { toBody } from "../overlays.ts";
import { Label, PillButton, RoundButton } from "../components/kit.tsx";
import { Button, Modal, clockTime, cx } from "../components/ui.tsx";
import { ConfirmDialog } from "../components/InboxParts.tsx";
import { useIsPhone } from "./memory/parts.tsx";
import { RoundMenu } from "./vault/RoundMenu.tsx";
import { VaultSide } from "./vault/VaultShell.tsx";
import { ConnectOnePassword } from "./passwords/ConnectOnePassword.tsx";
import { VaultForm, addSpec, changeSpec, type FormSpec } from "./passwords/VaultForm.tsx";
import { useHistory, useVault } from "./passwords/data.ts";
import { accessRequest, deleteWarning, entriesOf, groupsOf, problem, whoTitle, type Access, type Entry } from "./passwords/logic.ts";
import { AccessList, ItemFields, ItemList, SourceLine, UseList } from "./passwords/parts.tsx";
import "./passwords/passwords.css";

const phoneSize = () => typeof window !== "undefined" && !!window.matchMedia?.("(max-width: 767px)").matches;
const menuIcon = { size: 15, strokeWidth: 1.75 } as const;
const round = { size: 16, strokeWidth: 1.8, "aria-hidden": true } as const;

/** The Vault's passwords: sign-ins, keys and private notes, and which agents may use them. */
export function PasswordsView({ itemId, onBack }: { itemId: string | null; onBack?: () => void }) {
  const me = useStore((s) => s.me)!;
  const owner = me.role === "owner";
  const agents = useStore((s) => s.agents);
  const members = useStore((s) => s.members);
  const clock = usePrefs().clock;
  const route = useRoute();
  const phone = useIsPhone();
  const { data, source, error, version, reload } = useVault();
  const [query, setQuery] = useState("");
  const [finding, setFinding] = useState(false);
  const [form, setForm] = useState<FormSpec | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [asking, setAsking] = useState<"delete" | "disconnect" | "nocode" | null>(null);
  const [uses, setUses] = useState(false);
  const [working, setWorking] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const before = useRef<HTMLElement | null>(null);

  const entries = data ? entriesOf(data) : [];
  // desktops show an item beside the list from the start; on phones the list is its own page
  const selected = entries.find((e) => e.id === itemId) ?? (itemId ? null : (groupsOf(entries)[0]?.items[0] ?? null));
  const history = useHistory(owner && uses && selected ? selected.ref : null, version);

  // going somewhere else (the browser's Back included) drops whatever pop-up was open, and what was typed in it
  useEffect(() => {
    setForm(null);
    setConnecting(false);
    setAsking(null);
    setUses(false);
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

  const connectedBy = source?.source ? (members.find((m) => m.id === source.source!.connectedBy)?.name ?? null) : null;
  const retry = (
    <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-bad">
      <span>{error}</span>
      <Button className="max-md:h-11" onClick={() => void reload()}>
        Try again
      </Button>
    </div>
  );
  const failure = failed && (
    <p role="alert" className="mb-3 text-sm text-bad">
      {failed}
    </p>
  );
  const empty = !!data && entries.length === 0;

  // + asks which kind first; each kind then has its own few fields
  const add = owner && data && (
    <RoundMenu
      icon={<Plus {...round} />}
      label="Add"
      items={[
        { label: "Sign-in", icon: <KeyRound {...menuIcon} />, onSelect: () => setForm(addSpec("login")) },
        { label: "Key", icon: <Braces {...menuIcon} />, onSelect: () => setForm(addSpec("credential")) },
        { label: "Note", icon: <StickyNote {...menuIcon} />, onSelect: () => setForm(addSpec("note")) },
        ...(!source?.source ? ["divider" as const, { label: "Connect 1Password", icon: <Link2 {...menuIcon} />, onSelect: () => setConnecting(true) }] : []),
      ]}
    />
  );
  const showFind = !empty && (finding || !!query || phone);
  const stopFinding = () => (setQuery(""), setFinding(false));
  const find = showFind && (
    <label className="vault-find flex-1">
      <Search size={15} strokeWidth={1.8} className="shrink-0" aria-hidden />
      <input type="search" autoFocus={finding} value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === "Escape" && stopFinding()} placeholder="Search" aria-label="Search passwords" autoComplete="off" />
      {(query || finding) && !phone && (
        <button type="button" onClick={stopFinding} aria-label="Stop searching" className="-mr-1.5 grid size-6 place-items-center rounded-full outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-ring">
          <X size={14} aria-hidden />
        </button>
      )}
    </label>
  );

  const nothing = (
    <div className="grid flex-1 place-content-center justify-items-center gap-3 px-6 py-16 text-center">
      {error && retry}
      {failure}
      <p className="text-sm text-muted">Nothing saved yet</p>
      {owner && (
        <PillButton main onClick={() => setForm(addSpec("login"))}>
          Add a sign-in
        </PillButton>
      )}
    </div>
  );
  const loading = error ? (
    retry
  ) : (
    <p role="status" className="px-1 text-sm text-faint">
      Loading…
    </p>
  );

  const item = selected && (
    <>
      <div className="mb-4 flex min-h-8 items-center gap-2">
        <h2 className="line-clamp-2 min-w-0 flex-1 break-words text-[20px] font-[650] leading-[26px]">{selected.name}</h2>
        {selected.source === "1password" ? (
          <span className="shrink-0 text-[13px] text-muted">From 1Password</span>
        ) : (
          owner && (
            <PillButton icon={<Pencil size={15} strokeWidth={1.8} aria-hidden />} onClick={() => setForm(changeSpec(selected, "edit"))}>
              Edit
            </PillButton>
          )
        )}
        {owner && (
          <RoundMenu
            icon={<Ellipsis {...round} />}
            label="More"
            size={32}
            items={[
              { label: "Who used it", icon: <History {...menuIcon} />, onSelect: () => setUses(true) },
              ...(selected.source === "vault"
                ? [
                    ...(selected.type === "login" && selected.hasTotp
                      ? [
                          { label: "Replace login code", icon: <Smartphone {...menuIcon} />, onSelect: () => setForm(changeSpec(selected, "totp")) },
                          { label: "Remove login code", icon: <ShieldOff {...menuIcon} />, onSelect: () => ask("nocode") },
                        ]
                      : []),
                    "divider" as const,
                    { label: "Delete", icon: <Trash2 {...menuIcon} />, onSelect: () => ask("delete"), danger: true },
                  ]
                : []),
            ]}
          />
        )}
      </div>
      {failure}
      <ItemFields entry={selected} canChange={owner} onAddCode={() => setForm(changeSpec(selected, "totp"))} />
      <Label as="h3" className="pb-[9px] pt-6">
        {whoTitle(selected.type)}
      </Label>
      <AccessList entry={selected} agents={agents} canChange={owner} busy={working} onSet={setAccess(selected)} />
    </>
  );

  return (
    <div className="mem-walled vault">
      <h1 className="sr-only">Passwords</h1>
      <VaultSide
        on="passwords"
        label="Saved passwords"
        className={cx(itemId && "max-md:hidden")}
        foot={data && <SourceLine source={source?.source ?? null} problem={source?.problem ?? null} connectedBy={connectedBy} owner={owner} onConnect={() => setConnecting(true)} onDisconnect={() => ask("disconnect")} />}
      >
        {phone && onBack && (
          <button type="button" className="circle mb-3" aria-label="Back" onClick={onBack}>
            <ChevronLeft size={22} strokeWidth={2} aria-hidden />
          </button>
        )}
        {(find || (phone && add)) && (
          <div className="mb-2 flex shrink-0 items-center gap-2">
            {find || <span className="flex-1" />}
            {phone && add}
          </div>
        )}
        <nav aria-label="Saved items" className="-mx-1 flex min-h-0 flex-1 flex-col overflow-y-auto px-1 pb-2 max-md:pb-28">
          {error && data && <div className="px-2 pb-2">{retry}</div>}
          {!data ? phone && loading : empty ? phone && nothing : <ItemList entries={entries} agents={agents} query={query} selected={selected?.id ?? null} owner={owner} />}
        </nav>
      </VaultSide>

      <main className={cx("vault-main", !itemId && "max-md:hidden")}>
        {!phone && (
          <div className="vault-tools">
            {!empty && data && <RoundButton icon={<Search {...round} />} label="Search passwords" on={showFind} onClick={() => (showFind ? stopFinding() : setFinding(true))} />}
            {add}
          </div>
        )}
        {empty && !phone ? (
          <div className="flex flex-1">{nothing}</div>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <div className="mx-auto w-full max-w-[640px] px-5 pb-10 pt-[76px] max-md:px-4 max-md:pb-[max(2rem,env(safe-area-inset-bottom))] max-md:pt-[max(12px,env(safe-area-inset-top))]">
              {phone && itemId && (
                <button type="button" className="circle mb-3" aria-label="Back to Passwords" onClick={() => goBack({ view: "passwords", itemId: null })}>
                  <ChevronLeft size={22} strokeWidth={2} aria-hidden />
                </button>
              )}
              {!data ? loading : (item ?? <p className="text-sm text-muted">That item is gone.</p>)}
            </div>
          </div>
        )}
      </main>

      {form && <VaultForm key={`${form.method}:${form.itemId}:${form.title}`} spec={form} send={send(form)} onClose={() => setForm(null)} />}
      {uses && selected && (
        <Modal title="Who used it" onClose={() => setUses(false)} still>
          <UseList history={history} entry={selected} agents={agents} time={(d) => clockTime(d, clock)} />
        </Modal>
      )}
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
            title="Remove the login code?"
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
