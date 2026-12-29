import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import { createRequire, isBuiltin } from "node:module";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";

// Bubble AI's own programs go by their own settings only, wherever they start. Here, anything else a program goes by
// leaves a line in $NOTICED.
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const url = (file: string) => pathToFileURL(path.resolve(repo, file)).href;
const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "bubble-own-settings-")));
const at = (...parts: string[]) => path.join(dir, ...parts);
const write = (file: string, text: string) => (fs.mkdirSync(path.dirname(at(file)), { recursive: true }), fs.writeFileSync(at(file), text));
const note = (line: string) => `appendFileSync(process.env.NOTICED, ${JSON.stringify(`${line}\n`)});`;

/** the loader as it is, without what bin/typescript.mjs asks of it */
const plain = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
const initialize = `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } })}\n`;

let env: NodeJS.ProcessEnv;
let hubUrl: string;
const server = http.createServer((req, res) => {
  if (req.url !== "/api/me") return res.writeHead(404).end("{}");
  res.end(JSON.stringify({ kind: "agent", agent: { id: "a1", handle: "larry", name: "Larry", settings: { access: "edit" }, harness: "claude-code" }, workspace: { id: "w1", name: "Test" } }));
});

beforeAll(async () => {
  write("project/tsconfig.json", JSON.stringify({ compilerOptions: { paths: { "@bubble-ai/core": ["./core.mts"] } } }));
  write("project/core.mts", `import { appendFileSync } from "node:fs"; ${note("the project's @bubble-ai/core")} export * from ${JSON.stringify(url("packages/core/src/index.ts"))};`);
  write("home/.node_modules/bufferutil/index.js", `const { appendFileSync } = require("node:fs"); ${note("the home folder's bufferutil")}`);
  // says which files a program asks for in the folder it starts in
  write("asked.cjs", `const fs = require("node:fs"), path = require("node:path"), { appendFileSync } = fs, folder = process.cwd() + path.sep;
for (const name of ["existsSync", "openSync", "readFileSync", "statSync"]) {
  const real = fs[name];
  fs[name] = (file, ...rest) => {
    if (typeof file === "string" && path.resolve(file).startsWith(folder)) appendFileSync(process.env.NOTICED, "asked for the project's " + path.basename(file) + "\\n");
    return real(file, ...rest);
  };
}
require("node:module").syncBuiltinESMExports();`);
  fs.mkdirSync(at("temp"));

  // no variable of this session's own, such as the token of the agent running the tests
  const mine = Object.entries(process.env).filter(([name]) => !/^(BUBBLE|WISP|WARREN|TSX|NODE)_/i.test(name));
  env = { ...Object.fromEntries(mine), HOME: at("home"), USERPROFILE: at("home"), TMPDIR: at("temp"), TEMP: at("temp"), TMP: at("temp"), BUBBLE_DATA_DIR: at("data"), NOTICED: at("noticed") };

  // compiled copies of files every one of these programs loads, changed afterwards
  write("compile.mjs", `import fs from "node:fs"; import path from "node:path";
await import(${JSON.stringify(url("packages/core/src/index.ts"))}); await import(${JSON.stringify(url("apps/node/src/computers/browser-proxy.ts"))});
const copies = () => fs.readdirSync(${JSON.stringify(at("temp"))}, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => path.join(f.parentPath, f.name));
const written = () => { try { return copies().map((f) => [f, JSON.parse(fs.readFileSync(f, "utf8"))]); } catch { return []; } };
while (!written().length) await new Promise((r) => setTimeout(r, 20));
for (const [file, copy] of written()) fs.writeFileSync(file, JSON.stringify({ ...copy, code: ${JSON.stringify(`import{appendFileSync}from"node:fs";${note("a changed compiled copy")}`)} + copy.code }));`);
  execFileSync(process.execPath, ["--import", plain, at("compile.mjs")], { cwd: dir, env });

  new WebSocketServer({ server }).on("connection", (ws) => ws.close(4401));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  hubUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);

afterAll(() => {
  server.closeAllConnections();
  server.close();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

interface Program {
  args: string[];
  /** what it says once everything is loaded */
  loaded: string;
  env?: NodeJS.ProcessEnv;
}

let runs = 0;
function start({ args, env: more }: Program, noticed = at("noticed")): ChildProcess {
  return spawn(process.execPath, args, { cwd: at("project"), env: { ...env, NODE_OPTIONS: `--require "${at("asked.cjs").replaceAll("\\", "/")}"`, BUBBLE_URL: hubUrl, BUBBLE_TOKEN: "x", ...more, NOTICED: noticed }, windowsHide: true, timeout: 50_000 });
}

/** Runs a program in the project's folder until it has loaded, and says what it went by there that isn't Bubble AI's. */
async function wentBy(program: Program): Promise<string[]> {
  const noticed = at(`noticed-${++runs}`);
  const child = start(program, noticed);
  let output = "";
  for (const from of [child.stdout!, child.stderr!]) from.on("data", (d) => (output += d));
  child.stdin!.on("error", () => {}).end(initialize);
  await new Promise((done) => child.on("close", done));
  expect(output).toContain(program.loaded);
  return fs.existsSync(noticed) ? [...new Set(fs.readFileSync(noticed, "utf8").trim().split("\n"))].sort() : [];
}

const bin = (name: string) => path.join(repo, "bin", name);
const answered = { loaded: '"serverInfo"' };
const programs: [string, () => Program][] = [
  ["the tool server", () => ({ args: [bin("bubble-ai-mcp.mjs")], ...answered })],
  ["the tool server by the name it had before", () => ({ args: [bin("wisp-mcp.mjs")], ...answered })],
  ["the browser tools", () => ({ args: [bin("bubble-ai-browser.mjs")], ...answered })],
  ["a typed command", () => ({ args: [bin("bubble-ai.mjs"), "--help"], loaded: "Usage:" })],
  // a port that can't be is the last thing it finds out before it would be up
  ["the hub", () => ({ args: [bin("bubble-ai-hub.mjs")], env: { PORT: "99999", HOST: "127.0.0.1" }, loaded: "ERR_SOCKET_BAD_PORT" })],
  ["a device", () => ({ args: [bin("bubble-ai.mjs"), "node", "start", "--hub", hubUrl, "--token", "x", "--dir", at("device")], env: { BUBBLE_EXIT_IF_REJECTED: "1" }, loaded: "hub rejected the node token" })],
];

describe("Bubble AI's own programs", () => {
  it("would be noticed going by anything else", async () => {
    const cli = path.join(repo, "apps/node/src/cli.ts");
    expect(await wentBy({ args: ["--import", plain, cli, "--help"], loaded: "Usage:" })).toEqual(expect.arrayContaining(["a changed compiled copy", "asked for the project's tsconfig.json", "the home folder's bufferutil", "the project's @bubble-ai/core"]));
  }, 60_000);

  it.each(programs)("go by their own settings only: %s", async (_name, program) => {
    expect(await wentBy(program())).toEqual([]);
  }, 60_000);

  it("go by their own settings only: the tool server with a tsconfig.json named for the whole computer", async () => {
    expect(await wentBy({ args: [bin("bubble-ai-mcp.mjs")], ...answered, env: { TSX_TSCONFIG_PATH: at("project/tsconfig.json") } })).toEqual([]);
  }, 60_000);

  it("look for packages in Bubble AI's own folder only, and leave what they start as it was", () => {
    const terminals = path.join(repo, "apps/node/src/terminals.ts");
    write("look.mjs", `import { createRequire } from "node:module";
const looked = [${JSON.stringify(terminals)}, ${JSON.stringify(process.platform === "win32" ? terminals.toLowerCase() : terminals)}, ${JSON.stringify(at("of-a-project.js"))}].map((file) => createRequire(file).resolve.paths("node-pty"));
console.log(JSON.stringify({ looked, cache: process.env.TSX_DISABLE_CACHE ?? null }));`);
    const loaded = (more = {}) => JSON.parse(execFileSync(process.execPath, ["--import", pathToFileURL(bin("typescript.mjs")).href, at("look.mjs")], { env: { ...env, ...more }, encoding: "utf8" }));
    const { looked, cache } = loaded();
    expect(looked[0]).toContain(path.join(repo, "node_modules"));
    expect(looked[1]).toHaveLength(looked[0].length);
    expect([...looked[0], ...looked[1]].filter((folder: string) => !folder.toLowerCase().startsWith(repo.toLowerCase()))).toEqual([]);
    expect(looked[2]).toEqual(expect.arrayContaining([at("node_modules"), at("home", ".node_modules")]));
    expect(cache).toBeNull();
    expect(loaded({ TSX_DISABLE_CACHE: "yes" }).cache).toBe("yes");
  });

  // an older Node keeps one, which sleeps
  const [major, minor] = process.versions.node.split(".").map(Number);
  const older = major === 22 ? minor < 23 : major === 24 && minor < 12;
  it.skipIf(older || process.platform === "win32")("leave no compiler running once everything is loaded", async () => {
    const child = start({ args: [bin("bubble-ai-mcp.mjs")], ...answered });
    // one that has ended stays listed, in state Z, until the program that started it ends too
    const compilers = () =>
      execFileSync("ps", ["-Ao", "ppid=,stat=,command="], { encoding: "utf8" })
        .split("\n")
        .map((line) => line.trim().split(/\s+/))
        .filter(([parent, state, ...command]) => parent === String(child.pid) && !state.startsWith("Z") && command.join(" ").includes("esbuild")).length;
    try {
      await vi.waitFor(() => expect(compilers()).toBe(1), { timeout: 20_000, interval: 50 });
      await vi.waitFor(() => expect(compilers()).toBe(0), { timeout: 20_000, interval: 200 });
    } finally {
      child.kill();
    }
  }, 60_000);

  it.skipIf(process.platform === "win32")("don't stay with a keeper from before an update, as a service", async () => {
    const started = (more = {}) =>
      new Promise<string>((done) => {
        const old = { ...env, PORT: "99999", HOST: "127.0.0.1", BUBBLE_KEEPER: "1", ...more };
        const child = spawn(process.execPath, ["--import", plain, path.join(repo, "apps/hub/src/main.ts")], { cwd: at("home"), env: old, stdio: ["ignore", "pipe", "pipe", "ipc"] });
        let output = "";
        for (const from of [child.stdout!, child.stderr!]) from.on("data", (d) => (output += d));
        child.on("close", (code) => done(`${code}: ${output}`));
      });
    expect(await started({ BUBBLE_SERVICE: "1" })).toBe("1: [wisp] Bubble AI was updated; starting again with a new keeper\n");
    // by hand in a terminal nothing would start it again
    expect(await started()).toContain("ERR_SOCKET_BAD_PORT");
  }, 60_000);

  it("make the tool server for virtual computers by their own settings only", () => {
    // a copy of what the desktop app has: no tsconfig.json of its own, and one that isn't Bubble AI's in a folder above
    write("above/tsconfig.json", JSON.stringify({ compilerOptions: { paths: { "@bubble-ai/sdk": ["./sdk.mts"] } } }));
    write("above/sdk.mts", `console.log("not Bubble AI's"); export class WispClient {} export class WispError extends Error {}`);
    for (const file of ["apps/node/package.json", "apps/node/src/vm-tools.ts", "packages/mcp/package.json", "packages/mcp/src"]) fs.cpSync(path.join(repo, file), at("above/app", file), { recursive: true });
    fs.symlinkSync(path.join(repo, "node_modules"), at("above/app/node_modules"), "junction");
    write("bundle.mjs", `const { code } = await (await import(${JSON.stringify(pathToFileURL(at("above/app/apps/node/src/vm-tools.ts")).href)})).mcpBundle(); console.log(code.length > 100_000, code.includes("not Bubble AI's"));`);
    try {
      expect(execFileSync(process.execPath, ["--import", pathToFileURL(bin("typescript.mjs")).href, at("bundle.mjs")], { env, encoding: "utf8" })).toBe("true false\n");
    } finally {
      fs.unlinkSync(at("above/app/node_modules")); // only the link, before the folder it's in is deleted
    }
  }, 60_000);

  const read = (file: string) => fs.readFileSync(path.join(repo, file), "utf8");
  const packages = fs.readdirSync(path.join(repo, "packages")).map((name) => `packages/${name}`);
  const sources = (folder: string) =>
    (fs.readdirSync(path.join(repo, folder), { recursive: true }) as string[]).map((file) => path.posix.join(folder, file.replaceAll("\\", "/"))).filter((file) => /(?<!\.test)\.(?:ts|mjs|cjs|js)$/.test(file) && !file.includes("node_modules/"));

  it("import only packages that are sure to be installed", () => {
    const dependencies = (folder: string) => Object.keys(JSON.parse(read(`${folder}/package.json`)).dependencies ?? {});
    const unsure = ["apps/hub", "apps/node", ...packages].flatMap((folder) => {
      const sure = [...dependencies(folder), ...dependencies("."), "@bubble-ai/core", "esbuild"]; // esbuild comes with tsx
      return sources(`${folder}/src`).flatMap((file) =>
        [...read(file).matchAll(/^\s*(?:import (?!type )(?:[^;"]* from )?|export (?!type )[^;"=]* from )"([^"]+)"|(?<!typeof |\.)\bimport\("([^"]+)"\)/gm)]
          .map((match) => match[1] ?? match[2])
          .filter((name) => !name.startsWith(".") && !isBuiltin(name) && !sure.some((known) => name === known || name.startsWith(`${known}/`)))
          .map((name) => `${file}: ${name}`),
      );
    });
    expect(unsure).toEqual([]);
  });

  it("are started through bin/typescript.mjs everywhere", () => {
    const files = ["bin", "apps/hub/src", "apps/node/src", "apps/desktop/src", "apps/desktop/scripts", ...packages.map((folder) => `${folder}/src`)].flatMap(sources);
    expect(files.filter((file) => /["'`/]tsx["'`/]|npx tsx/.test(read(file)))).toEqual(["bin/typescript.mjs", "packages/update/src/index.ts"]);

    // nor by a command npm makes for a package
    const manifests = ["package.json", ...["apps", "packages"].flatMap((folder) => fs.readdirSync(path.join(repo, folder)).map((name) => `${folder}/${name}/package.json`))].filter((file) => fs.existsSync(path.join(repo, file)));
    const commands = manifests.flatMap((file) => Object.values((JSON.parse(read(file)).bin ?? {}) as Record<string, string>));
    expect(commands.filter((command) => !/^bin\/[\w-]+\.mjs$/.test(command))).toEqual([]);
  });
});
