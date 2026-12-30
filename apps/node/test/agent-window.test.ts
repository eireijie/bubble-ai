import { afterAll, beforeAll, describe, expect, it } from "vitest";
import dgram from "node:dgram";
import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { parseKeys } from "@bubble-ai/core";
import { AgentWindow, browserArgs, browserPlaces, findBrowser, websiteUrl, windowCapability } from "../src/computers/agent-window.ts";
import { jpegSize, perform } from "../src/computers/driver.ts";
import { PublicOnlyProxy, isPublicAddress } from "../src/computers/public-only-proxy.ts";

describe("only the public internet", () => {
  it("tells this computer and its networks from the rest", () => {
    for (const ip of ["127.0.0.1", "0.0.0.0", "10.1.2.3", "172.20.0.1", "192.168.1.1", "169.254.169.254", "100.100.1.1", "::1", "::", "fe80::1", "fd12::1", "::ffff:127.0.0.1", "::ffff:192.168.1.1", "64:ff9b::7f00:1", "224.0.0.251", "nonsense"]) expect(isPublicAddress(ip), ip).toBe(false);
    for (const ip of ["1.1.1.1", "93.184.216.34", "2606:4700:4700::1111", "::ffff:1.1.1.1"]) expect(isPublicAddress(ip), ip).toBe(true);
  });

  it("refuses a name when any of its addresses is inside, and says which", async () => {
    const proxy = new PublicOnlyProxy(async (h) => (h === "mixed.example" ? ["1.1.1.1", "192.168.1.1"] : ["127.0.0.1"]));
    const port = await proxy.listen();
    const connect = (target: string) =>
      new Promise<string>((resolve) => {
        const s = net.connect(port, "127.0.0.1", () => s.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
        s.once("data", (d) => resolve(d.toString().split("\r\n")[0]));
      });
    expect(await connect("mixed.example:443")).toContain("403");
    expect(proxy.refused.has("mixed.example")).toBe(true);
    expect(await connect("127.0.0.1:4747")).toContain("403");
    expect(await connect("[::1]:4747")).toContain("403");
    expect(await connect("2130706433:80")).toContain("403");
    expect(await connect("nonsense")).toContain("403");
    proxy.close();
  });
});

describe("web addresses", () => {
  it("fills in https and takes websites only", () => {
    expect(websiteUrl("hollismill.com/flour")).toBe("https://hollismill.com/flour");
    expect(websiteUrl(" http://example.com ")).toBe("http://example.com/");
    expect(websiteUrl("example.com:8443/x")).toBe("https://example.com:8443/x");
    for (const bad of ["file:///etc/passwd", "chrome://settings", "javascript:alert(1)", "view-source:https://example.com", "/Applications/Notes.app", "Notes", "data:text/html,hi"]) expect(() => websiteUrl(bad), bad).toThrow();
  });
});

describe("finding a browser", () => {
  it("looks where each system keeps them", () => {
    expect(browserPlaces("darwin", {}, "/Users/me").map((p) => p.bin)).toContain(path.join("/Applications", "Google Chrome.app/Contents/MacOS/Google Chrome"));
    expect(browserPlaces("win32", { PROGRAMFILES: "C:\\Program Files" }).map((p) => p.bin)).toContain("C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe");
    expect(browserPlaces("linux", { PATH: "/usr/bin" }).map((p) => p.bin)).toContain("/usr/bin/chromium");
    expect(windowCapability(null)).toMatchObject({ ok: false });
  });
  it("starts it apart from the person's: own profile, no port, no sandbox turned off", () => {
    const args = browserArgs({ profile: "/x/browser", proxyPort: 5, size: { width: 1280, height: 800 } });
    expect(args).toContain("--user-data-dir=/x/browser");
    expect(args).toContain("--proxy-bypass-list=<-loopback>");
    expect(args.join(" ")).not.toMatch(/no-sandbox|remote-debugging-port|disable-web-security/);
  });
});

const PAGE = `<!doctype html><title>Hollis Mill</title><style>body{margin:0;font:16px sans-serif}button,input,a,textarea{position:absolute;left:20px;width:200px;height:40px}</style>
<button style="top:20px" onclick="document.title='Clicked '+event.detail">Order</button>
<input style="top:80px" id=q oninput="document.title=this.value">
<a style="top:140px" href="/second" target="_blank">Open</a>
<button style="top:200px" onclick="document.title=confirm('Really order?')?'yes':'no'">Ask</button>
<a style="top:260px" href="/list.csv" download>Download</a>
<div style="height:3000px;background:linear-gradient(#fff 800px,#00f 800px)"></div><script>onscroll=()=>document.title='Scrolled '+Math.round(scrollY)</script>`;

describe.skipIf(!findBrowser())("an agent's window", () => {
  let dir: string;
  let site: http.Server;
  let secret: http.Server;
  let sitePort: number;
  let secretPort: number;
  let secretHits = 0;
  let udp: dgram.Socket;
  let udpPort: number;
  let udpHits = 0;
  let win: AgentWindow;
  const url = (p = "/") => `http://hollismill.test:${sitePort}${p}`;
  const title = async () => (await win.page()).title;
  const until = async (want: string | RegExp) => {
    for (let i = 0; i < 100; i++) {
      const t = await title();
      if (typeof want === "string" ? t === want : want.test(t)) return t;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`the title stayed "${await title()}"`);
  };

  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "bubble-window-"));
    secret = http.createServer((_q, r) => {
      secretHits++;
      r.setHeader("access-control-allow-origin", "*");
      r.end("the hub");
    });
    await new Promise<void>((r) => secret.listen(0, "127.0.0.1", r));
    secretPort = (secret.address() as net.AddressInfo).port;
    udp = dgram.createSocket("udp4").on("message", () => udpHits++);
    await new Promise<void>((r) => udp.bind(0, "127.0.0.1", r));
    udpPort = udp.address().port;
    site = http.createServer((q, r) => {
      if (q.url === "/list.csv") return r.setHeader("content-type", "text/csv").end("flour,21.40\n");
      r.setHeader("content-type", "text/html");
      if (q.url === "/second") return r.end("<title>Second page</title>");
      if (q.url === "/cookie") return r.setHeader("set-cookie", "signedin=yes; Max-Age=86400").end(`<title>cookie ${q.headers.cookie ?? "none"}</title>`);
      if (q.url === "/reach")
        return r.end(`<title>trying</title><script>(async()=>{const out=[];
          for (const u of ["http://127.0.0.1:${secretPort}/","http://localhost:${secretPort}/","http://[::1]:${secretPort}/","http://hub.test:${secretPort}/"]) out.push(await fetch(u,{mode:"no-cors"}).then(async r=>r.type==="opaque"?"answered":r.status,()=>"blocked"));
          out.push(await new Promise(d=>{const w=new WebSocket("ws://127.0.0.1:${secretPort}/");w.onopen=()=>d("open");w.onerror=()=>d("blocked")}));
          document.title="done "+out.join(",")})()</script>`);
      if (q.url === "/quiet")
        return r.end(`<title>trying</title><script>(async()=>{const pc=new RTCPeerConnection({iceServers:[{urls:"stun:127.0.0.1:${udpPort}"}]});pc.createDataChannel("x");await pc.setLocalDescription(await pc.createOffer());await new Promise(d=>setTimeout(d,1500));
          const ask=async n=>n+":"+await navigator.permissions.query({name:n}).then(s=>s.state,()=>"none");document.title="done "+(await Promise.all(["camera","microphone","geolocation","notifications"].map(ask))).join(",")})()</script>`);
      r.end(PAGE);
    });
    await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
    sitePort = (site.address() as net.AddressInfo).port;
    win = new AgentWindow({ dir: path.join(dir, "scout"), name: "Scout's window", lookup: async () => ["127.0.0.1"], allowAddress: (_ip, port) => port === sitePort });
  }, 30_000);
  afterAll(async () => {
    await win.stop();
    site.close();
    secret.close();
    udp.close();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }, 20_000);

  it("opens a page and shows it", async () => {
    expect((await win.status()).status).toBe("stopped");
    await win.open(url());
    expect(await win.page()).toMatchObject({ title: "Hollis Mill", tabs: 1 });
    const s = (await perform(win, { action: "screenshot" })) as { image: string; width: number; height: number };
    expect(jpegSize(Buffer.from(s.image, "base64"))).toEqual({ width: 1280, height: 800 });
    const small = await win.screenshot({ width: 640, height: 400 });
    expect(jpegSize(small.jpeg)).toEqual({ width: 640, height: 400 });
  }, 40_000);

  it("clicks, double-clicks, types, edits and scrolls", async () => {
    await win.click(60, 40, "left", 1);
    await until("Clicked 1");
    await win.click(60, 40, "left", 2);
    await until("Clicked 2");
    await win.click(60, 100, "left", 1);
    await win.type("Rye 10 kg, Ünïcode!");
    await until("Rye 10 kg, Ünïcode!");
    await win.key(parseKeys("ctrl+a"));
    await win.key(parseKeys("ctrl+c"));
    expect(await win.clipboard.get()).toBe("Rye 10 kg, Ünïcode!");
    await win.key(parseKeys("Backspace"));
    await win.type("x");
    await until("x");
    await win.key(parseKeys("cmd+v"));
    await until("xRye 10 kg, Ünïcode!");
    await win.scroll(600, 400, "down", 3);
    expect(await until(/^Scrolled [1-9]/)).toBeTruthy();
  }, 20_000);

  it("shows what's in front after the page is scrolled, not the blank beyond its top", async () => {
    // the browser itself reads the picture back: what colour is its middle?
    const middle = async () => {
      const { jpeg } = await win.screenshot({ width: 640, height: 400 });
      const code = `createImageBitmap(new Blob([Uint8Array.from(atob("${jpeg.toString("base64")}"),(c)=>c.charCodeAt(0))])).then((b)=>{const x=new OffscreenCanvas(b.width,b.height).getContext("2d");x.drawImage(b,0,0);return [...x.getImageData(b.width/2,b.height/2,1,1).data].slice(0,3).map((n)=>Math.round(n/255)).join()})`;
      return (await (win as any).ask("Runtime.evaluate", { expression: code, awaitPromise: true, returnByValue: true })).result.value;
    };
    await win.open(url());
    expect(await middle()).toBe("1,1,1");
    await win.scroll(600, 400, "down", 12);
    await expect.poll(middle).toBe("0,0,1");
  });

  it("a link that opens a new tab brings it to the front, and closing it goes back", async () => {
    await win.open(url());
    await win.click(40, 150, "left", 1);
    await until("Second page");
    expect((await win.page()).tabs).toBe(2);
    await win.key(parseKeys("ctrl+w"));
    await until("Hollis Mill");
    expect((await win.page()).tabs).toBe(1);
  }, 20_000);

  it("goes back, forward and reloads", async () => {
    await win.open(url());
    await win.open(url("/second"));
    await win.key(parseKeys("alt+Left"));
    expect(await title()).toBe("Hollis Mill");
    await win.key(parseKeys("alt+Right"));
    expect(await title()).toBe("Second page");
    await win.key(parseKeys("ctrl+r"));
    expect(await title()).toBe("Second page");
    // only the #part changes: it doesn't wait for a load that never comes
    const from = Date.now();
    await win.open(url("/second#prices"));
    expect(Date.now() - from).toBeLessThan(3000);
    // a link straight to a file leaves the page where it was
    await win.open(url("/list.csv"));
    expect(await title()).toBe("Second page");
  }, 20_000);

  it("a page's own question doesn't freeze it, isn't agreed to, and is reported", async () => {
    await win.open(url());
    await win.click(60, 220, "left", 1);
    await until("no");
    await win.open(url());
    await win.click(60, 220, "left", 1);
    await new Promise((r) => setTimeout(r, 300));
    expect((await win.page()).notice).toContain("Really order?");
    expect((await win.page()).notice).toBeUndefined();
  }, 20_000);

  it("downloads land in its own folder, and that's all of this computer it can list", async () => {
    await win.open(url());
    await win.click(40, 270, "left", 1);
    for (let i = 0; i < 60 && !(await win.files.list()).entries.some((e) => e.name === "list.csv"); i++) await new Promise((r) => setTimeout(r, 50));
    expect((await win.files.read("~/list.csv")).data.toString()).toBe("flour,21.40\n");
    await expect(win.files.list("/etc")).rejects.toThrow();
    await expect(win.files.read("../browser/Local State")).rejects.toThrow();
  }, 20_000);

  it("can't reach Bubble AI or anything else on this computer, from the outside or from inside a page", async () => {
    await win.open(url());
    await expect(win.open(`http://127.0.0.1:${secretPort}/`)).rejects.toThrow(/this computer or its own network/);
    await expect(win.open(`http://localhost:${secretPort}/`)).rejects.toThrow(/this computer or its own network/);
    // whatever name it goes by, and however soon after the last one
    for (let i = 0; i < 5; i++) await expect(win.open(`http://hub${i}.test:${secretPort}/`)).rejects.toThrow(/this computer or its own network/);
    await expect(win.open("file:///etc/passwd")).rejects.toThrow(/websites only/);
    // and it's still where it was
    expect(await title()).toBe("Hollis Mill");
    await win.open(url("/reach"));
    // a refused http address answers with the proxy's own "no", so only the hub's side tells
    await until(/^done /);
    expect(await title()).toMatch(/,blocked$/);
    expect(secretHits).toBe(0);
  }, 30_000);

  it("sends nothing around the proxy, and has no camera, microphone or location", async () => {
    await win.open(url("/quiet"));
    expect(await until(/^done /)).toBe("done camera:denied,microphone:denied,geolocation:denied,notifications:denied");
    expect(udpHits).toBe(0);
  }, 20_000);

  it("keeps its sign-ins between starts, in its own private folder", async () => {
    await win.open(url("/cookie"));
    await win.stop();
    expect(win.running).toBe(false);
    await win.open(url("/cookie"));
    expect(await title()).toBe("cookie signedin=yes");
    if (process.platform !== "win32") expect((await fs.stat(path.join(dir, "scout"))).mode & 0o077).toBe(0);
  }, 40_000);

  it("removing it leaves nothing behind", async () => {
    const other = new AgentWindow({ dir: path.join(dir, "fern"), name: "Fern's window", lookup: async () => ["127.0.0.1"], allowAddress: (_ip, port) => port === sitePort });
    await other.open(url());
    await other.destroy();
    await expect(fs.stat(path.join(dir, "fern"))).rejects.toThrow();
    expect(other.running).toBe(false);
  }, 40_000);
});
