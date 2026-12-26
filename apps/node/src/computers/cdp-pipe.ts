import type { Readable, Writable } from "node:stream";

type Params = Record<string, unknown>;
export type CdpEvent = { method: string; params: any; sessionId?: string };

/**
 * Talks to a browser over the two pipes it was started with (--remote-debugging-pipe). Unlike a
 * debugging port there's nothing to connect to: only the program that started the browser holds the pipes.
 */
export class CdpPipe {
  private next = 1;
  private waiting = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private parts: Buffer[] = [];
  closed = false;

  constructor(private to: Writable, from: Readable, private onEvent: (e: CdpEvent) => void) {
    from.on("data", (chunk: Buffer) => this.read(chunk));
    const end = () => this.end(new Error("the window closed"));
    from.on("close", end);
    from.on("error", end);
    to.on("error", end);
  }

  private read(chunk: Buffer) {
    let start = 0;
    for (let at = chunk.indexOf(0, start); at !== -1; at = chunk.indexOf(0, start)) {
      this.parts.push(chunk.subarray(start, at));
      const text = Buffer.concat(this.parts).toString("utf8");
      this.parts = [];
      start = at + 1;
      this.message(text);
    }
    if (start < chunk.length) this.parts.push(chunk.subarray(start));
  }

  private message(text: string) {
    let m: { id?: number; result?: unknown; error?: { message: string }; method?: string; params?: unknown; sessionId?: string };
    try {
      m = JSON.parse(text);
    } catch {
      return;
    }
    if (m.id === undefined) return void (m.method && this.onEvent({ method: m.method, params: m.params, sessionId: m.sessionId }));
    const w = this.waiting.get(m.id);
    if (!w) return;
    this.waiting.delete(m.id);
    clearTimeout(w.timer);
    if (m.error) w.reject(new Error(m.error.message));
    else w.resolve(m.result);
  }

  send<T = any>(method: string, params: Params = {}, sessionId?: string, timeoutMs = 30_000): Promise<T> {
    if (this.closed) return Promise.reject(new Error("the window closed"));
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new Error(`the window didn't answer (${method})`));
      }, timeoutMs);
      this.waiting.set(id, { resolve, reject, timer });
      this.to.write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + "\0");
    });
  }

  private end(why: Error) {
    if (this.closed) return;
    this.closed = true;
    for (const w of this.waiting.values()) {
      clearTimeout(w.timer);
      w.reject(why);
    }
    this.waiting.clear();
  }
}
