import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, Loader2 } from "lucide-react";
import { SETTINGS_HARNESSES, harnessInfo, harnessLabel, oneTapInstall, providerLabel, type CredentialSupport, type HarnessSettings, type ModelConnection, type ModelProvider } from "@bubble-ai/core";
import { api } from "../../api.ts";
import { useStore } from "../../store.ts";
import { unavailable } from "../../join.ts";
import { ConnectModel } from "../../components/ConnectModel.tsx";
import { HarnessLogo } from "../../components/HarnessLogo.tsx";
import { TerminalPane, type ShellTarget } from "../../components/TerminalPane.tsx";
import { SetupProblem } from "../../components/SetupShell.tsx";

import type { DeviceInfo } from "../../devices.ts";
import { cx } from "../../components/ui.tsx";
import { pointAgentAt } from "./firstAgent.ts";
import { KEPT, ManualInstall, chatOf, checkAI } from "./AIStep.tsx";

/**
 * Advanced setup of one AI app (owner, 2026-12-20: "advanced isn't as advanced that i want… go into
 * advanced setup and connect that shi", then "maybe just open it in the terminal"). Two pages, board
 * "Advanced onboarding" round 3: Connect (how it signs in, which of its logins on the computer the
 * agent uses), then the app itself in a terminal on the device for everything else. Its model,
 * approvals, apps and skills stay the app's own: the agent runs with whatever is set there.
 */

type Way = "signin" | "own" | "key" | "other";

