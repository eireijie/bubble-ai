import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { formatVaultRef, findVaultRefs, parseVaultRef, type LinkedItem, type VaultRefKind } from "@bubble-ai/core";
import { notePath, type Vault } from "@bubble-ai/vault";
import type { Caller } from "./api.ts";
import type { Hub } from "./hub.ts";

interface Helpers {
  need(req: FastifyRequest, reply: FastifyReply, opts?: { user?: boolean; owner?: boolean; member?: boolean }): Caller | null;
  parse<S extends z.ZodTypeAny>(schema: S, data: unknown, reply: FastifyReply): z.output<S> | null;
  /** the notes this caller may read / edit */
  readable(c: Caller): (path: string) => boolean;
  editable(c: Caller): (path: string) => boolean;
  vaultOf(c: Caller): Vault;
  channelVisible(c: Caller, channelId: string): unknown;
  /** files that are somebody's chat background or picture, not shared files */
  backgroundIds(workspaceId: string): Set<string>;
}

const MAX_TARGETS = 50;
const LABEL = { login: "Login", credential: "Credential", note: "Secure note" } as const;
const PAIR = z.object({ from: z.string().min(1).max(2000), to: z.string().min(1).max(2000) });

/**
 * Cross-links between Vault notes, files and passwords, for people only. A password is only ever
 * shown as its name and a small label (site, username or its type): no route here reads a sealed
 * value, and anything the caller couldn't open themselves is left out, not named.
 */
