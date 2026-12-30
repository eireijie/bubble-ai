#!/usr/bin/env node
// Proves the speech helper on this Mac without a microphone: `say` speaks into a file, afconvert
// turns it into 16 kHz PCM, and it is streamed to the helper in real time. Prints what was heard and
// how long the final text took after the speech ended. Takes about a minute.
//
//   node apps/desktop/scripts/build-listen.mjs && node apps/desktop/scripts/listen-check.mjs [--bin path]
//
// Exits 1 when a check fails, 2 when it couldn't run (not a Mac, or the speech files aren't here; it
// never downloads them).
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktop = fileURLToPath(new URL("..", import.meta.url));
const at = process.argv.indexOf("--bin");
const bin = at > 0 ? path.resolve(process.argv[at + 1]) : path.join(desktop, "build", "listen", "bubble-listen");
if (process.platform !== "darwin" || !fs.existsSync(bin)) {
  console.log(`not run: ${process.platform !== "darwin" ? "this needs a Mac" : `no helper at ${bin} (run build-listen.mjs)`}`);
  process.exit(2);
}

const BYTES_PER_SECOND = 32_000;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bubble-listen-check-"));
process.on("exit", () => fs.rmSync(tmp, { recursive: true, force: true }));

function speak(name, text) {
  const aiff = path.join(tmp, `${name}.aiff`), wav = path.join(tmp, `${name}.wav`);
  execFileSync("say", ["-v", "Samantha", "-o", aiff, text]);
  execFileSync("afconvert", ["-f", "WAVE", "-d", "LEI16@16000", "-c", "1", aiff, wav]);
  const file = fs.readFileSync(wav);
  let off = 12;
  while (file.toString("ascii", off, off + 4) !== "data") off += 8 + file.readUInt32LE(off + 4);
  return file.subarray(off + 8, off + 8 + file.readUInt32LE(off + 4));
}

/** Where each stretch of speech ends (seconds), split at pauses of more than a second. */
function speechEnds(pcm) {
  const ends = [];
  let last = -Infinity;
  for (let i = 0; i + 640 <= pcm.length; i += 640) {
    let sum = 0;
    for (let j = 0; j < 640; j += 2) sum += (pcm.readInt16LE(i + j) / 32768) ** 2;
    if (Math.sqrt(sum / 320) <= 0.008) continue;
    const t = (i + 640) / BYTES_PER_SECOND;
    if (t - last > 1 && last > 0) ends.push(last);
    last = t;
  }
  if (last > 0) ends.push(last);
  return ends;
}

/**
 * Run the helper over `pcm` at the speed a microphone would give it. `sentAt`: as a call does, it's told that
 * everything so far was sent, at the event this picks.
 */
