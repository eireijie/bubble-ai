import { useRef, useState, type FormEvent } from "react";
import { FileUp, ShieldAlert } from "lucide-react";
import { api, ApiError, getToken } from "../../api.ts";
import { PasswordInput } from "../../components/PasswordInput.tsx";
import { cx } from "../../components/ui.tsx";
import { MemoryDialog, field, pill, pillDanger, pillPrimary } from "./parts.tsx";
import { strengthLine } from "./PasswordForm.tsx";

export const MIN_PASSPHRASE = 10;

// ---- pure helpers ------------------------------------------------------------------------------

const FORMAT_NAMES: Record<string, string> = {
  chrome: "Chrome",
  "1password": "1Password",
  bitwarden: "Bitwarden",
  apple: "Apple Passwords",
  firefox: "Firefox",
  generic: "CSV",
  csv: "CSV",
  "bubble-csv": "Bubble CSV",
  "bubble-vault": "Bubble backup",
  bubble: "Bubble backup",
};
/** The name of a detected format, for people. */
export const formatLabel = (format: string): string => FORMAT_NAMES[format] ?? "CSV";

/** What's wrong with the passphrase pair, or null when it can be used. */
export function passphraseProblem(a: string, b: string): string | null {
  if (a.length < MIN_PASSPHRASE) return `Use at least ${MIN_PASSPHRASE} characters`;
  if (a !== b) return "The two passphrases don't match";
  return null;
}

const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
/** The saved file's name: bubble-vault-2026-12-23.bubble-vault.json or bubble-passwords-2026-12-23.csv. */
export const exportFileName = (kind: "bubble" | "csv", date: Date = new Date()): string => (kind === "bubble" ? `bubble-vault-${day(date)}.bubble-vault.json` : `bubble-passwords-${day(date)}.csv`);

/** The plain-text export button is on only after "I understand". */
export const csvWarningGate = (checked: boolean): boolean => checked;

export type DuplicateChoice = "skip" | "update" | "keep";
export const DUPLICATE_CHOICES: { id: DuplicateChoice; label: string }[] = [
  { id: "skip", label: "Skip" },
  { id: "update", label: "Update" },
  { id: "keep", label: "Keep both" },
];

export interface ImportPreview {
  format: string;
  total: number;
  valid: number;
  duplicates: number;
  invalid: { row: number; reason: string }[];
  preview: { name: string; site: string | null; username: string | null; type: string; duplicate: boolean }[];
}
export interface ImportResult {
  format: string;
  created: number;
  updated: number;
  skipped: number;
  invalid: unknown[] | number;
}

/** ready / already saved / can't import, from a preview. */
export function importCounts(p: ImportPreview) {
  const saved = Math.min(p.duplicates, p.valid);
  return { ready: Math.max(0, p.valid - saved), saved, invalid: p.invalid.length };
}
/** "Added 12, updated 2, skipped 1" (zeros left out). */
export function importSummary(r: ImportResult): string {
  const parts = [r.created && `Added ${r.created}`, r.updated && `updated ${r.updated}`, r.skipped && `skipped ${r.skipped}`].filter(Boolean) as string[];
  if (!parts.length) return "Nothing was added";
  const line = parts.join(", ");
  return line.charAt(0).toUpperCase() + line.slice(1);
}
/** A .csv is read as CSV; anything else (.json, .bubble-vault.json) is a Bubble backup. */
export const importKind = (fileName: string): "csv" | "bubble" => (/\.csv$/i.test(fileName) ? "csv" : "bubble");

