import { describe, expect, it, vi } from "vitest";
import { filesLevel, type AgentSettings } from "@bubble-ai/core";
import { openDb } from "../src/db.ts";
import { Store } from "../src/store.ts";
import { defaultDeviceUse } from "../src/device-defaults.ts";
import type { Hub } from "../src/hub.ts";

describe("default device grant permission caps", () => {
  it.each(["read-only", "edit"] as const)("inherits the maker's %s device cap without raising narrower children", (level) => {
    const db = openDb(":memory:");
    try {
      const store = new Store(db);
      const ws = store.createWorkspace("Org").id;
      const owner = store.createUser("owner@example.com", "Owner", "").id;
      store.addMember(ws, owner, "owner");
      const device = store.createNode(ws, "Mac", owner).id;
      const broadcast = vi.fn();
      const hub = { store, broadcast } as unknown as Hub;
      const make = (handle: string, settings: AgentSettings) => {
        const agent = store.createAgent({ workspaceId: ws, handle, name: handle, harness: "custom" });
        store.updateAgent(agent.id, { settings: { createdBy: owner, access: "edit", ...settings } });
        return agent;
      };
      const maker = make("maker", { useDevices: { [device]: "tell" }, deviceLevels: { [device]: level } });
      const child = make("child", { parentAgentId: maker.id, madeDepth: 1, deviceLevels: { unrelated: "edit" } });
      const grandchild = make("grandchild", { parentAgentId: child.id, madeDepth: 2 });
      const narrower = make("narrower", { parentAgentId: maker.id, madeDepth: 1, deviceLevels: { [device]: "read-only" } });
      const noGrant = make("no-grant", {});
      const blocked = make("blocked", { parentAgentId: noGrant.id, madeDepth: 1 });
      // The maker with no grant isn't eligible for the owner's default either.
      store.updateAgent(noGrant.id, { settings: { ...store.agent(noGrant.id)!.settings, createdBy: "someone-else" } });
      expect(defaultDeviceUse(hub, device)).toEqual([]);
      store.setNodeCapabilities(device, { platform: "darwin", arch: "arm64", files: true, screen: { ok: false, off: true, detail: "Off" }, vm: { ok: false, detail: "" } });
      const changed = defaultDeviceUse(hub, device);
      expect(changed).toEqual(expect.arrayContaining([child.id, grandchild.id, narrower.id]));
      expect(changed).not.toContain(blocked.id);
      for (const id of [child.id, grandchild.id]) {
        const settings = store.agent(id)!.settings;
        expect(settings.access).toBe("edit");
        expect(settings.useDevices?.[device]).toBe("ask");
        expect(filesLevel(settings, device)).toBe(level);
      }
      expect(filesLevel(store.agent(narrower.id)!.settings, device)).toBe("read-only");
      expect(store.agent(child.id)!.settings.deviceLevels?.unrelated).toBe("edit");
      expect(store.agent(maker.id)!.settings.useDevices?.[device]).toBe("tell");
      expect(defaultDeviceUse(hub, device)).toEqual([]);
      expect(broadcast).toHaveBeenCalledExactlyOnceWith(ws, { type: "agents_changed" });
    } finally {
      db.close();
    }
  });
});
