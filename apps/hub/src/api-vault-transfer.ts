import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Caller } from "./api.ts";
import { contentDisposition } from "./api.ts";
import type { Hub } from "./hub.ts";
import { LoginError } from "./logins.ts";
import { CsvError, csvToItems, detectCsvFormat, itemsToCsv, parseCsvDetailed, type ImportItem } from "./vault-csv.ts";
import { scrubCredentials, stripUserinfo } from "./url-userinfo.ts";
import { VaultError, type VaultItemInput } from "./vault-items.ts";
import { decryptBackup, encryptBackup, type ExportItem } from "./vault-transfer.ts";

interface Helpers {
  need(req: FastifyRequest, reply: FastifyReply, opts?: { user?: boolean; owner?: boolean; member?: boolean }): Caller | null;
  parse<S extends z.ZodTypeAny>(schema: S, data: unknown, reply: FastifyReply): z.output<S> | null;
}

const BODY_LIMIT = 12 * 1024 * 1024;
const DUPES = z.enum(["skip", "update", "keep"]).default("skip");
const CSV_BODY = z.object({ csv: z.string().max(BODY_LIMIT), dryRun: z.boolean().optional(), duplicates: DUPES });
const BUBBLE_BODY = z.object({ file: z.union([z.string().max(BODY_LIMIT), z.record(z.string(), z.unknown())]), passphrase: z.string().min(1).max(1000), dryRun: z.boolean().optional(), duplicates: DUPES });
const EXPORT_BODY = z.discriminatedUnion("format", [
  z.object({ format: z.literal("bubble"), passphrase: z.string().min(10, "use a passphrase of at least 10 characters").max(1000) }),
  z.object({ format: z.literal("csv"), confirm: z.boolean().optional() }),
]);

type Invalid = { row: number; reason: string };
type Dupes = z.infer<typeof DUPES>;

/**
 * Files from other password managers can carry a sign-in inside an address (https://user:pass@host). It's
 * dropped from every plain-text field before anything is previewed, matched, saved or audited, and before a
 * long name is cut to size; the password itself comes in through its own (sealed) field.
 */
const MAX_NAME = 200;
const withoutUserinfo = (i: ImportItem): ImportItem => {
  // the whole name is scrubbed before it's cut: cut first, an @host past the cut would hide the sign-in
  const out: ImportItem = { ...i, name: scrubCredentials(i.name).slice(0, MAX_NAME) };
  if (i.url !== undefined) out.url = stripUserinfo(i.url) || undefined;
  if (i.site !== undefined) out.site = stripUserinfo(i.site) || undefined;
  if (i.hosts) out.hosts = i.hosts.map((h) => stripUserinfo(h));
  return out;
};

const hostOfUrl = (u?: string) => {
  try {
    return u ? new URL(u).hostname : undefined;
  } catch {
    return undefined;
  }
};