export function registerVaultLinksApi(app: FastifyInstance, hub: Hub, h: Helpers) {
  const { need, parse } = h;
  const links = hub.vaultLinks;

  /** The canonical form of a ref as typed (note paths normalised like every other note route), or null. */
  const canon = (raw: string): { ref: string; kind: VaultRefKind; id: string } | null => {
    const p = parseVaultRef(raw);
    if (!p) return null;
    let id = p.id;
    if (p.kind === "note") {
      try {
        id = notePath(id);
      } catch {
        return null;
      }
    }
    return { ref: formatVaultRef(p.kind, id), kind: p.kind, id };
  };

  /** Everything one request needs to name items: the notes this person may read, looked up lazily. */
  const lookup = (c: Caller) => {
    const canRead = h.readable(c);
    const vault = h.vaultOf(c);
    let notes: Map<string, { path: string; title: string }> | undefined;
    const noteMap = () => (notes ??= new Map(vault.list().map((n) => [n.path.toLowerCase(), { path: n.path, title: n.title }])));
    const hidden = h.backgroundIds(c.workspaceId);
    const guest = c.viewer.role === "guest";

    /** The item as this caller may see it, or null. */
    const item = (ref: string, via: "link" | "text"): LinkedItem | null => {
      const p = parseVaultRef(ref);
      if (!p) return null;
      const base = { ref: formatVaultRef(p.kind, p.id), kind: p.kind, id: p.id, via };
      if (p.kind === "note") {
        const n = noteMap().get(p.id.toLowerCase());
        if (!n || !canRead(n.path)) return null;
        const dir = n.path.includes("/") ? n.path.slice(0, n.path.lastIndexOf("/")) : null;
        return { ...base, ref: formatVaultRef("note", n.path), id: n.path, title: n.title || n.path, subtitle: dir };
      }
      if (p.kind === "file") {
        const f = hub.store.file(p.id);
        if (!f || f.workspaceId !== c.workspaceId || hidden.has(f.id) || (f.channelId && !h.channelVisible(c, f.channelId))) return null;
        return { ...base, title: f.name, subtitle: f.mime || null };
      }
      if (guest) return null;
      const it = hub.vaultItems.get(c.workspaceId, p.id);
      if (!it) return null;
      // a name and a label only: never a secret, never a key name or note text
      return { ...base, title: it.name, subtitle: it.site || it.username || LABEL[it.type] };
    };

    /** Whether the item is simply gone (so a link to it can show as deleted) rather than hidden from this caller. */
    const gone = (ref: string): boolean => {
      const p = parseVaultRef(ref);
      if (!p || guest) return false;
      if (p.kind === "note") return canRead(p.id) && !noteMap().has(p.id.toLowerCase());
      if (p.kind === "file") return !hub.store.file(p.id) || hub.store.file(p.id)!.workspaceId !== c.workspaceId;
      return !hub.vaultItems.get(c.workspaceId, p.id);
    };

    /** An item to list: as seen, or a "Deleted item" stand-in, or nothing. */
    const shown = (ref: string, via: "link" | "text", allowMissing: boolean): LinkedItem | null => {
      const it = item(ref, via);
      if (it) return it;
      const p = parseVaultRef(ref);
      if (!allowMissing || !p || !gone(ref)) return null;
      return { ref: formatVaultRef(p.kind, p.id), kind: p.kind, id: p.id, title: "Deleted item", subtitle: null, via, missing: true };
    };

    /** May this caller change links that start at this item? 403 text when not. */
    const mayChange = (kind: VaultRefKind, id: string): string | null => {
      if (kind === "note") return h.editable(c)(id) ? null : "you can't edit that note";
      if (kind === "password") return c.viewer.role === "owner" ? null : "only an owner can link a password";
      return guest ? "guests can't link files" : null;
    };

    return { item, shown, mayChange, noteMap, canRead, guest, hidden };
  };

  const bodyOf = (c: Caller, req: FastifyRequest, reply: FastifyReply) => {
    const body = parse(PAIR, req.body, reply);
    if (!body) return null;
    const from = canon(body.from);
    const to = canon(body.to);
    if (!from || !to) return void reply.code(400).send({ error: "not a Vault address" }), null;
    if (from.ref === to.ref) return void reply.code(400).send({ error: "an item can't link to itself" }), null;
    return { from, to };
  };

  app.get("/api/vault/links", async (req, reply) => {
    const c = need(req, reply, { user: true });
    if (!c) return;
    reply.header("cache-control", "no-store");
    const me = canon((req.query as { ref?: string }).ref ?? "");
    if (!me) return reply.code(400).send({ error: "not a Vault address" });
    const l = lookup(c);
    const self = l.item(me.ref, "link");
    if (!self) return reply.code(404).send({ error: "not found" });
    const vault = h.vaultOf(c);
    const merge = (from: Array<[string, "link" | "text"]>, missing: boolean) => {
      const seen = new Map<string, LinkedItem>();
      for (const [ref, via] of from) {
        // "link" wins over "text"; an item never lists itself
        if (ref === self.ref || (seen.has(ref) && (seen.get(ref)!.via === "link" || via === "text"))) continue;
        const it = l.shown(ref, via, missing);
        if (it && it.ref !== self.ref) seen.set(it.ref, it);
      }
      return [...seen.values()];
    };
    const out: Array<[string, "link" | "text"]> = links.linksOf(c.workspaceId, self.ref).map((r) => [r, "link"]);
    if (me.kind === "note") out.push(...findVaultRefs(vault.refsFrom(self.id).join("\n")).map((r) => [r, "text"] as [string, "text"]));
    const back: Array<[string, "link" | "text"]> = links.backlinksOf(c.workspaceId, self.ref).map((r) => [r, "link"]);
    for (const src of vault.referencing(self.ref, l.canRead)) back.push([formatVaultRef("note", src), "text"]);
    return { ref: self.ref, item: self, linked: merge(out, true), backlinks: merge(back, false) };
  });

  app.post("/api/vault/links", async (req, reply) => {
    const c = need(req, reply, { user: true });
    if (!c) return;
    reply.header("cache-control", "no-store");
    const b = bodyOf(c, req, reply);
    if (!b) return;
    const l = lookup(c);
    const from = l.item(b.from.ref, "link");
    const to = l.item(b.to.ref, "link");
    if (!from || !to) return reply.code(404).send({ error: "not found" });
    const refused = l.mayChange(from.kind, from.id);
    if (refused) return reply.code(403).send({ error: refused });
    links.add(c.workspaceId, from.ref, to.ref, c.actor.id);
    return { ok: true };
  });

  app.delete("/api/vault/links", async (req, reply) => {
    const c = need(req, reply, { user: true });
    if (!c) return;
    reply.header("cache-control", "no-store");
    const b = bodyOf(c, req, reply);
    if (!b) return;
    const l = lookup(c);
    const from = l.item(b.from.ref, "link");
    if (!from) return reply.code(404).send({ error: "not found" });
    const refused = l.mayChange(from.kind, from.id);
    if (refused) return reply.code(403).send({ error: refused });
    links.remove(c.workspaceId, from.ref, b.to.ref);
    return { ok: true };
  });

  /** What the "Link to…" picker offers: notes, files and (for people who may see them) passwords matching what was typed. */
  app.get("/api/vault/link-targets", async (req, reply) => {
    const c = need(req, reply, { user: true });
    if (!c) return;
    reply.header("cache-control", "no-store");
    const q = req.query as { q?: string; kind?: string };
    const kind = q.kind === "note" || q.kind === "file" || q.kind === "password" ? q.kind : null;
    const needle = (q.q ?? "").trim().toLowerCase().slice(0, 200);
    const has = (...s: Array<string | null | undefined>) => !needle || s.some((x) => !!x && x.toLowerCase().includes(needle));
    const l = lookup(c);
    const out: LinkedItem[] = [];
    const push = (it: LinkedItem | null) => it && out.length < MAX_TARGETS && out.push(it);
    if (!kind || kind === "note") {
      for (const n of l.noteMap().values()) {
        if (out.length >= MAX_TARGETS) break;
        if (l.canRead(n.path) && has(n.title, n.path)) push(l.item(formatVaultRef("note", n.path), "link"));
      }
    }
    if (!kind || kind === "file") {
      for (const f of hub.store.files(c.workspaceId)) if (has(f.name)) push(l.item(formatVaultRef("file", f.id), "link"));
    }
    if ((!kind || kind === "password") && !l.guest) {
      for (const it of hub.vaultItems.list(c.workspaceId)) if (has(it.name, it.site, it.username)) push(l.item(formatVaultRef("password", it.id), "link"));
    }
    return out;
  });
}
