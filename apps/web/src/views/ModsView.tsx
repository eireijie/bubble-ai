import { useEffect, useRef, useState } from "react";
import { ModPackage, type InstalledMod, type ModCapability, type ModOutput } from "@bubble-ai/core";
import { api } from "../api.ts";
import { go } from "../router.ts";
import { useStore } from "../store.ts";
import { saveBlob } from "../save.ts";
import { RemoveConfirm } from "../components/MarketParts.tsx";

const STARTER: ModPackage = {
  format: "bubble-mod", apiVersion: 1, id: "community.focus-counter", name: "Focus counter", publisher: "Your community", version: "1.0.0",
  description: "Count completed focus sessions. A small editable mod with no memory permissions.", capabilities: [],
  code: '(input) => { const count = Number(input.state || 0) + (input.event === "done" ? 1 : 0); return { title: "A little progress, every day", text: count + " focus sessions completed", state: count, actions: [{id:"done",label:"Finished a session"}] }; }',
};
const CAPABILITY: Record<ModCapability, string> = { "memory.search": "Search notes this caller can read", "memory.read": "Read notes this caller can read", "memory.write": "Create or edit notes this caller can edit" };
const field = "w-full rounded-lg border border-line bg-card p-3 text-sm outline-none focus:border-ring";
const button = "rounded-lg border border-line px-3 py-2 text-sm font-medium hover:bg-hover disabled:opacity-40";

