import type { AdapterEvent, RunInput, RunPicture } from "./types.ts";

/** What a run is shown: nothing for a harness's own "/" command, which goes to it exactly as typed. */
export function shownPictures(input: Pick<RunInput, "images">, prompt: string): RunPicture[] {
  return prompt.trimStart().startsWith("/") ? [] : (input.images ?? []);
}

/**
 * The prompt that goes with pictures the model sees in the same turn. The hub wrote each one down as a
 * file to open, which is right wherever it can't be shown; where it is, opening it again would only
 * cost a round trip, so that's said here, by the adapter that shows it.
 */
export function promptWithPictures(prompt: string, pictures: RunPicture[]): string {
  if (!pictures.length) return prompt;
  let text = prompt;
  for (const p of pictures) text = text.replaceAll(`(file id ${p.fileId}; open it with file_view)`, `(file id ${p.fileId})`);
  const names = pictures.map((p) => `${p.name.replace(/\s+/g, " ")} (file id ${p.fileId})`).join("; ");
  return `${text}\n\n[You can see ${pictures.length === 1 ? "this picture" : "these pictures, in this order"}, shown with this message: ${names}. Look at ${pictures.length === 1 ? "it" : "them"} directly; file_view isn't needed.]`;
}

/** Claude Code's stream-json content for a message (the Messages API's blocks): pictures first, as Anthropic advises, then the words. */
export function claudeContent(prompt: string, pictures: RunPicture[]): string | object[] {
  if (!pictures.length) return prompt;
  return [...pictures.map((p) => ({ type: "image", source: { type: "base64", media_type: p.mime, data: p.data } })), { type: "text", text: promptWithPictures(prompt, pictures) }];
}

/** The `input` of Codex's turn/start (UserInput in its app-server schema): a data URL needs no file where Codex runs, a VM included. */
export function codexInput(prompt: string, pictures: RunPicture[]): object[] {
  return [...pictures.map((p) => ({ type: "image", url: `data:${p.mime};base64,${p.data}` })), { type: "text", text: promptWithPictures(prompt, pictures), text_elements: [] }];
}

/** An ACP prompt's content blocks. Only for an agent that says it takes image blocks (promptCapabilities.image). */
export function acpPrompt(prompt: string, pictures: RunPicture[]): object[] {
  return [...pictures.map((p) => ({ type: "image", mimeType: p.mime, data: p.data })), { type: "text", text: promptWithPictures(prompt, pictures) }];
}

export const NO_PICTURE = "The model couldn't take the picture, so it's answering without seeing it.";

/** Does this failure read like the model or its service turning down a picture? */
export function pictureRefused(message: string): boolean {
  return /\b(images?|pictures?|vision|multi-?modal|modalit(?:y|ies)|media[_ ]type)\b/i.test(message) || /\b(400|413|422)\b|invalid_request|(?:request|payload) (?:entity )?too large/i.test(message);
}

/** Is it that the model never sees pictures ("does not support image input"), rather than something about this one (its size, its format)? */
export function modelIsBlind(message: string): boolean {
  if (!/\b(images?|vision|multi-?modal|modalit(?:y|ies))\b/i.test(message) || /\b(format|media[_ ]type|mime|dimensions?|size|too large|exceeds?)\b/i.test(message)) return false;
  return /(?:\bnot?\b|n't\b|\bcannot\b)[^.]{0,60}\b(?:support\w*|accepts?|allow\w*|multi-?modal)\b/i.test(message) || /\btext[- ]only\b|at most 0 images?|missing data required for image/i.test(message);
}

/**
 * Claude Code tries again without a picture the API refuses, and writes the refusal into the reply as
 * a message of its own. That line is about the picture, not the answer, so it's told as a status.
 */
export function claudeRefusal(m: any): AdapterEvent[] | null {
  if (m?.type !== "assistant" || m.message?.model !== "<synthetic>") return null;
  const said = (m.message.content ?? []).map((c: any) => (c?.type === "text" ? String(c.text) : "")).join(" ");
  if (!/^\s*API Error/i.test(said)) return null;
  return pictureRefused(said) ? [{ type: "status", text: NO_PICTURE }] : [];
}
