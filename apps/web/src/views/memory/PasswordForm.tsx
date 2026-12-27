import { useState, type FormEvent } from "react";
import { Dices, Eye, EyeOff, X } from "lucide-react";
import { DEFAULT_PASSWORD_RULES, formatVaultRef, generatePassword, passwordStrength, type PasswordRules, type VaultItemSummary } from "@bubble-ai/core";
import { api } from "../../api.ts";
import { cx, Popover } from "../../components/ui.tsx";
import { LinkedItems } from "./LinkedItems.tsx";
import { field, pill, pillPrimary } from "./parts.tsx";

export const MAX_TAGS = 20;
export const MAX_TAG_LENGTH = 40;

/** What a password looks like in the form: every field as text, tags as a list. */
export interface PasswordDraft {
  name: string;
  username: string;
  password: string;
  url: string;
  notes: string;
  tags: string[];
}
export const EMPTY_DRAFT: PasswordDraft = { name: "", username: "", password: "", url: "", notes: "", tags: [] };

/** The PATCH body: only what changed. Nothing about the password unless it was typed or generated. */
export type PasswordPatch = Partial<{ name: string; username: string | null; password: string; url: string | null; notes: string | null; tags: string[] }>;

/** Comma-separated tags, trimmed, deduplicated ignoring case (first spelling kept), at most 20 of 40 characters. */
export function parseTags(input: string | string[]): string[] {
  const parts = Array.isArray(input) ? input : input.split(",");
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of parts) {
    const t = p.replace(/,/g, " ").trim().slice(0, MAX_TAG_LENGTH).trim();
    const k = t.toLowerCase();
    if (!t || seen.has(k)) continue;
    seen.add(k);
    out.push(t);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}

const same = (a: string[], b: string[]) => a.length === b.length && a.every((t, i) => t === b[i]);

/** What to PATCH: only the fields that differ; null for a cleared username, address or notes. */
export function changedFields(original: PasswordDraft, draft: PasswordDraft): PasswordPatch {
  const patch: PasswordPatch = {};
  const name = draft.name.trim();
  if (name !== original.name.trim()) patch.name = name;
  const optional = (key: "username" | "url" | "notes") => {
    const now = draft[key].trim();
    if (now !== original[key].trim()) patch[key] = now || null;
  };
  optional("username");
  optional("url");
  optional("notes");
  if (draft.password !== original.password) patch.password = draft.password;
  const tags = parseTags(draft.tags);
  if (!same(tags, parseTags(original.tags))) patch.tags = tags;
  return patch;
}

/** The POST body for a new login: empty optional fields left out. */
export function newLoginBody(draft: PasswordDraft) {
  const o = (v: string) => v.trim() || undefined;
  const tags = parseTags(draft.tags);
  return { type: "login" as const, name: draft.name.trim(), url: o(draft.url), username: o(draft.username), password: draft.password, notes: o(draft.notes), tags: tags.length ? tags : undefined };
}

/** Why the form can't be saved yet, or null. */
export function formProblem(draft: PasswordDraft): string | null {
  if (!draft.name.trim()) return "Give it a title";
  if (!draft.password) return "Add a password";
  return null;
}

/** The generator's rules after a toggle: at least one kind of character always stays on. */
export function toggleRule(rules: PasswordRules, key: "lower" | "upper" | "digits" | "symbols"): PasswordRules {
  const next = { ...rules, [key]: !rules[key] };
  return next.lower || next.upper || next.digits || next.symbols ? next : rules;
}

const STRENGTH_LABEL: Record<string, string> = { weak: "Weak", fair: "Fair", strong: "Strong", "very strong": "Very strong" };
/** "Strong · 105 bits", or nothing for an empty password. */
export function strengthLine(pw: string): string {
  if (!pw) return "";
  const s = passwordStrength(pw);
  return `${STRENGTH_LABEL[s.label] ?? s.label} · ${Math.round(s.bits)} bits`;
}

const label = "mb-1 block text-[12px] text-muted";
const input = cx(field, "h-9 rounded-[8px] px-3 text-[14px]");

/** The compact generator: length, character kinds, look-alikes, and a button that fills the password. */
export function Generator({ onUse }: { onUse: (pw: string) => void }) {
  const [rules, setRules] = useState<PasswordRules>({ ...DEFAULT_PASSWORD_RULES, length: 20 });
  const kinds = [
    ["lower", "a-z"],
    ["upper", "A-Z"],
    ["digits", "0-9"],
    ["symbols", "!@#"],
  ] as const;
  return (
    <div className="w-[260px] space-y-3 p-3">
      <label className="block text-[12px] text-muted">
        <span className="flex justify-between">
          <span>Length</span>
          <span className="text-ink">{rules.length}</span>
        </span>
        <input type="range" min={8} max={64} value={rules.length} onChange={(e) => setRules({ ...rules, length: Number(e.target.value) })} aria-label="Length" className="mt-1 w-full accent-[color:var(--accent)]" />
      </label>
      <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[13px]">
        {kinds.map(([key, text]) => (
          <label key={key} className="flex items-center gap-2">
            <input type="checkbox" checked={rules[key]} onChange={() => setRules(toggleRule(rules, key))} />
            {text}
          </label>
        ))}
      </div>
      <label className="flex items-center gap-2 text-[13px]">
        <input type="checkbox" checked={!!rules.avoidAmbiguous} onChange={() => setRules({ ...rules, avoidAmbiguous: !rules.avoidAmbiguous })} />
        Avoid look-alikes
      </label>
      <button type="button" className={cx(pillPrimary, "h-8 w-full text-[13px]")} onClick={() => onUse(generatePassword(rules))}>
        Use a new password
      </button>
    </div>
  );
}

