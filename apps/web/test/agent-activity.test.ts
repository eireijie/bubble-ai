import { describe, expect, it, vi } from "vitest";
import { fileReach } from "../src/agentPages.ts";
import { runStatusLabel, runTitle, tookFor } from "../src/views/AgentSettings.tsx";
import { roomLine } from "../src/views/AgentProfile.tsx";

vi.mock("../src/theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false }));

describe("runTitle", () => {
  it("gives no title when there's no message (a hidden DM or a background check)", () => {
    expect(runTitle(null)).toBe("");
    expect(runTitle("")).toBe("");
    expect(runTitle("  \n ")).toBe("");
  });
  it("reads known hub message shapes", () => {
    expect(runTitle("@agent New task **Write a note**\n\nPut it in the vault.")).toBe("Task: Write a note");
    expect(runTitle("@agent Run the routine **Bin day**, because it is Monday")).toBe("Routine: Bin day");
    expect(runTitle("@agent Run the routine **Bin day**.")).toBe("Routine: Bin day");
    expect(runTitle("@agent I just showed you how to **file invoices**. Learn it now.")).toBe("Learning: file invoices");
  });
  it("cleans other messages", () => {
    expect(runTitle("@agent @sam   what is **up** with `this`?\nsecond line")).toBe("what is up with this?");
    expect(runTitle("\n\n_hello_ there")).toBe("hello there");
    expect(runTitle("snake_case stays")).toBe("snake_case stays");
  });
  it("truncates to 80 characters", () => {
    const t = runTitle("@a " + "x".repeat(200));
    expect(t).toBe("x".repeat(80) + "…");
  });
});

describe("runStatusLabel", () => {
  it("uses plain words", () => {
    expect(runStatusLabel("queued")).toBe("Waiting to start");
    expect(runStatusLabel("running")).toBe("Working");
    expect(runStatusLabel("done")).toBe("Done");
    expect(runStatusLabel("failed")).toBe("Didn't finish");
    expect(runStatusLabel("cancelled")).toBe("Stopped");
    expect(runStatusLabel("paused")).toBe("Paused");
  });
});

describe("the files it can change", () => {
  const at = (computer: "shared" | "own" | null) => ({ device: "Mac" as string | undefined, computer, handle: "nova" });
  it("says each level's reach in a few words, on the device it runs on", () => {
    expect(fileReach("read-only", at(null))).toEqual({ value: "Only reads" });
    expect(fileReach("edit", at(null))).toEqual({ value: "Its own folder", where: "~/.bubble-ai/agents/nova on Mac" });
    expect(fileReach("full", at(null)).value).toBe("Any file on Mac");
    expect(fileReach("full", { ...at(null), device: undefined }).value).toBe("None yet");
  });
  it("says where an agent on a computer really works", () => {
    expect(fileReach("edit", at("shared"))).toEqual({ value: "Its own folder", where: "~/files/nova on the shared computer" });
    expect(fileReach("edit", at("own"))).toEqual({ value: "Its computer's files", where: "~/files" });
  });
});

describe("the room left in its chat", () => {
  it("says what's left, or what's used when the size isn't known, and nothing before the first reply", () => {
    expect(roomLine({ contextUsed: 78_000, contextWindow: 272_000 })).toEqual({ label: "Room left in this chat", value: "71%" });
    expect(roomLine({ contextUsed: 78_000, contextWindow: null })).toMatchObject({ label: "Used in this chat" });
    expect(roomLine({ contextUsed: null, contextWindow: 272_000 })).toBeNull();
  });
});

describe("tookFor", () => {
  it("says how long in words, never 0s", () => {
    expect(tookFor(0)).toBe("under a second");
    expect(tookFor(400)).toBe("under a second");
    expect(tookFor(1000)).toBe("1 second");
    expect(tookFor(12_000)).toBe("12 seconds");
    expect(tookFor(180_000)).toBe("3 minutes");
  });
});