/** Save text or a blob as a file through a temporary link. */
function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** POST an export request and save what comes back. api() only reads JSON, so this uses fetch with the same token. */
async function downloadExport(body: unknown, name: string) {
  const token = getToken();
  const res = await fetch("/api/vault/export", {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    let msg = res.statusText;
    try {
      msg = (await res.json())?.error ?? msg;
    } catch {}
    throw new ApiError(msg, res.status);
  }
  saveBlob(await res.blob(), name);
}

const lbl = "mb-1 block text-[12px] text-muted";
const input = cx(field, "h-9 rounded-[8px] px-3 text-[14px]");

// ---- export ------------------------------------------------------------------------------------

/** Export: an encrypted backup by default; plain-text CSV is a second, warned step. */
export function ExportDialog({ onClose }: { onClose: () => void }) {
  const [pass, setPass] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [csv, setCsv] = useState(false);
  const problem = passphraseProblem(pass, again);
  const strength = pass ? strengthLine(pass) : "";
  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (problem || busy) return;
    setBusy(true);
    setError(null);
    try {
      await downloadExport({ format: "bubble", passphrase: pass }, exportFileName("bubble"));
      setDone(true);
      setPass("");
      setAgain("");
    } catch (err) {
      setError((err as Error).message);
    }
    setBusy(false);
  };
  if (csv) return <CsvWarningDialog onClose={() => setCsv(false)} onDone={onClose} />;
  return (
    <MemoryDialog title="Export passwords" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4" aria-label="Encrypted backup">
        <p className="text-[14px] font-medium">Encrypted backup (recommended)</p>
        <div>
          <label htmlFor="ex-pass" className={lbl}>Passphrase</label>
          <PasswordInput id="ex-pass" className={input} value={pass} onChange={(e) => setPass(e.target.value)} autoComplete="new-password" autoFocus />
          {strength && <p className="mt-1 text-[12px] text-muted">{strength}</p>}
        </div>
        <div>
          <label htmlFor="ex-again" className={lbl}>Repeat passphrase</label>
          <PasswordInput id="ex-again" className={input} value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" />
          {pass && again && problem && <p className="mt-1 text-[12px] text-bad">{problem}</p>}
        </div>
        {error && <p role="alert" className="text-[13px] text-bad">{error}</p>}
        {done && <p role="status" className="text-[13px] text-muted">Saved</p>}
        <div className="flex items-center justify-between gap-2">
          <button type="button" className="text-[13px] text-muted underline-offset-2 outline-none hover:text-ink hover:underline focus-visible:underline" onClick={() => setCsv(true)}>
            Plain-text CSV…
          </button>
          <button type="submit" className={cx(pillPrimary, "h-9 text-[13px]")} disabled={!!problem || busy}>
            Export backup
          </button>
        </div>
      </form>
    </MemoryDialog>
  );
}

