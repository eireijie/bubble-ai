import { useEffect, useRef, useState } from "react";
import { Check, Loader2 } from "lucide-react";
import type { AppleApp, ConnectSuggestion, Connector, LinkedApps } from "@bubble-ai/core";
import { api } from "../api.ts";
import { connectApps } from "../appSignIn.ts";
import { AppTile } from "./MarketParts.tsx";
import { AppleIcon } from "./AppleParts.tsx";
import { cx } from "./ui.tsx";

/**
 * The apps an agent suggests connecting (a "connect" message part, hub setup-picks.ts): each with
 * its reason and a one-tap Connect that opens the app's own sign-in page and says when it's done.
 * Composio, always recommended, carries a "Recommended" mark. Nothing here sees a password.
 */

type State = "idle" | "out" | "on" | { error: string };

/** Already connected: signed in, or made with its key. */
export function isConnected(c: Pick<Connector, "catalogId" | "auth">, id: string): boolean {
  return c.catalogId === id && (c.auth ? c.auth.signedIn : true);
}

/** An app hub (Composio) that's connected but has no apps picked inside it yet. */
export const noAppsPicked = (c: Pick<Connector, "linkedApps"> | undefined) => c?.linkedApps?.picked === false;

/**
 * "Pick apps": opens the app hub's own page (Composio's) in a new tab; back here, it asks the hub
 * again which apps are picked and hands the answer on.
 */
export function PickApps({ connector, onBack, label = "Pick apps", app }: { connector: Pick<Connector, "id" | "name" | "linkedApps">; onBack: (linked: LinkedApps | null) => void; label?: string; /** the one app to pick there, for its button's name */ app?: string }) {
  const url = connector.linkedApps?.pickUrl;
  if (!url) return null;
  const open = () => {
    const back = () => {
      window.removeEventListener("focus", back);
      api<{ linkedApps: LinkedApps | null }>("GET", `/api/connectors/${connector.id}/linked-apps`).then((r) => onBack(r.linkedApps), () => {});
    };
    window.addEventListener("focus", back);
  };
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      onClick={open}
      aria-label={app ? `Connect ${app} in ${connector.name}` : `Pick apps in ${connector.name}`}
      className="inline-flex h-8 shrink-0 items-center rounded-lg bg-panel px-3 text-[13.5px] font-semibold text-ink no-underline shadow-[inset_0_0_0_1px_var(--line2)] outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/40"
    >
      {label}
    </a>
  );
}

/** A Mac's Apple app, as an agent suggests it ("apple-calendar"): added on the Mac, no sign-in. */
export const appleOf = (id: string): AppleApp | null => (id.startsWith("apple-") ? (id.slice(6) as AppleApp) : null);

/** An app reached through Composio ("composio:metaads"): connected by picking it inside Composio. */
export const viaComposio = (a: Pick<ConnectSuggestion, "id" | "via">) => a.via === "composio" || a.id.startsWith("composio:");

/** Whether Composio's own list of picked apps has this one in it. */
export function pickedIn(c: Pick<Connector, "linkedApps"> | undefined, a: Pick<ConnectSuggestion, "id" | "name">): boolean {
  const slug = a.id.replace(/^composio:/, "").replace(/_/g, "");
  const name = a.name.toLowerCase().replace(/[^a-z0-9]/g, "");
  return !!c?.linkedApps?.names.some((n) => {
    const x = n.toLowerCase().replace(/[^a-z0-9]/g, "");
    return x === slug || x === name;
  });
}

