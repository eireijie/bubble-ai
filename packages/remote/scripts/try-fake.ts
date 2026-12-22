/**
 * Start Bubble Remote's MCP server with the pretend box and a still picture, to try it by hand:
 *   npx tsx packages/remote/scripts/try-fake.ts
 * It uses a new temporary folder, prints the address and a key, and shows each command the box gets.
 * Press Enter to act as the person (agents pause), Ctrl+C to quit.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Desk } from "../src/agents.ts";
import { Kvm } from "../src/ch9329.ts";
import { ComputerStore } from "../src/computers.ts";
import { FakeBox, stillPicture } from "../src/fake.ts";
import { startRemoteServer } from "../src/mcp.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bubble-remote-try-"));
const computers = new ComputerStore(dir);
const desk = new Desk({ dir, computers });
const office = computers.add({ kind: "kvm", name: "Office PC" });

const box = new FakeBox();
const kvm = new Kvm(box);
await kvm.start();
desk.attach(office.id, { kvm, picture: stillPicture() });
const { agent, key } = desk.addAgent("Scout");
desk.grant(office.id, agent.id, "control");

const server = await startRemoteServer(desk, { port: Number(process.env.PORT ?? 0) });
console.log(`MCP address: ${server.url}\nHeader:      Authorization: Bearer ${key}\n`);

let shown = box.frames.length;
const log = setInterval(() => {
  for (const f of box.frames.slice(shown)) if (!f.startsWith("57 ab 00 01")) console.log("box got:", f);
  shown = box.frames.length;
}, 200);
process.stdin.on("data", () => {
  desk.personInput(office.id);
  console.log("(you touched the computer: agents wait 10 seconds)");
});

const quit = async () => {
  clearInterval(log);
  await server.close();
  await kvm.close();
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(0);
};
process.on("SIGINT", () => void quit());
process.on("SIGTERM", () => void quit());
