import { createHash, randomUUID } from "node:crypto";
import WebSocket from "ws";
import { isNeuralVoice, neuralVoiceLang } from "@bubble-ai/core";

/** Natural voices with no key: Microsoft Edge's Read Aloud service, spoken to the way the open-source edge-tts project does. */
export const TRUSTED_CLIENT_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const GEC_VERSION = "1-130.0.2849.68";
const ENDPOINT = "wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1";
const HEADERS: Record<string, string> = {
  Origin: "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold",
  Pragma: "no-cache",
  "Cache-Control": "no-cache",
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0",
  "Accept-Encoding": "gzip, deflate, br",
  "Accept-Language": "en-US,en;q=0.9",
};

/** The smallest piece of a websocket this file needs, so tests can stand in a fake. */
export interface SocketLike {
  on(event: "open", cb: () => void): unknown;
  on(event: "message", cb: (data: Buffer | ArrayBuffer | Buffer[] | string, isBinary?: boolean) => void): unknown;
  on(event: "close", cb: () => void): unknown;
  on(event: "error", cb: (err: Error) => void): unknown;
  send(data: string): unknown;
  close(): unknown;
  terminate?(): unknown;
}

export interface SynthesizeOptions {
  text: string; voice: string; speed: number; signal?: AbortSignal;
  connect?: (url: string, headers: Record<string, string>) => SocketLike;
  timeoutMs?: number; maxBytes?: number;
}

/** Token the service checks: SHA-256 of the current 5-minute Windows-ticks window plus the client token. */
export function secMsGec(now = Date.now()): string {
  const secs = BigInt(Math.floor(now / 1000)) + 11644473600n;
  const ticks = (secs - (secs % 300n)) * 10_000_000n;
  return createHash("sha256").update(`${ticks}${TRUSTED_CLIENT_TOKEN}`).digest("hex").toUpperCase();
}

export function prosodyRate(speed: number): string {
  const pct = Math.round((speed - 1) * 100);
  return `${pct >= 0 ? "+" : "-"}${Math.abs(pct)}%`;
}

const escapeXml = (s: string) =>
  // eslint-disable-next-line no-control-regex
  s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, " ")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

export function buildSsml(text: string, voice: string, speed: number): string {
  const lang = neuralVoiceLang(voice) ?? "en-US";
  return `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='${lang}'><voice name='${voice}'><prosody pitch='+0Hz' rate='${prosodyRate(speed)}' volume='+0%'>${escapeXml(text)}</prosody></voice></speak>`;
}

const defaultConnect = (url: string, headers: Record<string, string>): SocketLike => new WebSocket(url, { headers, perMessageDeflate: false }) as unknown as SocketLike;
const noDashes = () => randomUUID().replace(/-/g, "");

/** Speaks `text` and returns MP3 bytes. Strict and bounded: it checks its input, stops at a time and size limit,
 * and rejects cleanly with errors that never contain the text. */
export async function synthesizeNeural(o: SynthesizeOptions): Promise<Buffer> {
  const text = o.text.trim();
  if (!isNeuralVoice(o.voice)) throw new Error("Unknown natural voice");
  if (!Number.isFinite(o.speed) || o.speed < 0.75 || o.speed > 2) throw new Error("Speed out of range");
  if (!text || text.length > 1500) throw new Error("Text must be 1 to 1500 characters");
  if (o.signal?.aborted) throw new Error("Aborted");
  const timeoutMs = o.timeoutMs ?? 15_000, maxBytes = o.maxBytes ?? 4_000_000;
  const url = `${ENDPOINT}?TrustedClientToken=${TRUSTED_CLIENT_TOKEN}&Sec-MS-GEC=${secMsGec()}&Sec-MS-GEC-Version=${GEC_VERSION}&ConnectionId=${noDashes()}`;

  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0, done = false, ws: SocketLike | undefined;
    const onAbort = () => finish(new Error("Aborted"));
    const timer = setTimeout(() => finish(new Error("Timed out")), timeoutMs);
    function finish(err?: Error) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      o.signal?.removeEventListener("abort", onAbort);
      try { if (ws) { if (err && ws.terminate) ws.terminate(); else ws.close(); } } catch { /* already gone */ }
      if (err) reject(err);
      else if (!size) reject(new Error("No audio came back"));
      else resolve(Buffer.concat(chunks));
    }
    o.signal?.addEventListener("abort", onAbort, { once: true });
    try { ws = (o.connect ?? defaultConnect)(url, HEADERS); } catch { return finish(new Error("Couldn't connect")); }
    ws.on("open", () => {
      try {
        const stamp = new Date().toString();
        ws!.send(`X-Timestamp:${stamp}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}\r\n`);
        ws!.send(`X-RequestId:${noDashes()}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${stamp}Z\r\nPath:ssml\r\n\r\n${buildSsml(text, o.voice, o.speed)}`);
      } catch { finish(new Error("Couldn't send")); }
    });
    ws.on("message", (data, isBinary) => {
      if (done) return;
      const binary = isBinary ?? typeof data !== "string";
      if (!binary) {
        if (String(data).includes("Path:turn.end")) finish();
        return;
      }
      const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
      if (buf.length < 2) return;
      const headLen = buf.readUInt16BE(0);
      if (buf.length < 2 + headLen) return;
      if (!buf.subarray(2, 2 + headLen).toString("utf8").includes("Path:audio")) return;
      const audio = buf.subarray(2 + headLen);
      size += audio.length;
      if (size > maxBytes) return finish(new Error("Audio too large"));
      chunks.push(audio);
    });
    ws.on("error", () => finish(new Error("Connection failed")));
    ws.on("close", () => finish(new Error("Connection closed early")));
  });
}