function run(pcm, { tail = 2.5, closeAt, sentAt } = {}) {
  return new Promise((resolve, reject) => {
    const born = Date.now();
    const child = spawn(bin, ["--language", "en-US", "--no-prompt", ...(sentAt ? ["--pause-ms", "200", "--control"] : [])], { stdio: ["pipe", "pipe", "pipe", ...(sentAt ? ["pipe"] : [])] });
    const events = [];
    const stats = { load: 0, rssMb: 0, cpu: "", closedAt: 0, exitAt: 0 };
    const audio = closeAt ? pcm.subarray(0, Math.floor(closeAt * BYTES_PER_SECOND) & ~1) : Buffer.concat([pcm, Buffer.alloc(tail * BYTES_PER_SECOND)]);
    let t0 = 0, buf = "", timer, errors = "";
    const sample = setInterval(() => {
      try {
        const [rss, cpu] = execFileSync("ps", ["-o", "rss=,time=", "-p", String(child.pid)]).toString().trim().split(/\s+/);
        stats.rssMb = Math.max(stats.rssMb, Math.round(rss / 1024));
        stats.cpu = cpu;
      } catch {}
    }, 2000);
    const limit = setTimeout(() => child.kill(), audio.length / 32 + 30_000);
    let sent = 0;
    const tick = () => {
      // 100 ms pieces, as the app sends them
      while (sent < audio.length && (sent + 3200) / 32 <= Date.now() - t0 + 100) child.stdin.write(audio.subarray(sent, (sent += 3200)));
      if (sent < audio.length) timer = setTimeout(tick, 20);
      else { stats.closedAt = (Date.now() - t0) / 1000; child.stdin.end(); }
    };
    child.stderr.on("data", (d) => (errors += d));
    child.stdout.on("data", (d) => {
      buf += d;
      for (let i; (i = buf.indexOf("\n")) >= 0; ) {
        const e = JSON.parse(buf.slice(0, i));
        buf = buf.slice(i + 1);
        events.push({ ...e, t: t0 ? (Date.now() - t0) / 1000 : 0 });
        if (sentAt?.(e, events)) child.stdio[3].write("\n");
        if (e.type === "ready") { stats.load = Date.now() - born; t0 = Date.now(); tick(); }
      }
    });
    child.on("error", reject);
    child.on("close", (code) => {
      clearInterval(sample); clearTimeout(limit); clearTimeout(timer);
      stats.exitAt = t0 ? (Date.now() - t0) / 1000 : 0;
      resolve({ code, events, errors, ...stats });
    });
  });
}

