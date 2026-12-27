import { now } from "./auth.ts";
import type { Db } from "./db.ts";

/**
 * Links drawn by hand between Vault items (notes, files, passwords), kept as pairs of canonical
 * `vault://…` addresses. A link is one-way; the other side sees it as a backlink. Only addresses are
 * stored: nothing from inside an item (a password's value) ever lands here.
 */
export class VaultLinks {
  constructor(private db: Db) {}

  /** Link `src` to `dst` (again is fine). */
  add(workspaceId: string, src: string, dst: string, by: string | null) {
    this.db.prepare("INSERT OR IGNORE INTO vault_item_links (workspace_id, src, dst, created_by, created_at) VALUES (?, ?, ?, ?, ?)").run(workspaceId, src, dst, by, now());
  }

  remove(workspaceId: string, src: string, dst: string) {
    this.db.prepare("DELETE FROM vault_item_links WHERE workspace_id = ? AND src = ? AND dst = ?").run(workspaceId, src, dst);
  }

  /** What `ref` was linked to. */
  linksOf(workspaceId: string, ref: string): string[] {
    return (this.db.prepare("SELECT dst FROM vault_item_links WHERE workspace_id = ? AND src = ? ORDER BY created_at, dst").all(workspaceId, ref) as { dst: string }[]).map((r) => r.dst);
  }

  /** What was linked to `ref`. */
  backlinksOf(workspaceId: string, ref: string): string[] {
    return (this.db.prepare("SELECT src FROM vault_item_links WHERE workspace_id = ? AND dst = ? ORDER BY created_at, src").all(workspaceId, ref) as { src: string }[]).map((r) => r.src);
  }

  /** Drop every link naming `ref`, either way round (the item is gone). */
  forget(workspaceId: string, ref: string) {
    this.db.prepare("DELETE FROM vault_item_links WHERE workspace_id = ? AND (src = ? OR dst = ?)").run(workspaceId, ref, ref);
  }

  /** A note moved: links that named `from` now name `to`. */
  rename(workspaceId: string, from: string, to: string) {
    if (from === to) return;
    this.db.transaction(() => {
      // a link that would now exist twice (or point at itself) just goes
      this.db.prepare("UPDATE OR IGNORE vault_item_links SET src = ? WHERE workspace_id = ? AND src = ?").run(to, workspaceId, from);
      this.db.prepare("UPDATE OR IGNORE vault_item_links SET dst = ? WHERE workspace_id = ? AND dst = ?").run(to, workspaceId, from);
      this.forget(workspaceId, from);
      this.db.prepare("DELETE FROM vault_item_links WHERE workspace_id = ? AND src = dst").run(workspaceId);
    })();
  }
}
