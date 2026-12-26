import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Agent } from "@bubble-ai/core";
import type { DeviceInfo } from "../devices.ts";
import { useStore } from "../store.ts";

const state = vi.hoisted(() => ({ devices: null as DeviceInfo[] | null }));
vi.mock("../devices.ts", async original => ({ ...await original<typeof import("../devices.ts")>(), useDevices: () => state.devices }));
vi.mock("../theme.ts", () => ({ motionReduced: () => false, useMotionReduced: () => false }));
vi.mock("./onboarding/SetupTour.tsx", () => ({ SetupTour: () => createElement("span", null, "Optional tour") }));
vi.mock("./onboarding/FirstChat.tsx", () => ({ FirstChatExtras: () => createElement("span", null, "Optional phone and apps") }));
import { AgentChatSetup } from "./AgentChatSetup.tsx";

const initial = useStore.getInitialState(), savedMe = initial.me;
const agent = { id: "a", workspaceId: "ws", handle: "ada", name: "Ada", harness: "claude-code", nodeId: null, computerId: null, model: null, instructions: "", settings: {}, status: "offline", createdAt: "now" } as Agent;
const node = { id: "n", name: "QA computer", online: true, agents: [], harnesses: [{ id: "claude-code", version: "1", accounts: { default: true } }] } as DeviceInfo;
const render = (patch: Partial<Agent> = {}) => renderToStaticMarkup(createElement(AgentChatSetup, { agent: { ...agent, ...patch }, channelId: "chat", workspaceId: "ws" }));
beforeEach(() => { state.devices = null; initial.me = { role: "owner" } as any; });
afterEach(() => { initial.me = savedMe; vi.unstubAllGlobals(); });

describe("chat execution setup", () => {
  it("offers connection and device selection before asking for optional setup", () => {
    const html = render();
    expect(html).toContain("Ada needs a connected computer to answer");
    expect(html).toContain("Your messages will wait here");
    expect(html).toContain("Connect a computer");
    expect(html).toContain('href="#/agents/a/device"');
    expect(html).not.toContain("Optional phone and apps");
  });
  it("offers the native connection action on desktop", () => {
    vi.stubGlobal("window", { wispDesktop: { connectDevice: vi.fn() } });
    expect(render()).toContain("Use this computer");
  });
  it("asks for nothing while the device is still calling in after a start", () => {
    state.devices = [{ ...node, online: false, arriving: true }];
    expect(render({ nodeId: "n" })).not.toContain("so it reconnects");
  });
  it("points to offline-device recovery", () => {
    state.devices = [{ ...node, online: false }];
    const html = render({ nodeId: "n" });
    expect(html).toContain("Open Bubble AI on QA computer so it reconnects");
    expect(html).toContain('href="#/computers"');
    expect(html).not.toContain("Optional phone and apps");
  });
  it("does not recommend reinstalling while the harness catalog is unknown", () => {
    state.devices = [{ ...node, harnesses: [] }];
    expect(render({ nodeId: "n" })).not.toContain("Install Claude Code on QA computer");
  });
  it("links to AI sign-in when the device reports its default signed out", () => {
    state.devices = [{ ...node, harnesses: [{ ...node.harnesses![0], accounts: { default: false } }] }];
    const html = render({ nodeId: "n" });
    expect(html).toContain("Sign in to Claude Code");
    expect(html).toContain('href="#/settings/harnesses"');
  });
  it("shows optional setup only once execution is ready, and exempts external MCP agents", () => {
    state.devices = [node];
    expect(render({ nodeId: "n" })).toContain("Optional phone and apps");
    expect(render({ harness: "custom" })).toContain("Optional phone and apps");
  });
  it("does not offer privileged setup actions to guests", () => {
    initial.me = { role: "guest" } as any;
    const html = render();
    expect(html).toContain("needs a connected computer");
    expect(html).not.toContain("Connect a computer");
    expect(html).not.toContain('href="#/agents/a/device"');
  });
});
