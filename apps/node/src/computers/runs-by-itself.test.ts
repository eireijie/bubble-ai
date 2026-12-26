import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { deviceFiles } from "./device-files.ts";
import { localFiles } from "./transfer.ts";
import { RUNS_BY_ITSELF, runsByItself } from "./runs-by-itself.ts";

const STARTS = [
  ".zshrc", ".bash_profile", ".ssh/authorized_keys", ".config/autostart/x.desktop", ".config/systemd/user/x.service", ".local/bin/git", ".claude/settings.json", ".gitconfig", ".vscode/tasks.json",
  "Library/LaunchAgents/x.plist", "Library/Application Support/x", "Applications/Notes.app/Contents/MacOS/Notes", "bin/ls", "go/bin/gopls", "Desktop/Tool.app/Contents/Info.plist",
  "miniconda3/etc/profile.d/x.sh", "google-cloud-sdk/path.zsh.inc", "scoop/shims/git.cmd", "_vimrc", "vimfiles/vimrc",
  "AppData/Roaming/Microsoft/Windows/Start Menu/Programs/Startup/x.cmd", "Documents/WindowsPowerShell/profile.ps1", "OneDrive/Documents/PowerShell/profile.ps1", "Projects/site/.git/hooks/pre-commit", "Projects/site/.claude/settings.json",
];
const FINE = ["Documents/report.md", "Desktop/notes.txt", "Projects/site/.env", "Projects/site/bin/build.sh", "Library/Mobile Documents/com~apple~CloudDocs/list.md", "Library/CloudStorage/Dropbox/a.txt", "Libraryish/a", "applications.txt", "binder/a"];
const slashes = (p: string) => p.split("/").join(path.sep);

let home: string;
beforeAll(async () => void (home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "by-itself-")))));
afterAll(() => fs.rm(home, { recursive: true, force: true }));

it("knows what runs by itself in a home folder, in any case", () => {
  for (const p of STARTS) for (const spelt of [p, p.toUpperCase()]) expect(runsByItself(slashes(spelt)), spelt).toBe(true);
  for (const p of FINE) expect(runsByItself(slashes(p)), p).toBe(false);
});

it("neither an agent nor a signed-in browser can write there, and the rest works as before", async () => {
  const agent = deviceFiles(home, { has: async () => false, platform: "linux" });
  const owner = localFiles(home);
  for (const p of STARTS) {
    await expect(agent.write(`~/${p}`, "x"), p).rejects.toThrow(RUNS_BY_ITSELF);
    await expect(agent.put(`~/${p}`, Buffer.from("x")), p).rejects.toThrow(RUNS_BY_ITSELF);
    await expect(owner.write(`~/${path.posix.dirname(p)}`, path.posix.basename(p), Buffer.from("x")), p).rejects.toThrow(RUNS_BY_ITSELF);
    await expect(fs.stat(path.join(home, slashes(p)))).rejects.toThrow();
  }
  for (const p of FINE) await agent.write(`~/${p}`, "x");
  await owner.write("~/Desktop", "photo.jpg", Buffer.from("x"));
  await expect(owner.mkdir("~", ".ssh")).rejects.toThrow(RUNS_BY_ITSELF);
  // one that's there can still be read, but not edited
  await fs.writeFile(path.join(home, ".zshrc"), "alias a=b");
  expect((await agent.read("~/.zshrc")).text).toBe("alias a=b");
  await expect(agent.edit("~/.zshrc", "a=b", "a=c")).rejects.toThrow(RUNS_BY_ITSELF);
});

it("a person can still send files to their agents' own folders, not to Bubble AI's", async () => {
  const owner = localFiles(home);
  for (const folder of ["~/.bubble-ai/agents/nova", "~/.bubble-ai/computers/c1/files"]) await owner.write(folder, "brief.pdf", Buffer.from("x"));
  for (const folder of ["~/.bubble-ai", "~/.bubble-ai/agents/nova/.claude", "~/.bubble-ai/data"]) await expect(owner.write(folder, "node.json", Buffer.from("{}")), folder).rejects.toThrow(RUNS_BY_ITSELF);
});

it.skipIf(process.platform === "win32")("dotfiles kept in a folder of their own count, by either name", async () => {
  await fs.mkdir(path.join(home, "dotfiles", "nvim"), { recursive: true });
  await fs.writeFile(path.join(home, "dotfiles", "zprofile"), "x");
  await fs.mkdir(path.join(home, ".config"), { recursive: true });
  await fs.symlink(path.join(home, "dotfiles", "zprofile"), path.join(home, ".zprofile"));
  await fs.symlink(path.join(home, "dotfiles", "nvim"), path.join(home, ".config", "nvim"));
  const agent = deviceFiles(home, { has: async () => false, platform: "linux" });
  for (const p of ["~/.zprofile", "~/dotfiles/zprofile", "~/.config/nvim/init.lua", "~/dotfiles/nvim/init.lua"]) await expect(agent.write(p, "y"), p).rejects.toThrow(RUNS_BY_ITSELF);
  await expect(localFiles(home).write("~/dotfiles/nvim", "init.lua", Buffer.from("y"))).rejects.toThrow(RUNS_BY_ITSELF);
  await agent.write("~/dotfiles/README.md", "fine");
});

it.skipIf(process.platform === "win32")("nor through a link that looks like an ordinary folder", async () => {
  await fs.mkdir(path.join(home, ".config"), { recursive: true });
  await fs.symlink(path.join(home, ".config"), path.join(home, "settings"));
  await expect(deviceFiles(home, { has: async () => false, platform: "linux" }).write("~/settings/fish/config.fish", "x")).rejects.toThrow(RUNS_BY_ITSELF);
  await expect(localFiles(home).write("~/settings", "x", Buffer.from("x"))).rejects.toThrow(RUNS_BY_ITSELF);
});
