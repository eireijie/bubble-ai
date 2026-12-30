import { filesPosted } from "./file-access.ts";
import type { Hub } from "./hub.ts";
import { dropFiles } from "./picks.ts";

/** A picture a recorder took: "step-3.jpg", as every Bubble AI app names them. */
const STEP_PICTURE = /^step-\d{1,3}\.jpg$/;
const DONE = "files.taughtClosed";

/**
 * Pictures of a person's screen taken while they taught a task used to be uploaded with no chat, so
 * everyone in the workspace could open them. Once per workspace: the ones a recording names become
 * part of the teacher's chat with that agent, and ones nothing uses any more (a recording that was
 * never sent) go back to whoever uploaded them. Files posted anywhere keep working as they did.
 */
export async function closeOldTaughtPictures(hub: Hub) {
  const { store } = hub;
  for (const { id: ws } of store.db.prepare("SELECT id FROM workspaces").all() as { id: string }[]) {
    if (store.setting(ws, DONE)) continue;
    const vault = hub.vault(ws);
    let missed = false;
    for (const { path } of vault.list((p) => /^agents\/[^/]+\/(lessons\/.+|routines\/.+\.recording)\.md$/.test(p))) {
      const agent = store.agent(path.split("/")[1]);
      if (!agent || agent.workspaceId !== ws) continue;
      const text = await vault.read(path).then((n) => n.content, () => ((missed = true), ""));
      for (const m of text.matchAll(/\(screen before: file ([\w-]+)\)/g)) {
        const f = store.file(m[1]);
        if (f?.workspaceId === ws && f.uploaderKind === "user" && !f.channelId) store.filesIntoChat([f.id], f.uploaderId, store.dmChannel(ws, f.uploaderId, agent.id).id, true);
      }
    }
    const loose = store.db
      .prepare("SELECT id, name FROM files WHERE workspace_id = ? AND channel_id IS NULL AND private = 0 AND uploader_kind = 'user' AND mime = 'image/jpeg' AND name LIKE 'step-%.jpg'")
      .all(ws) as { id: string; name: string }[];
    const steps = loose.filter((f) => STEP_PICTURE.test(f.name));
    // every chat's messages, read once: these have no chat of their own yet
    const posted = steps.length ? filesPosted(store, (store.db.prepare("SELECT id FROM channels WHERE workspace_id = ?").all(ws) as { id: string }[]).map((c) => c.id)) : new Set<string>();
    for (const f of steps) if (!posted.has(f.id)) store.db.prepare("UPDATE files SET private = 1 WHERE id = ?").run(f.id);
    // a recording that couldn't be read (its disk isn't there) is looked at next time
    if (!missed) store.setSetting(ws, DONE, "1");
  }
}

const DAY = 24 * 60 * 60_000;
/** When this first ran here: only pictures sent up since are cleared by themselves. */
const SINCE = "files.unsentSince";

/**
 * Pictures of a recording that never became a task: it was refused, or the app closed or lost its
 * connection halfway through sending. They're private and in no list, so nobody would ever find them to
 * delete. A day later they go. Ones from before this was here stay: nobody was told they would go. Not in
 * a workspace whose old recordings haven't all been read yet (closeOldTaughtPictures): one may still name them.
 */
export function dropUnsentPictures(hub: Hub, filesDir: string, now = Date.now()) {
  const { store } = hub;
  for (const { id: ws } of store.db.prepare("SELECT id FROM workspaces").all() as { id: string }[]) if (!store.setting(ws, SINCE)) store.setSetting(ws, SINCE, new Date(now).toISOString());
  const left = store.db
    .prepare(
      `SELECT id, workspace_id AS ws, name, created_at AS at FROM files WHERE private = 1 AND channel_id IS NULL AND uploader_kind = 'user' AND mime = 'image/jpeg' AND name LIKE 'step-%.jpg' AND created_at < ?
       AND NOT EXISTS (SELECT 1 FROM file_chats c WHERE c.file_id = files.id)`,
    )
    .all(new Date(now - DAY).toISOString()) as { id: string; ws: string; name: string; at: string }[];
  const gone = left.filter((f) => STEP_PICTURE.test(f.name) && store.setting(f.ws, DONE) && f.at >= (store.setting(f.ws, SINCE) ?? "9"));
  // whatever a recording, a face or a chat's settings still uses stays
  if (gone.length) dropFiles(store, filesDir, gone.map((f) => f.id));
}
