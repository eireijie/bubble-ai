/**
 * This computer as the test server's device, so agents there can work. It uses the AI apps signed in here, and keeps
 * its own token, sessions and agent folders. It waits until the first account exists (apps/hub/src/local-device.ts).
 * Not `bubble-ai node start`: that one tidies up the real home folder's services first.
 */
import fs from "node:fs";
import path from "node:path";
import { NodeDaemon, type NodeConfig } from "../../apps/node/src/daemon.ts";

const root = process.env.BUBBLE_TEST_DIR;
if (!root) throw new Error("Start this with bubble-test.sh.");
const dir = path.join(root, "device");
const file = path.join(dir, "config.json");
const data = path.join(root, "data");
const [request, grant] = [path.join(data, "local-device.request"), path.join(data, "local-device.json")];

fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
let cfg: Omit<NodeConfig, "dir"> | null = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
if (!cfg) {
  fs.mkdirSync(data, { recursive: true, mode: 0o700 });
  if (!fs.existsSync(grant)) fs.writeFileSync(request, JSON.stringify({ name: "This Mac (test)" }), { mode: 0o600 });
  console.log("waiting for the first account");
  while (!fs.existsSync(grant)) await new Promise((r) => setTimeout(r, 1500));
  const got = JSON.parse(fs.readFileSync(grant, "utf8")) as { hub: string; token: string; name: string };
  cfg = { hub: got.hub, token: got.token, name: got.name };
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  // from here the token lives only in this device's own settings
  fs.rmSync(grant, { force: true });
}
const daemon = new NodeDaemon({ ...cfg, dir }, (m) => console.log(m));
daemon.start();
console.log("this Mac is connected to the test server");
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => void Promise.resolve(daemon.stop()).finally(() => process.exit(0)));