/** The one way to a plain-text CSV: a warning, a checkbox, and a red button that stays off until it's ticked. */
export function CsvWarningDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!csvWarningGate(checked) || busy) return;
    setBusy(true);
    setError(null);
    try {
      await downloadExport({ format: "csv", confirm: true }, exportFileName("csv"));
      onDone();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  return (
    <MemoryDialog title="Export plain-text CSV" onClose={onClose}>
      <form onSubmit={go} className="space-y-4" aria-label="Plain-text CSV">
        <div className="flex items-start gap-3 rounded-[8px] bg-bad/10 p-3 text-[14px]">
          <ShieldAlert size={18} className="mt-0.5 shrink-0 text-bad" />
          <p>Anyone who gets this file can read every password in it.</p>
        </div>
        <label className="flex items-center gap-2 text-[14px]">
          <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />I understand
        </label>
        {error && <p role="alert" className="text-[13px] text-bad">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className={cx(pill, "h-9 text-[13px]")} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className={cx(pillDanger, "h-9 text-[13px]")} disabled={!csvWarningGate(checked) || busy}>
            Export plain-text CSV
          </button>
        </div>
      </form>
    </MemoryDialog>
  );
}

// ---- import ------------------------------------------------------------------------------------

/** What the import dialog shows once the hub has checked the file. */
export function PreviewView({ preview }: { preview: ImportPreview }) {
  const c = importCounts(preview);
  const rows = preview.preview.slice(0, 8);
  return (
    <div className="space-y-3">
      <p className="text-[14px]">
        <span className="font-medium">{formatLabel(preview.format)}</span> · {c.ready} ready · {c.saved} already saved · {c.invalid} can't be imported
      </p>
      {rows.length > 0 && (
        <table className="w-full text-left text-[12px]">
          <thead className="text-muted">
            <tr>
              <th className="py-1 pr-2 font-normal">Name</th>
              <th className="py-1 pr-2 font-normal">Site</th>
              <th className="py-1 font-normal">Username</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} className="border-t border-line">
                <td className="max-w-[120px] truncate py-1 pr-2">{r.name}</td>
                <td className="max-w-[120px] truncate py-1 pr-2 text-muted">{r.site ?? ""}</td>
                <td className="max-w-[120px] truncate py-1 text-muted">{r.username ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {preview.invalid.length > 0 && (
        <details open={preview.invalid.length <= 3} className="text-[12px]">
          <summary className="cursor-pointer text-muted">Can't import ({preview.invalid.length})</summary>
          <ul className="mt-1 max-h-[120px] overflow-y-auto">
            {preview.invalid.map((r) => (
              <li key={r.row}>
                Row {r.row}: {r.reason}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/** Import: pick a file, check it (nothing saved yet), choose what to do with duplicates, import. */
export function ImportDialog({ onClose, onImported }: { onClose: () => void; onImported: () => void }) {
  const [file, setFile] = useState<{ name: string; kind: "csv" | "bubble"; text: string } | null>(null);
  const [pass, setPass] = useState("");
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [dup, setDup] = useState<DuplicateChoice>("skip");
  const [result, setResult] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);

  const body = (dryRun: boolean) => (file!.kind === "csv" ? { csv: file!.text, dryRun, duplicates: dup } : { file: file!.text, passphrase: pass, dryRun, duplicates: dup });
  const path = () => `/api/vault/import/${file!.kind}`;

  const pick = async (f: File | undefined) => {
    if (!f) return;
    setError(null);
    setPreview(null);
    setResult(null);
    try {
      const text = await f.text();
      const kind = importKind(f.name);
      setFile({ name: f.name, kind, text });
      if (kind === "csv") await check({ name: f.name, kind, text }, "");
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const check = async (f: NonNullable<typeof file>, passphrase: string) => {
    setBusy(true);
    setError(null);
    try {
      const b = f.kind === "csv" ? { csv: f.text, dryRun: true } : { file: f.text, passphrase, dryRun: true };
      setPreview(await api<ImportPreview>("POST", `/api/vault/import/${f.kind}`, b));
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };
  const run = async () => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<ImportResult>("POST", path(), body(false));
      setResult(importSummary(r));
      // the contents leave memory as soon as they're in
      setFile(null);
      setPass("");
      setPreview(null);
      onImported();
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (result) return onClose();
    if (file && !preview && file.kind === "bubble") return void (pass && check(file, pass));
    if (preview) void run();
  };
  const needsPass = !!file && file.kind === "bubble" && !preview && !result;
  const canImport = !!preview && !result && preview.valid > 0;

  return (
    <MemoryDialog title="Import passwords" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4" aria-label="Import passwords">
        {!result && (
          <div className="flex items-center gap-3">
            <input ref={picker} type="file" accept=".csv,.json,application/json,text/csv" className="sr-only" aria-label="Choose a file" tabIndex={-1} onChange={(e) => void pick(e.target.files?.[0])} />
            <button type="button" className={cx(pill, "h-9 text-[13px]")} onClick={() => picker.current?.click()}>
              <FileUp size={15} /> {file ? "Choose another file" : "Choose a file"}
            </button>
            <span className="min-w-0 flex-1 truncate text-[13px] text-muted">{file?.name ?? ".csv or .bubble-vault.json"}</span>
          </div>
        )}
        {needsPass && (
          <div>
            <label htmlFor="im-pass" className={lbl}>Passphrase</label>
            <PasswordInput id="im-pass" className={input} value={pass} onChange={(e) => setPass(e.target.value)} autoComplete="off" autoFocus />
          </div>
        )}
        {preview && !result && (
          <>
            <PreviewView preview={preview} />
            {preview.duplicates > 0 && (
              <fieldset className="flex items-center gap-3 text-[13px]">
                <legend className="sr-only">Already saved</legend>
                <span className="text-muted">Already saved:</span>
                {DUPLICATE_CHOICES.map((d) => (
                  <label key={d.id} className="flex items-center gap-1.5">
                    <input type="radio" name="dup" checked={dup === d.id} onChange={() => setDup(d.id)} />
                    {d.label}
                  </label>
                ))}
              </fieldset>
            )}
          </>
        )}
        {result && <p role="status" className="text-[14px]">{result}</p>}
        {error && <p role="alert" className="text-[13px] text-bad">{error}</p>}
        <div className="flex justify-end gap-2">
          {result ? (
            <button type="submit" className={cx(pillPrimary, "h-9 text-[13px]")}>
              Done
            </button>
          ) : needsPass ? (
            <button type="submit" className={cx(pillPrimary, "h-9 text-[13px]")} disabled={!pass || busy}>
              Check file
            </button>
          ) : (
            <button type="submit" className={cx(pillPrimary, "h-9 text-[13px]")} disabled={!canImport || busy}>
              Import
            </button>
          )}
        </div>
      </form>
    </MemoryDialog>
  );
}
