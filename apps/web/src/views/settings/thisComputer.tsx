import { useCallback, useContext, useEffect, useRef, useState } from "react";
import type { DesktopSettingsAction, DesktopSettingsState } from "../../desktop.ts";
import { Button } from "../../components/ui.tsx";
import { Select, Toggle } from "./parts.tsx";
import { FiveContext, Group, Note, SRow } from "./rows.tsx";

/**
 * This computer, in Bubble AI's desktop app: everything its menu bar icon used to hold (the server,
 * this computer as a device, pausing, updates and logs), and what Bubble AI does on it
 * (bubbleEverywhere.tsx). Nothing renders on the web or in an older app that can't say.
 */
export function useDesktopSettings() {
  const bridge = typeof window !== "undefined" ? window.wispDesktop?.settings : undefined;
  const [state, setState] = useState<DesktopSettingsState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    if (!bridge) return;
    const read = () => bridge.state().then((s) => live.current && s && setState(s), () => {});
    read();
    // the device connects, the hub answers, a choice in another window: follow along while this is open
    const t = setInterval(read, 3000);
    window.addEventListener("focus", read);
    // newer apps also say when something changed (new keys, an answer to their question), so it shows at once
    const off = bridge.onChange?.(read);
    return () => {
      live.current = false;
      clearInterval(t);
      window.removeEventListener("focus", read);
      off?.();
    };
  }, [bridge]);
  const act = useCallback(
    async (...action: DesktopSettingsAction) => {
      if (!bridge) return;
      setBusy(true);
      setError(null);
      try {
        const next = await bridge.act(...action);
        if (live.current && next) setState(next);
      } catch (e) {
        if (live.current) setError((e as Error).message);
      } finally {
        if (live.current) setBusy(false);
      }
    },
    [bridge],
  );
  return { state, act, busy, error };
}

/** "This computer: connected" → "Connected": the row already says which computer. */
export function deviceWords(status: string): string {
  const s = status.replace(/^This computer:\s*/, "");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Copy one of the server's addresses: a button for one, a short list for several. */
function CopyAddress({ addresses, onCopy }: { addresses: string[]; onCopy: (a: string) => void }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(t);
  }, [copied]);
  const copy = (a: string) => {
    onCopy(a);
    setCopied(true);
  };
  if (!addresses.length) return null;
  if (copied) return <span className="text-[13px] text-ok" aria-live="polite">Copied</span>;
  if (addresses.length === 1)
    return (
      <Button size="sm" onClick={() => copy(addresses[0])}>
        Copy address
      </Button>
    );
  return (
    <Select label="Copy address" value="" onChange={(v) => v && copy(v)}>
      <option value="">Copy address…</option>
      {addresses.map((a) => (
        <option key={a} value={a}>
          {a.replace(/^https?:\/\//, "")}
        </option>
      ))}
    </Select>
  );
}

/** Settings › Devices: the server, this computer for agents and pausing, then the way into Bubble AI's own page. */
export function ThisComputerRows() {
  const { guest } = useContext(FiveContext);
  const { state, act, busy, error } = useDesktopSettings();
  if (!state) return null;
  const { server, device } = state;
  // the workspace won't let a guest add a computer: only one that is a device already can be switched
  const cantAdd = guest && !device.isDevice;
  return (
    <>
      <Group title="This computer">
        <SRow id="this-server" value={server.status}>
          <CopyAddress addresses={server.addresses} onCopy={(a) => void act("copyAddress", a)} />
        </SRow>
        <SRow id="this-switch">
          {server.pendingCloud && (
            <Button size="sm" onClick={() => void act("pendingCloud")}>
              Unfinished cloud server…
            </Button>
          )}
          <Button size="sm" onClick={() => void act("anotherServer")}>
            Open…
          </Button>
        </SRow>
        <SRow id="this-device" value={cantAdd ? "Only members can add a computer" : deviceWords(device.status)}>
          <Toggle
            label="Agents can use this computer"
            on={device.on}
            // a service runs it whatever the app says; and there's nothing to connect to before a server opens
            disabled={busy || (device.on ? device.service : !device.canConnect || cantAdd)}
            onChange={(on) => void act(on ? "connectDevice" : "disconnectDevice")}
          />
        </SRow>
        {/* always there, so search finds it; it can't be changed until this computer is a device */}
        <SRow id="this-pause">
          <Toggle label="Pause agents on this computer" on={device.paused} disabled={busy || !device.isDevice} onChange={(on) => void act("paused", on)} />
        </SRow>
      </Group>
      {device.service && <Note>A Bubble AI service runs this computer as a device; turn it off with bubble-ai service.</Note>}
      <Group>
        <SRow id="this-bubble" />
      </Group>
      {error && <Note bad>{error}</Note>}
    </>
  );
}

/** Settings › About: the desktop app's own update switch, and its logs. */
export function DesktopAppRows() {
  const { state, act, busy } = useDesktopSettings();
  if (!state) return null;
  return (
    <Group>
      <SRow id="auto-update">
        <Toggle label="Update automatically" on={state.updates.auto} disabled={busy} onChange={(on) => void act("autoUpdate", on)} />
      </SRow>
      <SRow id="logs">
        <Button size="sm" onClick={() => void act("showLogs")}>
          Show logs
        </Button>
      </SRow>
    </Group>
  );
}
