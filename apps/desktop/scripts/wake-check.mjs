#!/usr/bin/env node
// Proves "Hey Bubble" on this Mac. By default it opens no microphone and plays no sound: `say` speaks into
// files, and they are streamed to `bubble-listen --wake --pcm` at the speed a microphone would give them,
// through the same gate, recogniser and matcher. Prints how many were caught, false wake-ups, how long after
// the words it woke, and CPU, memory and seconds of sound recognised at rest. A few minutes in all.
//
//   node apps/desktop/scripts/build-listen.mjs && node apps/desktop/scripts/wake-check.mjs [--bin path] [--only pure,alone,more,noise,other,rest]
//
// The night check, which a person runs when the Mac is free, because it OPENS THE MICROPHONE (macOS may ask
// its question for whatever runs this): CPU at rest, whether it lets go while something else records, and
// whether it hears the words said aloud. It prints the helper's events, which never hold what was heard.
//
//   node apps/desktop/scripts/wake-check.mjs --microphone [--bin path]
//
// Exits 1 when a check fails, 2 when it couldn't run (not a Mac, or the speech files aren't here; it never
// downloads them).
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktop = fileURLToPath(new URL("..", import.meta.url));
const native = path.join(desktop, "native", "listen");
const option = (name) => {
  const at = process.argv.indexOf(name);
  return at > 0 ? process.argv[at + 1] : undefined;
};
const bin = path.resolve(option("--bin") ?? path.join(desktop, "build", "listen", "bubble-listen"));
const only = option("--only")?.split(",");
const part = (name) => !only || only.includes(name);
if (process.platform !== "darwin" || !fs.existsSync(bin)) {
  console.log(`not run: ${process.platform !== "darwin" ? "this needs a Mac" : `no helper at ${bin} (run build-listen.mjs)`}`);
  process.exit(2);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bubble-wake-check-"));
const running = new Set();
process.on("exit", () => {
  for (const child of running) child.kill("SIGKILL");
  fs.rmSync(tmp, { recursive: true, force: true });
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(2));

let failed = 0;
const check = (ok, what) => {
  console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) failed++;
};
const swift = (files, out, more = []) => execFileSync("xcrun", ["swiftc", "-swift-version", "5", ...more, ...files.map((f) => path.join(native, f)), "-o", out], { stdio: ["ignore", "inherit", "inherit"] });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Resident memory (MB) and CPU time used (s) of a process. */
function usage(pid) {
  const [rss, time] = execFileSync("ps", ["-o", "rss=,time=", "-p", String(pid)]).toString().trim().split(/\s+/);
  return { mb: Math.round(rss / 1024), cpu: time.split(":").reduce((s, n) => s * 60 + Number(n), 0) };
}

// --- with the microphone, at night ---------------------------------------------------------------

async function withMicrophone() {
  const recorder = path.join(tmp, "record");
  swift(["microphone.swift", "quiet.swift", "family.swift", "check/record.swift"], recorder, ["-parse-as-library"]);
  console.log("This opens the microphone. Be quiet for the first minute.");
  const child = spawn(bin, ["--wake", "--own", "ai.bubbleai.desktop", "--own", "ai.bubblebeta.desktop"], { stdio: ["pipe", "pipe", "inherit"] });
  running.add(child);
  const events = [];
  const born = Date.now();
  let buffered = "";
  child.stdout.on("data", (data) => {
    buffered += data;
    for (let i; (i = buffered.indexOf("\n")) >= 0; buffered = buffered.slice(i + 1)) {
      const event = JSON.parse(buffered.slice(0, i));
      events.push(event);
      console.log(`  ${((Date.now() - born) / 1000).toFixed(1)} s  ${buffered.slice(0, i)}`);
    }
  });
  const listening = () => events.filter((e) => e.type === "listening").at(-1);
  await sleep(5000);
  if (!listening()?.on) {
    console.log("not run: it isn't listening (see the line above; a microphone allowed for what runs this, and nothing else recording, are needed)");
    child.stdin.end();
    process.exit(2);
  }
  const start = usage(child.pid);
  await sleep(60_000);
  const rest = usage(child.pid);
  console.log(`\nat rest for 60 s: CPU ${(rest.cpu - start.cpu).toFixed(2)} s, ${rest.mb} MB`);
  check(!events.some((e) => e.type === "woke"), "nothing woke it while nobody spoke to it");

  console.log("\nsomething else records for 5 s");
  const before = events.length;
  const other = spawn(recorder, [], { stdio: "ignore" });
  running.add(other);
  await new Promise((done) => other.on("close", done));
  await sleep(3000);
  const since = events.slice(before).filter((e) => e.type === "listening");
  check(since[0]?.on === false && since[0]?.why === "busy", "it let go of the microphone");
  check(since.at(-1)?.on === true, "and took it up again");

  console.log("\nSay “Hey Bubble” now (30 s).");
  for (let i = 0; i < 300 && !events.some((e) => e.type === "woke"); i++) await sleep(100);
  check(events.some((e) => e.type === "woke"), "it woke");
  child.stdin.end();
  console.log(failed ? `\n${failed} check(s) failed` : "\nall checks passed");
  process.exit(failed ? 1 : 0);
}

// --- from recordings -----------------------------------------------------------------------------

const RATE = 16000;
const BYTES = RATE * 2;
let made = 0;
/** `text` in `voice`, as 16 kHz mono 16-bit PCM. */
function speak(voice, text) {
  const aiff = path.join(tmp, `${++made}.aiff`), wav = path.join(tmp, `${made}.wav`);
  execFileSync("say", ["-v", voice, "-o", aiff, text]);
  execFileSync("afconvert", ["-f", "WAVE", "-d", "LEI16@16000", "-c", "1", aiff, wav]);
  const file = fs.readFileSync(wav);
  let off = 12;
  while (file.toString("ascii", off, off + 4) !== "data") off += 8 + file.readUInt32LE(off + 4);
  return file.subarray(off + 8, off + 8 + file.readUInt32LE(off + 4));
}
/** When the last sound ends (s). */
function end(pcm) {
  let last = 0;
  for (let i = 0; i + 640 <= pcm.length; i += 640) {
    let sum = 0;
    for (let j = 0; j < 640; j += 2) sum += (pcm.readInt16LE(i + j) / 32768) ** 2;
    if (Math.sqrt(sum / 320) > 0.008) last = (i + 640) / BYTES;
  }
  return last;
}
const silence = (seconds) => Buffer.alloc(Math.round(seconds * RATE) * 2);
/** `pcm` with white noise of this loudness (root mean square, 0 to 1) under all of it; always the same noise. */
function noisy(pcm, rms) {
  const out = Buffer.from(pcm);
  let seed = 1;
  for (let i = 0; i < out.length; i += 2) {
    seed = (seed * 48271) % 2147483647;
    const noise = (seed / 2147483647 - 0.5) * 2 * Math.sqrt(3) * rms * 32768;
    out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(out.readInt16LE(i) + noise))), i);
  }
  return out;
}

