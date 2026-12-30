import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { AcpCommand } from "./acp.ts";
import { spawnCommand } from "./process.ts";
import type { LockedTo } from "./write-lock.ts";

/**
 * Hermes from late 2026 on does no work inside `hermes acp`: that hands each session to Hermes's
 * background service, one for each Hermes folder, which the person usually has running already. Held to
 * a folder (write-lock.ts), `hermes acp` can't reach that service, and must not: it runs outside the lock,
 * so whatever the agent asked for would be done with no limits at all.
 *
 * So a held one gets a Hermes folder and a service of its own, started inside the lock and ended with it.
 * The folder has the person's settings, skills and sign-in as links, which the lock lets it read (and, for
 * the sign-in and memories, save); everything else Hermes writes stays in there. Nothing of the person's
 * install is opened: Hermes has a setting for being started like this, HERMES_INSTALL_STATE_DIR.
 *
 * Older versions work inside `hermes acp` itself, and are held as they were (apps/node own-folder.ts).
 */
export interface HermesService {
  /** how this Hermes starts itself: its Python, then what to run */
  command: string[];
  /** the folder its code is in */
  code: string;
}

const LOOK_MS = 60_000;
const looked = new Map<string, { at: number; found: Promise<HermesService | null> }>();

/** The Hermes `binary` starts, when it's one that works through a service; null when it does the work itself, or isn't there. */
export function hermesService(binary: string): Promise<HermesService | null> {
  const before = looked.get(binary);
  if (before && Date.now() - before.at < LOOK_MS) return before.found;
  const found = look(binary);
  looked.set(binary, { at: Date.now(), found });
  found.catch(() => looked.get(binary)?.found === found && looked.delete(binary));
  // it may be updated while Bubble AI runs: looked at again, but no message waits for that
  return before ? before.found : found;
}

