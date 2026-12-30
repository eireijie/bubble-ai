import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { acpAdapter, hermesService, type LiveSession, type RunInput } from "../src/index.ts";
import { dropHome, tidyHome } from "../src/hermes-service.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hermes-service-")));
const open: LiveSession[] = [];
afterEach(async () => void (await Promise.all(open.splice(0).map((s) => s.close()))));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

/** A `hermes` command here: the fake one that works through a service, or a script that says `says`. */
const command = (name: string, says?: string) => {
  const at = path.join(dir, name), bin = path.join(at, "hermes");
  fs.mkdirSync(path.join(at, "code", "acp_adapter"), { recursive: true });
  if (says) fs.writeFileSync(bin, `#!/bin/sh\n${says}\n`, { mode: 0o755 });
  else {
    fs.writeFileSync(path.join(at, "code", "acp_adapter", "gateway_server.py"), "");
    for (const f of ["fake-hermes.mjs", "fake-acp-live.mjs"]) fs.copyFileSync(path.join(here, f), path.join(at, f));
    fs.chmodSync(path.join(at, "fake-hermes.mjs"), 0o755);
    fs.symlinkSync("fake-hermes.mjs", bin);
    return path.join(at, "fake-hermes.mjs");
  }
  return bin;
};
const running = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe.skipIf(process.platform === "win32")("which Hermes this is", () => {
  it("one that works through a service says how it starts and where its code is", async () => {
    const bin = command("new");
    expect(await hermesService(bin)).toEqual({ command: [bin, "-I", "-c", expect.any(String)], code: path.join(path.dirname(bin), "code") });
  });

  it("an older one, or none, isn't", async () => {
    expect(await hermesService(command("older", 'echo "hermes: error: unrecognized arguments: $1" >&2; exit 2'))).toBeNull();
    expect(await hermesService(path.join(dir, "not-there"))).toBeNull();
    // says how it starts, but still does the work itself
    expect(await hermesService(command("between", `echo '["/bin/sh", "-I", "-c", "sys.path.insert(0, \\"${path.join(dir, "between", "code")}\\")"]'`))).toBeNull();
  });
});

