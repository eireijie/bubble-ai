import { useEffect, useRef, useState, type FormEvent } from "react";
import { ChevronRight, ExternalLink, Loader2 } from "lucide-react";
import { MODEL_PROVIDER_INFO, harnessLabel, type ModelConnection, type ModelLogin, type ModelProvider } from "@bubble-ai/core";
import { api } from "../api.ts";
import { useStore } from "../store.ts";
import { PROVIDERS, connectWays, siteName } from "../models.ts";
import { cx } from "./ui.tsx";
import { PasswordInput } from "./PasswordInput.tsx";
import { canReadClipboard, pasteHereLine, readClipboard } from "../harness-signin.ts";
import { copyText } from "../clipboard.ts";

/**
 * Connect a model once: a sign-in (one of the person's devices runs the provider's own sign-in and
 * shows a link and a code here) or an API key the hub checks with the provider. Every agent can
 * then use it, on any computer, in any harness that runs it.
 */
export function ConnectModel({ provider: fixed, big, bare, keyOnly, onDone }: { provider?: ModelProvider; big?: boolean; /** no longer changes anything: every connect form is the plain one */ bare?: boolean; /** for an app that can only use a key (Pi can't use a Claude sign-in) */ keyOnly?: boolean; onDone: (connectionId: string | null) => void }) {
  const [provider, setProvider] = useState<ModelProvider | null>(fixed ?? null);
  if (!provider)
    return (
      <div className="space-y-1" role="list" aria-label="Providers">
        {PROVIDERS.map((p) => (
          <button key={p.id} type="button" onClick={() => setProvider(p.id)} className={cx("w-full flex items-center gap-2 rounded-lg px-2.5 text-left hover:bg-hover", big ? "min-h-12 text-[15px]" : "min-h-9 text-[13px]")}>
            <span className="font-medium">{p.label}</span>
            <span className="text-[12px] text-faint">{p.signIn?.length ? "Sign in or API key" : "API key"}</span>
            <ChevronRight size={13} className="ml-auto text-faint" />
          </button>
        ))}
      </div>
    );
  return <ConnectProvider key={provider} provider={provider} big={big} keyOnly={keyOnly} onDone={onDone} />;
}

function ConnectProvider({ provider, big, keyOnly, onDone }: { provider: ModelProvider; big?: boolean; keyOnly?: boolean; onDone: (connectionId: string | null) => void }) {
  const info = MODEL_PROVIDER_INFO[provider];
  if (provider === "custom") return <OtherAIForm onDone={onDone} />;
  const ways = keyOnly ? (["key"] as const) : connectWays(info);
  const [way, setWay] = useState<"oauth" | "key">(ways[0]);
  return (
    <div className="flex w-full flex-col items-stretch">
      {way === "oauth" ? <SignIn provider={provider} onDone={onDone} /> : <KeyForm provider={provider} onDone={onDone} />}
      {ways.length > 1 && (
        <button type="button" onClick={() => setWay(way === "oauth" ? "key" : "oauth")} className="ob-quiet mt-3 self-center">
          {way === "oauth" ? "Use an API key instead" : `Sign in with ${info.label} instead`}
        </button>
      )}
    </div>
  );
}

