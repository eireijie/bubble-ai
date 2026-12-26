/**
 * The saved list of computers. No passwords, ever: each service's own app asks for them, and the
 * schemas refuse unknown fields. IDs and hosts come from people and end up in command lines and URLs
 * (launch.ts), so only the exact shapes each service uses get in.
 */
import { randomBytes } from "node:crypto";
import { isIPv4, isIPv6 } from "node:net";
import path from "node:path";
import { z } from "zod";
import { readPrivateJson, writePrivateJson } from "./files.ts";
import { LAYOUTS, type Layout } from "./layout.ts";

export const WEB_KVMS = ["jetkvm", "nanokvm", "pikvm"] as const;

export function isHost(host: string): boolean {
  if (isIPv4(host)) return true;
  // no zone ids: "%" means something else in URLs and on Windows
  if (host.includes(":")) return isIPv6(host) && !host.includes("%");
  if (host.length > 253) return false;
  const labels = host.split(".");
  // all numbers and not an IPv4 address: a typo, or an address written to look like something else
  if (/^\d+$/.test(labels[labels.length - 1])) return false;
  return labels.every((l) => /^[A-Za-z0-9_]([A-Za-z0-9_-]{0,61}[A-Za-z0-9_])?$/.test(l));
}

const Name = z
  .string()
  .trim()
  .min(1, "Give the computer a name.")
  .max(60, "Use a shorter name.")
  .refine((s) => !/\p{Cc}|\p{Cf}/u.test(s), "Use letters, numbers and punctuation in the name.");
const Host = z.string().trim().refine(isHost, "Enter a computer name or IP address, like office-pc or 192.168.1.20.");
const PortNumber = z.number().int().min(1).max(65535);

/** IDs are often shown in groups ("123 456 789"). */
const serviceId = (ok: (s: string) => boolean, message: string) =>
  z
    .string()
    .max(300)
    .transform((s) => (/^[\d ]+$/.test(s.trim()) ? s.replace(/ /g, "") : s.trim()))
    .refine(ok, message);

/** An ID, a custom ID, or a direct address. Not id@server?key=, which could carry other settings. */
const rustDeskId = serviceId((s) => {
  if (/^\d{6,16}$/.test(s) || /^[A-Za-z][A-Za-z0-9_-]{5,15}$/.test(s) || isIPv4(s)) return true;
  const m = /^(.+):(\d{1,5})$/.exec(s);
  return !!m && !m[1].includes(":") && isHost(m[1]) && +m[2] >= 1 && +m[2] <= 65535;
}, "Enter the RustDesk ID shown on the other computer.");
const teamViewerId = serviceId((s) => /^\d{8,11}$/.test(s), "Enter the TeamViewer ID: the number shown on the other computer.");
const anyDeskId = serviceId(
  (s) => /^\d{9,10}$/.test(s) || /^[a-z0-9][a-z0-9._-]{0,63}@[a-z0-9][a-z0-9._-]{0,63}$/i.test(s),
  "Enter the AnyDesk address: the number or name@namespace shown on the other computer.",
);

const base = { id: z.string().regex(/^c_[a-f0-9]{12}$/), name: Name };
const object = <S extends z.ZodRawShape>(shape: S) => z.object({ ...base, ...shape }).strict();

export const Computer = z.discriminatedUnion("kind", [
  object({
    kind: z.literal("kvm"),
    layout: z.enum(LAYOUTS as [Layout, ...Layout[]]).default("us"),
    /** the camera the person picked for this box (a browser device id) */
    videoId: z.string().max(200).optional(),
  }),
  object({ kind: z.literal("rustdesk"), address: rustDeskId }),
  object({ kind: z.literal("teamviewer"), address: teamViewerId }),
  object({ kind: z.literal("anydesk"), address: anyDeskId }),
  object({ kind: z.literal("rdp"), host: Host, port: PortNumber.default(3389) }),
  object({ kind: z.literal("vnc"), host: Host, port: PortNumber.default(5900) }),
  object({ kind: z.literal("chrome-remote-desktop") }),
  object({ kind: z.literal("jetkvm"), host: Host, port: PortNumber.optional(), https: z.boolean().default(false) }),
  object({ kind: z.literal("nanokvm"), host: Host, port: PortNumber.optional(), https: z.boolean().default(false) }),
  object({ kind: z.literal("pikvm"), host: Host, port: PortNumber.optional(), https: z.boolean().default(true) }),
]);
export type Computer = z.infer<typeof Computer>;
export type ComputerKind = Computer["kind"];
type WithoutId<T> = T extends unknown ? Omit<T, "id"> : never;
export type NewComputer = WithoutId<z.input<typeof Computer>>;

const FileShape = z.object({ version: z.literal(1), computers: z.array(Computer).max(500) });

const newId = () => `c_${randomBytes(6).toString("hex")}`;

export class ComputerStore {
  /** set when the saved list had to be set aside; show it to the person */
  readonly notice: string | null;
  private readonly file: string;
  private computers: Computer[];

  constructor(dir: string) {
    this.file = path.join(dir, "computers.json");
    const read = readPrivateJson(this.file, FileShape, "list of computers");
    this.notice = read.notice;
    this.computers = read.value?.computers ?? [];
  }

  list(): Computer[] {
    return structuredClone(this.computers);
  }

  get(id: string): Computer | undefined {
    return structuredClone(this.computers.find((c) => c.id === id));
  }

  /** Throws zod's error if anything isn't acceptable; its messages are written for people. */
  add(input: NewComputer): Computer {
    const computer = Computer.parse({ ...input, id: newId() });
    this.save([...this.computers, computer]);
    return structuredClone(computer);
  }

  update(id: string, input: NewComputer): Computer {
    if (!this.computers.some((c) => c.id === id)) throw new Error("That computer isn't in the list any more.");
    const computer = Computer.parse({ ...input, id });
    this.save(this.computers.map((c) => (c.id === id ? computer : c)));
    return structuredClone(computer);
  }

  remove(id: string): boolean {
    const next = this.computers.filter((c) => c.id !== id);
    if (next.length === this.computers.length) return false;
    this.save(next);
    return true;
  }

  private save(computers: Computer[]) {
    writePrivateJson(this.file, FileShape.parse({ version: 1, computers }));
    this.computers = computers;
  }
}
