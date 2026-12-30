import { expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildHub } from "../src/app.ts";

it("waits for queued vault work before closing its database and returns with a readable committed note", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-shutdown-memory-"));
  const {app, hub} = await buildHub({dataDir:root, setupCode:false});
  let release!: () => void;
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const hold = hub.vaults.primary.exclusive(async () => { entered(); await blocked; });
  await started;
  const write = hub.vaults.primary.write("shared/Shutdown.md", "# Shutdown\n\nSaved before closing.", {name:"QA",email:"qa@localhost"});
  // The note's file IO must finish and reach the queued commit before closing.
  await expect.poll(async () => fs.readFile(path.join(root,"vault/shared/Shutdown.md"),"utf8").catch(() => "")).toContain("Saved before closing");
  let closed = false;
  const closing = app.close().then(() => { closed = true; });
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(closed).toBe(false);
  release();
  await Promise.all([hold, write, closing]);
  const reopened = await buildHub({dataDir:root, setupCode:false});
  expect((await reopened.hub.vaults.primary.read("shared/Shutdown.md")).content).toContain("Saved before closing");
  expect(await reopened.hub.vaults.primary.history("shared/Shutdown.md")).not.toHaveLength(0);
  await reopened.app.close();
  await fs.rm(root,{recursive:true,force:true});
});

it("closes a workspace's memory that was still being opened", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-shutdown-opening-"));
  const { app, hub } = await buildHub({ dataDir: root, setupCode: false });
  hub.store.createWorkspace("First");
  const second = hub.store.createWorkspace("Second").id;
  const opening = hub.vaults.open(second);
  await app.close();
  const vault = await opening;
  expect(() => vault.list()).toThrow("not open");
  await fs.rm(root, { recursive: true, force: true });
});
