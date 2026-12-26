import dns from "node:dns/promises";
import http from "node:http";
import net from "node:net";

/**
 * The only way out for an agent's own window (agent-window.ts): a proxy on this computer that connects
 * to the public internet and nothing else. A browser running here could otherwise open what only this
 * computer and its network can see: Bubble AI itself, a router's settings, a NAS, a dev server. Names are
 * looked up here and the connection goes to the very address that was checked, so a site can't answer
 * with a public address first and a private one after.
 */

const inside = new net.BlockList();
for (const [ip, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 4], ["240.0.0.0", 4]] as const) inside.addSubnet(ip, bits, "ipv4");
for (const [ip, bits] of [["::", 128], ["::1", 128], ["fc00::", 7], ["fe80::", 10], ["fec0::", 10], ["ff00::", 8], ["64:ff9b::", 96], ["2002::", 16], ["2001::", 32]] as const) inside.addSubnet(ip, bits, "ipv6");

/** Is this address out on the internet, rather than this computer or a network it's on? (BlockList checks ::ffff:127.0.0.1 as 127.0.0.1.) */
export function isPublicAddress(ip: string): boolean {
  const v = net.isIP(ip);
  return v !== 0 && !inside.check(ip, v === 6 ? "ipv6" : "ipv4");
}

export type Lookup = (host: string) => Promise<string[]>;
const systemLookup: Lookup = async (host) => (await dns.lookup(host, { all: true })).map((a) => a.address);

export class PublicOnlyProxy {
  private server: http.Server | null = null;
  private sockets = new Set<net.Socket>();
  /** places it refused lately, for a plain answer to "why didn't that open?" */
  readonly refused = new Set<string>();

  /** `allow` is for tests: an address they serve pages from. */
  constructor(private lookup: Lookup = systemLookup, private allow: (ip: string, port: number) => boolean = () => false) {}

  /** Would it refuse this place? Asked before leaving a page for it (every connection is checked again). */
  async refuses(host: string, port: number): Promise<boolean> {
    this.refused.delete(host);
    return !(await this.resolve(host, port)) && this.refused.has(host);
  }

  /** The address to connect to, or null when any of the name's addresses is inside. */
  private async resolve(rawHost: string, port: number): Promise<string | null> {
    const host = rawHost.replace(/^\[|\]$/g, "");
    const all = net.isIP(host) ? [host] : await this.lookup(host).catch(() => [] as string[]);
    if (!all.length) return null;
    if (all.every((ip) => isPublicAddress(ip) || this.allow(ip, port))) return all[0];
    if (this.refused.size > 500) this.refused.clear();
    this.refused.add(host);
    return null;
  }

  async listen(): Promise<number> {
    const server = http.createServer((req, res) => void this.plain(req, res));
    server.on("connect", (req, client: net.Socket, head) => void this.tunnel(req.url ?? "", client, head));
    server.on("connection", (s) => {
      this.sockets.add(s);
      s.on("close", () => this.sockets.delete(s));
      s.on("error", () => {});
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    this.server = server;
    return (server.address() as net.AddressInfo).port;
  }

  private async tunnel(target: string, client: net.Socket, head: Buffer) {
    client.on("error", () => {});
    const m = /^(\[[^\]]+\]|[^:]+):(\d{1,5})$/.exec(target);
    const port = m ? Number(m[2]) : 0;
    const ip = m && port > 0 && port < 65536 ? await this.resolve(m[1], port) : null;
    if (!ip) return void client.end("HTTP/1.1 403 Forbidden\r\ncontent-length: 0\r\n\r\n");
    if (client.destroyed) return;
    const out = net.connect(port, ip);
    this.sockets.add(out);
    out.on("close", () => {
      this.sockets.delete(out);
      client.destroy();
    });
    out.on("error", () => client.destroy());
    client.on("close", () => out.destroy());
    out.once("connect", () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) out.write(head);
      out.pipe(client);
      client.pipe(out);
    });
  }

  private async plain(req: http.IncomingMessage, res: http.ServerResponse) {
    const refuse = (code: number, text: string) => {
      if (!res.headersSent) res.writeHead(code, { "content-type": "text/plain; charset=utf-8" });
      res.end(text);
    };
    let url: URL;
    try {
      url = new URL(req.url ?? "");
      if (url.protocol !== "http:") throw new Error();
    } catch {
      return refuse(400, "Bad address");
    }
    const port = Number(url.port || 80);
    const ip = await this.resolve(url.hostname, port);
    if (!ip) return refuse(403, "This window only opens public websites.");
    const headers = { ...req.headers, host: url.host };
    for (const h of ["proxy-connection", "proxy-authorization"]) delete (headers as Record<string, unknown>)[h];
    const out = http.request({ host: ip, port, method: req.method, path: url.pathname + url.search, headers, setHost: false }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    out.on("error", () => refuse(502, "That website didn't answer."));
    res.on("close", () => out.destroy());
    req.pipe(out);
  }

  close() {
    for (const s of this.sockets) s.destroy();
    this.server?.close();
    this.server = null;
  }
}
