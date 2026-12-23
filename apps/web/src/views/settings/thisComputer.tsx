import { useCallback, useEffect, useRef, useState } from "react";
import type { DesktopSettingsAction, DesktopSettingsState } from "../../desktop.ts";
import { Button } from "../../components/ui.tsx";
import { Select, Toggle } from "./parts.tsx";
import { Group, Note, SRow } from "./rows.tsx";

/**
 * This computer, in Bubble AI's desktop app: everything its menu bar icon used to hold (the server,
 * this computer as a device, its screen, pausing, the desktop bubble, updates and logs). Nothing
 * renders on the web or in an older app that can't say.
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
    return () => {
      live.current = false;
      clearInterval(t);
      window.removeEventListener("focus", read);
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

/** Settings › Devices: the server, this computer for agents, its screen and code, pausing, and the desktop bubble. */
export function ThisComputerRows() {
  const { state, act, busy, error } = useDesktopSettings();
  if (!state) return null;
  const { server, device, bubble } = state;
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
        <SRow id="this-device" value={deviceWords(device.status)}>
          <Toggle
            label="Agents can use this computer"
            on={device.on}
            // a service runs it whatever the app says; and there's nothing to connect to before a server opens
            disabled={busy || (device.on ? device.service : !device.canConnect)}
            onChange={(on) => void act(on ? "connectDevice" : "disconnectDevice")}
          />
        </SRow>
        {device.isDevice && (
          <SRow id="this-screen">
            <Toggle label="Use this screen from Bubble AI" on={device.shareScreen} disabled={busy} onChange={(on) => void act("shareScreen", on)} />
          </SRow>
        )}
        {device.shareScreen && (
          <SRow id="this-code" value={device.screenCode ? "Set" : "None"}>
            <Button size="sm" onClick={() => void act("screenCode")}>
              {device.screenCode ? "Change…" : "Pick…"}
            </Button>
          </SRow>
        )}
        {device.isDevice && (
          <SRow id="this-pause">
            <Toggle label="Pause agents on this computer" on={device.paused} disabled={busy} onChange={(on) => void act("paused", on)} />
          </SRow>
        )}
      </Group>
      {device.service && <Note>A Bubble AI service runs this computer as a device; turn it off with bubble-ai service.</Note>}
      {/* the bubble needs the Desk buddy item from the Marketplace: until it's added, there is nothing to show */}
      {bubble.available && (
        <Group>
          <SRow id="this-bubble">
            <Select label="Bubble on desktop" value={!bubble.shown ? "off" : (bubble.agentId ?? "")} disabled={busy} onChange={(v) => void (v === "off" ? act("bubbleShown", false) : act("bubbleAgent", v || null))}>
              <option value="off">Hidden</option>
              <option value="">Lead agent</option>
              {bubble.agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </Select>
          </SRow>
          {bubble.overFullscreen !== null && bubble.shown && (
            <SRow id="this-fullscreen">
              <Toggle label="Show over full-screen apps" on={bubble.overFullscreen} disabled={busy} onChange={(on) => void act("bubbleOverFullscreen", on)} />
            </SRow>
          )}
        </Group>
      )}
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
