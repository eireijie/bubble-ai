import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

// The older recognizer's per-frame turn decision (native/listen/TurnSplitter.swift) has no Speech
// dependency, so it is compiled on its own with a tiny driver that does what RecognizerEngine.feed does.
const swiftc = (() => {
  if (process.platform !== "darwin") return null;
  try {
    return execFileSync("xcrun", ["--find", "swiftc"], { stdio: ["ignore", "pipe", "ignore"] }).toString().trim() || null;
  } catch {
    return null;
  }
})();
const splitter = path.join(__dirname, "..", "native", "listen", "TurnSplitter.swift");

const driver = `
import Foundation

func run(_ pattern: [(loud: Bool, seconds: Double)], silenceMs: Double = 550) -> [String: Any] {
  var endpointer = Endpointer(silenceMs: silenceMs)
  var splitter = TurnSplitter(maxTurnSeconds: 60, sampleRate: sampleRate)
  var begins: [Int] = [], ends: [Int] = [], appended = 0, kept = 0, total = 0
  var preroll = 0
  var turnFrames = 0, turns: [Int] = []
  for part in pattern {
    for _ in 0..<Int(part.seconds * sampleRate / Double(frameSamples)) {
      let frame = [Int16](repeating: part.loud ? 8000 : 0, count: frameSamples)
      let change = endpointer.feed(frame[...])
      let step = splitter.step(change: change, talking: endpointer.talking, frameSamples: frame.count, prerolled: preroll)
      if step.begin { begins.append(total); preroll = 0; turnFrames = 0 }
      if step.append { appended += 1; turnFrames += 1 } else { kept += 1; preroll = min(preroll + frame.count, Int(sampleRate / 2)) }
      if step.end { ends.append(total); turns.append(turnFrames) }
      total += 1
    }
  }
  return ["begins": begins, "ends": ends, "turns": turns, "total": total, "kept": kept, "appended": appended]
}
let long = run([(true, 65)])
let paused = run([(true, 2), (false, 1), (true, 2), (false, 1)])
let data = try! JSONSerialization.data(withJSONObject: ["long": long, "paused": paused], options: [.sortedKeys])
print(String(data: data, encoding: .utf8)!)
`;

describe.skipIf(!swiftc)("the older recognizer's turn splitting", () => {
  it("carries on in a new request at the 60 s split, and still ends a turn on a pause", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "listen-turns-"));
    try {
      fs.writeFileSync(path.join(dir, "main.swift"), driver);
      const bin = path.join(dir, "turns");
      execFileSync("xcrun", ["--sdk", "macosx", "swiftc", "-swift-version", "5", "-o", bin, path.join(dir, "main.swift"), splitter], { stdio: "pipe" });
      const out = JSON.parse(execFileSync(bin, { encoding: "utf8" }));

      // 65 s of unbroken speech: 20 ms frames, 60 s = 3000 frames
      const long = out.long;
      expect(long.total).toBe(3250);
      expect(long.begins).toHaveLength(2);
      expect(long.ends[0]).toBe(long.begins[1] - 1); // the next request opens on the very next frame
      expect(long.turns[0] + long.begins[0]).toBe(3001); // 60 s of audio incl. preroll; the split is at the first frame past 60 s
      // after the first 3 frames the endpointer is talking, and from then on no frame is dropped
      expect(long.kept).toBe(long.begins[0]);
      expect(long.appended + long.kept).toBe(long.total);
      expect(long.ends).toHaveLength(1); // the second request is still open when the audio stops

      // a normal pause still ends the turn, and the next words start another
      const paused = out.paused;
      expect(paused.begins).toHaveLength(2);
      expect(paused.ends).toHaveLength(2);
      expect(paused.ends[0]).toBeLessThan(paused.begins[1]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
