import { useId, useState, type FormEvent } from "react";
import { Button, Input, Modal, Textarea, cx } from "../../components/ui.tsx";
import { PLAIN_ATTRS, SECRET_ATTRS, addKey, addLogin, addNote, editEntry, problem, replaceNote, replacePassword, replaceValue, setPhoneCode, type Checked, type Entry, type FieldErrors } from "./logic.ts";

/** One small form in a pop-up: the fewest fields for one job. */
export interface Field {
  key: string;
  label: string;
  /** typed hidden, with an eye */
  secret?: boolean;
  /** several lines */
  area?: boolean;
  placeholder?: string;
  initial?: string;
  hint?: string;
  inputMode?: "url" | "text" | "email";
}

export interface FormSpec {
  title: string;
  submit: string;
  fields: Field[];
  check: (values: Record<string, string>) => Checked;
  method: "POST" | "PATCH";
  /** "" for adding */
  itemId: string;
}

export type FormKind = "login" | "credential" | "note";

export function addSpec(kind: FormKind): FormSpec {
  const base = { submit: "Add", method: "POST" as const, itemId: "" };
  if (kind === "login")
    return {
      ...base,
      title: "Add a sign-in",
      fields: [
        { key: "site", label: "Website", placeholder: "example.com", inputMode: "url" },
        { key: "username", label: "Username or email" },
        { key: "password", label: "Password", secret: true },
        { key: "name", label: "Name", placeholder: "Optional" },
      ],
      check: addLogin,
    };
  if (kind === "credential")
    return {
      ...base,
      title: "Add a key",
      fields: [
        { key: "name", label: "Name", placeholder: "Stripe" },
        { key: "value", label: "Key", secret: true },
        { key: "variable", label: "Variable name", initial: "API_KEY" },
        { key: "hosts", label: "Website it's for", placeholder: "api.stripe.com", inputMode: "url" },
      ],
      check: addKey,
    };
  return { ...base, title: "Add a note", fields: [{ key: "name", label: "Name", placeholder: "Alarm code" }, { key: "body", label: "Note", area: true }], check: addNote };
}

export function changeSpec(e: Entry, what: "edit" | "password" | "note" | "totp" | { key: string }): FormSpec {
  const base = { submit: "Save", method: "PATCH" as const, itemId: e.id };
  if (what === "password") return { ...base, title: "New password", fields: [{ key: "password", label: "Password", secret: true }], check: replacePassword };
  if (what === "note") return { ...base, title: "Replace the note", fields: [{ key: "body", label: "Note", area: true }], check: replaceNote };
  if (what === "totp") return { ...base, title: e.hasTotp ? "Replace the phone code" : "Set up the phone code", fields: [{ key: "totp", label: "Setup key or otpauth link", secret: true }], check: setPhoneCode };
  if (what !== "edit") return { ...base, title: `Replace ${what.key}`, fields: [{ key: "value", label: what.key, secret: true }], check: (v) => replaceValue(e, what.key, v) };
  return {
    ...base,
    title: `Edit ${e.name}`,
    fields: [
      { key: "name", label: "Name", initial: e.name },
      ...(e.type === "login" ? [{ key: "site", label: "Website", initial: e.site ?? "", inputMode: "url" as const }, { key: "username", label: "Username or email", initial: e.username ?? "" }] : []),
      ...(e.type === "credential" ? [{ key: "hosts", label: "Website it's for", initial: e.hosts.join(", "), inputMode: "url" as const }] : []),
    ],
    check: (v) => editEntry(e, v),
  };
}

export const startValues = (spec: FormSpec): Record<string, string> => Object.fromEntries(spec.fields.map((f) => [f.key, f.initial ?? ""]));

/** The fields themselves, with what's wrong under each. */
export function Fields({ fields, values, errors, onChange, idBase }: { fields: Field[]; values: Record<string, string>; errors: FieldErrors; onChange: (key: string, value: string) => void; idBase: string }) {
  return (
    <>
      {fields.map((f) => {
        const id = `${idBase}-${f.key}`;
        const bad = errors[f.key];
        const attrs = f.secret || f.area ? SECRET_ATTRS : PLAIN_ATTRS;
        const common = { id, value: values[f.key] ?? "", placeholder: f.placeholder, name: `bubble-${f.key}`, "aria-invalid": bad ? true : undefined, "aria-describedby": bad ? `${id}-bad` : undefined, ...attrs };
        return (
          <div key={f.key} className="space-y-1.5">
            <label htmlFor={id} className="block text-sm font-medium">
              {f.label}
            </label>
            {f.area ? (
              <Textarea {...common} rows={4} onChange={(e) => onChange(f.key, e.target.value)} />
            ) : (
              <Input {...common} inputMode={f.inputMode} type={f.secret ? "password" : "text"} className="max-md:h-11" onChange={(e) => onChange(f.key, e.target.value)} />
            )}
            {bad && (
              <p id={`${id}-bad`} role="alert" className="text-[13px] text-bad">
                {bad}
              </p>
            )}
          </div>
        );
      })}
    </>
  );
}

export function VaultForm({ spec, send, onClose }: { spec: FormSpec; send: (body: Record<string, unknown>) => Promise<void>; onClose: () => void }) {
  const [values, setValues] = useState(() => startValues(spec));
  const [errors, setErrors] = useState<FieldErrors>({});
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const idBase = useId();
  // what was typed is dropped with the pop-up, whichever way it closes
  const close = () => {
    setValues({});
    onClose();
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const { errors: wrong, body } = spec.check(values);
    setErrors(wrong);
    setFailed(null);
    if (!body) return;
    if (!Object.keys(body).length) return close();
    setBusy(true);
    try {
      await send(body);
      close();
    } catch (err) {
      // what was typed stays, to fix or send again
      setFailed(problem(err, "save"));
      setBusy(false);
    }
  };
  return (
    <Modal title={spec.title} onClose={close} still>
      <form className="space-y-4" autoComplete="off" noValidate onSubmit={(e) => void submit(e)}>
        <Fields fields={spec.fields} values={values} errors={errors} idBase={idBase} onChange={(key, value) => {
          setValues((v) => ({ ...v, [key]: value }));
          setErrors(({ [key]: _, ...rest }) => rest);
        }} />
        {failed && (
          <p role="alert" className="text-sm text-bad">
            {failed}
          </p>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="ghost" className="max-md:h-11" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" className={cx("max-md:h-11")} disabled={busy}>
            {busy ? "Saving…" : spec.submit}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
