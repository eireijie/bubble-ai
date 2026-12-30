import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { cacheEnv, folderProblem, namedFolders } from "./agent-folders.ts";

const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "folders-home-")));
fs.mkdirSync(path.join(home, "Projects", "site"), { recursive: true });
fs.writeFileSync(path.join(home, "notes.txt"), "x");
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

describe("folders named at the device", () => {
  it("keeps real folders, with ~ expanded, once each", () => {
    expect(namedFolders(["~/Projects/site", path.join(home, "Projects", "site"), "  "], home)).toEqual([path.join(home, "Projects", "site")]);
  });

  it("never the whole home folder, a folder holding it, a file or a missing folder", () => {
    expect(namedFolders(["~", home, path.dirname(home), path.parse(home).root, "~/notes.txt", "~/gone", 42, null], home)).toEqual([]);
    expect(namedFolders("~/Projects", home)).toEqual([]);
  });

  it("says why a folder can't be named", () => {
    expect(folderProblem("~", home)).toMatch(/whole home folder/);
    expect(folderProblem("~/notes.txt", home)).toMatch(/isn't a folder/);
    expect(folderProblem("~/gone", home)).toMatch(/doesn't exist/);
    expect(folderProblem("~/Projects/site", home)).toBeNull();
  });

  it("puts package caches in the given folder", () => {
    expect(cacheEnv("/d/cache")).toEqual({ npm_config_cache: path.join("/d/cache/npm"), PIP_CACHE_DIR: path.join("/d/cache/pip"), UV_CACHE_DIR: path.join("/d/cache/uv") });
  });
});