/**
 * The password form. `original` null = a new password; otherwise the item being edited, prefilled
 * (with what /reveal returned). Saving sends only what changed. Nothing is kept after it closes.
 */
export function PasswordForm({ item, original, onSaved, onCancel }: { item?: VaultItemSummary; original: PasswordDraft | null; onSaved: (item: VaultItemSummary) => void; onCancel: () => void }) {
  const isNew = !original;
  const start = original ?? EMPTY_DRAFT;
  const [draft, setDraft] = useState<PasswordDraft>(start);
  const [tagText, setTagText] = useState(start.tags.join(", "));
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<PasswordDraft>) => setDraft((d) => ({ ...d, ...patch }));
  const tags = parseTags(tagText);
  const problem = formProblem(draft);
  const full: PasswordDraft = { ...draft, tags };

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (problem || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (isNew) {
        onSaved(await api<VaultItemSummary>("POST", "/api/vault/items", newLoginBody(full)));
      } else {
        const patch = changedFields(original, full);
        if (!Object.keys(patch).length) return onCancel();
        onSaved(await api<VaultItemSummary>("PATCH", `/api/vault/items/${encodeURIComponent(item!.id)}`, patch));
      }
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  const strength = strengthLine(draft.password);
  return (
    <form onSubmit={submit} aria-label={isNew ? "New password" : "Edit password"} className="space-y-4">
      <div>
        <label htmlFor="pw-title" className={label}>Title</label>
        <input id="pw-title" className={input} value={draft.name} onChange={(e) => set({ name: e.target.value })} autoFocus={isNew} maxLength={200} />
      </div>
      <div>
        <label htmlFor="pw-user" className={label}>Username or email</label>
        <input id="pw-user" className={input} value={draft.username} onChange={(e) => set({ username: e.target.value })} autoComplete="off" spellCheck={false} />
      </div>
      <div>
        <label htmlFor="pw-pass" className={label}>Password</label>
        <div className="flex items-center gap-2">
          <span className="relative block min-w-0 flex-1">
            <input id="pw-pass" className={cx(input, "pr-10 font-mono")} type={show ? "text" : "password"} value={draft.password} onChange={(e) => set({ password: e.target.value })} autoComplete="new-password" spellCheck={false} />
            <button type="button" aria-label={show ? "Hide password" : "Show password"} title={show ? "Hide password" : "Show password"} aria-pressed={show} onMouseDown={(e) => e.preventDefault()} onClick={() => setShow((s) => !s)} className="absolute right-1 top-1/2 grid size-7 -translate-y-1/2 place-items-center rounded-[6px] text-faint outline-none hover:text-ink focus-visible:ring-2 focus-visible:ring-ring/40">
              {show ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
          </span>
          <Popover
            align="right"
            up={false}
            trigger={(_open, toggle) => (
              <button type="button" onClick={toggle} className={cx(pill, "h-9 px-3 text-[13px]")}>
                <Dices size={15} /> Generate
              </button>
            )}
          >
            {(close) => (
              <Generator
                onUse={(pw) => {
                  set({ password: pw });
                  setShow(true);
                  close();
                }}
              />
            )}
          </Popover>
        </div>
        {strength && <p className="mt-1 text-[12px] text-muted">{strength}</p>}
      </div>
      <div>
        <label htmlFor="pw-url" className={label}>URL</label>
        <input id="pw-url" className={input} value={draft.url} onChange={(e) => set({ url: e.target.value })} placeholder="https://" inputMode="url" autoComplete="off" spellCheck={false} />
      </div>
      <div>
        <label htmlFor="pw-notes" className={label}>Notes</label>
        <textarea id="pw-notes" className={cx(field, "min-h-[84px] rounded-[8px] px-3 py-2 text-[14px]")} value={draft.notes} onChange={(e) => set({ notes: e.target.value })} rows={3} />
      </div>
      <div>
        <label htmlFor="pw-tags" className={label}>Tags</label>
        <input id="pw-tags" className={input} value={tagText} onChange={(e) => setTagText(e.target.value)} placeholder="work, finance" autoComplete="off" />
        {tags.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {tags.map((t) => (
              <span key={t} className="inline-flex h-6 items-center gap-1 rounded-[6px] bg-chip pl-2 pr-1 text-[12px]">
                {t}
                <button type="button" aria-label={`Remove tag ${t}`} className="grid size-4 place-items-center rounded-[4px] text-muted hover:text-ink" onClick={() => setTagText(tags.filter((x) => x !== t).join(", "))}>
                  <X size={11} />
                </button>
              </span>
            ))}
          </div>
        )}
      </div>
      {item && (
        <div className="pt-2">
          <LinkedItems itemRef={formatVaultRef("password", item.id)} canEdit />
        </div>
      )}
      {error && <p role="alert" className="text-[13px] text-bad">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className={cx(pill, "h-9 text-[13px]")} onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className={cx(pillPrimary, "h-9 text-[13px]")} disabled={!!problem || busy}>
          {isNew ? "Add password" : "Save"}
        </button>
      </div>
    </form>
  );
}
