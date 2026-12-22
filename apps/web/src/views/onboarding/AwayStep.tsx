import { useEffect, useRef, useState } from "react";
import { Check, ChevronLeft, ChevronRight, Cloud, Globe, Laptop, Loader2, Lock, Smartphone } from "lucide-react";
import QRCode from "qrcode";
import { api } from "../../api.ts";
import { onPublicAddress, skipAccess, useAccess, useAccessStore, type AccessInfo } from "../../access.ts";
import { isLocalOnlyHost } from "../../loopback.ts";
import { unavailable } from "../../join.ts";
import { SetupLink } from "../../components/SetupShell.tsx";
import "./ai.css";
import "./stage.css";

/**
 * Whether first run shows "Use Bubble AI away from home". Only the hub's owner can turn it on;
 * a hub that is already reached from outside (a cloud server, a domain, Tailscale) has an
 * address, and an older hub with no reach API has nothing to show.
 */
export function awayStepWanted(o: { owner: boolean; info: AccessInfo | null; failed: boolean; loc?: Pick<Location, "protocol" | "hostname"> }): boolean {
  if (!o.owner || o.failed) return false;
  const loc = o.loc ?? (typeof location === "undefined" ? undefined : location);
  // a cloud server is opened at its public address (often plain http on its IP): it already has one
  if (loc && !isLocalOnlyHost(loc.hostname) && onPublicAddress({ protocol: "https:", hostname: loc.hostname })) return false;
  const info = o.info;
  if (!info) return true;
  return !info.publicUrl && info.cloudflare?.state !== "running";
}

/** The three ticks, read from the hub's Tailscale status. */
export function awayTicks(info: AccessInfo | null) {
  const s = info?.tailscale.state;
  const installed = !!s && s !== "missing";
  const signedIn = s === "running" || s === "stopped" || s === "starting";
  const on = !!info?.publicUrl && !!info.tailscale.serving;
  return { installed, signedIn, on };
}

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
};

const platformName = (p: string | undefined) => (p === "darwin" ? "Mac" : p === "win32" ? "PC" : "computer");

const TAILSCALE_PHONE = "https://tailscale.com/download";
const CLOUDFLARE_TUNNELS = "https://one.dash.cloudflare.com/";
const CLOUDFLARED = "https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/";

/** The hub's port, read from one of its home-network addresses. */
const portOf = (info: AccessInfo | null) => {
  try {
    return new URL(info?.lan[0] ?? "").port || "4747";
  } catch {
    return "4747";
  }
};

/** A QR code for a link, drawn here (nothing leaves the page). */
function Qr({ link, label }: { link: string; label: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void QRCode.toDataURL(link, { margin: 1, width: 360, errorCorrectionLevel: "M", color: { dark: "#0b0b10", light: "#ffffff" } }).then((d) => live && setSrc(d), () => {});
    return () => {
      live = false;
    };
  }, [link]);
  return <span className="block size-[132px] overflow-hidden rounded-[10px] bg-white p-1.5">{src ? <img src={src} alt={label} className="size-full" /> : null}</span>;
}

/** Mac → private link → phone: what this page sets up, without a paragraph about it. */
function Picture({ where, through = "tailscale" }: { where: string; through?: "tailscale" | "cloudflare" | "own" }) {
  return (
    <div className="flex items-center gap-3 text-muted" aria-hidden>
      <span className="flex flex-col items-center gap-1.5">
        <Laptop size={30} strokeWidth={1.5} className="text-ink" />
        <span className="text-[11.5px]">Your {where}</span>
      </span>
      <span className="mb-5 flex items-center gap-2">
        <span className="w-8 border-t border-dashed border-line2" />
        {through === "tailscale" ? tsMark : through === "cloudflare" ? <Cloud size={16} strokeWidth={1.7} /> : <Lock size={14} />}
        <span className="w-8 border-t border-dashed border-line2" />
      </span>
      <span className="flex flex-col items-center gap-1.5">
        <Smartphone size={30} strokeWidth={1.5} className="text-ink" />
        <span className="text-[11.5px]">Your phone</span>
      </span>
    </div>
  );
}

function Back({ onClick, children }: { onClick: () => void; children: string }) {
  return (
    <button type="button" onClick={onClick} className="ob-quiet -mt-2 mb-3 inline-flex items-center gap-1 self-start">
      <ChevronLeft size={15} aria-hidden />
      {children}
    </button>
  );
}

