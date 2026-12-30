import { useState } from "react";
import { Copy, MoreHorizontal } from "lucide-react";
import { OwnRemoteDesktop, REMOTE_APPS, formatRustdeskId, remoteDesktopLink, type RemoteApp } from "@bubble-ai/core";
import { api } from "../api.ts";
import { copyText } from "../clipboard.ts";
import { ConfirmDialog } from "../components/InboxParts.tsx";
import { KitCard, KitRow, Label, PillButton, RoundButton } from "../components/kit.tsx";
import { toBody } from "../overlays.ts";
import { Menu, cx } from "../components/ui.tsx";
import type { NodeInfo } from "./deviceBits.tsx";

/**
 * Using a device from somewhere else, through the remote desktop app its owner likes. Bubble AI
 * only keeps that app's ID, address or link and opens it: the app has its own sign-in, and no
 * password is ever asked for here. Only the device's owner sees any of this.
 */

/** The four with a row of their own. */
export const MAIN_APPS: RemoteApp[] = ["rustdesk", "teamviewer", "anydesk", "chrome"];
/** The rest, behind "Something else". */
export const OTHER_APPS: RemoteApp[] = ["rdp", "screen-sharing", "vnc", "other"];

/** Each app's own official download page. */
export const DOWNLOAD: Partial<Record<RemoteApp, string>> = {
  rustdesk: "https://rustdesk.com/download",
  teamviewer: "https://www.teamviewer.com/en/download/",
  anydesk: "https://anydesk.com/en/downloads",
  chrome: "https://remotedesktop.google.com/access",
};

/** What to paste, by kind of field. */
const ASK = {
  id: { what: "ID", example: "123 456 789" },
  address: { what: "address", example: "shop-pc.local or 192.168.1.20" },
  link: { what: "link", example: "https://…" },
} as const;

/** Everything saved for a device; a hub from before there could be several sends just the one. */
export const savedApps = (n: Pick<NodeInfo, "remoteDesktop" | "remoteDesktops">): OwnRemoteDesktop[] => n.remoteDesktops ?? (n.remoteDesktop ? [n.remoteDesktop] : []);

/** One app on one device: what's saved, the ID to connect with, and whether the device said it has it. */
export function appState(n: NodeInfo, app: RemoteApp) {
  const own = savedApps(n).find((r) => r.app === app);
  // RustDesk set up at the device tells us its own ID, so nobody types it
  const reported = app === "rustdesk" ? n.capabilities?.rustdesk?.id : undefined;
  const value = own?.value ?? reported;
  const label = app === "other" && own?.name ? own.name : REMOTE_APPS[app].label;
  return { app, own, value, label, installed: !!reported || !!n.capabilities?.remoteApps?.includes(app) };
}

/** What was typed, checked by the hub's own rule. IDs are often copied with spaces ("123 456 789"). */
export function readApp(app: RemoteApp, typed: string, name = ""): { ok: OwnRemoteDesktop } | { error: string } {
  const value = REMOTE_APPS[app].field === "id" ? typed.replace(/\s+/g, "") : typed.trim();
  const r = OwnRemoteDesktop.safeParse({ app, value, ...(app === "other" && name.trim() ? { name: name.trim() } : {}) });
  return r.success ? { ok: r.data } : { error: r.error.issues[0]?.message ?? "Check what you entered." };
}

/** Open the other app. A real link click, which the desktop app and browsers both hand to the app. */
function openLink(link: string) {
  const a = document.createElement("a");
  a.href = link;
  if (link.startsWith("https:")) a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.click();
}

function useSave(n: NodeInfo, onChange: () => void) {
  const [error, setError] = useState<string | null>(null);
  const put = async (list: OwnRemoteDesktop[]) => {
    setError(null);
    try {
      await api("PATCH", `/api/nodes/${n.id}`, { remoteDesktops: list });
      onChange();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    }
  };
  return { error, save: (r: OwnRemoteDesktop) => put([...savedApps(n).filter((x) => x.app !== r.app), r]), remove: (app: RemoteApp) => put(savedApps(n).filter((x) => x.app !== app)) };
}

