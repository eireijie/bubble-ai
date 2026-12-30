// The app's own call page in a hidden window, hearing a recording as its microphone (voice-call.live.ts).
const { app, BrowserWindow } = require("electron");
const o = JSON.parse(process.env.VOICE_CALL);
const fs = require("node:fs");
app.setPath("userData", o.dir + "/window");
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
app.commandLine.appendSwitch("use-mock-keychain");
app.dock?.hide();
// LIVE_LISTEN: the Mac app's own listening, as its main process does it
const { createListenBridge, earFiles } = require("../../../../desktop/src/listen.cjs");
const { ipcMain } = require("electron");
let listener = null;
const listen = o.listen ? createListenBridge({ helper: o.listen, ear: () => earFiles(), send: (e) => { listener?.send("listen-event", e); if (e.type !== "partial") say({ type: "listen", at: Date.now(), text: `${e.type} ${e.text ?? e.message ?? e.engine ?? ""}${e.whole ? ` [${e.parts} before, as one: ${e.whole}]` : ""}` }); } }) : null;
ipcMain.handle("listen-start", (e, x) => { listener = e.sender; return listen.start(x); });
ipcMain.handle("listen-audio", (_e, id, chunk) => listen.audio(id, chunk));
ipcMain.on("listen-sent", (_e, id) => listen?.sent(id));
ipcMain.on("listen-stop", (_e, id) => listen?.stop(id));
const say = (m) => process.stdout.write(JSON.stringify(m) + "\n");
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1200, height: 860, webPreferences: { nodeIntegration: false, contextIsolation: false, sandbox: false, backgroundThrottling: false, preload: __dirname + "/watch.cjs" } });
  win.webContents.setAudioMuted(true);
  win.webContents.on("console-message", (e) => { if (/^@@/.test(e.message)) say(JSON.parse(e.message.slice(2))); else if (process.env.LIVE_DEBUG || /Live voice|rror/.test(e.message)) say({ type: "console", text: e.message.slice(0, 300) }); });
  await win.loadURL(o.url);
  await win.webContents.executeJavaScript(`localStorage.setItem("wisp.token", ${JSON.stringify(o.token)}); ${o.near ? `localStorage.setItem("bubble.near", "${o.near}");` : ""} ${o.opening ? "" : `localStorage.setItem("wisp-call-prefs", JSON.stringify({ opening: false }));`} location.hash = ${JSON.stringify(`#/c/${o.channelId}`)}; location.reload();`);
  // a reloaded page never calls by itself: go to the call the way its button does, once the chat is up
  await new Promise((r) => win.webContents.once("did-finish-load", r));
  await win.webContents.executeJavaScript(`new Promise((r) => { const t = setInterval(() => { if (document.querySelector('[placeholder^="Message"], [aria-label^="Message"]')) { clearInterval(t); r(); } }, 50); })`);
  say({ type: "calling" });
  await win.webContents.executeJavaScript(`location.hash = ${JSON.stringify(`#/c/${o.channelId}/call`)}`);
  // LIVE_DO: [[second, "script in the page", "picture's name"], …]
  for (const [at, script, name] of o.do ?? []) setTimeout(async () => {
    if (script) say({ type: "did", text: `${script.slice(0, 80)} → ${await win.webContents.executeJavaScript(script).catch((e) => e.message)}` });
    if (name) setTimeout(async () => fs.writeFileSync(`${o.dir}/${name}.png`, (await win.webContents.capturePage()).toPNG()), 700);
  }, at * 1000);
  setTimeout(async () => { fs.writeFileSync(o.dir + "/call.png", (await win.webContents.capturePage()).toPNG()); }, (o.seconds * 1000) / 2);
  setTimeout(async () => {
    const audio = await win.webContents.executeJavaScript("window.__stop?.()").catch(() => null);
    if (audio) fs.writeFileSync(o.dir + "/reply.webm", Buffer.from(audio, "base64"));
    const said = await win.webContents.executeJavaScript("window.__said?.()").catch(() => null);
    if (said) {
      const pcm = Buffer.from(said, "base64"), head = Buffer.alloc(44);
      head.write("RIFF", 0); head.writeUInt32LE(36 + pcm.length, 4); head.write("WAVEfmt ", 8); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
      head.writeUInt32LE(24_000, 24); head.writeUInt32LE(48_000, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write("data", 36); head.writeUInt32LE(pcm.length, 40);
      fs.writeFileSync(o.dir + "/said.wav", Buffer.concat([head, pcm]));
    }
    app.exit(0);
  }, o.seconds * 1000);
});