/** Bring items in from a CSV or an encrypted backup, and take them out as one. Owner only; no secret is ever in a response except the export file itself. */
export function registerVaultTransferApi(app: FastifyInstance, hub: Hub, h: Helpers) {
  const { need, parse } = h;
  const v = hub.vaultItems;
  const fail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof LoginError) return reply.code(err.status).send({ error: err.message });
    if (err instanceof CsvError) return reply.code(400).send({ error: err.message });
    throw err;
  };
  const today = () => new Date().toISOString().slice(0, 10);

  const toInput = (i: ImportItem): VaultItemInput => {
    if (i.type === "note") return { type: "note", name: i.name, body: i.body ?? "", tags: i.tags };
    if (i.type === "credential") return { type: "credential", name: i.name, values: i.values, hosts: i.hosts, tags: i.tags };
    return { type: "login", name: i.name, site: i.site, url: i.url, username: i.username, password: i.password, totp: i.totp, notes: i.notes, tags: i.tags };
  };

  /** Only what the file really has: an empty field never wipes what's saved. */
  const toPatch = (i: ImportItem): Partial<Omit<VaultItemInput, "type">> => {
    const p: Partial<Omit<VaultItemInput, "type">> = {};
    if (i.type === "login") {
      if (i.password) p.password = i.password;
      if (i.username) p.username = i.username;
      if (i.totp) p.totp = i.totp;
      if (i.url) p.url = i.url;
      if (i.notes) p.notes = i.notes;
    } else if (i.type === "credential") {
      if (i.values && Object.keys(i.values).length) p.values = i.values;
      if (i.hosts?.length) p.hosts = i.hosts;
    } else if (i.body) p.body = i.body;
    if (i.tags?.length) p.tags = i.tags;
    return p;
  };

  const dupOf = (ws: string, i: ImportItem): string | null => {
    const d = v.findDuplicate(ws, { type: i.type, name: i.name, site: i.site, url: i.url, username: i.username }) as unknown;
    return typeof d === "string" ? d : ((d as { id?: string } | null | undefined)?.id ?? null);
  };

  /** Dry run: counts and a preview, no writes. Real run: add / update / skip each item. */
  const run = (c: Caller, given: ImportItem[], invalid: Invalid[], dryRun: boolean, duplicates: Dupes, format: string, rowOf: (i: number) => number) => {
    const ws = c.workspaceId;
    const items = given.map(withoutUserinfo);
    if (dryRun) {
      const preview: { name: string; site: string | null; username: string | null; type: string; duplicate: boolean }[] = [];
      let dupes = 0;
      for (const it of items) {
        const duplicate = !!dupOf(ws, it);
        if (duplicate) dupes++;
        if (preview.length < 50) preview.push({ name: it.name, site: it.site ?? hostOfUrl(it.url) ?? null, username: it.username ?? null, type: it.type, duplicate });
      }
      return { format, total: items.length + invalid.length, valid: items.length, duplicates: dupes, invalid, preview };
    }
    let created = 0;
    let updated = 0;
    let skipped = 0;
    const bad = [...invalid];
    items.forEach((it, n) => {
      try {
        const dup = duplicates === "keep" ? null : dupOf(ws, it);
        if (dup && duplicates === "skip") skipped++;
        else if (dup) {
          v.update(ws, c.actor.id, dup, toPatch(it));
          updated++;
        } else {
          v.create(ws, c.actor.id, toInput(it));
          created++;
        }
      } catch (err) {
        if (!(err instanceof LoginError)) throw err;
        bad.push({ row: rowOf(n), reason: err.message });
      }
    });
    bad.sort((a, b) => a.row - b.row);
    v.audit(ws, "vault:*", "Vault", "import", null, { kind: "user", id: c.actor.id }, `${format}: ${created} added, ${updated} updated, ${skipped} skipped${bad.length ? `, ${bad.length} couldn't be read` : ""}`);
    return { format, created, updated, skipped, invalid: bad };
  };

  app.post("/api/vault/import/csv", { bodyLimit: BODY_LIMIT }, async (req, reply) => {
    const c = need(req, reply, { owner: true });
    if (!c) return;
    reply.header("cache-control", "no-store");
    const body = parse(CSV_BODY, req.body, reply);
    if (!body) return;
    try {
      const { rows, numbers } = parseCsvDetailed(body.csv);
      if (!rows.length) throw new VaultError("That file is empty.");
      const det = detectCsvFormat(rows[0]!);
      if (!det) throw new VaultError("I couldn't find a password column in that file. The first row should name the columns (name, url, username, password).");
      const { items, invalid } = csvToItems(rows.slice(1), det, numbers.slice(1));
      // rows that became items keep their spreadsheet row for later errors
      const invalidRows = new Set(invalid.map((x) => x.row));
      const okRows = numbers.slice(1).filter((n) => !invalidRows.has(n));
      return run(c, items, invalid, !!body.dryRun, body.duplicates, det.format, (i) => okRows[i] ?? 0);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post("/api/vault/import/bubble", { bodyLimit: BODY_LIMIT }, async (req, reply) => {
    const c = need(req, reply, { owner: true });
    if (!c) return;
    reply.header("cache-control", "no-store");
    const body = parse(BUBBLE_BODY, req.body, reply);
    if (!body) return;
    try {
      const payload = await decryptBackup(body.file, body.passphrase);
      const items: ImportItem[] = [];
      const invalid: Invalid[] = [];
      const rowOf: number[] = [];
      const str = (x: unknown) => (typeof x === "string" ? x : undefined);
      payload.items.forEach((raw, n) => {
        const r = raw as unknown as Record<string, unknown>;
        const type = r?.type;
        const name = str(r?.name)?.trim();
        const row = n + 1;
        if (type !== "login" && type !== "credential" && type !== "note") return void invalid.push({ row, reason: "unknown kind of item" });
        if (!name) return void invalid.push({ row, reason: "no name" });
        const tags = Array.isArray(r.tags) ? r.tags.filter((t): t is string => typeof t === "string") : undefined;
        // the full name: withoutUserinfo takes any sign-in out of it before cutting it to size
        const it: ImportItem = { type, name, ...(tags?.length ? { tags } : {}) };
        if (type === "login") {
          if (!str(r.password)) return void invalid.push({ row, reason: "no password in this item" });
          Object.assign(it, { site: str(r.site) || undefined, url: str(r.url) || undefined, username: str(r.username) || undefined, password: str(r.password), totp: str(r.totp) || undefined, notes: str(r.notes) || undefined });
        } else if (type === "credential") {
          const values = r.values && typeof r.values === "object" ? Object.fromEntries(Object.entries(r.values as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string")) : {};
          if (!Object.keys(values).length) return void invalid.push({ row, reason: "no values in this item" });
          it.values = values;
          if (Array.isArray(r.hosts)) it.hosts = r.hosts.filter((x): x is string => typeof x === "string");
        } else {
          if (!str(r.body)?.trim()) return void invalid.push({ row, reason: "this note is empty" });
          it.body = str(r.body);
        }
        items.push(it);
        rowOf.push(row);
      });
      return run(c, items, invalid, !!body.dryRun, body.duplicates, "Bubble backup", (i) => rowOf[i] ?? 0);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post("/api/vault/export", { bodyLimit: BODY_LIMIT }, async (req, reply) => {
    const c = need(req, reply, { owner: true });
    if (!c) return;
    reply.header("cache-control", "no-store");
    const body = parse(EXPORT_BODY, req.body, reply);
    if (!body) return;
    const by = { kind: "user" as const, id: c.actor.id };
    try {
      const all = v.exportAll(c.workspaceId);
      if (body.format === "csv") {
        if (body.confirm !== true) return reply.code(400).send({ error: "A CSV export is plain text with every password readable. Confirm that you want it first." });
        const logins = all.filter((i) => i.type === "login");
        const csv = itemsToCsv(logins.map((i) => ({ name: i.name, url: i.url, site: i.site, username: i.username, password: i.secret.password, notes: i.secret.notes, totp: i.secret.totp })));
        v.audit(c.workspaceId, "vault:*", "Vault", "export", null, by, `plain-text CSV, ${logins.length} logins`);
        return reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", contentDisposition("attachment", `bubble-passwords-${today()}.csv`)).send(csv);
      }
      const items: ExportItem[] = all.map((i) => ({
        type: i.type,
        name: i.name,
        site: i.site,
        url: i.url,
        username: i.username,
        hosts: i.type === "credential" ? i.hosts : undefined,
        tags: i.tags?.length ? i.tags : undefined,
        ...i.secret,
      }));
      const env = await encryptBackup({ items }, body.passphrase);
      v.audit(c.workspaceId, "vault:*", "Vault", "export", null, by, `encrypted backup, ${items.length} items`);
      return reply.header("content-type", "application/json; charset=utf-8").header("content-disposition", contentDisposition("attachment", `bubble-vault-${today()}.bubble-vault.json`)).send(JSON.stringify(env));
    } catch (err) {
      return fail(reply, err);
    }
  });
}