function SignIn({ provider, onDone }: { provider: ModelProvider; onDone: (connectionId: string | null) => void }) {
  const info = MODEL_PROVIDER_INFO[provider];
  const [loginId, setLoginId] = useState<string | null>(null);
  const [first, setFirst] = useState<ModelLogin | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [paste, setPaste] = useState("");
  const [sending, setSending] = useState(false);
  // a code went to the sign-in and it hasn't answered yet
  const [checking, setChecking] = useState(false);
  const [copied, setCopied] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const pushed = useStore((s) => (loginId ? s.modelLogins[loginId] : undefined));
  const [polled, setPolled] = useState<ModelLogin | null>(null);
  const login = pushed ?? polled ?? first;
  const started = useRef<number | null>(null);
  const finished = useRef(false);

  // start once per attempt (a second effect run in development mustn't start a second sign-in)
  useEffect(() => {
    if (started.current === attempt) return;
    started.current = attempt;
    setError(null);
    setFirst(null);
    setPolled(null);
    api<ModelLogin & { nodeId: string }>("POST", "/api/model-connections/login", { provider }).then(
      (l) => (setFirst(l), setLoginId(l.id)),
      (e) => setError((e as Error).message),
    );
  }, [provider, attempt]);

  // the socket brings progress; poll too, in case it's down
  useEffect(() => {
    if (!loginId || login?.status !== "running") return;
    const t = setInterval(() => void api<ModelLogin>("GET", `/api/model-connections/login/${loginId}`).then(setPolled, () => {}), 2500);
    return () => clearInterval(t);
  }, [loginId, login?.status]);

  useEffect(() => {
    if (login?.status === "done" && !finished.current) {
      finished.current = true;
      onDone(login.connectionId ?? null);
    }
  }, [login?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  // leaving before it's done stops it on the device
  const live = useRef<{ id: string | null; running: boolean }>({ id: null, running: false });
  live.current = { id: loginId, running: login?.status === "running" };
  useEffect(
    () => () => {
      if (live.current.id && live.current.running) void api("DELETE", `/api/model-connections/login/${live.current.id}`).catch(() => {});
    },
    [],
  );

  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!loginId || !paste.trim()) return;
    setSending(true);
    try {
      setPolled(await api<ModelLogin>("POST", `/api/model-connections/login/${loginId}/input`, { text: paste.trim() }));
      setPaste("");
      setChecking(true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSending(false);
    }
  };
  const copy = async () => {
    if (!login?.code) return;
    try {
      await copyText(login.code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {}
  };
  // its answer: a turned-down code comes back as a problem while the sign-in keeps going
  const problem = login?.status === "running" ? login.error : undefined;
  useEffect(() => {
    if (problem) setChecking(false);
  }, [problem]);
  const site = siteName(login?.url ?? info.site);

  // one thing to do at a time, no box around it
    const failed = (error && !login) || login?.status === "failed";
    if (failed)
      return (
        <div className="flex flex-col items-center gap-3 text-center">
          <p role="alert" className="text-[13.5px] leading-snug text-bad">{login?.error ?? error ?? "The sign-in stopped."}</p>
          <button type="button" onClick={() => (setLoginId(null), setAttempt((a) => a + 1))} className="ob-primary h-11 w-full">
            Try again
          </button>
        </div>
      );
    if (login?.status === "done") return <p className="text-center text-[14px] text-ok">Connected</p>;
    if (!login?.url)
      return (
        <button type="button" disabled className="ob-primary h-11 w-full">
          <Loader2 size={15} className="animate-spin" aria-hidden /> Starting
        </button>
      );
    return (
      <div className="flex flex-col items-stretch gap-3" aria-live="polite">
        {login.code ? (
          <button type="button" onClick={copy} className="mb-1 flex flex-col items-center gap-1 rounded-xl py-2 hover:bg-hover" aria-label={`Code ${login.code}, copy it`}>
            <span className="font-mono text-[28px] font-semibold tracking-[0.14em] select-all">{login.code}</span>
            <span className="text-[12.5px] text-muted">{copied ? "Copied" : "Tap to copy, then enter it there"}</span>
          </button>
        ) : null}
        <a href={login.url} target="_blank" rel="noreferrer" className="ob-primary h-11 w-full">
          {login.wantsInput || login.code ? `Open ${site}` : `Sign in on ${site}`}
          <ExternalLink size={14} aria-hidden />
        </a>
        {login.wantsInput ? (
          <form onSubmit={send} className="ob-codebox flex h-11 items-center">
            <input value={paste} onChange={(e) => setPaste(e.target.value)} placeholder={`Paste the code from ${site}`} aria-label={`Code from ${site}`} autoComplete="off" spellCheck={false} className="h-full min-w-0 flex-1 bg-transparent px-3.5 text-[14px] outline-none" />
            {canReadClipboard() && !paste.trim() ? (
              <button type="button" onClick={() => void readClipboard().then((t) => t && setPaste(t))} className="mr-1.5 h-8 rounded-md px-3 text-[13px] font-medium text-muted hover:bg-hover hover:text-ink">
                Paste
              </button>
            ) : (
              <button type="submit" disabled={!paste.trim() || sending || (checking && !problem)} className="mr-1.5 inline-flex h-8 items-center gap-1.5 rounded-md bg-ink px-3 text-[13px] font-semibold text-panel disabled:opacity-40">
                {sending || (checking && !problem) ? <Loader2 size={13} className="animate-spin" aria-label="Checking" /> : "Connect"}
              </button>
            )}
          </form>
        ) : (
          <p className="flex items-center justify-center gap-2 text-[12.5px] text-muted">
            <Loader2 size={12} className="animate-spin" aria-hidden /> Connects by itself once you're signed in
          </p>
        )}
        {(problem || error) && (
          <p role="alert" className="text-center text-[12.5px] leading-snug text-bad">
            {problem ?? error}
          </p>
        )}
      </div>
    );
}

function KeyForm({ provider, onDone }: { provider: ModelProvider; onDone: (connectionId: string | null) => void }) {
  const info = MODEL_PROVIDER_INFO[provider];
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!key.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const c = await api<ModelConnection>("POST", "/api/model-connections", { provider, kind: "key", key: key.trim() });
      onDone(c.id);
    } catch (err) {
      const m = (err as Error).message.replace(/^key: /, "");
      setError(m.charAt(0).toUpperCase() + m.slice(1));
    } finally {
      setBusy(false);
    }
  };
    return (
    <form onSubmit={submit} className="flex flex-col items-stretch gap-3">
      <PasswordInput
        value={key}
        onChange={(e) => (setKey(e.target.value), setError(null))}
        placeholder={`${info.label} API key`}
        aria-label={`${info.label} API key`}
        autoComplete="off"
        spellCheck={false}
        className="ob-codebox h-11 w-full px-3.5 text-[14px] outline-none"
      />
      {error && <p role="alert" className="text-center text-[12.5px] leading-snug text-bad">{error}</p>}
      <button type="submit" disabled={!key.trim() || busy} className="ob-primary h-11 w-full">
        {busy && <Loader2 size={14} className="animate-spin" aria-hidden />}
        {busy ? "Checking" : "Connect"}
      </button>
      {info.keyUrl ? (
        <a href={info.keyUrl} target="_blank" rel="noreferrer" className="ob-quiet inline-flex items-center self-center text-muted!">
          Get a key from {siteName(info.keyUrl)}
        </a>
      ) : null}
    </form>
    );
}

/**
 * Other AI (owner, 2026-12-08: "every single model, even ones we don't know about"): any AI that
 * answers the OpenAI-style API. A few known ones fill in the address; anything else is typed. Its
 * models are read from the address once it's filled in; a local one the hub can't reach is typed.
 */
export const OTHER_AI_PRESETS: { id: string; label: string; baseUrl: string; key: boolean; model?: string; keyUrl?: string }[] = [
  { id: "deepseek", label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", key: true, model: "deepseek-chat", keyUrl: "https://platform.deepseek.com/api_keys" },
  { id: "ollama", label: "Ollama", baseUrl: "http://localhost:11434/v1", key: false },
  { id: "lmstudio", label: "LM Studio", baseUrl: "http://localhost:1234/v1", key: false },
  { id: "groq", label: "Groq", baseUrl: "https://api.groq.com/openai/v1", key: true, keyUrl: "https://console.groq.com/keys" },
  { id: "together", label: "Together", baseUrl: "https://api.together.xyz/v1", key: true, keyUrl: "https://api.together.ai/settings/api-keys" },
  { id: "other", label: "Other", baseUrl: "", key: true },
];

function OtherAIForm({ onDone }: { onDone: (connectionId: string | null) => void }) {
  const [preset, setPreset] = useState(OTHER_AI_PRESETS[0]);
  const [baseUrl, setBaseUrl] = useState(OTHER_AI_PRESETS[0].baseUrl);
  const [key, setKey] = useState("");
  const [model, setModel] = useState(OTHER_AI_PRESETS[0].model ?? "");
  const [models, setModels] = useState<string[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = "ob-codebox h-11 w-full px-3.5 text-[14px] outline-none";
  const pick = (p: (typeof OTHER_AI_PRESETS)[number]) => {
    setPreset(p);
    setBaseUrl(p.baseUrl);
    setModel(p.model ?? "");
    setModels([]);
    setNote(null);
    setError(null);
  };
  // its models, once there's an address (and a key, when it needs one)
  const looked = useRef("");
  useEffect(() => {
    const at = baseUrl.trim();
    if (!/^https?:\/\/.+/.test(at) || (preset.key && preset.id !== "other" && !key.trim())) return;
    const ask = `${at}|${key.trim()}`;
    const t = setTimeout(() => {
      if (looked.current === ask) return;
      looked.current = ask;
      void api<{ models: string[]; reached: boolean; local?: boolean }>("POST", "/api/model-connections/other", { baseUrl: at, ...(key.trim() ? { key: key.trim() } : {}), look: true })
        .then((r) => {
          setModels(r.models);
          if (r.models.length && !r.models.includes(model)) setModel(r.models[0]);
          setNote(r.reached ? null : r.local ? "Couldn't reach it from here. That's fine if it runs on the agent's computer: type the model's name." : "Couldn't reach it. Check the address; it usually ends in /v1.");
          setError(null);
        })
        .catch((err) => setError((err as Error).message.replace(/^key: /, "").replace(/^./, (c) => c.toUpperCase())));
    }, 500);
    return () => clearTimeout(t);
  }, [baseUrl, key, preset.key]); // eslint-disable-line react-hooks/exhaustive-deps
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!baseUrl.trim() || !model.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const c = await api<ModelConnection>("POST", "/api/model-connections/other", { baseUrl: baseUrl.trim(), model: model.trim(), ...(key.trim() ? { key: key.trim() } : {}), ...(preset.id !== "other" ? { label: preset.label } : {}) });
      onDone(c.id);
    } catch (err) {
      const m = (err as Error).message.replace(/^(key|baseUrl|model): /, "");
      setError(m.charAt(0).toUpperCase() + m.slice(1));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className="flex flex-col items-stretch gap-3">
      <div role="radiogroup" aria-label="Which AI" className="flex flex-wrap justify-center gap-1.5">
        {OTHER_AI_PRESETS.map((p) => (
          <button key={p.id} type="button" role="radio" aria-checked={preset.id === p.id} onClick={() => pick(p)} className={cx("h-7 rounded-full px-3 text-[12.5px] font-medium", preset.id === p.id ? "bg-ink text-panel" : "text-muted shadow-[inset_0_0_0_1px_var(--line2)] hover:text-ink")}>
            {p.label}
          </button>
        ))}
      </div>
      {preset.id === "other" || !preset.baseUrl ? (
        <input value={baseUrl} onChange={(e) => (setBaseUrl(e.target.value), setError(null))} placeholder="https://…/v1" aria-label="Address" autoComplete="off" spellCheck={false} className={field} />
      ) : (
        <p className="truncate text-center text-[12.5px] text-faint">{baseUrl.replace(/^https?:\/\//, "")}</p>
      )}
      {preset.key && (
        <PasswordInput value={key} onChange={(e) => (setKey(e.target.value), setError(null))} placeholder={preset.id === "other" ? "API key (if it needs one)" : `${preset.label} API key`} aria-label="API key" autoComplete="off" spellCheck={false} className={field} />
      )}
      {models.length ? (
        <select value={model} onChange={(e) => setModel(e.target.value)} aria-label="Model" className={cx(field, "appearance-auto")}>
          {models.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
      ) : (
        <input value={model} onChange={(e) => setModel(e.target.value)} placeholder={preset.id === "ollama" ? "Model, like llama3.2" : "Model name"} aria-label="Model" autoComplete="off" spellCheck={false} className={field} />
      )}
      {note && <p className="text-center text-[12.5px] leading-snug text-muted">{note}</p>}
      {error && <p role="alert" className="text-center text-[12.5px] leading-snug text-bad">{error}</p>}
      <button type="submit" disabled={!baseUrl.trim() || !model.trim() || busy} className="ob-primary h-11 w-full">
        {busy && <Loader2 size={14} className="animate-spin" aria-hidden />}
        {busy ? "Checking" : "Connect"}
      </button>
      {preset.keyUrl && (
        <a href={preset.keyUrl} target="_blank" rel="noreferrer" className="ob-quiet inline-flex items-center self-center text-muted!">
          Get a key from {siteName(preset.keyUrl)}
        </a>
      )}
    </form>
  );
}
