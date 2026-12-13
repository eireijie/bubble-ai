import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { acpIsolationArgs, claudeArgs, codexAppServerArgs, codexArgs, codexConfiguredServers, codexIsolation, codexPersonalSkills } from "../src/index.ts";

const base = { prompt: "hi", cwd: "/x", mcp: { command: "wisp-mcp", args: [], env: {} } };

describe("personal plugins: Codex", () => {
  const toml = `[plugins."computer-use@openai-bundled"]\nenabled = true\n[mcp_servers.node_repl]\ncommand="x"\n[mcp_servers.node_repl.env]\nA="1"\n[mcp_servers."my server"]\ncommand="y"\n`;

  it("finds the servers a config sets up, once each", () => {
    expect(codexConfiguredServers(toml)).toEqual(["node_repl", "my server"]);
  });

  it("is off unless asked for: plugins, apps, Computer Use, the notifier and personal servers are switched off", () => {
    for (const input of [base, { ...base, ownPlugins: false }]) {
      const a = codexArgs(input, ["node_repl", "my server"]).join(" ");
      for (const f of ["plugins", "apps", "computer_use", "browser_use", "remote_plugin"]) expect(a).toContain(`features.${f}=false`);
      expect(a).toContain("notify=[]");
      expect(a).toContain("mcp_servers.node_repl.enabled=false");
      expect(a).toContain('mcp_servers."my server".enabled=false');
    }
  });

  it("still gives the run Bubble AI's own tools, set after the switch-offs", () => {
    const a = codexArgs({ ...base, connectors: [{ name: "node_repl", kind: "mcp-stdio", command: "z", args: [] } as never] }, ["node_repl"]);
    expect(a).toContain(`mcp_servers.wisp.command="wisp-mcp"`);
    expect(a.lastIndexOf("mcp_servers.node_repl.enabled=false")).toBeLessThan(a.lastIndexOf(`mcp_servers.node_repl.command="z"`));
  });

  it("with the switch on, changes nothing", () => {
    const on = codexArgs({ ...base, ownPlugins: true }, ["node_repl"]);
    expect(on.join(" ")).not.toMatch(/features\.|notify|\.enabled=false/);
    expect(on).toEqual(codexArgs({ ...base, ownPlugins: true }));
    expect(codexIsolation([]).length).toBeGreaterThan(0);
  });
});

describe("personal skills: Codex", () => {
  const skills = [{ name: "ego-browser", file: "/Users/p/.local/share/ego/ego-skills/SKILL.md" }, { name: "anki", file: "/Users/p/.codex/skills/anki/SKILL.md" }];

  it("is off unless asked for: each of the person's skills is switched off by name and by path", () => {
    for (const a of [codexArgs(base, [], skills), codexAppServerArgs(base, [], skills)]) {
      const i = a.findIndex((x) => x.startsWith("skills.config="));
      expect(a[i - 1]).toBe("-c");
      for (const s of skills) {
        expect(a[i]).toContain(`{name="${s.name}",enabled=false}`);
        expect(a[i]).toContain(`{path="${s.file}",enabled=false}`);
      }
    }
    expect(codexArgs(base).join(" ")).not.toContain("skills.config");
  });

  it("with the switch on, the person's skills stay", () => {
    expect(codexArgs({ ...base, ownPlugins: true }, [], skills).join(" ")).not.toContain("skills.config");
  });

  it("finds the person's skills in CODEX_HOME/skills and ~/.agents/skills, follows linked folders, and leaves Codex's built-ins", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "codex-skills-"));
    try {
      const write = async (file: string, name: string) => {
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, `---\nname: ${name}\ndescription: x\n---\nbody\n`);
      };
      const codexHome = path.join(dir, "codex");
      const home = path.join(dir, "home");
      await write(path.join(codexHome, "skills", "anki", "SKILL.md"), "anki");
      await write(path.join(codexHome, "skills", ".system", "imagegen", "SKILL.md"), "imagegen");
      await write(path.join(dir, "elsewhere", "ego-skills", "SKILL.md"), "ego-browser");
      await fs.mkdir(path.join(home, ".agents", "skills"), { recursive: true });
      await fs.symlink(path.join(dir, "elsewhere", "ego-skills"), path.join(home, ".agents", "skills", "ego-browser"));
      const found = await codexPersonalSkills(codexHome, home);
      const real = await fs.realpath(dir);
      expect(found).toEqual([
        { name: "anki", file: path.join(real, "codex", "skills", "anki", "SKILL.md") },
        { name: "ego-browser", file: path.join(real, "elsewhere", "ego-skills", "SKILL.md") },
      ]);
      expect(await codexPersonalSkills(path.join(dir, "none"), path.join(dir, "nohome"))).toEqual([]);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe("personal plugins: Claude Code", () => {
  it("off: only the given MCP servers, no user settings (plugins, hooks), no Chrome link", () => {
    const a = claudeArgs(base);
    expect(a).toContain("--strict-mcp-config");
    expect(a.join(" ")).toContain("--setting-sources project,local");
    expect(a).toContain("--no-chrome");
    expect(claudeArgs({ ...base, ownPlugins: false })).toEqual(a);
  });
  it("on: as before", () => {
    const a = claudeArgs({ ...base, ownPlugins: true }).join(" ");
    expect(a).not.toMatch(/strict-mcp-config|setting-sources|no-chrome/);
  });
});

describe("personal plugins: other harnesses", () => {
  it("Gemini: no extensions, only Bubble AI's servers by name", () => {
    expect(acpIsolationArgs("gemini", base)).toEqual(["-e", "none", "--allowed-mcp-server-names=wisp"]);
  });
  it("harnesses without a known switch get no flags", () => {
    expect(acpIsolationArgs("hermes", base)).toEqual([]);
  });
});
