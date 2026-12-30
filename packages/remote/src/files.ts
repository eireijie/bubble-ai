/** Small private JSON files: written whole or not at all, readable only by this person. */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { z } from "zod";

export function writePrivateJson(file: string, value: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    const fd = fs.openSync(tmp, "wx", 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(value, null, 2) + "\n");
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

/**
 * The file's contents, or null to start empty. A file that can't be understood is set aside (never
 * overwritten) and `notice` says so. Other read errors are thrown: the file may be fine.
 */
export function readPrivateJson<S extends z.ZodTypeAny>(file: string, schema: S, what: string): { value: z.output<S> | null; notice: string | null } {
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { value: null, notice: null };
    throw e;
  }
  try {
    const parsed = schema.safeParse(JSON.parse(raw));
    if (parsed.success) return { value: parsed.data, notice: null };
  } catch {}
  const kept = `${file}.unreadable-${Date.now()}`;
  fs.renameSync(file, kept);
  fs.chmodSync(kept, 0o600);
  return { value: null, notice: `Your ${what} couldn't be read, so it starts empty. The old file is kept at ${kept}.` };
}
