import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const MCP_MAIN = fileURLToPath(new URL("../../../packages/mcp/src/main.ts", import.meta.url));

let bundled: Promise<{ code: string; hash: string }> | null = null;

/**
 * wisp-mcp as a single file that runs on any Node 22, so a harness inside a VM gets Bubble AI's
 * tools without this device's node_modules (which are built for this device's OS). Built once per
 * process with esbuild, which Bubble AI already has (through tsx).
 */
export function mcpBundle(): Promise<{ code: string; hash: string }> {
  bundled ??= (async () => {
    const { buildSync, stop } = await import("esbuild");
    // in one go: bin/typescript.mjs stops the compiler once nothing is loading, and so does this when it's done
    const out = buildSync({
      entryPoints: [MCP_MAIN],
      bundle: true,
      tsconfigRaw: {}, // the nearest tsconfig.json may be somebody else's: the desktop app's copy has none
      platform: "node",
      format: "esm",
      target: "node22",
      write: false,
      logLevel: "silent",
      // some dependencies are CommonJS and require() Node's own modules
      banner: { js: "import { createRequire as __wispRequire } from 'node:module'; const require = __wispRequire(import.meta.url);" },
    });
    void stop();
    const code = out.outputFiles[0].text;
    return { code, hash: crypto.createHash("sha256").update(code).digest("hex").slice(0, 16) };
  })().catch((err) => {
    bundled = null;
    throw err;
  });
  return bundled;
}