/** The box under a row for its ID, address or link. */
function AskFor({ app, submit, current, onDone, onSave }: { app: RemoteApp; submit: "Connect" | "Save"; current?: OwnRemoteDesktop; onDone: () => void; onSave: (r: OwnRemoteDesktop) => Promise<boolean> }) {
  const [value, setValue] = useState(current?.value ?? "");
  const [name, setName] = useState(current?.name ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ask = ASK[REMOTE_APPS[app].field];
  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    const r = readApp(app, value, name);
    if ("error" in r) return setError(r.error);
    // opened now, while it still counts as the click: after saving, a browser would block it
    const link = submit === "Connect" ? remoteDesktopLink(r.ok) : null;
    if (link) openLink(link);
    setBusy(true);
    if (await onSave(r.ok)) return onDone();
    setBusy(false);
  };
  return (
    <form className="cp-form" onSubmit={send}>
      {app === "other" && <input className="cp-input" aria-label="Its name" placeholder="Its name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />}
      <input className="cp-input" aria-label={`${REMOTE_APPS[app].label} ${ask.what}`} aria-invalid={!!error} autoFocus placeholder={app === "chrome" ? DOWNLOAD.chrome : `Its ${ask.what}, like ${ask.example}`} value={value} onChange={(e) => (setValue(e.target.value), setError(null))} />
      <PillButton type="submit" main disabled={busy || !value.trim()}>
        {submit}
      </PillButton>
      {error && (
        <p role="alert" className="cp-error">
          {error}
        </p>
      )}
    </form>
  );
}

/** One app: Connect when there's something to connect with (or the device has the app), else Set up. */
function AppRow({ node: n, app, save }: { node: NodeInfo; app: RemoteApp; save: (r: OwnRemoteDesktop) => Promise<boolean> }) {
  const s = appState(n, app);
  const [asking, setAsking] = useState(false);
  const [copied, setCopied] = useState(false);
  const link = s.value ? remoteDesktopLink({ app, value: s.value }) : null;
  const copy = async () => {
    await copyText(s.value!).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  const setUp = () => {
    if (!asking && DOWNLOAD[app]) window.open(DOWNLOAD[app], "_blank", "noopener,noreferrer");
    setAsking(!asking);
  };
  return (
    <div>
      <KitRow
        label={s.label}
        sub={s.installed ? "Installed" : undefined}
        tone="ok"
        end={
          s.value ? (
            link ? (
              <a className="kit-pill is-main" href={link} target={link.startsWith("https:") ? "_blank" : undefined} rel="noopener noreferrer" aria-label={`Connect with ${s.label}`}>
                Connect
              </a>
            ) : (
              <PillButton main onClick={() => void copy()} aria-label={`Copy the ${s.label} ID`}>
                {copied ? "Copied" : "Copy ID"}
              </PillButton>
            )
          ) : s.installed ? (
            <PillButton main aria-expanded={asking} onClick={() => setAsking(!asking)} aria-label={`Connect with ${s.label}`}>
              Connect
            </PillButton>
          ) : (
            <PillButton aria-expanded={asking} onClick={setUp} aria-label={`${DOWNLOAD[app] ? "Set up" : "Add"} ${s.label}`}>
              {DOWNLOAD[app] ? "Set up" : "Add"}
            </PillButton>
          )
        }
      />
      {asking && !s.value && <AskFor app={app} submit={s.installed ? "Connect" : "Save"} onDone={() => setAsking(false)} onSave={save} />}
    </div>
  );
}

/** The section on a device's page. */
export function RemoteApps({ node: n, onChange, onOther }: { node: NodeInfo; onChange: () => void; onOther: () => void }) {
  const { save, error } = useSave(n, onChange);
  const word = wordFor(n.capabilities?.platform);
  const others = OTHER_APPS.map((a) => appState(n, a)).filter((s) => s.value || s.installed);
  return (
    <>
      <Label className="cp-label">{`Use this ${word} from somewhere else`}</Label>
      <KitCard>
        {MAIN_APPS.map((app) => (
          <AppRow key={app} node={n} app={app} save={save} />
        ))}
        {others.length > 0 && <KitRow label="Something else" sub={others.map((s) => s.label).join(", ")} onClick={onOther} />}
      </KitCard>
      {error && (
        <p role="alert" className="cp-error">
          {error}
        </p>
      )}
      <p className="cp-foot">Each opens in its own app, with its own sign-in.</p>
    </>
  );
}

/** The other apps: the ones in use or found first. */
export function OtherApps({ node: n, onChange }: { node: NodeInfo; onChange: () => void }) {
  const { save, error } = useSave(n, onChange);
  const used = (a: RemoteApp) => Number(!!(appState(n, a).value || appState(n, a).installed));
  return (
    <>
      <KitCard>
        {[...OTHER_APPS].sort((a, b) => used(b) - used(a)).map((app) => (
          <AppRow key={app} node={n} app={app} save={save} />
        ))}
      </KitCard>
      {error && (
        <p role="alert" className="cp-error">
          {error}
        </p>
      )}
      <p className="cp-foot">Each opens in its own app, with its own sign-in.</p>
    </>
  );
}

/** What's saved, to read, copy, change or take off this page. The app itself isn't touched. */
export function SavedIds({ node: n, onChange }: { node: NodeInfo; onChange: () => void }) {
  const { save, remove, error } = useSave(n, onChange);
  const [editing, setEditing] = useState<RemoteApp | null>(null);
  const [removing, setRemoving] = useState<RemoteApp | null>(null);
  const [copied, setCopied] = useState<RemoteApp | null>(null);
  const list = [...MAIN_APPS, ...OTHER_APPS].map((a) => appState(n, a)).filter((s) => s.value);
  const copy = async (app: RemoteApp, value: string) => {
    await copyText(value).catch(() => {});
    setCopied(app);
    setTimeout(() => setCopied(null), 1500);
  };
  return (
    <>
      {!list.length && <p className="cp-foot">Nothing saved.</p>}
      {list.length > 0 && (
        <KitCard>
          {list.map((s) => (
            <div key={s.app}>
              <KitRow
                label={s.label}
                sub={<span className={cx("block break-all tabular-nums")}>{REMOTE_APPS[s.app].field === "id" ? formatRustdeskId(s.value!) : s.value}</span>}
                end={
                  <>
                    <PillButton onClick={() => void copy(s.app, s.value!)} aria-label={`Copy the ${s.label} ${ASK[REMOTE_APPS[s.app].field].what}`} icon={<Copy size={14} strokeWidth={1.8} aria-hidden />}>
                      {copied === s.app ? "Copied" : "Copy"}
                    </PillButton>
                    {s.own && (
                      <Menu
                        align="right"
                        items={[{ label: "Change", onSelect: () => setEditing(s.app) }, { label: "Remove", danger: true, onSelect: () => setRemoving(s.app) }]}
                        trigger={(open, toggle) => <RoundButton icon={<MoreHorizontal size={16} aria-hidden />} label={`More for ${s.label}`} aria-haspopup="menu" aria-expanded={open} onClick={toggle} />}
                      />
                    )}
                  </>
                }
              />
              {editing === s.app && <AskFor app={s.app} submit="Save" current={s.own} onDone={() => setEditing(null)} onSave={save} />}
            </div>
          ))}
        </KitCard>
      )}
      {error && (
        <p role="alert" className="cp-error">
          {error}
        </p>
      )}
      {removing &&
        toBody(
          <ConfirmDialog
            title={`Remove ${REMOTE_APPS[removing].label}?`}
            body="The app itself isn't changed."
            confirm="Remove"
            keep="Cancel"
            danger
            onConfirm={() => (setRemoving(null), void remove(removing))}
            onClose={() => setRemoving(null)}
          />,
        )}
    </>
  );
}

/** "this Mac", "this PC", else "this computer". */
export const wordFor = (platform: string | undefined) => (platform === "darwin" ? "Mac" : platform === "win32" ? "PC" : "computer");
