// Lets Node run Bubble AI's TypeScript (through tsx), by Bubble AI's own settings only, so its programs are the same
// whichever folder they're started in. Whatever runs our TypeScript loads this first, and nothing else loads tsx.
import Module, { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

// a package that isn't installed is looked for in Bubble AI's own folder only, not above it or in the home folder. This
// is for require(): what our code imports is always installed (own-settings.test.ts sees to that)
const root = fileURLToPath(new URL("..", import.meta.url));
const plain = (file) => (process.platform === "win32" ? file.toLowerCase() : file);
const own = (file) => plain(file).startsWith(plain(root));
const lookupPaths = Module._resolveLookupPaths;
Module._resolveLookupPaths = (request, parent) => {
  const dirs = lookupPaths(request, parent);
  return dirs && parent?.filename && own(parent.filename) ? dirs.filter((dir) => own(dir + path.sep)) : dirs;
};

// no compiled copies kept in the temp folder (tsx looks at this as it loads)
const before = process.env.TSX_DISABLE_CACHE;
process.env.TSX_DISABLE_CACHE = "1";
const { register } = await import("tsx/esm/api");

// once everything is loaded the compiler has nothing left to do, but would keep waking the computer (on an older Node
// it's out of reach from here, and sleeps)
const { stop } = createRequire(import.meta.resolve("tsx/esm/api"))("esbuild");
const idle = setTimeout(stop, 2000).unref();

// no tsconfig.json: our code needs none to run, and the nearest one may be somebody else's
register({ tsconfig: false, onImport: () => idle.refresh() });

// that was for this program, not for the ones it starts
if (before === undefined) delete process.env.TSX_DISABLE_CACHE;
else process.env.TSX_DISABLE_CACHE = before;
