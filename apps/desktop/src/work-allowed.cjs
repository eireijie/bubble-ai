// "Always" for one agent in one app, kept on this Mac: the agent's id, the app's bundle id and who signed
// it. Each time it's used, the running app is checked with codesign, so another app wearing the same id,
// or one signed by someone else, is asked about. Only an app Apple or a named developer signed can be.
const { execFile } = require("node:child_process");
const { shown } = require("./final-step.cjs");

const CODESIGN = "/usr/bin/codesign";
/** A check that takes longer than this counts as failed: they're asked instead. */
const CHECK_MS = 5000;
const MAX_KEPT = 200;
/** How the Mac App Store marks what it signed. */
const APP_STORE = "certificate leaf[field.1.2.840.113635.100.6.1.9] exists";

/** Run codesign. Never rejects; `out` is all it said, which for --display is on stderr. */
const codesign = (args) =>
  new Promise((resolve) => {
    execFile(CODESIGN, args, { timeout: CHECK_MS, maxBuffer: 200_000 }, (err, stdout, stderr) => resolve({ ok: !err, out: `${stdout}${stderr}` }));
  });

/**
 * Who signed a running app, as a requirement only that app from that signer meets. `run(args)` answers
 * `{ ok, out }` for one codesign call.
 */
function createSigner({ run = codesign, platform = process.platform } = {}) {
  const running = (pid) => platform === "darwin" && Number.isInteger(pid) && pid > 0;

  /** Whether the process meets `requirement`. A bare process id has codesign check what's running, not a file. */
  async function meets(pid, requirement) {
    return running(pid) && (await run(["--verify", `-R=${requirement}`, String(pid)])).ok;
  }

  /** The requirement for the running app, or null: unsigned, signed by no one in particular, or not to be checked. */
  async function requirementFor(pid) {
    if (!running(pid)) return null;
    const said = await run(["--display", "--verbose=4", String(pid)]);
    if (!said.ok || /^Signature=adhoc$/m.test(said.out)) return null;
    // it goes inside quotes in the requirement: nothing that could end them
    const id = /^Identifier=([A-Za-z0-9._-]+)$/m.exec(said.out)?.[1];
    if (!id) return null;
    const team = /^TeamIdentifier=([A-Z0-9]{10})$/m.exec(said.out)?.[1];
    // Apple's own, then a developer's team, then the App Store (which signs for the developer)
    const signers = ["anchor apple", ...(team ? [`anchor apple generic and certificate leaf[subject.OU] = "${team}"`] : []), `anchor apple generic and ${APP_STORE}`];
    for (const signer of signers) {
      const requirement = `identifier "${id}" and ${signer}`;
      if (await meets(pid, requirement)) return requirement;
    }
    return null;
  }

  return { meets, requirementFor };
}

/**
 * The "always" yeses, in `config.alwaysApps`. `signer`: createSigner's, or a stand-in with the same two.
 * `app` in `has` and `add` is what bubble-hands says is open: `{ app: bundle id, pid, name? }`.
 */
function createAllowed({ config, save, signer, now = Date.now }) {
  const whole = (e) => !!e && [e.id, e.agentId, e.agent, e.app, e.name, e.requirement].every((v) => typeof v === "string" && v) && Number.isFinite(e.since);
  const kept = () => (Array.isArray(config.alwaysApps) ? config.alwaysApps.filter(whole) : []);
  const found = (agentId, app) => kept().find((e) => e.agentId === agentId && e.app === app);
  function keep(entries) {
    config.alwaysApps = entries.slice(-MAX_KEPT);
    save();
  }

  return {
    /** Whether this agent may always use this app as it's running now. */
    async has(agentId, { app, pid }) {
      const entry = found(agentId, app);
      if (!entry || !(await signer.meets(pid, entry.requirement))) return false;
      // taken back while it was being checked
      return !!found(agentId, app);
    },
    /** Keep their "always". False when the app can't be told from another, so it can't be kept. */
    async add(agentId, agentName, { app, pid, name }) {
      if (!agentId || !app) return false;
      const requirement = await signer.requirementFor(pid);
      if (!requirement) return false;
      const id = `${agentId}:${app}`;
      keep([...kept().filter((e) => e.id !== id), { id, agentId, agent: shown(agentName, 60) || "An agent", app, name: shown(name, 80) || app, requirement, since: now() }]);
      return true;
    },
    /** For Settings: what, whose, since when. */
    list: () => kept().map(({ id, agent, name, since }) => ({ id, agent, app: name, since })),
    /** Taken back: from then on, also in work that's on. */
    remove(id) {
      const rest = kept().filter((e) => e.id !== id);
      if (rest.length === kept().length) return false;
      keep(rest);
      return true;
    },
  };
}

module.exports = { createAllowed, createSigner };