function Option({ icon, title, sub, using, onClick }: { icon: React.ReactNode; title: string; sub: string; using?: boolean; onClick: () => void }) {
  return (
    <li>
      <button type="button" onClick={onClick} className="ai-row flex w-full items-center gap-3 px-3.5 py-2.5 text-left outline-none">
        <span className="ai-icon grid size-9 shrink-0 place-items-center rounded-[10px]">{icon}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14.5px] font-medium leading-5 text-ink">{title}</span>
          <span className="block truncate text-[12.5px] leading-4 text-muted">{sub}</span>
        </span>
        {using ? <span className="text-[12.5px] font-medium text-ok">In use</span> : null}
        <ChevronRight size={15} className="shrink-0 text-faint" aria-hidden />
      </button>
    </li>
  );
}

const tsMark = <span aria-hidden className="inline-block size-[18px] bg-ink" style={{ mask: "url(/harnesses/tailscale.svg) center / contain no-repeat", WebkitMask: "url(/harnesses/tailscale.svg) center / contain no-repeat" }} />;

/**
 * First run, after the AI is picked: "Use it away from home". Tailscale by default, one button for
 * the next step (get it, sign in, turn on), each with a line saying what it does; "What's Tailscale?"
 * for the two-line why. Once there's an address: two QR codes, one for Tailscale on the phone and one
 * for Bubble AI itself. "Use something else" has Cloudflare Tunnel and an address the person already
 * has (a cloud server, their own domain). Arriving here never changes anything by itself.
 */