async function look(binary: string): Promise<HermesService | null> {
  // an older one doesn't know the question, and says so
  const command = asList(await answer(binary, ["--print-runtime-command"]));
  const code = /sys\.path\.insert\(0, (['"])(.+?)\1\)/.exec(command?.join("\n") ?? "")?.[2];
  return command && code && fs.existsSync(path.join(code, "acp_adapter", "gateway_server.py")) ? { command, code } : null;
}

/** The Python that has the packages this Hermes chose for itself, asked of its own code. Fails on a version that can't be told where to keep its locks. */
const PYTHON = `import json, sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
from pm.environments import committed_venv, named_install_state_dir, venv_command
chosen = committed_venv(Path(sys.argv[1]))
print(json.dumps(venv_command(Path(sys.argv[1]), chosen) if chosen else [sys.executable]))`;

/**
 * Hermes's own service, then `hermes acp`, which finds it by the folder they share. The service is there
 * (its lock file is) before the other looks, or that would start one itself, which nothing here would end.
 * Whichever way this ends, both go: the service would otherwise go on alone.
 */
const START = `exec 3<&0
log="$HERMES_HOME/logs/service.log"
"$@" gateway run --quiet --idle-exit --sessions-only </dev/null >"$log" 2>&1 3<&- &
service=$!
work=
stop() {
  trap '' TERM INT HUP
  kill $work $service 2>/dev/null
  (sleep 3; kill -9 $work $service) </dev/null >/dev/null 2>&1 3<&- &
  late=$!
  wait $service $work 2>/dev/null
  kill $late 2>/dev/null
}
trap 'stop; exit 143' TERM INT HUP
until [ -e "$HERMES_HOME/gateway.lock" ]; do
  if ! kill -0 $service 2>/dev/null; then
    tail -n 5 "$log" >&2
    echo "Hermes's service didn't start" >&2
    exit 1
  fi
  sleep 0.05
done
"$@" acp <&3 3<&- &
work=$!
wait $work
code=$?
stop
exit $code`;

/** What to start in the lock instead of `hermes acp`, with its folder made ready. */
export async function heldHermes(service: HermesService, home: NonNullable<LockedTo["home"]>): Promise<AcpCommand> {
  const python = asList(await answer(service.command[0], ["-I", "-c", PYTHON, service.code]));
  if (!python) throw new Error("this version of Hermes can't be kept to its own folder. Update Hermes, or give the agent full access here");
  makeHome(home);
  const mine = (latest = latest + 1);
  startedIn.set(home.dir, mine);
  return {
    command: "/bin/sh",
    args: ["-c", START, "sh", ...python, ...service.command.slice(1)],
    env: {
      HERMES_HOME: home.dir,
      // its locks and markers, so nothing of the person's install is opened. Then it uses the Python it's started with
      HERMES_INSTALL_STATE_DIR: path.join(home.dir, "install"),
      // where each service of this computer says it's there, with a key to it: this one is nobody else's
      HERMES_GATEWAY_LOCK_DIR: path.join(home.dir, "locks"),
      // a Nous sign-in renews with a token that works once: a second copy of it would end the first
      HERMES_SHARED_AUTH_DIR: path.join(sharedRoot(home.from), "shared"),
    },
    // most of what it leaves is made anew each time. Not when the chat's next one has started there meanwhile
    ended: () => {
      if (startedIn.get(home.dir) !== mine) return;
      startedIn.delete(home.dir);
      tidyHome(home.dir);
    },
  };
}

/** Which start each folder was last made ready for. */
const startedIn = new Map<string, number>();
let latest = 0;

/** The main Hermes folder that `dir` belongs to: itself, or for one of its profiles the one above. */
const sharedRoot = (dir: string) => (path.basename(path.dirname(dir)) === "profiles" ? path.dirname(path.dirname(dir)) : dir);

/** What the person set up, or signed in to: the held one's are the same files. Which of them it may change is the lock's to say. */
const THEIRS = ["config.yaml", "auth.json", ".anthropic_oauth.json", "SOUL.md", "skills", "skill-bundles", "plugins", "hooks", "memories", "mcp-tokens", "credentials", "scripts", "skins", "relay-plugins.toml"];
/** The person's variables, without the key that has their running Hermes do what it's asked, outside the lock. The lock hides the original. */
const variables = (text: string) => text.split("\n").filter((l) => !/^\s*(?:export\s+)?API_SERVER_KEY\s*=/.test(l)).join("\n");
/** What it would download again (some 20 MB). Copies, as what's in there decides where it sends what. */
const DOWNLOADED = ["models_dev_cache.json", "models_dev_cache.etag", "provider_models_cache.json", "context_length_cache.yaml", "cache/model_catalog.json", "cache/openrouter_model_metadata.json", "cache/plugin-catalog.json", "cache/plugin-catalog-parsed.json"];
/** The conversation, which its chat's next start goes on with. The rest (some 40 MB) is made anew. */
const CONVERSATION = ["state.db", "state.db-wal", "state.db-shm"];

const beside = (dir: string, what: "before" | "next") => path.join(path.dirname(dir), `.${path.basename(dir)}.${what}`);

/**
 * The folder, moved to where the lock lets nothing in it be changed. The agent could write in it, may have
 * left a program running that still can, and may have put a link in its place: only here is it looked at.
 */
function setAside(dir: string): string {
  const before = beside(dir, "before");
  fs.mkdirSync(path.dirname(dir), { recursive: true, mode: 0o700 });
  if (kind(dir)) {
    fs.rmSync(before, { recursive: true, force: true });
    fs.renameSync(dir, before);
  }
  return before;
}

/** The folder, and all that's in it, gone. */
export function dropHome(dir: string): void {
  for (const d of [setAside(dir), beside(dir, "next")]) fs.rmSync(d, { recursive: true, force: true });
}

/** The folder made anew, with the conversation that was in it and what `fill` puts there, out of the agent's reach until it's whole. */
function remake(dir: string, fill: (next: string) => void): void {
  const before = setAside(dir), next = beside(dir, "next");
  fs.rmSync(next, { recursive: true, force: true });
  fs.mkdirSync(next, { mode: 0o700 });
  fill(next);
  if (kind(before)?.isDirectory()) for (const n of CONVERSATION) if (kind(path.join(before, n))?.isFile()) fs.renameSync(path.join(before, n), path.join(next, n));
  // fails if a program the agent left running has put something there again: that stops its own chat, and nothing else
  fs.renameSync(next, dir);
  fs.rmSync(before, { recursive: true, force: true });
}

/** Only the conversation is left of the last start. */
export const tidyHome = (dir: string): void => remake(dir, () => {});

const makeHome = ({ dir, from }: NonNullable<LockedTo["home"]>): void =>
  remake(dir, (next) => {
    for (const d of ["cache", "cron", "install", "locks", "logs"]) fs.mkdirSync(path.join(next, d), { mode: 0o700 });
    for (const n of THEIRS) if (fs.existsSync(path.join(from, n))) fs.symlinkSync(path.join(from, n), path.join(next, n));
    const env = path.join(from, ".env");
    if (fs.existsSync(env)) fs.writeFileSync(path.join(next, ".env"), variables(fs.readFileSync(env, "utf8")), { mode: 0o600 });
    for (const n of DOWNLOADED) {
      try {
        fs.copyFileSync(path.join(from, n), path.join(next, n), fs.constants.COPYFILE_FICLONE);
      } catch {
        // not there yet: it gets its own
      }
    }
  });

const kind = (p: string): fs.Stats | null => fs.lstatSync(p, { throwIfNoEntry: false }) ?? null;

const asList = (text: string | null): string[] | null => {
  try {
    const v: unknown = JSON.parse(text?.trim().split("\n").pop() ?? "");
    return Array.isArray(v) && v.length && v.every((x) => typeof x === "string") ? v : null;
  } catch {
    return null;
  }
};

/** What a command prints, or null when it isn't there or fails. Not answering at all is an error: that says nothing about which Hermes it is. */
function answer(command: string, args: string[], timeoutMs = 30_000): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const child = spawnCommand(command, args, { stdio: ["ignore", "pipe", "ignore"] }) as ReturnType<typeof spawn>;
    let out = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("Hermes didn't answer in time"));
    }, timeoutMs);
    child.stdout!.setEncoding("utf8").on("data", (d: string) => (out += d));
    child.on("error", () => (clearTimeout(timer), resolve(null)));
    child.on("close", (code) => (clearTimeout(timer), resolve(code === 0 ? out : null)));
  });
}