export function ConnectCard({ apps, onApple, className }: { apps: ConnectSuggestion[]; /** after an Apple app is added (first run points Apple at this Mac) */ onApple?: (app: AppleApp) => Promise<void>; className?: string }) {
  const [conn, setConn] = useState<Record<string, State>>({});
  // the connectors these apps made, for an app hub's "No apps picked yet"
  const [made, setMade] = useState<Connector[]>([]);
  const tries = useRef<Record<string, number>>({});
  const loadMade = () => api<Connector[]>("GET", "/api/connectors").then((list) => (setMade(list), list));
  useEffect(() => {
    let live = true;
    // anything already connected shows so
    loadMade().then(
      (list) => live && setConn((c) => ({ ...Object.fromEntries(apps.filter((a) => list.some((x) => (viaComposio(a) ? isConnected(x, "composio") && pickedIn(x, a) : isConnected(x, a.id)))).map((a) => [a.id, "on" as const])), ...c })),
      () => {},
    );
    return () => {
      live = false;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const signIn = async (id: string) => {
    const apple = appleOf(id);
    if (apple) {
      setConn((c) => ({ ...c, [id]: "out" }));
      try {
        await api("POST", "/api/apple/add", { apps: [apple] });
        await onApple?.(apple);
        setConn((c) => ({ ...c, [id]: "on" }));
      } catch (e) {
        setConn((c) => ({ ...c, [id]: { error: e instanceof Error ? e.message : "Couldn't add it" } }));
      }
      return;
    }
    const via = apps.find((a) => a.id === id && viaComposio(a));
    const n = (tries.current[id] = (tries.current[id] ?? 0) + 1);
    setConn((c) => ({ ...c, [id]: "out" }));
    if (via) {
      // signed in to Composio, the row turns into its "Connect" link to Composio's page, where this app is picked
      const r = await connectApps(["composio"]);
      if (tries.current[id] !== n) return;
      if (!r.ok) return setConn((c) => ({ ...c, [id]: { error: r.error } }));
      setConn((c) => ({ ...c, [id]: "idle", composio: "on" }));
      const cz = (await loadMade().catch(() => [] as Connector[])).find((x) => isConnected(x, "composio"));
      if (cz) api<{ linkedApps: LinkedApps | null }>("GET", `/api/connectors/${cz.id}/linked-apps`).then((v) => setMade((m) => m.map((x) => (x.id === cz.id ? { ...x, linkedApps: v.linkedApps } : x))), () => {});
      return;
    }
    const r = await connectApps([id]);
    if (tries.current[id] !== n) return;
    setConn((c) => ({ ...c, [id]: r.ok ? "on" : { error: r.error } }));
    if (!r.ok) return;
    // an app hub: whether anything is picked inside it yet
    const hub = (await loadMade().catch(() => [] as Connector[])).find((x) => isConnected(x, id) && x.linkedApps !== undefined);
    if (hub) api<{ linkedApps: LinkedApps | null }>("GET", `/api/connectors/${hub.id}/linked-apps`).then((v) => setMade((m) => m.map((x) => (x.id === hub.id ? { ...x, linkedApps: v.linkedApps } : x))), () => {});
  };
  const cancel = (id: string) => {
    tries.current[id] = (tries.current[id] ?? 0) + 1;
    setConn((c) => ({ ...c, [id]: "idle" }));
  };

  if (!apps.length) return null;
  return (
    <div className={cx("mt-1.5 w-full max-w-md overflow-hidden rounded-[14px] bg-card", className)} role="list" aria-label="Apps to connect">
      {apps.map((a, i) => {
        const state = conn[a.id] ?? "idle";
        const hub = state === "on" && !viaComposio(a) ? made.find((x) => isConnected(x, a.id) && noAppsPicked(x)) : undefined;
        // through Composio: once Composio is in, this app is picked on Composio's page
        const cz = viaComposio(a) && state !== "on" && typeof state !== "object" ? made.find((x) => isConnected(x, "composio") && x.linkedApps?.pickUrl) : undefined;
        const onCz = (v: LinkedApps | null) => {
          setMade((m) => m.map((x) => (x.id === cz!.id ? { ...x, linkedApps: v } : x)));
          if (pickedIn({ linkedApps: v ?? undefined }, a)) setConn((c) => ({ ...c, [a.id]: "on" }));
        };
        return (
          <div key={a.id} role="listitem" className={cx("flex min-h-[60px] items-center gap-3 px-3.5 py-2.5", i > 0 && "shadow-[inset_0_1px_0_var(--line)]")}>
            {/* the always-recommended one connects many apps: the same tile as on the Automation shelf */}
            {appleOf(a.id) ? <AppleIcon app={appleOf(a.id)!} size={34} /> : <AppTile name={a.name} category={a.recommended ? "Automation" : undefined} size={34} />}
            <span className="min-w-0 flex-1">
              {/* on a phone the mark goes under the name rather than cutting it short */}
              <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                <span className="text-[15px] font-semibold leading-5">{a.name}</span>
                {viaComposio(a) && <span className="shrink-0 text-[12px] text-muted">via Composio</span>}
                {a.recommended && <span className="shrink-0 rounded-[5px] px-1.5 py-px text-[11px] font-semibold text-wisp shadow-[inset_0_0_0_1px_currentColor]">Recommended</span>}
              </span>
              <span className={cx("block text-[13px] leading-[17px]", typeof state === "object" ? "text-bad" : "text-muted")}>{typeof state === "object" ? state.error : hub ? "Connected · No apps picked yet" : a.why}</span>
            </span>
            {hub ? (
              <PickApps connector={hub} onBack={(v) => setMade((m) => m.map((x) => (x.id === hub.id ? { ...x, linkedApps: v } : x)))} />
            ) : cz ? (
              <PickApps connector={cz} label="Connect" app={a.name} onBack={onCz} />
            ) : state === "on" ? (
              <span className="flex shrink-0 items-center gap-1 text-[13.5px] font-semibold text-ok">
                <Check size={15} strokeWidth={2.8} aria-hidden />
                {appleOf(a.id) ? "Added" : "Connected"}
              </span>
            ) : state === "out" ? (
              <span className="flex shrink-0 items-center gap-1.5 text-[13px] text-muted" role="status">
                <Loader2 size={14} className="animate-spin" aria-label="Finish signing in in your browser" />
                <button type="button" onClick={() => cancel(a.id)} className="h-8 rounded-lg px-2 text-[13px] text-muted outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-ring/40">
                  Cancel
                </button>
              </span>
            ) : (
              <button
                type="button"
                onClick={() => void signIn(a.id)}
                aria-label={`${typeof state === "object" ? "Try again" : appleOf(a.id) ? "Add" : "Connect"} ${a.name}`}
                className="h-8 shrink-0 rounded-lg bg-panel px-3 text-[13.5px] font-semibold text-ink shadow-[inset_0_0_0_1px_var(--line2)] outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring/40"
              >
                {typeof state === "object" ? "Try again" : appleOf(a.id) ? "Add" : "Connect"}
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
