import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { BuildOptions } from "esbuild";

const MCP_MAIN = fileURLToPath(new URL("../../../packages/mcp/src/main.ts", import.meta.url));
const BROWSER_PROXY = fileURLToPath(new URL("./computers/browser-proxy.ts", import.meta.url));

const bundled = new Map<string, Promise<{ code: string; hash: string }>>();

/**
 * One of Bubble AI's programs as a single file that runs on any Node 22, so a harness inside a VM gets
 * it without this device's node_modules (which are built for this device's OS). Built once per process
 * with esbuild, which Bubble AI already has (through tsx).
 */
function bundle(name: string, entry: Pick<BuildOptions, "entryPoints" | "stdin">): Promise<{ code: string; hash: string }> {
  let made = bundled.get(name);
  if (made) return made;
  made = (async () => {
    const { buildSync, stop } = await import("esbuild");
    // in one go: bin/typescript.mjs stops the compiler once nothing is loading, and so does this when it's done
    const out = buildSync({
      ...entry,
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
    const code = out.outputFiles![0].text;
    return { code, hash: crypto.createHash("sha256").update(code).digest("hex").slice(0, 16) };
  })().catch((err) => {
    bundled.delete(name);
    throw err;
  });
  bundled.set(name, made);
  return made;
}

/** wisp-mcp: Bubble AI's tools. */
export const mcpBundle = () => bundle("mcp", { entryPoints: [MCP_MAIN] });

/** The browser tools' stand-in (computers/browser-proxy.ts), which holds them back while a person has the computer. */
export const browserProxyBundle = () => bundle("browser", { stdin: { contents: `import { main } from ${JSON.stringify(BROWSER_PROXY)};\nawait main();\n`, resolveDir: path.dirname(BROWSER_PROXY), loader: "ts" } });
