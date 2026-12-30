import { describe, expect, it, vi } from "vitest";
import { NodeDaemon } from "../src/daemon.ts";

describe("installing a harness that's already being installed", () => {
  it("runs once, answers both, and can run again afterwards", async () => {
    let done!: (output: string) => void;
    const installHarness = vi.fn(() => new Promise<string>((r) => (done = r)));
    const daemon = Object.assign(Object.create(NodeDaemon.prototype), { installs: new Map(), installHarness }) as unknown as { installOnce(id: string): Promise<string> };
    const first = daemon.installOnce("codex");
    const again = daemon.installOnce("codex");
    expect(installHarness).toHaveBeenCalledTimes(1);
    done("installed");
    expect(await Promise.all([first, again])).toEqual(["installed", "installed"]);
    void daemon.installOnce("codex");
    expect(installHarness).toHaveBeenCalledTimes(2);
  });
});