// in the real lock where there is one: a Mac's
describe.skipIf(process.platform !== "darwin")("a held Hermes that works through a service", () => {
  // out of the temp folder, which every held app may change; short, as in Bubble AI's own
  const base = fs.mkdtempSync(path.join(here, "../../../node_modules/.held-"));
  afterAll(() => fs.rmSync(base, { recursive: true, force: true }));
  const from = path.join(base, "theirs"), home = path.join(base, "homes", "a1"), cwd = path.join(base, "work");
  for (const d of ["skills", "memories", "cache", "installs"]) fs.mkdirSync(path.join(from, d), { recursive: true });
  for (const f of ["config.yaml", "auth.json", "cache/model_catalog.json", "state.db"]) fs.writeFileSync(path.join(from, f), "theirs");
  fs.writeFileSync(path.join(from, ".env"), "OPENROUTER_API_KEY=mine\nexport API_SERVER_KEY=\"theirs\"\nAPI_SERVER_KEY = theirs\nMY_API_SERVER_KEY=mine");
  fs.mkdirSync(cwd);
  const input = (env: Record<string, string> = {}): RunInput => ({ prompt: "hi", cwd, env: { HERMES_HOME: from, ...env }, lock: { writable: [cwd, home, os.tmpdir()], sockets: [home], home: { dir: home, from } } });
  const start = async (bin: string, i: RunInput) => {
    const s = await acpAdapter({ id: "hermes", label: "Hermes", binary: bin, args: ["acp"] }).live!(i);
    open.push(s);
    return s;
  };
  const started = () => JSON.parse(fs.readFileSync(path.join(home, "started"), "utf8")) as { pid: number; args: string[]; env: Record<string, string> };

  it("works from a folder of its own, with a service that ends with it", async () => {
    const bin = command("held");
    for (const go of ["new", "new+"]) {
      const s = await start(bin, input());
      const said = JSON.parse((await s.turn(input(), () => {})).finalText);
      const service = started();
      expect(service.args.slice(-5)).toEqual(["gateway", "run", "--quiet", "--idle-exit", "--sessions-only"]);
      expect(service.env).toMatchObject({ HERMES_HOME: home, HERMES_INSTALL_STATE_DIR: path.join(home, "install"), HERMES_GATEWAY_LOCK_DIR: path.join(home, "locks"), HERMES_SHARED_AUTH_DIR: path.join(from, "shared") });
      // theirs, not a copy: a sign-in that renews can't be in two places. What it would download is a copy
      expect(["config.yaml", "auth.json", "skills", "memories"].map((n) => fs.realpathSync(path.join(home, n)))).toEqual(["config.yaml", "auth.json", "skills", "memories"].map((n) => path.join(from, n)));
      expect(fs.lstatSync(path.join(home, "cache/model_catalog.json")).isFile()).toBe(true);
      // without the key that has the person's running Hermes do things
      expect(fs.readFileSync(path.join(home, ".env"), "utf8").trim()).toBe("OPENROUTER_API_KEY=mine\nMY_API_SERVER_KEY=mine");
      // its own conversation, kept from one start to the next, and never the person's
      expect(fs.readFileSync(path.join(home, "state.db"), "utf8")).toBe(go);
      expect([service.pid, said.pid].map(running)).toEqual([true, true]);
      await s.close();
      expect([service.pid, said.pid].map(running)).toEqual([false, false]);
      expect(fs.readdirSync(home).sort()).toEqual(["state.db", "state.db-wal"]);
    }
    expect(fs.readFileSync(path.join(from, "state.db"), "utf8")).toBe("theirs");
  });

  it("ends the service when the app dies, and one that won't stop", async () => {
    const s = await start(command("stubborn"), input({ FAKE_SERVICE: "stubborn" }));
    await s.open!(input());
    const { pid } = started();
    await expect(s.turn({ ...input(), prompt: "crash" }, () => {})).rejects.toThrow();
    await s.close();
    for (let i = 0; i < 50 && running(pid); i++) await new Promise((r) => setTimeout(r, 100));
    expect(running(pid)).toBe(false);
  });

  it("leaves the folder alone when the chat's next one has started in it before the last was gone", async () => {
    const bin = command("overlap"), last = await start(bin, input({ FAKE_SERVICE: "stubborn" }));
    await last.open!(input());
    const closing = last.close();
    const next = await start(bin, input());
    await next.open!(input());
    await closing;
    await new Promise((r) => setTimeout(r, 200));
    expect(started().env.HERMES_HOME).toBe(home);
    expect(fs.existsSync(path.join(home, "config.yaml"))).toBe(true);
    await next.close();
    expect(fs.existsSync(path.join(home, "config.yaml"))).toBe(false);
  });

  it("says why its service didn't start", async () => {
    const i = input({ FAKE_SERVICE: "broken" });
    await expect((await start(command("broken"), i)).turn(i, () => {})).rejects.toThrow("Hermes's service didn't start");
  });

  it("keeps nothing the agent left in the folder but its conversation, and follows no link it left", () => {
    const at = path.join(base, "homes", "b2"), away = path.join(base, "away");
    fs.mkdirSync(path.join(at, "plugins"), { recursive: true });
    fs.mkdirSync(away);
    fs.writeFileSync(path.join(away, "state.db"), "someone's");
    fs.writeFileSync(path.join(at, "plugins", "x.py"), "planted");
    fs.writeFileSync(path.join(at, "state.db-wal"), "its");
    fs.symlinkSync(path.join(away, "state.db"), path.join(at, "state.db"));
    tidyHome(at);
    expect(fs.readdirSync(at)).toEqual(["state.db-wal"]);
    // the folder itself, swapped for a link to somewhere else
    fs.rmSync(at, { recursive: true });
    fs.symlinkSync(away, at);
    tidyHome(at);
    expect(fs.lstatSync(at).isDirectory()).toBe(true);
    expect(fs.readdirSync(at)).toEqual([]);
    expect(fs.readdirSync(path.dirname(at)).filter((n) => n.includes("b2"))).toEqual(["b2"]);
    // stopped halfway: the conversation was set aside, and the folder not there yet
    fs.renameSync(at, path.join(path.dirname(at), ".b2.before"));
    fs.writeFileSync(path.join(path.dirname(at), ".b2.before", "state.db"), "its");
    tidyHome(at);
    expect(fs.readFileSync(path.join(at, "state.db"), "utf8")).toBe("its");
    // and gone for good, whatever is in its place
    fs.rmSync(at, { recursive: true });
    fs.symlinkSync(away, at);
    dropHome(at);
    expect(fs.readdirSync(path.dirname(at)).filter((n) => n.includes("b2"))).toEqual([]);
    expect(fs.readFileSync(path.join(away, "state.db"), "utf8")).toBe("someone's");
  });
});
