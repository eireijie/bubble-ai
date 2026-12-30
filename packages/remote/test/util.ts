import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Kvm } from "../src/ch9329.ts";
import { FakeBox } from "../src/fake.ts";

export const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "bubble-remote-"));
export const hex = (bytes: ArrayLike<number>) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(" ");

export async function started(opts: ConstructorParameters<typeof Kvm>[1] = {}) {
  const box = new FakeBox();
  const kvm = new Kvm(box, { timeoutMs: 30, ...opts });
  await kvm.start();
  box.frames.length = 0;
  return { box, kvm };
}

export const RELEASE_KEYS = "57 ab 00 02 08 00 00 00 00 00 00 00 00 0c";
