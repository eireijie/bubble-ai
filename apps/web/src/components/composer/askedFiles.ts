/** Files "Ask Bubble" was chosen for in another app: the desktop app names them to the message box and reads them only when they're sent. */
import type { AskedFile } from "../../desktop.ts";

/** Their bytes, asked for right after the click or key that sends them. Throws, in words for the box, when one can't be had. */
export async function readAsked(asked: readonly AskedFile[]): Promise<File[]> {
  if (!asked.length) return [];
  const got = await window.wispDesktop?.asked?.files(asked.map((f) => f.id));
  if (!got) throw new Error("Press Send again to attach the files.");
  return asked.map((f, i) => {
    const file = got[i];
    if (!file) throw new Error(`"${f.name}" can't be read any more. Remove it, or choose it again.`);
    return new File([file.data as BlobPart], file.name, { type: file.type });
  });
}