const words = (s) => s.toLowerCase().replace(/[^a-z0-9\s']/g, " ").split(/\s+/).filter(Boolean);
/** Word error rate: edits needed to turn what was heard into what was said, per word said. */
function wer(said, heard) {
  const a = words(said), b = words(heard);
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length] / Math.max(1, a.length);
}

let failed = 0;
const check = (ok, what) => {
  console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failed++;
};
const finals = (r) => r.events.filter((e) => e.type === "final");
const pct = (n) => `${(n * 100).toFixed(1)}%`;

const first = "Please move the meeting with Sam to Friday afternoon.";
const second = "Then send the notes to the whole team before lunch.";
const pair = speak("pair", `${first} [[slnc 1800]] ${second}`);

const probe = await run(Buffer.alloc(3200), { tail: 0 });
const stop = probe.events.find((e) => e.type === "needs-language" || e.type === "error");
if (stop) {
  console.log(stop.type === "needs-language" ? `not run: this Mac lacks Apple's speech files for ${stop.language} (nothing was downloaded)` : `not run: ${stop.message}`);
  process.exit(2);
}
const ready = probe.events.find((e) => e.type === "ready");
console.log(`engine: ${ready?.engine}, language: ${ready?.language}`);

console.log("\ntwo sentences with a pause");
{
  const r = await run(pair);
  const ends = speechEnds(pair), got = finals(r);
  console.log(`  loaded in ${r.load} ms`);
  got.forEach((f) => console.log(`  heard: ${f.text}`));
  check(got.length === 2, `two finals (${got.length})`);
  [first, second].forEach((said, i) => {
    if (!got[i]) return;
    check(wer(said, got[i].text) <= 0.15, `sentence ${i + 1}: word error rate ${pct(wer(said, got[i].text))}`);
    check(got[i].t - ends[i] < 2.5, `sentence ${i + 1}: final ${(got[i].t - ends[i]).toFixed(2)} s after the speech ended`);
  });
  const partial = r.events.find((e) => e.type === "partial");
  console.log(`  first partial ${partial ? partial.t.toFixed(2) : "never"} s after the speech started`);
}

console.log("\nas on a call: what wasn't sent yet, heard as one");
{
  const pieces = speak("pieces", "I am looking for things like [[slnc 1500]] books about gardening.");
  const count = (events) => events.filter((e) => e.type === "final").length;
  const [never, during, after] = await Promise.all([
    run(pieces, { sentAt: () => false }),
    run(pieces, { sentAt: (e, all) => e.type === "pause" && count(all) === 1 }),
    run(pieces, { sentAt: (e) => e.type === "final" }),
  ]);
  const [last, late, fresh] = [never, during, after].map((r) => finals(r).at(-1) ?? {});
  console.log(`  heard: ${last.whole}`);
  check(last.parts === 1 && /looking.*gardening/i.test(last.whole ?? ""), "both pieces are in it, and it says so");
  check(!(late.parts === 0 && /looking/i.test(late.whole ?? "")), "sent in the middle of a pause: what was sent isn't passed off as new");
  check(fresh.parts === 0 && !/looking/i.test(fresh.whole ?? ""), "sent before it began: only what's new is in it");
}

console.log("\na long minute, silence only, and stdin closing mid-word (all at once)");
const long = [
  "Good morning. I want to go through the plan for the week before we start.",
  "On Monday the design team will finish the new settings page and share it with everyone.",
  "After that we need someone to check the sign in flow on a small phone screen.",
  "Tuesday is mostly quiet, so it would be a good time to clean up the old test data.",
  "[[slnc 900]] Then on Wednesday morning the server moves to the new machine.",
  "Please make sure there is a backup, and write down how long the move takes.",
  "If anything goes wrong we go back to the old machine and try again next week.",
  "[[slnc 900]] Thursday we talk to two customers about what they found confusing.",
  "Take notes, but do not promise any dates until we have looked at the list together.",
  "On Friday I would like a short summary of what shipped and what slipped.",
  "Keep it to one page, and put the open questions at the top where people will see them.",
  "That is everything from me. Thank you, and tell me if something looks wrong.",
].join(" ");
const longAudio = speak("long", long);
const word = speak("mid", "Remember to water the extraordinarily enormous sunflowers tomorrow morning.");
const noise = Buffer.alloc(30 * BYTES_PER_SECOND);
for (let i = 0; i < noise.length; i += 2) noise.writeInt16LE(Math.round((Math.random() - 0.5) * 60), i);
const [l, s, m] = await Promise.all([run(longAudio), run(noise, { tail: 0 }), run(word, { closeAt: speechEnds(word)[0] * 0.55 })]);

{
  const got = finals(l), text = got.map((f) => f.text).join(" "), seconds = longAudio.length / BYTES_PER_SECOND;
  console.log(`  long: ${seconds.toFixed(1)} s of speech, ${got.length} finals, peak ${l.rssMb} MB, CPU ${l.cpu}`);
  check(l.code === 0 && got.length > 0, "long: ran to the end");
  check(wer(long.replace(/\[\[slnc \d+\]\]/g, ""), text) <= 0.15, `long: word error rate ${pct(wer(long.replace(/\[\[slnc \d+\]\]/g, ""), text))}`);
  const end = speechEnds(longAudio).at(-1);
  if (got.length) check(got.at(-1).t - end < 2.5, `long: last final ${(got.at(-1).t - end).toFixed(2)} s after the speech ended`);
}
{
  console.log(`  silence: 30 s of faint noise, peak ${s.rssMb} MB, CPU ${s.cpu}`);
  check(s.code === 0 && !s.events.some((e) => e.type === "partial" || e.type === "final"), "silence: nothing was made up");
}
{
  const got = finals(m);
  console.log(`  mid-word: stdin closed ${m.closedAt.toFixed(2)} s in, heard: ${got.map((f) => f.text).join(" ") || "(nothing)"}`);
  check(m.code === 0 && got.length === 1, "mid-word: one final, then a clean exit");
  check(m.exitAt - m.closedAt < 3, `mid-word: exited ${(m.exitAt - m.closedAt).toFixed(2)} s after stdin closed`);
}
for (const r of [l, s, m]) if (r.errors) console.log(r.errors);
console.log(failed ? `\n${failed} check(s) failed` : "\nall checks passed");
process.exitCode = failed ? 1 : 0;
