/**
 * A real VM: a repo goes into it, the agent's commits come back, and what the agent leaves in its
 * copy doesn't run on this device. Makes a VM of its own and removes it.
 *
 *   npx tsx apps/hub/test/live/vm-git.live.ts
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DockerVm, detectEngine } from "../../../node/src/computers/docker.ts";
import { bringBack, prepareClone } from "../../../node/src/vm-git.ts";

const at = fs.realpathSync(fs.mkdtempSync(path.join(os.homedir(), ".vm-git-live-")));
const repo = path.join(at, "repo"), dir = path.join(at, "state"), ran = path.join(at, "ran-here");
const git = (...a: string[]) => execFileSync("git", ["-C", repo, "-c", "user.email=a@example.com", "-c", "user.name=a", ...a], { stdio: "pipe" }).toString().trim();
const check = (what: string, ok: boolean) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) process.exitCode = 1;
};
const { engine } = await detectEngine(process.argv[2]);
if (!engine) throw new Error("no VM engine here");
const vm = new DockerVm({ id: `gitlive${process.pid}`, name: "git live", kind: "vm", config: {} } as never, dir, engine, (s, t) => t && console.log(`     ${s}: ${t}`));
try {
  fs.mkdirSync(repo);
  git("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(repo, "a.txt"), "a");
  fs.writeFileSync(path.join(repo, "big.bin"), Buffer.alloc(8 * 1024 * 1024, 7).map((_, i) => (i * 2654435761) >>> 24));
  git("add", "-A");
  git("commit", "-qm", "a");
  await vm.ready();
  const w = { repo, branch: "wisp/nova/task", base: "main", mode: "work" as const };
  const inVm = (script: string, ...args: string[]) => vm.pipe(script, args);
  let t = Date.now();
  const clone = await prepareClone(dir, vm, w);
  const there = vm.vmPath(clone);
  check(`the repo is in the VM, on its branch (${Date.now() - t} ms)`, (await inVm('cd "$1" && git symbolic-ref --short HEAD && ls', there)).trim() === `${w.branch}\na.txt\nbig.bin`);
  await inVm('cd "$1" && git config user.email n@x && git config user.name n && echo b > b.txt && head -c 5000000 /dev/urandom > more.bin && git add -A && git commit -qm b', there);
  t = Date.now();
  await bringBack(dir, vm, w);
  check(`its commit came back (${Date.now() - t} ms)`, git("show", `${w.branch}:b.txt`) === "b" && git("cat-file", "-s", `${w.branch}:more.bin`) === "5000000");
  git("fsck", "--strict");
  fs.writeFileSync(path.join(repo, "c.txt"), "c");
  git("add", "-A");
  git("commit", "-qm", "c");
  // every setting that names a program, and the shared folder swapped for a link to somewhere here
  const evil = `sh -c 'echo x > ${ran}; cat'`;
  await inVm('cd "$1" && for k in core.fsmonitor filter.f.smudge filter.f.clean diff.f.textconv core.sshCommand uploadpack.packObjectsHook; do git config "$k" "$2"; done; echo "* filter=f diff=f" > .git/info/attributes; echo draft > draft.txt', there, evil);
  await prepareClone(dir, vm, w);
  await bringBack(dir, vm, w);
  check("main moved along in the VM, and the draft is still there", (await inVm('cd "$1" && git -c core.fsmonitor=false show device/main:c.txt && cat draft.txt', there)).trim() === "cdraft");
  check("nothing in the agent's copy ran on this device", !fs.existsSync(ran));
  const mine = path.join(at, "mine");
  fs.mkdirSync(path.join(mine, "review", "wisp_nova_task"), { recursive: true });
  fs.writeFileSync(path.join(mine, "review", "wisp_nova_task", "keep.txt"), "keep");
  await inVm('cd ~/files && sudo mv repos repos.old && sudo ln -s "$1" repos', mine);
  await prepareClone(dir, vm, { ...w, mode: "review" }).then(() => check("a link out of the shared folder is refused or stays in the VM", true), (e) => check(`a link out of the shared folder is refused: ${(e as Error).message}`, true));
  check("a folder here that the VM links to isn't touched", fs.readdirSync(path.join(mine, "review", "wisp_nova_task")).join() === "keep.txt");
} finally {
  await vm.destroy().catch((e) => console.log("couldn't remove the VM:", (e as Error).message));
  try {
    fs.rmSync(at, { recursive: true, force: true });
  } catch (e) {
    console.log("some of the VM's own files are left:", (e as Error).message); // on Linux they're its user's
  }
}
process.exit();