export function ModsView() {
  const owner = useStore(s => s.me?.role === "owner");
  const agents = useStore(s => s.agents);
  const [mods, setMods] = useState<InstalledMod[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [source, setSource] = useState("");
  const [draft, setDraft] = useState<ModPackage | null>(null);
  const [grants, setGrants] = useState<ModCapability[]>([]);
  const [agentIds, setAgentIds] = useState<string[]>([]);
  const [selected, setSelected] = useState<InstalledMod | null>(null);
  const [output, setOutput] = useState<ModOutput | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<InstalledMod | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const load = () => api<InstalledMod[]>("GET", "/api/mods").then(setMods, e => setError(e.message));
  useEffect(() => { void load(); }, []);
  const preview = (text: string) => {
    try { setDraft(ModPackage.parse(JSON.parse(text))); setSource(text); setGrants([]); setAgentIds([]); setError(null); }
    catch { setError("That isn't a supported Bubble mod package (format bubble-mod, API version 1). Check its JSON and fields."); }
  };
  const install = async () => {
    if (!draft || busy) return;
    setBusy(true); setError(null);
    try {
      await api("POST", "/api/mods", { package: draft, grants, agentIds });
      setDraft(null); setSource(""); await load();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };
  const run = async (mod: InstalledMod, event = "open") => {
    if (busy) return;
    setSelected(mod); setBusy(true); setError(null);
    try {
      const result = await api<ModOutput>("POST", `/api/mods/${encodeURIComponent(mod.package.id)}/run`, { event, fields: event === "open" ? {} : fields });
      setOutput(result); setFields(Object.fromEntries(result.fields.map(f => [f.id, f.value])));
    } catch (e) { setError((e as Error).message); setOutput(null); }
    finally { setBusy(false); }
  };
  const change = async (method: string, mod: InstalledMod, action?: string) => {
    setBusy(true); setError(null);
    try {
      await api(method, `/api/mods/${encodeURIComponent(mod.package.id)}${action ? "/" + action : ""}`, {});
      if (selected?.package.id === mod.package.id) { setSelected(null); setOutput(null); }
      setRemoving(null); await load();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };
  return <div className="min-h-0 flex-1 overflow-y-auto p-5 sm:p-7">
    <div className="mx-auto max-w-3xl space-y-5">
      <button type="button" className={button} onClick={() => go({ view: "marketplace" })}>Back to Marketplace</button>
      <div><h1 className="text-2xl font-bold">Community mods</h1><p className="mt-2 text-sm leading-6 text-muted">Small tools made by you and the community. Code runs in a limited JavaScript sandbox, with the memory permissions you approve. Agents can use only mods assigned to them.</p></div>
      {error && <p role="alert" className="rounded-xl border border-bad/40 p-3 text-sm text-bad">{error}</p>}
      {owner && <div className="flex flex-wrap gap-2">
        <input ref={input} type="file" accept=".json,application/json" className="hidden" onChange={async e => {
          const file = e.target.files?.[0]; if (!file) return;
          if (file.size > 80_000) { setError("Mod packages must be smaller than 80 KB."); return; }
          try { preview(await file.text()); } catch (problem) { setError((problem as Error).message); } finally { e.target.value = ""; }
        }} />
        <button type="button" className={button} onClick={() => input.current?.click()}>Import package</button>
        <button type="button" className={button} onClick={() => preview(JSON.stringify(STARTER, null, 2))}>Make a starter mod</button>
      </div>}
      {owner && <details className="rounded-xl border border-line p-4" open={!!draft || undefined}>
        <summary className="cursor-pointer text-sm font-semibold">Paste or edit a package</summary>
        <textarea aria-label="Mod package JSON" className={`${field} mt-3 min-h-48 font-mono text-xs`} value={source} onChange={e => { setSource(e.target.value); setDraft(null); }} spellCheck={false} />
        <button type="button" className={`${button} mt-2`} onClick={() => preview(source)}>Review package</button>
        {draft && <div className="mt-4 space-y-3 text-sm">
          <h2 className="font-semibold">{draft.name} · {draft.version}</h2><p>{draft.description}</p><p className="text-muted">Publisher: {draft.publisher} (unverified). Review the source above. Updates require a new version and a new permission review. Your existing mod data is kept.</p>
          <fieldset className="space-y-2"><legend className="mb-2 font-semibold">Approve memory access</legend>
            {!draft.capabilities.length && <p className="text-muted">No memory access requested. Only its own saved state.</p>}
            {draft.capabilities.map(cap => <label key={cap} className="flex items-start gap-2"><input type="checkbox" checked={grants.includes(cap)} onChange={e => setGrants(e.target.checked ? [...grants, cap] : grants.filter(g => g !== cap))} />{CAPABILITY[cap]}</label>)}
          </fieldset>
          <fieldset className="space-y-2"><legend className="mb-2 font-semibold">Agents allowed to run it (optional)</legend>
            {agents.map(a => <label key={a.id} className="flex items-center gap-2"><input type="checkbox" checked={agentIds.includes(a.id)} onChange={e => setAgentIds(e.target.checked ? [...agentIds, a.id] : agentIds.filter(id => id !== a.id))} />{a.name}</label>)}
          </fieldset>
          <div className="flex gap-2"><button type="button" className={button} disabled={busy} onClick={() => void install()}>Install with these permissions</button><button type="button" className={button} onClick={() => setDraft(null)}>Cancel</button></div>
        </div>}
      </details>}
      {mods === null ? <p role="status">Loading mods… <button type="button" className="underline" onClick={() => void load()}>Retry</button></p> : !mods.length ? <p className="rounded-xl border border-dashed border-line p-5 text-sm text-muted">No community mods yet. Try the starter, or import a package someone shared with you.</p> : <div className="space-y-3">
        {mods.map(mod => <article key={mod.package.id} className="space-y-3 rounded-xl border border-line p-4">
          <div><h2 className="font-semibold">{mod.package.name} <span className="text-xs text-muted">{mod.package.version}</span></h2><p className="mt-1 text-sm text-muted">{mod.package.description}</p></div>
          <p className="break-all font-mono text-xs text-muted" title="Content fingerprint, not a verified publisher signature">SHA-256: {mod.hash}</p>
          <p className="text-xs text-muted">Approved: {mod.grants.join(", ") || "own state only"} · {mod.agentIds.length} agents</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={button} disabled={busy} onClick={() => void run(mod)}>Open</button>
            <button type="button" className={button} onClick={() => saveBlob(new Blob([JSON.stringify(mod.package, null, 2)], { type: "application/json" }), `${mod.package.id}.bubble-mod.json`)}>Download package</button>
            {owner && <><button type="button" className={button} onClick={() => { preview(JSON.stringify(mod.package, null, 2)); setGrants(mod.grants); setAgentIds(mod.agentIds); }}>Permissions and update</button><button type="button" className={button} disabled={busy || mod.published} onClick={() => void change("POST", mod, "publish")}>{mod.published ? "Published to this workspace" : "Publish to workspace registry"}</button><button type="button" className={button} onClick={() => setRemoving(mod)}>Uninstall</button></>}
          </div>
        </article>)}
      </div>}
      {selected && <section aria-label={`Running ${selected.package.name}`} className="space-y-4 rounded-xl border border-line bg-card p-4">
        <h2 className="text-lg font-semibold">{output?.title || selected.package.name}</h2>
        {busy ? <p role="status">Running…</p> : output ? <>
          <p className="whitespace-pre-wrap break-words text-sm">{output.text}</p>
          {output.fields.map(f => <label key={f.id} className="block text-sm">{f.label}<input className={`${field} mt-1`} value={fields[f.id] ?? ""} onChange={e => setFields({ ...fields, [f.id]: e.target.value })} /></label>)}
          <div className="flex flex-wrap gap-2">{output.actions.map(a => <button key={a.id} type="button" className={button} onClick={() => void run(selected, a.id)}>{a.label}</button>)}</div>
        </> : <button type="button" className={button} onClick={() => void run(selected)}>Try again</button>}
      </section>}
      <p className="text-xs leading-5 text-muted">Workspace members can inspect installed package source. Publishing adds it to this workspace’s registry. Downloads contain code and metadata, never saved state or credentials. There is no public registry upload or automatic update. Uninstalling revokes execution and keeps saved state for reinstall.</p>
      {removing && <RemoveConfirm name={removing.package.name} body="Its code and agent access will be removed. Saved mod data stays available if you reinstall this package ID." onCancel={() => setRemoving(null)} onRemove={() => void change("DELETE", removing)} />}
    </div>
  </div>;
}