export function AdvancedSetup({
  agentId,
  harness,
  device,
  connections,
  support,
  reload,
  onBack,
  onBusy,
  onDone,
}: {
  agentId: string;
  harness: string;
  device: DeviceInfo;
  connections: ModelConnection[];
  support: CredentialSupport[];
  reload: () => void;
  onBack: () => void;
  onBusy?: (busy: boolean) => void;
  onDone: (channelId: string | null) => void;
}) {
  const agents = useStore((s) => s.agents);
  const agent = agents.find((a) => a.id === agentId);
  const others = agents.filter((a) => a.id !== agentId && a.harness === harness && a.nodeId === device.id);
  const name = agent?.name ?? "your agent";
  const label = harnessLabel(harness);
  const info = harnessInfo(harness);
  const here = device.harnesses?.find((x) => x.id === harness);
  const [installed, setInstalled] = useState(false);
  const isIn = installed || !!here;

  // how it can sign in: its maker's own sign-in kept by Bubble AI, or its own on the computer; a key; any other AI
  const kept = KEPT[harness];
  const keyProviders = [...new Set(support.filter((s) => s.harness === harness && s.kind === "key" && s.provider !== "custom").map((s) => s.provider as ModelProvider))];
  const ways: { id: Way; label: string }[] = [
    ...(kept ? [{ id: "signin" as const, label: providerLabel(kept) }] : info?.settings ? [{ id: "own" as const, label }] : []),
    ...(keyProviders.length ? [{ id: "key" as const, label: "API key" }] : []),
    ...(support.some((s) => s.harness === harness && s.provider === "custom") ? [{ id: "other" as const, label: "Other" }] : []),
  ];
  // it opens on what the agent already uses, when that's one of these
  const using = agent?.harness === harness ? connections.find((x) => x.id === agent.settings.connectionId) : undefined;
  const usingWay: Way | undefined = !using ? undefined : using.provider === "custom" ? "other" : using.kind === "key" ? "key" : using.provider === kept ? "signin" : undefined;
  const [way, setWay] = useState<Way>(usingWay && ways.some((w) => w.id === usingWay) ? usingWay : (ways[0]?.id ?? "own"));
  const [keyProvider, setKeyProvider] = useState<ModelProvider>(usingWay === "key" && keyProviders.includes(using!.provider) ? using!.provider : (keyProviders[0] ?? "openai"));
  const [otherId, setOtherId] = useState<string | null>(usingWay === "other" ? using!.id : null);
  // the list can arrive after the page opens: follow what the agent uses until the person picks something
  const touched = useRef(false);
  useEffect(() => {
    if (touched.current || !usingWay || !using || !ways.some((w) => w.id === usingWay)) return;
    setWay(usingWay);
    if (usingWay === "key" && keyProviders.includes(using.provider)) setKeyProvider(using.provider);
    if (usingWay === "other") setOtherId(using.id);
  }, [using?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // "Use another…": the form instead of what's connected
  const [fresh, setFresh] = useState(false);
  // a connection made on this page, before the list has caught up
  const [made, setMade] = useState<{ way: Way; id: string } | null>(null);

  // which of its logins on the computer: the one it already has (shared), or one just for this agent
  const [accounts, setAccounts] = useState<Pick<HarnessSettings, "multiAccount" | "agentAccounts"> | null>(null);
  const [separate, setSeparate] = useState(false);
  useEffect(() => {
    if (!isIn || !(SETTINGS_HARNESSES as readonly string[]).includes(harness)) return;
    let live = true;
    api<{ harnesses: HarnessSettings[] }>("GET", `/api/nodes/${device.id}/harness-settings?harness=${encodeURIComponent(harness)}`)
      .then((r) => {
        const s = r.harnesses.find((x) => x.harness === harness);
        if (!live || !s) return;
        setAccounts(s);
        setSeparate(!!s.agentAccounts[agentId]);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [isIn, harness, device.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const [page, setPage] = useState<"connect" | "terminal">("connect");
  const [busy, setBusy] = useState<"install" | "connect" | "check" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [connectionId, setConnectionId] = useState<string | null>(null);
  const run = useRef(0);
  useEffect(() => onBusy?.(!!busy), [busy]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => (run.current++, onBusy?.(false)), []); // eslint-disable-line react-hooks/exhaustive-deps

  const install = async () => {
    setBusy("install");
    setProblem(null);
    try {
      await api("POST", `/api/nodes/${device.id}/install`, { harness });
      await api("POST", `/api/nodes/${device.id}/refresh`).catch(() => {});
      setInstalled(true);
    } catch (e) {
      setProblem(unavailable(e, label));
    } finally {
      setBusy(null);
    }
  };
  useEffect(() => {
    if (!isIn && oneTapInstall(harness)) void install();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // what it signs in with now, for the way picked; null: nothing yet (its form shows)
  const ok = (x: ModelConnection) => x.mine && !x.lastError;
  // who it is signed in as: the account and plan, when the sign-in says
  const who = (c: ModelConnection) => [c.account || c.label, c.plan].filter(Boolean).join(" · ");
  const madeHere = made?.way === way ? made.id : null;
  const findMade = (test: (x: ModelConnection) => boolean) => {
    if (!madeHere) return undefined;
    const c = connections.find((x) => x.id === madeHere);
    return c ? (test(c) ? c : undefined) : ({ id: madeHere, label: "Connected" } as ModelConnection);
  };
  const deviceSignedIn = here?.accounts?.default === true;
  const myOthers = connections.filter((x) => x.provider === "custom" && ok(x));
  const chosen: { id: string | null; label: string } | null = (() => {
    if (way === "own") return { id: null, label: "" };
    if (fresh) return null;
    if (way === "signin") {
      const c = findMade((x) => x.provider === kept) ?? connections.find((x) => x.provider === kept && x.kind === "oauth" && ok(x));
      return c ? { id: c.id, label: who(c) } : deviceSignedIn ? { id: null, label: `On ${device.name}` } : null;
    }
    if (way === "key") {
      const c = findMade((x) => x.provider === keyProvider) ?? connections.find((x) => x.provider === keyProvider && x.kind === "key" && ok(x));
      return c ? { id: c.id, label: who(c) } : null;
    }
    const c = findMade((x) => x.provider === "custom") ?? myOthers.find((x) => x.id === otherId) ?? myOthers[0];
    return c ? { id: c.id, label: c.label } : null;
  })();
  const connected = (id: string | null) => {
    reload();
    if (id) setMade({ way, id });
    if (way === "other" && id) setOtherId(id);
    setFresh(false);
  };
  const pickWay = (w: Way) => {
    touched.current = true;
    setWay(w);
    setFresh(false);
    setProblem(null);
  };

  /** Point the agent at it, on the login picked; then its own screen (or straight to its hello). */
  const connect = async () => {
    if (!chosen || !agent) return;
    setBusy("connect");
    setProblem(null);
    try {
      let id = chosen.id;
      // Codex's own sign-in on the computer is shared with Bubble AI, so it works on any login
      if (way === "signin" && !id && harness === "codex") id = (await api<ModelConnection>("POST", "/api/model-connections/import", { provider: "openai", nodeId: device.id }).catch(() => null))?.id ?? null;
      await pointAgentAt(agent, device, harness, id, useStore.getState().computers);
      // the app's own settings decide its model and effort now
      await api("PATCH", `/api/agents/${agentId}`, { model: null, settings: { effort: null } });
      if (accounts?.multiAccount) {
        const acct = <T,>(body: unknown) => api<T>("POST", `/api/nodes/${device.id}/harness-accounts/${harness}`, body);
        const now = accounts.agentAccounts[agentId];
        if (separate && !now) {
          const a = await acct<{ id: string }>({ op: "add", label: name });
          await acct({ op: "assign", agentId, account: a.id });
          setAccounts({ ...accounts, agentAccounts: { ...accounts.agentAccounts, [agentId]: a.id } });
        } else if (!separate && now) {
          await acct({ op: "assign", agentId, account: null });
          const { [agentId]: _, ...rest } = accounts.agentAccounts;
          setAccounts({ ...accounts, agentAccounts: rest });
        }
      }
      await useStore.getState().refreshAgents().catch(() => {});
      setConnectionId(id);
      setBusy(null);
      if (info?.settings) setPage("terminal");
      else void hello(id);
    } catch (e) {
      setBusy(null);
      setProblem(unavailable(e, label));
    }
  };

  /** Its first answer, to check it works; then its chat. */
  const hello = async (id: string | null) => {
    const n = ++run.current;
    const live = () => run.current === n;
    setBusy("check");
    setProblem(null);
    const r = await checkAI({ agentId, harness, connectionId: id, deviceName: device.name }, live);
    if (!r || !live()) return;
    if (!r.ok) {
      setBusy(null);
      return setProblem(r.problem);
    }
    const channelId = await chatOf(agentId, live);
    if (live()) onDone(channelId);
  };

  // "codex-cli 0.162.1" → "0.162.1"
  const version = here?.version ? ` · ${here.version.match(/\d+(\.\d+)+/)?.[0] ?? here.version}` : "";

  if (page === "terminal")
    return (
      <div key="terminal" className="ai-page flex w-full max-w-[640px] flex-col">
        <Back onClick={() => (run.current++, setBusy(null), setProblem(null), setPage("connect"))}>Connect</Back>
        <Header harness={harness} end={<SignedIn agentId={agentId} />} />
        <OwnScreen harness={harness} device={device} agentId={agentId} />
        {problem ? (
          <div className="mt-3">
            <SetupProblem>{problem}</SetupProblem>
          </div>
        ) : null}
        <button type="button" onClick={() => void hello(connectionId)} disabled={busy === "check"} className="ob-primary mt-4 w-full">
          {busy === "check" ? (
            <>
              <Loader2 size={15} className="animate-spin" aria-hidden /> Checking {label}
            </>
          ) : (
            "Continue"
          )}
        </button>
      </div>
    );

  const users = others.filter((a) => !accounts?.agentAccounts[a.id]).map((a) => a.name);
  return (
    <div key="connect" className="ai-page flex w-full max-w-[440px] flex-col">
      <Back onClick={onBack}>Harnesses</Back>
      <Header harness={harness} end={`${device.name}${isIn ? version : ""}`} />

      {!isIn ? (
        <div className="mt-7">
          {busy === "install" ? (
            <p className="flex items-center gap-2 text-[13.5px] text-muted">
              <Loader2 size={14} className="animate-spin" aria-hidden /> Installing on {device.name}
            </p>
          ) : problem ? (
            <div className="flex flex-col items-start gap-2.5">
              <SetupProblem>{problem}</SetupProblem>
              <button type="button" className="ob-primary h-9 px-4" onClick={() => void install()}>
                Try again
              </button>
            </div>
          ) : oneTapInstall(harness) ? (
            <button type="button" className="ob-primary h-9 px-4" onClick={() => void install()}>
              Install on {device.name}
            </button>
          ) : (
            <ManualInstall harness={harness} where={device.name} />
          )}
        </div>
      ) : (
        <>
          {ways.length > 1 ? (
            <>
              <Label>Sign in with</Label>
              <div role="radiogroup" aria-label="Sign in with" className="ob-seg ob-seg-wide">
                {ways.map((w) => (
                  <button key={w.id} type="button" role="radio" aria-checked={way === w.id} onClick={() => pickWay(w.id)}>
                    {w.label}
                  </button>
                ))}
              </div>
            </>
          ) : null}

          {way === "key" && keyProviders.length > 1 ? (
            <Rows>
              <Line name="Provider">
                <select value={keyProvider} onChange={(e) => ((touched.current = true), setKeyProvider(e.target.value as ModelProvider), setFresh(false))} aria-label="Provider" className="adv-select">
                  {keyProviders.map((p) => (
                    <option key={p} value={p}>
                      {providerLabel(p)}
                    </option>
                  ))}
                </select>
              </Line>
            </Rows>
          ) : null}

          {way === "own" ? (
            <p className="mt-4 text-[13.5px] leading-5 text-muted">Sign in on the next page, in {label}'s own screen.</p>
          ) : chosen ? (
            <Rows>
              {way === "other" && myOthers.length > 1 ? (
                <Line name="Model">
                  <select value={chosen.id ?? ""} onChange={(e) => ((touched.current = true), setOtherId(e.target.value), setMade(null))} aria-label="Model" className="adv-select">
                    {myOthers.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </Line>
              ) : (
                <Line name={way === "signin" ? "Signed in as" : way === "key" ? "Key" : "Model"}>{chosen.label}</Line>
              )}
              <Line name="">
                <button type="button" onClick={() => setFresh(true)} className="adv-link">
                  {way === "signin" ? `Use another ${providerLabel(kept!)} account` : way === "key" ? "Use another key" : "Connect another"}
                </button>
              </Line>
            </Rows>
          ) : (
            <div className="mt-4">
              <ConnectModel key={`${way}-${keyProvider}`} bare provider={way === "signin" ? kept! : way === "key" ? keyProvider : "custom"} keyOnly={way === "key"} onDone={connected} />
              {fresh ? (
                <button type="button" onClick={() => setFresh(false)} className="ob-quiet mt-2">
                  Cancel
                </button>
              ) : null}
            </div>
          )}

          {accounts?.multiAccount ? (
            <>
              <Label>Account on {device.name}</Label>
              <div role="radiogroup" aria-label={`Account on ${device.name}`} className="ob-seg ob-seg-wide">
                <button type="button" role="radio" aria-checked={!separate} onClick={() => setSeparate(false)}>
                  Shared
                </button>
                <button type="button" role="radio" aria-checked={separate} onClick={() => setSeparate(true)}>
                  Just for {name}
                </button>
              </div>
              <p className="mt-2.5 text-[12.5px] leading-[17px] text-faint">
                {separate ? `${name} gets its own ${label} login and settings, apart from yours.` : `The login ${label} already has here${users.length ? `, also used by ${users.join(", ")}` : ""}.`}
              </p>
            </>
          ) : null}

          {problem ? (
            <div className="mt-4">
              <SetupProblem>{problem}</SetupProblem>
            </div>
          ) : null}
          <button type="button" onClick={() => void connect()} disabled={!chosen || !!busy} className="ob-primary mt-8 w-full">
            {busy ? <Loader2 size={15} className="animate-spin" aria-label={busy === "check" ? `Checking ${label}` : "Connecting"} /> : "Continue"}
          </button>
        </>
      )}
    </div>
  );
}

function Back({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="ob-quiet -mt-2 mb-3 inline-flex items-center gap-1 self-start">
      <ChevronLeft size={15} aria-hidden />
      {children}
    </button>
  );
}

function Header({ harness, end }: { harness: string; end: ReactNode }) {
  return (
    <div className="flex items-center gap-2.5">
      <HarnessLogo harness={harness} size={22} />
      <h1 className="m-0 text-[22px] font-semibold leading-7 tracking-[-0.01em]">{harnessLabel(harness)}</h1>
      <span className="ml-auto truncate pl-3 text-[13px] text-muted">{end}</span>
    </div>
  );
}

const Label = ({ children }: { children: ReactNode }) => <p className="mb-2 mt-7 text-[13px] text-muted">{children}</p>;
const Rows = ({ children }: { children: ReactNode }) => <div className="adv-rows mt-3.5">{children}</div>;
function Line({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="flex min-h-11 items-center gap-3 text-[14px]">
      <span className="w-24 shrink-0 text-[13px] text-muted">{name}</span>
      <span className="flex min-w-0 flex-1 items-center justify-end truncate text-right">{children}</span>
    </div>
  );
}

/** Whether the agent's app is signed in where it runs, checked while its screen is open. */
function SignedIn({ agentId }: { agentId: string }) {
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    const look = () => api<{ signedIn: boolean | null }>("GET", `/api/agents/${agentId}/harness`).then((r) => live && setSignedIn(r.signedIn), () => {});
    void look();
    const t = setInterval(look, 3000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [agentId]);
  if (signedIn === null) return null;
  return (
    <span className="inline-flex items-center gap-1.5">
      <span aria-hidden className={cx("size-1.5 rounded-full", signedIn ? "bg-ok" : "bg-faint")} />
      {signedIn ? "Signed in" : "Not signed in"}
    </span>
  );
}

/** The app's own screen (HARNESSES[].settings) in a terminal on the device, on the agent's login. */
function OwnScreen({ harness, device, agentId }: { harness: string; device: DeviceInfo; agentId: string }) {
  const [target, setTarget] = useState<ShellTarget | null>(null);
  const [error, setError] = useState<string | null>(null);
  // its × ends the app there; it starts again fresh
  const [n, setN] = useState(0);
  const url = `/api/nodes/${device.id}/harness-terminal/${harness}`;
  useEffect(() => {
    let live = true;
    api<{ target: ShellTarget }>("POST", url, { look: true, agentId }).then(
      (r) => live && setTarget(r.target),
      (e) => live && setError((e as Error).message),
    );
    return () => {
      live = false;
    };
  }, [url, agentId]);
  return (
    <div className="mt-5 flex h-[400px] flex-col overflow-hidden rounded-[10px] bg-[#0b0b0c] shadow-[inset_0_0_0_1px_var(--line2)]">
      <div className="flex h-[30px] shrink-0 items-center border-b border-white/10 px-3 font-mono text-[11.5px] text-white/40">
        {harnessInfo(harness)?.settings} — {device.name}
      </div>
      <div className="min-h-0 flex-1 p-1.5">
        {error ? (
          <p className="p-2 text-[13px] text-bad">{error}</p>
        ) : target ? (
          <TerminalPane key={n} bare focused target={target} session={`${harness}-setup`} launch={harness} label="setup" onFocus={() => {}} onClose={() => setN((x) => x + 1)} open={(code) => api<{ url: string }>("POST", url, { agentId, ...(code ? { code } : {}) })} />
        ) : (
          <Loader2 size={15} className="m-2 animate-spin text-white/40" aria-label="Opening" />
        )}
      </div>
    </div>
  );
}