/** Run the helper over `pcm` at the speed a microphone would give it: a tenth of a second once it has been said. */
function run(pcm, { watch } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, ["--wake", "--pcm", "--language", "en-US", "--no-prompt"], { stdio: ["pipe", "pipe", "pipe"] });
    running.add(child);
    const result = { events: [], sound: NaN, cpu: 0, mb: 0, peakMb: 0, errors: "" };
    let t0 = 0, buffered = "", sent = 0, timer, sampling, first;
    const tick = () => {
      while (sent + 3200 <= pcm.length && (sent + 3200) / 32 <= Date.now() - t0) child.stdin.write(pcm.subarray(sent, (sent += 3200)));
      if (sent + 3200 <= pcm.length) timer = setTimeout(tick, 10);
      else child.stdin.end();
    };
    const sample = () => {
      try {
        const now = usage(child.pid);
        first ??= now;
        Object.assign(result, { cpu: now.cpu - first.cpu, mb: now.mb, peakMb: Math.max(result.peakMb, now.mb) });
      } catch {}
    };
    const limit = setTimeout(() => child.kill("SIGKILL"), pcm.length / 32 + 30_000);
    child.stdin.on("error", () => {});
    child.stderr.on("data", (d) => (result.errors += d));
    child.stdout.on("data", (d) => {
      buffered += d;
      for (let i; (i = buffered.indexOf("\n")) >= 0; buffered = buffered.slice(i + 1)) {
        const event = JSON.parse(buffered.slice(0, i));
        result.events.push({ ...event, t: t0 ? (Date.now() - t0) / 1000 : 0 });
        if (event.type !== "ready") continue;
        t0 = Date.now();
        tick();
        if (watch) {
          sample();
          sampling = setInterval(sample, 1000);
        }
      }
    });
    child.on("error", reject);
    child.on("close", (code) => {
      running.delete(child);
      clearTimeout(limit);
      clearTimeout(timer);
      clearInterval(sampling);
      const said = /sound to the recogniser: ([\d.]+) s/.exec(result.errors);
      resolve({ ...result, code, sound: said ? Number(said[1]) : NaN, woke: result.events.find((e) => e.type === "woke") });
    });
  });
}

