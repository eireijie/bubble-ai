import fs from "node:fs";
import path from "node:path";

/**
 * A program in `dir` that stands in for a harness (or npm) and runs `source` with Node: a shell script
 * on Mac and Linux, a .cmd on Windows, as npm installs them. Returns the path to start it by.
 */
export function fakeProgram(dir: string, name: string, source: string): string {
  const script = path.join(dir, `${name}.mjs`);
  const program = path.join(dir, name);
  fs.writeFileSync(script, source);
  if (process.platform === "win32") fs.writeFileSync(`${program}.cmd`, `@"${process.execPath}" "${script}" %*\r\n`);
  else fs.writeFileSync(program, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 });
  return program;
}

/** What a stand-in runs to take its prompt and then print `lines`, one JSON object each. */
export const printsLines = (lines: unknown[]) => `process.stdin.resume().on("end", () => { for (const line of ${JSON.stringify(lines)}) console.log(JSON.stringify(line)); });\n`;
