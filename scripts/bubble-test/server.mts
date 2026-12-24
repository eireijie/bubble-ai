/**
 * The test server: this copy of the code with its own data, on its own port. It never migrates home folders,
 * announces itself on the network or touches Tailscale, so the real Bubble AI beside it stays as it is.
 * Started by bubble-test.sh, which sets HOME, PORT and BUBBLE_TEST_DIR.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildHub } from "../../apps/hub/src/app.ts";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const dir = process.env.BUBBLE_TEST_DIR;
const port = Number(process.env.PORT);
if (!dir || !port || port === 4747) throw new Error("Start this with bubble-test.sh: it needs its own folder and a port that isn't Bubble AI's.");

const { app, setupCode } = await buildHub({ dataDir: path.join(dir, "data"), webDir: path.join(root, "apps/web/dist"), logger: { level: "warn" } });
await app.listen({ port, host: "0.0.0.0" });
console.log(`test server on port ${port}${setupCode.code ? ", waiting for its first account" : ""}`);
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => void app.close().then(() => process.exit(0)));
