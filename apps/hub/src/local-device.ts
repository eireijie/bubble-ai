import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { envVar, channel } from "@bubble-ai/core";
import { issueToken } from "./auth.ts";
import type { Hub } from "./hub.ts";
import { HOME_KEY } from "./shared-computer.ts";

/**
 * The hub's own computer as a device, without tokens: `bubble-ai service install node --local` (the
 * installer runs it) leaves a request next to the hub's data, and once the organization has an
 * owner the hub registers this computer as their device and writes back where and how to connect.
 * The device service, waiting on the same computer, picks that up and connects.
 */
export const REQUEST_FILE = "local-device.request";
export const GRANT_FILE = "local-device.json";

/** Where those two files go: the hub's data, or $BUBBLE_LOCAL_DEVICE_DIR for a device that mustn't see that data. */
export const localDeviceDir = (dataDir: string) => envVar("LOCAL_DEVICE_DIR") ?? dataDir;

export interface LocalDeviceGrant {
  hub: string;
  token: string;
  name: string;
}

/** This computer's name for the device list ("Alexs-MacBook-Air.local" → "Alexs-MacBook-Air"). */
export const localName = (host = os.hostname()) => host.replace(/\.(local|lan|home)$/i, "").slice(0, 80) || "This computer";

/** Answer a waiting request, if there is one and an owner to give the device to. True when a device was made. */
export function grantLocalDevice(hub: Hub, dataDir: string, port = Number(process.env.PORT ?? channel().port)): boolean {
  const dir = localDeviceDir(dataDir);
  const request = path.join(dir, REQUEST_FILE);
  const grant = path.join(dir, GRANT_FILE);
  if (!fs.existsSync(request) || fs.existsSync(grant)) return false;
  const ws = hub.store.firstWorkspace();
  const owner = ws ? hub.store.members(ws.id).find((m) => m.role === "owner") : undefined;
  if (!ws || !owner) return false;
  let name = localName();
  try {
    const asked = JSON.parse(fs.readFileSync(request, "utf8")) as { name?: unknown };
    if (typeof asked.name === "string" && asked.name.trim()) name = asked.name.trim().slice(0, 80);
  } catch {}
  const node = hub.store.createNode(ws.id, name, owner.id);
  // the device Bubble AI lives on: agents' AI tools and the shared computer go here (shared-computer.ts)
  hub.store.setSetting(ws.id, HOME_KEY, node.id);
  // and it is the workspace's server unless its owner already picked another
  if (!hub.store.nodes(ws.id).some((n) => n.kind === "server")) hub.store.setNodeKind(node.id, "server");
  const body: LocalDeviceGrant = { hub: `http://127.0.0.1:${port}`, token: issueToken(hub.store.db, "node", node.id, ws.id, name), name };
  fs.writeFileSync(grant, JSON.stringify(body, null, 2), { mode: 0o600 });
  // the device may run as another user (a Cloud server's container): it owns the folder they share
  const { uid, gid } = fs.statSync(dir);
  try {
    fs.chownSync(grant, uid, gid);
  } catch {}
  fs.rmSync(request, { force: true });
  return true;
}

/** Keep answering: now, and every few seconds (a request can come before or after the first account). */
export function watchLocalDevice(hub: Hub, dataDir: string): () => void {
  const check = () => {
    try {
      grantLocalDevice(hub, dataDir);
    } catch {}
  };
  check();
  const t = setInterval(check, 3000);
  t.unref();
  return () => clearInterval(t);
}