/** `n` at a time, results in order. */
async function pool(items, n, fn) {
  const out = [];
  let next = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  }));
  return out;
}

const NOVELTY = new Set(["Albert", "Bad News", "Bahh", "Bells", "Boing", "Bubbles", "Cellos", "Good News", "Jester", "Organ", "Superstar", "Trinoids", "Whisper", "Wobble", "Zarvox"]);
/** This Mac's English voices that sound like a person. */
function voices() {
  const list = execFileSync("say", ["-v", "?"]).toString().split("\n");
  return [...new Set(list.map((l) => /^(.+?)\s+en_[A-Z]{2}\s+#/.exec(l)?.[1]).filter((v) => v && !NOVELTY.has(v)))];
}

/**
 * The old synthesizer voices, built from rules and not from a person's speech. Some of them say "Hey Bubble" so that
 * every recogniser writes something else ("Hey Bubba"), so what they score is printed and holds nothing up.
 */
const SYNTHETIC = /^(Eddy|Flo|Fred|Grandma|Grandpa|Junior|Kathy|Ralph|Reed|Rocko|Sandy|Shelley)\b/;

const median = (list) => (list.length ? [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)] : NaN);
const s = (n) => `${n.toFixed(2)} s`;

/** Every voice saying it: how many were caught, and how long after the words ended. */
async function caught(title, speakers, make, enough = 0.8) {
  console.log(`\n${title}`);
  const takes = speakers.map((voice) => ({ voice, ...make(voice) }));
  const results = await pool(takes, 3, async (take) => ({ ...take, ...(await run(take.pcm)) }));
  const woke = results.filter((r) => r.woke);
  const after = woke.map((r) => r.woke.t - r.wordsEnd);
  const count = (list) => `${list.filter((r) => r.woke).length} of ${list.length}`;
  const people = results.filter((r) => !SYNTHETIC.test(r.voice));
  const missed = results.filter((r) => !r.woke).map((r) => r.voice);
  console.log(`  caught ${count(results)}: voices made from people's speech ${count(people)}, old synthesizer voices ${count(results.filter((r) => SYNTHETIC.test(r.voice)))}`);
  if (missed.length) console.log(`  missed: ${missed.join("; ")}`);
  if (after.length) console.log(`  woke ${s(median(after))} after “Hey Bubble” ended (median; ${s(Math.min(...after))} to ${s(Math.max(...after))})`);
  console.log(`  sound to the recogniser: ${s(median(results.map((r) => r.sound)))} a take (median)`);
  check(people.filter((r) => r.woke).length >= people.length * enough, `at least ${Math.round(enough * 100)}% of the voices made from people's speech caught`);
  for (const r of results) if (r.code !== 0) check(false, `${r.voice}: the helper failed (${r.code}) ${JSON.stringify(r.events)}`);
}

async function probe() {
  const r = await run(silence(0.2));
  const stop = r.events.find((e) => e.type === "needs-language" || e.type === "error");
  if (stop) {
    console.log(stop.type === "needs-language" ? `not run: this Mac lacks Apple's speech files for ${stop.language} (nothing was downloaded)` : `not run: ${stop.message}`);
    process.exit(2);
  }
  const ready = r.events.find((e) => e.type === "ready");
  console.log(`engine: ${ready?.engine}, language: ${ready?.language}`);
}

async function fromRecordings() {
  if (part("pure")) {
    console.log("\nthe matcher and the gate on their own");
    const pure = path.join(tmp, "pure");
    swift(["words.swift", "gate.swift", "quiet.swift", "family.swift", "check/main.swift"], pure);
    try {
      console.log(execFileSync(pure).toString().trim().replace(/^/gm, "  "));
    } catch (e) {
      console.log(e.stdout.toString());
      failed++;
    }
  }
  if (!["alone", "more", "noise", "other", "rest"].some(part)) return;
  await probe();
  const speakers = voices();
  // the words, alone: their length in this voice is where they end when more follows
  const alone = (voice) => speak(voice, "Hey Bubble");

  if (part("alone"))
    await caught(`“Hey Bubble” alone, ${speakers.length} voices`, speakers, (voice) => {
      const said = alone(voice);
      return { pcm: Buffer.concat([silence(1), said, silence(3)]), wordsEnd: 1 + end(said) };
    });
  if (part("more"))
    await caught("followed by more words", speakers, (voice) => {
      const said = speak(voice, "Hey Bubble, what is on my calendar this afternoon?");
      return { pcm: Buffer.concat([silence(1), said, silence(3)]), wordsEnd: 1 + end(alone(voice)) };
    });
  if (part("noise"))
    await caught("with noise under it (loudness 0.01)", speakers, (voice) => {
      const said = alone(voice);
      return { pcm: noisy(Buffer.concat([silence(6), said, silence(3)]), 0.01), wordsEnd: 6 + end(said) };
      // hiss this loud hides the "h" from the recogniser more often: half is what it has to manage
    }, 0.5);

  if (part("other")) {
    console.log("\nwhat must not wake it");
    const not = [
      "Can you send the notes to the whole team before lunch?",
      "I told her hey, Bubble tea is great.",
      "Bubble.",
      "Bubble tea is great.",
      "Hey Bob.",
      "Hey Bob, can you pass the salt?",
      "Hey Bubba, come over here.",
      "Hey there, how are you doing?",
      "Hey, the budget is due on Friday.",
      "The kids love to blow bubbles in the bath.",
      "Hey Barbara, have you seen my keys?",
      "A big bubble.",
    ];
    const speaking = ["Samantha", "Daniel", "Karen", "Fred"].map((name) => speakers.find((v) => v.startsWith(name))).filter(Boolean);
    const takes = not.flatMap((text) => speaking.map((voice) => ({ voice, text, pcm: Buffer.concat([silence(1), speak(voice, text), silence(2.5)]) })));
    const results = await pool(takes, 3, async (take) => ({ ...take, ...(await run(take.pcm)) }));
    const wrong = results.filter((r) => r.woke);
    for (const r of wrong) console.log(`  woke: ${r.voice}: ${r.text}`);
    check(!wrong.length, `${wrong.length} false wake-ups in ${results.length} takes (${not.length} sentences, ${speaking.length} voices)`);
    check(results.every((r) => r.code === 0), "the helper ran to the end every time");
  }

  if (part("rest")) {
    console.log("\na minute of silence, of faint noise, and of steady talk");
    const voice = speakers.find((v) => v.startsWith("Samantha")) ?? speakers[0];
    const paragraph = speak(voice, "Good morning, I want to go through the plan for the week before we start, because on Monday the design team will finish the new settings page and share it with everyone, and after that we need someone to check the sign in flow on a small phone screen, and Tuesday is mostly quiet, so it would be a good time to clean up the old test data.");
    const talk = [];
    for (let length = 0; length < 60 * BYTES; length += paragraph.length) talk.push(paragraph);
    const [quiet, faint, busy] = await Promise.all([
      run(silence(60), { watch: true }),
      run(noisy(silence(60), 0.0006), { watch: true }),
      run(Buffer.concat(talk).subarray(0, 60 * BYTES), { watch: true }),
    ]);
    for (const [name, r] of [["silence", quiet], ["faint noise", faint], ["steady talk", busy]])
      console.log(`  ${name}: CPU ${s(r.cpu)}, ${r.mb} MB at the end (${r.peakMb} MB at most), ${s(r.sound)} of sound to the recogniser`);
    check(quiet.sound === 0 && faint.sound === 0, "silence and faint noise never reach the recogniser");
    check(![quiet, faint, busy].some((r) => r.woke), "nothing woke it");
    check([quiet, faint, busy].every((r) => r.code === 0), "the helper ran to the end every time");
  }
}

await (process.argv.includes("--microphone") ? withMicrophone() : fromRecordings());
console.log(failed ? `\n${failed} check(s) failed` : "\nall checks passed");
process.exitCode = failed ? 1 : 0;