export function AwayStep({ onDone, settings = false, advanced = false }: { onDone: () => void; /** in Settings: no Not now, and Done instead of Continue */ settings?: boolean; /** Advanced setup: every way at once, Tailscale first */ advanced?: boolean }) {
  const info = useAccess(2500);
  const refresh = useAccessStore((s) => s.refresh);
  const act = useAccessStore((s) => s.act);
  const { installed, signedIn, on } = awayTicks(info);
  // main: the phone page once there's an address, else Tailscale's steps; the rest are other ways in (or switching)
  const [way, setWay] = useState<"main" | "tailscale" | "choose" | "cloudflare" | "own">(advanced ? "choose" : "main");
  const [what, setWhat] = useState(false);
  const [busy, setBusy] = useState<"login" | "on" | "save" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const tried = useRef(false);
  // the person tapped Sign in on this page: once Tailscale says they're in, the address turns on by itself
  const [engaged, setEngaged] = useState(false);
  const where = platformName(info?.hubPlatform);
  const cloudflareOn = info?.cloudflare?.state === "running" && !!info.cloudflare.url;
  const reached = on || cloudflareOn || !!info?.ownUrl;
  const address = info?.publicUrl ?? info?.cloudflare?.url ?? info?.ownUrl ?? null;
  // the one in use (the hub gives out Tailscale's address first, then Cloudflare's, then the owner's own)
  const current: "tailscale" | "cloudflare" | "own" | null = on ? "tailscale" : cloudflareOn ? "cloudflare" : info?.ownUrl ? "own" : null;
  const NAME = { tailscale: "Tailscale", cloudflare: "Cloudflare Tunnel", own: "your own address" } as const;

  /** Switching: the new way is on, so the others go off (one address at a time). */
  const offExcept = async (keep: "tailscale" | "cloudflare" | "own") => {
    const now = useAccessStore.getState().info;
    if (keep !== "tailscale" && now?.tailscale.serving) {
      if (now.tailscale.funnel) await act("unfunnel");
      await act("unserve");
    }
    if (keep !== "cloudflare" && now?.cloudflare?.state === "running") await api("POST", "/api/reach/cloudflare", { action: "stop" });
    if (keep !== "own" && now?.ownUrl) await api("PUT", "/api/reach/address", { url: null });
    await refresh(true);
  };

  // looking again when the person comes back from Tailscale's installer or its sign-in page
  useEffect(() => {
    const look = () => void useAccessStore.getState().refresh(true);
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, []);

  const turnOn = async () => {
    setBusy("on");
    setError(null);
    try {
      let next = useAccessStore.getState().info;
      if (next?.tailscale.state === "stopped") next = await act("up");
      if (next?.tailscale.state === "running" && !next.tailscale.serving) next = await act("serve");
      if (next?.tailscale.error) throw new Error(next.tailscale.error);
      if (next?.tailscale.serving) await offExcept("tailscale");
      setWay("main");
    } catch (e) {
      setError(unavailable(e, "Away from home"));
    } finally {
      setBusy(null);
    }
  };

  // signed in from this page: the address turns on by itself, once
  useEffect(() => {
    if (!engaged || !signedIn || on || tried.current) return;
    tried.current = true;
    void turnOn();
  }, [engaged, signedIn, on]);

  const signIn = async () => {
    setBusy("login");
    setError(null);
    setEngaged(true);
    try {
      const next = await act("login");
      if (next.tailscale.authUrl) window.open(next.tailscale.authUrl, "_blank", "noopener,noreferrer");
    } catch (e) {
      setError(unavailable(e, "Tailscale sign-in"));
    } finally {
      setBusy(null);
    }
  };

  const save = async (run: () => Promise<unknown>, keep: "cloudflare" | "own") => {
    setBusy("save");
    setError(null);
    try {
      await run();
      await offExcept(keep);
      setWay("main");
    } catch (e) {
      setError((e as Error).message.replace(/^(url|token): /, ""));
    } finally {
      setBusy(null);
    }
  };
  const go = (w: typeof way) => (setError(null), setWay(w));
  const notNow = settings ? null : (
    <SetupLink
      onClick={() => {
        skipAccess();
        onDone();
      }}
    >
      Not now
    </SetupLink>
  );

  // --- there's an address: get to it from the phone ------------------------------------------------------------
  if (way === "main" && reached && address)
    return (
      <div className="ai-page flex w-full max-w-[440px] flex-col items-center">
        <h1 className="ob-title text-center">Now on your phone</h1>
        <p className="mt-1.5 text-center text-[14px] text-muted">Scan with its camera.</p>
        <div className="mt-7 flex w-full justify-center gap-6">
          {on ? (
            <div className="flex w-[150px] flex-col items-center text-center">
              <Qr link={TAILSCALE_PHONE} label="Get Tailscale on your phone" />
              <span className="mt-3 text-[13.5px] font-medium">1. Get Tailscale</span>
              <span className="mt-0.5 text-[12px] leading-4 text-muted">Sign in with the same account</span>
            </div>
          ) : null}
          <div className="flex w-[150px] flex-col items-center text-center">
            <Qr link={address} label="Open Bubble AI on your phone" />
            <span className="mt-3 text-[13.5px] font-medium">{on ? "2. Open Bubble AI" : "Open Bubble AI"}</span>
            <span className="mt-0.5 w-full truncate text-[12px] leading-4 text-muted">{hostOf(address)}</span>
          </div>
        </div>
        <button type="button" onClick={onDone} className="ob-primary mt-8 h-11 w-full">
          {settings ? "Done" : "Continue"}
        </button>
        <p className="mt-3 text-center text-[12.5px] text-muted">
          On with {current ? NAME[current] : "your address"}.{" "}
          <button type="button" onClick={() => go("choose")} className="font-medium text-ink underline-offset-2 hover:underline">
            Change
          </button>
        </p>
      </div>
    );

  // --- other ways in --------------------------------------------------------------------------------------------
  if (way === "choose")
    return (
      <div className="ai-page flex w-full max-w-[440px] flex-col items-center">
        {advanced && !reached ? null : <Back onClick={() => go("main")}>{reached ? "Back" : "Tailscale"}</Back>}
        <h1 className="ob-title text-center">{reached ? "Change how you get in" : advanced ? "Use it away from home" : "Other ways in"}</h1>
        {advanced && !reached ? <p className="mt-1.5 text-center text-[14px] text-muted">How your phone reaches your agents.</p> : null}
        <ul role="list" aria-label="Ways to reach Bubble AI" className="ai-list mt-7 w-full">
          <Option icon={tsMark} title="Tailscale" sub="Recommended. Free and private" using={current === "tailscale"} onClick={() => go(current === "tailscale" ? "main" : "tailscale")} />
          <Option icon={<Cloud size={18} strokeWidth={1.7} />} title="Cloudflare Tunnel" sub="Your own web address. Needs a Cloudflare account" using={current === "cloudflare"} onClick={() => go(current === "cloudflare" ? "main" : "cloudflare")} />
          <Option icon={<Globe size={18} strokeWidth={1.7} />} title="I already have an address" sub="A cloud server or your own domain" using={current === "own"} onClick={() => go(current === "own" ? "main" : "own")} />
        </ul>
        <div className="mt-3">{notNow}</div>
      </div>
    );

  if (way === "cloudflare")
    return (
      <div className="ai-page flex w-full max-w-[440px] flex-col items-center">
        <Back onClick={() => go("choose")}>Back</Back>
        <h1 className="ob-title text-center">Cloudflare Tunnel</h1>
        <p className="mt-1.5 text-center text-[13.5px] leading-5 text-muted">
          In Cloudflare, make a tunnel to <span className="text-ink">http://localhost:{portOf(info)}</span>, give it your address, then copy its token.
        </p>
        <form onSubmit={(e) => (e.preventDefault(), void save(() => api("POST", "/api/reach/cloudflare", { action: "start", token: token.trim(), ...(url.trim() ? { url: url.trim() } : {}) }), "cloudflare"))} className="mt-7 flex w-full flex-col gap-3">
          <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://bubble.yourdomain.com" aria-label="Your address" autoComplete="off" spellCheck={false} className="ob-codebox h-11 w-full px-3.5 text-[14px] outline-none" />
          <input value={token} onChange={(e) => setToken(e.target.value)} type="password" placeholder="Tunnel token" aria-label="Tunnel token" autoComplete="off" spellCheck={false} className="ob-codebox h-11 w-full px-3.5 text-[14px] outline-none" />
          {error ? (
            <p role="alert" className="text-center text-[12.5px] text-bad">
              {error}
              {/cloudflared/.test(error) ? (
                <>
                  {" "}
                  <a href={CLOUDFLARED} target="_blank" rel="noreferrer" className="underline">
                    Get cloudflared
                  </a>
                </>
              ) : null}
            </p>
          ) : null}
          <button type="submit" disabled={!token.trim() || !!busy} className="ob-primary h-11 w-full">
            {busy ? <Loader2 size={15} className="animate-spin" aria-hidden /> : null}
            Connect
          </button>
        </form>
        <a href={CLOUDFLARE_TUNNELS} target="_blank" rel="noreferrer" className="ob-quiet mt-2 inline-flex items-center text-muted!">
          Open Cloudflare
        </a>
      </div>
    );

  if (way === "own")
    return (
      <div className="ai-page flex w-full max-w-[440px] flex-col items-center">
        <Back onClick={() => go("choose")}>Back</Back>
        <h1 className="ob-title text-center">Your address</h1>
        <p className="mt-1.5 text-center text-[14px] text-muted">The https address you already open Bubble AI at.</p>
        <form onSubmit={(e) => (e.preventDefault(), void save(() => api("PUT", "/api/reach/address", { url: url.trim() }), "own"))} className="mt-7 flex w-full flex-col gap-3">
          <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://bubble.yourdomain.com" aria-label="Your address" autoComplete="off" spellCheck={false} className="ob-codebox h-11 w-full px-3.5 text-[14px] outline-none" />
          {error ? (
            <p role="alert" className="text-center text-[12.5px] text-bad">
              {error}
            </p>
          ) : null}
          <button type="submit" disabled={!/^https:\/\/.+/.test(url.trim()) || !!busy} className="ob-primary h-11 w-full">
            {busy ? <Loader2 size={15} className="animate-spin" aria-hidden /> : null}
            Save
          </button>
        </form>
      </div>
    );

  // --- Tailscale: one thing to do at a time, each saying what it does ----------------------------------------------
  const step = !info
    ? { label: "Looking for Tailscale", run: () => {}, wait: true, line: null }
    : !installed
      ? { label: "Get Tailscale", run: () => void window.open(info.download, "_blank", "noopener,noreferrer"), line: "Opens the download. This page moves on once it's installed." }
      : !signedIn
        ? { label: "Sign in to Tailscale", run: () => void signIn(), wait: busy === "login", line: "Any Google, Apple or Microsoft account works." }
        : { label: busy === "on" ? "Turning on" : error ? "Try again" : "Turn on", run: () => void turnOn(), wait: busy === "on", line: `Gives this ${where} a private address only your devices can open.` };

  return (
    <div className="ai-page flex w-full max-w-[440px] flex-col items-center">
      {way === "tailscale" ? <Back onClick={() => go("choose")}>Back</Back> : null}
      <div className="mb-7">
        <Picture where={where} />
      </div>
      <h1 className="ob-title text-center">Use it away from home</h1>
      <p className="mt-1.5 text-center text-[14px] text-muted">Reach your agents from your phone, anywhere, with Tailscale.</p>
      <button type="button" disabled={!!step.wait} onClick={step.run} className="ob-primary mt-7 h-11 w-full">
        {step.wait ? <Loader2 size={15} className="animate-spin" aria-hidden /> : null}
        {step.label}
      </button>
      {error ? (
        <p role="alert" className="mt-3 text-center text-[12.5px] text-bad">
          {error}
        </p>
      ) : step.line ? (
        <p className="mt-3 text-center text-[12.5px] text-muted">{step.line}</p>
      ) : null}
      {what ? (
        <p className="mt-4 rounded-[10px] bg-card px-3.5 py-3 text-center text-[13px] leading-5 text-muted">
          Tailscale is a free app that links your own devices privately, as if they were on the same Wi-Fi. Nothing goes on the open internet: only devices signed in to your account can open Bubble AI.
        </p>
      ) : (
        <button type="button" onClick={() => setWhat(true)} className="ob-quiet mt-2 text-muted!">
          What's Tailscale?
        </button>
      )}
      <div className="mt-6 flex items-center gap-1">
        <SetupLink onClick={() => go("choose")}>Use something else</SetupLink>
        <span className="text-faint" aria-hidden>
          ·
        </span>
        {notNow}
      </div>
    </div>
  );
}
